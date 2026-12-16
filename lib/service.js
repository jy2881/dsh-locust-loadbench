/**
 * LoadBench 服务层:所有业务操作只在此实现一次,agent 工具与(后续的)面板命令共用。
 * 统一返回 { ok:true, ... } 或 { ok:false, code, message, missing? }。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readJson, writeJson, readRegistry, writeRegistry,
  slugify, newId, requireProject, files, listJsonFiles, listDirs, hashText, fileHash,
} from './store.js';
import { validateApiCard, validateEnv } from './validate.js';
import * as docker from './docker.js';
import * as ssh from './ssh.js';
import { spawnSync } from 'node:child_process';

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

function expandHome(p) {
  if (typeof p === 'string' && p.startsWith('~/')) return path.join(process.env.HOME || '', p.slice(2));
  return p;
}

/** 本机标识(数据文件、环境配置都落在跑 DSH 的这台机器上)。 */
const LOCAL_HOST = os.hostname();

const FILE_KINDS = {
  '.csv': 'csv', '.tsv': 'csv',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image', '.svg': 'image',
  '.mp4': 'video', '.webm': 'video', '.mov': 'video',
  '.json': 'json', '.md': 'text', '.txt': 'text', '.log': 'text',
};

/** 允许面板预览/下载的扩展名 → MIME(白名单,未列出的一律不服务)。 */
const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.csv': 'text/plain; charset=utf-8', '.tsv': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8',
};

function fileKind(name) {
  return FILE_KINDS[path.extname(name).toLowerCase()] || 'file';
}

/** 目录内容清单(面板展示产物文件用)。 */
function listArtifacts(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => !f.startsWith('.'))
      .map((f) => {
        const fp = path.join(dir, f);
        let st = null;
        try { st = fs.statSync(fp); } catch { /* 已删除 */ }
        return st && st.isFile() ? { name: f, size: st.size, kind: fileKind(f) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/* ================= 工程 ================= */

export function listProjects() {
  const reg = readRegistry();
  return {
    ok: true,
    projects: reg.projects.map((p) => ({
      id: p.id, name: p.name, dir: p.dir, goal: p.goal ?? null,
      created: p.created, exists: fs.existsSync(p.dir),
    })),
  };
}

export function createProject({ name, dir, goal } = {}) {
  if (!name) return fail('MISSING', '缺少 name', { missing: ['name:工程名称'] });
  dir = expandHome(dir);
  if (!dir || !path.isAbsolute(dir)) {
    return fail('MISSING', 'dir 必须是绝对路径(或 ~/ 开头)', { missing: ['dir:工程目录绝对路径'] });
  }
  const reg = readRegistry();
  if (reg.projects.some((p) => p.dir === dir)) {
    return fail('EXISTS', `该目录已注册为工程:${dir}`);
  }
  // 脚手架
  for (const sub of ['docs', 'apis', 'tasks', 'data', 'runs', 'lib']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  const project = {
    name,
    goal: goal ?? null,
    created: new Date().toISOString().slice(0, 10),
    image: 'loadbench-runner:0.1.0',
  };
  writeJson(files.project(dir), project);
  if (!fs.existsSync(files.envs(dir))) writeJson(files.envs(dir), { envs: {} });
  const id = slugify(name) + '-' + newId('p').slice(2, 6);
  reg.projects.push({ id, name, dir, goal: goal ?? null, created: project.created });
  writeRegistry(reg);
  return { ok: true, project: { id, ...project, dir } };
}

export function deleteProject(projectId, { remove_dir } = {}) {
  const reg = readRegistry();
  const entry = reg.projects.find((p) => p.id === projectId);
  if (!entry) return fail('PROJECT_NOT_FOUND', `工程不存在:${projectId}`);
  const running = fs.existsSync(entry.dir) ? activeRunId(entry) : null;
  if (running) return fail('RUN_ACTIVE', `有执行进行中:${running},先 stop 再删除`);
  reg.projects = reg.projects.filter((p) => p.id !== projectId);
  writeRegistry(reg);
  let removed = false;
  if (remove_dir && fs.existsSync(entry.dir)) {
    fs.rmSync(entry.dir, { recursive: true, force: true });
    removed = true;
  }
  return { ok: true, deleted: projectId, dir_removed: removed, dir: entry.dir };
}

/** 概览用的数据统计:折叠卡片只展示数量,不拼接文件名。 */
function summarizeDataDir(dir) {
  let files = 0;
  let dirs = 0;
  let csvFiles = 0;
  let csvRows = 0;
  const walk = (current, depth) => {
    if (depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        dirs += 1;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        files += 1;
        if (ent.name.toLowerCase().endsWith('.csv')) {
          csvFiles += 1;
          try {
            const lines = fs.readFileSync(full, 'utf8').split('\n').filter(Boolean);
            csvRows += Math.max(0, lines.length - 1);
          } catch { /* 非文本 CSV 不计行数 */ }
        }
      }
    }
  };
  walk(dir, 0);
  return { files, dirs, csvFiles, csvRows };
}

export function getOverview(projectId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const dir = entry.dir;
  if (!fs.existsSync(dir)) return fail('DIR_MISSING', `工程目录不存在:${dir}`);

  const envs = Object.keys(readJson(files.envs(dir), { envs: {} }).envs || {});
  const apis = listJsonFiles(files.apisDir(dir)).map((f) => readJson(path.join(files.apisDir(dir), f), null)).filter(Boolean);
  const tasks = listDirs(files.tasksDir(dir))
    .map((t) => readJson(files.task(dir, t), null))
    .filter(Boolean);
  const dataFiles = (() => {
    try { return fs.readdirSync(files.dataDir(dir)).filter((f) => !f.startsWith('.')); } catch { return []; }
  })();
  const dataSummary = summarizeDataDir(files.dataDir(dir));
  const dataDetail = dataSummary.files === 0 && dataSummary.dirs === 0
    ? 'data/ 为空(纯随机参数可忽略)'
    : `${dataSummary.files} 个文件${dataSummary.dirs ? ` · ${dataSummary.dirs} 个目录` : ''}${dataSummary.csvRows ? ` · CSV ${dataSummary.csvRows} 行` : ''}`;
  const runs = listDirs(files.runsDir(dir)).sort().reverse()
    .map((r) => {
      const run = readJson(path.join(files.runsDir(dir), r, 'run.json'), null);
      return run ? { id: r, task: run.task ?? null, env: run.env ?? null, status: run.status ?? 'unknown' } : null;
    })
    .filter(Boolean)
    .slice(0, 3);

  const apiOk = apis.filter((a) => a.status === 'committed').length;
  const taskReady = tasks.filter((t) => t.status === 'ready').length;
  const readiness = [
    { item: '环境', ok: envs.length > 0, detail: envs.length ? `${envs.length} 个:${envs.join(', ')}` : '尚未注册环境' },
    { item: '接口', ok: apiOk > 0, detail: `${apis.length} 个,committed ${apiOk} 个` },
    { item: '任务', ok: taskReady > 0, detail: `${tasks.length} 个,ready ${taskReady} 个` },
    { item: '数据', ok: dataFiles.length > 0, detail: dataDetail },
  ];
  return {
    ok: true,
    project: { id: entry.id, name: entry.name, dir, goal: entry.goal ?? null },
    readiness,
    runnable: readiness[0].ok && readiness[1].ok && readiness[2].ok,
    apis: apis.map((a) => ({ id: a.id, protocol: a.protocol, status: a.status, monitor: a.monitor ? Object.keys(a.monitor) : [] })),
    tasks: tasks.map((t) => ({ id: t.id, status: t.status, description: t.description ?? null })),
    data_summary: dataSummary,
    recentRuns: runs,
  };
}

/* ================= 环境 ================= */

export function upsertEnv(projectId, env) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const v = validateEnv(env);
  if (!v.ok) return v;
  const file = files.envs(entry.dir);
  const doc = readJson(file, { envs: {} });
  doc.envs = doc.envs || {};
  doc.envs[env.name] = {
    base_url: env.base_url,
    headers: env.headers ?? {},
    ...(env.production ? { production: true } : {}),
  };
  writeJson(file, doc);
  return { ok: true, env: { name: env.name, ...doc.envs[env.name] } };
}

export function listEnvs(projectId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const file = files.envs(entry.dir);
  const doc = readJson(file, { envs: {} });
  return {
    ok: true,
    machine: LOCAL_HOST,
    source_file: file,
    project_dir: entry.dir,
    envs: Object.entries(doc.envs || {}).map(([name, v]) => ({ name, ...v, machine: LOCAL_HOST, source_file: file })),
  };
}

/* ================= 接口(状态机:draft→validated→verified→committed) ================= */

export function saveApi(projectId, card) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const v = validateApiCard(card);
  if (!v.ok) return v; // missing[] 交回 agent 逐项追问
  const file = files.api(entry.dir, v.card.id);
  const prev = readJson(file, null);
  // 内容变化 → 回到 validated 重新走验证;未变化保留原状态
  const bodyOf = (x) => { const { status, saved_at, ...rest } = x || {}; return JSON.stringify(rest); };
  const unchanged = prev && bodyOf(prev) === bodyOf(v.card);
  const status = unchanged && prev.status ? prev.status : 'validated';
  const doc = { ...v.card, status, saved_at: new Date().toISOString() };
  writeJson(file, doc);
  return {
    ok: true,
    api: { id: doc.id, status: doc.status },
    next: status === 'committed' ? '无需操作,接口已 committed'
      : status === 'verified' ? '调用 action=commit 完成录入'
      : '调用 action=dry_run 做真实请求验证',
  };
}

export function listApis(projectId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const apis = listJsonFiles(files.apisDir(entry.dir))
    .map((f) => readJson(path.join(files.apisDir(entry.dir), f), null))
    .filter(Boolean)
    .map((a) => ({
      id: a.id, protocol: a.protocol, method: a.method ?? null, path: a.path,
      status: a.status, metrics: a.metrics ?? [], monitor: a.monitor ?? null,
    }));
  return { ok: true, apis };
}

/** 从参数定义生成一次示例取值(仅用于 dry_run 单发验证)。 */
function sampleParams(card, projectDir) {
  const out = {};
  for (const [k, v] of Object.entries(card.params || {})) {
    if (v.source === 'const') out[k] = v.value;
    else if (v.source === 'random') {
      if (v.kind === 'int') out[k] = Math.floor((v.min ?? 0) + Math.random() * ((v.max ?? 100) - (v.min ?? 0)));
      else out[k] = 'lb' + hashText(String(Math.random())).slice(0, 6);
    } else if (v.source === 'data' && v.file) {
      const fp = path.join(projectDir, 'data', v.file);
      try {
        const first = fs.readFileSync(fp, 'utf8').split('\n').filter(Boolean);
        const header = first[0]?.split(',').map((s) => s.trim()) ?? [];
        const row = first[1]?.split(',') ?? [];
        const idx = header.indexOf(v.column);
        out[k] = idx >= 0 ? (row[idx] ?? '').trim() : `(列 ${v.column} 不存在)`;
      } catch {
        out[k] = `(数据文件 ${v.file} 不可读)`;
      }
    } else if (v.source === 'upstream') {
      out[k] = '(upstream 参数 dry_run 单发时跳过)';
    }
  }
  return out;
}

/** 解析鉴权:bearer from "api:login.token" 时,先单发源接口取 token。 */
async function resolveAuthHeaders(card, projectDir, env) {
  const auth = card.auth;
  if (!auth || auth.type !== 'bearer' || !auth.from) return { headers: {}, note: null };
  const m = /^api:([a-z0-9-]+)\.([a-zA-Z0-9_]+)$/.exec(auth.from);
  if (!m) return { headers: {}, note: `无法解析 auth.from:${auth.from}` };
  const [, srcId, field] = m;
  const src = readJson(files.api(projectDir, srcId), null);
  if (!src) return { headers: {}, note: `鉴权源接口不存在:${srcId}` };
  const params = sampleParams(src, projectDir);
  const url = new URL(src.path, env.base_url);
  const headers = { ...(env.headers || {}), 'content-type': 'application/json' };
  let body;
  if (src.method === 'GET' || src.method === 'DELETE') {
    for (const [k, val] of Object.entries(params)) url.searchParams.set(k, String(val));
  } else {
    body = JSON.stringify(params);
  }
  try {
    const res = await fetch(url, { method: src.method, headers, body, signal: AbortSignal.timeout(15000) });
    if (res.status >= 400) return { headers: {}, note: `鉴权源接口 ${srcId} 返回 HTTP ${res.status}` };
    const data = JSON.parse(await res.text());
    const token = data[field];
    if (!token) return { headers: {}, note: `鉴权源接口响应无字段 ${field}` };
    return { headers: { authorization: `Bearer ${token}` }, note: `token 取自 ${srcId}.${field}` };
  } catch (e) {
    return { headers: {}, note: `鉴权源接口请求失败:${e.message}` };
  }
}

/** 单发真实请求验证(状态机 validated→verified 的闸门;不依赖 Docker)。 */
export async function dryRunApi(projectId, apiId, envName) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const card = readJson(files.api(entry.dir, apiId), null);
  if (!card) return fail('API_NOT_FOUND', `接口不存在:${apiId}`);
  if (card.status === 'committed') return { ok: true, already: true, message: '接口已 committed,无需重复验证' };
  if (!['validated', 'verified'].includes(card.status)) {
    return fail('BAD_STATE', `当前状态 ${card.status} 不能试跑,先 save 通过 schema 校验`);
  }
  const envs = readJson(files.envs(entry.dir), { envs: {} }).envs || {};
  const env = envs[envName];
  if (!env) return fail('ENV_NOT_FOUND', `环境不存在:${envName}(已有:${Object.keys(envs).join(', ') || '无'})`);

  if (card.protocol === 'ws') {
    return fail('NOT_IMPLEMENTED', 'WS 接口的单发验证将在执行器步骤提供;可先 commit 后在任务试跑中验证');
  }

  const params = sampleParams(card, entry.dir);
  const url = new URL(card.path, env.base_url);
  const auth = await resolveAuthHeaders(card, entry.dir, env);
  const headers = { ...(env.headers || {}), ...auth.headers };
  let body;
  const fileParams = Object.entries(card.params || {}).filter(([, v]) => v.kind === 'file');
  if (fileParams.length > 0) {
    // multipart:kind=file 的参数按文件上传,其余作表单字段
    const fd = new FormData();
    for (const [k, v] of Object.entries(card.params || {})) {
      const val = params[k];
      if (v.kind === 'file') {
        const fp = path.join(entry.dir, String(val));
        if (!fs.existsSync(fp)) return fail('DATA_MISSING', `上传文件不存在:${val}(参数 ${k})`);
        fd.append(k, new Blob([fs.readFileSync(fp)]), path.basename(String(val)));
      } else {
        fd.append(k, String(val ?? ''));
      }
    }
    body = fd; // 不设 content-type,由 fetch 生成 boundary
  } else if (card.method === 'GET' || card.method === 'DELETE') {
    for (const [k, val] of Object.entries(params)) url.searchParams.set(k, String(val));
  } else {
    headers['content-type'] = headers['content-type'] || 'application/json';
    body = JSON.stringify(params);
  }
  const started = Date.now();
  let res, text;
  try {
    res = await fetch(url, { method: card.method, headers, body, signal: AbortSignal.timeout(30000) });
    text = await res.text();
  } catch (e) {
    return fail('REQUEST_FAILED', `请求失败:${e.message}`, { url: String(url), params });
  }
  const ms = Date.now() - started;
  const snippet = text.slice(0, 300);
  if (res.status >= 400) {
    return fail('HTTP_ERROR', `HTTP ${res.status}(鉴权/参数可能有误)${auth.note ? ';' + auth.note : ''}`, {
      url: String(url), status: res.status, ms, params, response_snippet: snippet,
    });
  }
  card.status = 'verified';
  card.verified_at = new Date().toISOString();
  writeJson(files.api(entry.dir, apiId), card);
  return {
    ok: true, verified: true, url: String(url), status: res.status, ms,
    params_sent: params, response_snippet: snippet,
    auth: auth.note || (card.auth ? '已带鉴权' : '无鉴权'),
    next: '调用 action=commit 完成录入',
  };
}

export function commitApi(projectId, apiId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const file = files.api(entry.dir, apiId);
  const card = readJson(file, null);
  if (!card) return fail('API_NOT_FOUND', `接口不存在:${apiId}`);
  if (card.status === 'committed') return { ok: true, api: { id: apiId, status: 'committed' }, already: true };
  if (card.status !== 'verified') {
    return fail('BAD_STATE', `状态 ${card.status} 不能 commit:先通过 dry_run 验证(verified)`, {
      missing: ['dry_run 验证通过'],
    });
  }
  card.status = 'committed';
  card.committed_at = new Date().toISOString();
  writeJson(file, card);
  return { ok: true, api: { id: apiId, status: 'committed' } };
}

/* ---------- 任务指标声明、推断与实测核对 ---------- */

const DEFAULT_OUTPUT_METRICS = [
  'rps', 'request_count', 'success_rate', 'failure_rate',
  'avg_latency', 'p50_latency', 'p95_latency', 'p99_latency',
];

function normalizeOutputMetrics(metrics) {
  const aliases = { latency: 'avg_latency', success: 'success_rate', throughput: 'rps', errors: 'failure_rate' };
  const values = Array.isArray(metrics) && metrics.length ? metrics : DEFAULT_OUTPUT_METRICS;
  return values.map((m) => {
    const key = typeof m === 'string' ? m : (m?.key || m?.name);
    return aliases[key] || key;
  }).filter(Boolean).filter((k, i, a) => a.indexOf(k) === i);
}

function normalizeMetrics(metrics) {
  if (!Array.isArray(metrics)) return [];
  const out = [];
  for (const m of metrics) {
    if (typeof m === 'string' && m.trim()) {
      const [type, ...rest] = m.split(':');
      if (rest.length) out.push({ type: type.trim(), name: rest.join(':').trim() });
    } else if (m && typeof m === 'object' && m.type && m.name) {
      out.push({ type: String(m.type), name: String(m.name) });
    }
  }
  return out.filter((m, i) => out.findIndex((x) => x.type === m.type && x.name === m.name) === i);
}

/** 从脚本提取稳定指标名;自定义动态名称必须走显式 metrics 声明。 */
function inferTaskMetrics(projectDir, doc) {
  const declared = normalizeMetrics(doc.metrics);
  if (declared.length) return { metrics: declared, inferred: false };
  const found = [];
  const add = (type, name) => {
    if (!type || !name || name.includes('${') || name.includes('{')) return;
    if (!found.some((m) => m.type === type && m.name === name)) found.push({ type, name });
  };
  const sp = scriptPath(projectDir, doc.id);
  if (fs.existsSync(sp)) {
    const text = fs.readFileSync(sp, 'utf8');
    for (const m of text.matchAll(/report_metric\s*\(\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']/g)) add(m[1], m[2]);
    for (const m of text.matchAll(/request_type\s*=\s*["']([^"']+)["'][\s\S]{0,240}?name\s*=\s*["']([^"']+)["']/g)) add(m[1], m[2]);
    for (const m of text.matchAll(/self\.client\.(get|post|put|delete|patch|head|options)\s*\(/g)) {
      const tail = text.slice(m.index, Math.min(text.length, m.index + 1400));
      const n = /name\s*=\s*["']([^"']+)["']/.exec(tail);
      if (n) add(m[1].toUpperCase(), n[1]);
    }
  }
  if (!found.length) {
    for (const apiId of doc.apis || []) {
      const card = readJson(files.api(projectDir, apiId), null);
      for (const m of normalizeMetrics(card?.metrics)) add(m.type, m.name);
    }
  }
  return { metrics: found, inferred: true };
}

function metricMatches(declared, group) {
  if (declared.type === 'HTTP') return !group.custom && group.name === declared.name;
  return group.type === declared.type && group.name === declared.name;
}

function checkTaskMetrics(projectDir, doc, groups) {
  const { metrics, inferred } = inferTaskMetrics(projectDir, doc);
  const observed = (groups || []).map((g) => ({ type: g.type, name: g.name, custom: !!g.custom }));
  const missing = metrics.filter((d) => !observed.some((g) => metricMatches(d, g)));
  const unexpected = observed.filter((g) => !metrics.some((d) => metricMatches(d, g)));
  return {
    ok: missing.length === 0,
    declared: metrics,
    inferred,
    observed,
    missing,
    unexpected,
  };
}

/* ================= 任务(状态机:draft→generated→ready) ================= */

export function createTask(projectId, { id, description, apis, flow, data_rules, defaults, metrics, output_metrics } = {}) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  if (!id || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) {
    return fail('SCHEMA_INVALID', '任务 id 需小写字母/数字/连字符', { missing: ['id'] });
  }
  if (!description) return fail('SCHEMA_INVALID', '缺少编排描述', { missing: ['description:编排的自然语言描述'] });
  const dir = path.join(files.tasksDir(entry.dir), id);
  if (fs.existsSync(dir)) return fail('EXISTS', `任务已存在:${id}`);
  fs.mkdirSync(dir, { recursive: true });
  const doc = {
    id, description: description ?? null,
    apis: Array.isArray(apis) ? apis : [],
    flow: flow ?? null,
    data_rules: Array.isArray(data_rules) ? data_rules : [],
    metrics: normalizeMetrics(metrics),
    metrics_source: normalizeMetrics(metrics).length ? 'declared' : 'inferred',
    output_metrics: normalizeOutputMetrics(output_metrics),
    defaults: defaults ?? { env: null, mode: 'vu', ramp: 'stair', initial: 1, step: 1, peak: 10, duration: '1m' },
    status: 'draft',
    created_at: new Date().toISOString(),
  };
  writeJson(path.join(dir, 'task.json'), doc);
  return { ok: true, task: { id, status: doc.status }, next: '生成 locustfile.py 后调用 action=mark_generated' };
}

function taskDoc(projectDir, taskId) {
  return readJson(path.join(files.tasksDir(projectDir), taskId, 'task.json'), null);
}
function scriptPath(projectDir, taskId) {
  return path.join(files.tasksDir(projectDir), taskId, 'locustfile.py');
}
function writeTask(projectDir, taskId, doc) {
  writeJson(path.join(files.tasksDir(projectDir), taskId, 'task.json'), doc);
}

export function listTasks(projectId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const tasks = listDirs(files.tasksDir(entry.dir))
    .map((t) => taskDoc(entry.dir, t))
    .filter(Boolean)
    .map((t) => {
      const metricInfo = inferTaskMetrics(entry.dir, t);
      return {
        id: t.id, status: t.status, description: t.description ?? null,
        apis: t.apis ?? [], flow: t.flow ?? null,
        metrics: metricInfo.metrics,
        metrics_inferred: metricInfo.inferred,
        output_metrics: normalizeOutputMetrics(t.output_metrics),
        script: t.script ?? null,
        // 人工修改检测:当前文件 hash 与 mark_generated 记录不一致 → 被人工改过
        modified: t.script ? fileHash(scriptPath(entry.dir, t.id)) !== t.script.hash : false,
        last_dry_run: t.last_dry_run ? { ok: t.last_dry_run.ok, at: t.last_dry_run.at } : null,
      };
    });
  return { ok: true, tasks };
}

export function markGenerated(projectId, taskId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const doc = taskDoc(entry.dir, taskId);
  if (!doc) return fail('TASK_NOT_FOUND', `任务不存在:${taskId}`);
  const sp = scriptPath(entry.dir, taskId);
  if (!fs.existsSync(sp)) {
    return fail('SCRIPT_MISSING', 'locustfile.py 不存在:请先生成脚本写入 tasks/<id>/locustfile.py', {
      missing: ['locustfile.py'],
    });
  }
  doc.status = doc.status === 'ready' ? 'ready' : 'generated';
  doc.script = { file: 'locustfile.py', hash: fileHash(sp), source: 'ai-generated' };
  const metricInfo = inferTaskMetrics(entry.dir, doc);
  doc.metrics = metricInfo.metrics;
  doc.metrics_source = metricInfo.inferred ? 'inferred' : 'declared';
  doc.generated_at = new Date().toISOString();
  writeTask(entry.dir, taskId, doc);
  return { ok: true, task: { id: taskId, status: doc.status }, next: '调用 action=dry_run 做 1 VU 试跑' };
}

/** 读 stats_history.csv → 按 (type,name) 分组的快照。 */
export function parseStatsHistory(csvFile) {
  if (!fs.existsSync(csvFile)) return { groups: [] };
  const lines = fs.readFileSync(csvFile, 'utf8').split('\n').filter(Boolean);
  if (lines.length < 2) return { groups: [] };
  const header = lines[0].split(',');
  const idx = (n) => header.indexOf(n);
  const ci = { ts: idx('Timestamp'), type: idx('Type'), name: idx('Name'), rps: idx('Requests/s'), p50: idx('50%'), p95: idx('95%'), p99: idx('99%'), fails: idx('Total Failure Count'), total: idx('Total Request Count') };
  const last = new Map();
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    if (!c[ci.type] || c[ci.name] === 'Aggregated') continue; // 跳过汇总行与空类型
    last.set(`${c[ci.type]}|${c[ci.name]}`, c);
  }
  const groups = [...last.values()].map((c) => ({
    type: c[ci.type], name: c[ci.name],
    custom: !HTTP_TYPES.includes(c[ci.type]),
    rps: Number(c[ci.rps] || 0),
    p50: Number(c[ci.p50] || 0),
    p95: Number(c[ci.p95] || 0),
    p99: Number(c[ci.p99] || 0),
    failures: Number(c[ci.fails] || 0),
    total: Number(c[ci.total] || 0),
  }));
  const total = groups.reduce((s, g) => s + g.rps, 0);
  const fails = groups.reduce((s, g) => s + g.failures, 0);
  return { totalRps: total, totalFailures: fails, groups };
}

export function dryRun(projectId, taskId, envName) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const doc = taskDoc(entry.dir, taskId);
  if (!doc) return fail('TASK_NOT_FOUND', `任务不存在:${taskId}`);
  if (doc.status !== 'generated' && doc.status !== 'ready') {
    return fail('BAD_STATE', `状态 ${doc.status} 不能试跑:先 mark_generated`);
  }
  const envs = readJson(files.envs(entry.dir), { envs: {} }).envs || {};
  const env = envs[envName];
  if (!env) return fail('ENV_NOT_FOUND', `环境不存在:${envName}`);
  // 第四重校验(数据规则):任务引用接口的 data 参数,文件与列必须真实存在
  const dataProblems = [];
  for (const apiId of doc.apis || []) {
    const card = readJson(files.api(entry.dir, apiId), null);
    if (!card) continue;
    for (const [k, v] of Object.entries(card.params || {})) {
      if (v.source === 'data') {
        try {
          const header = fs.readFileSync(path.join(entry.dir, 'data', v.file || ''), 'utf8').split('\n')[0].split(',').map((s) => s.trim());
          if (!header.includes(v.column)) dataProblems.push(`${v.file} 缺少列「${v.column}」(参数 ${apiId}.${k})`);
        } catch {
          dataProblems.push(`数据文件不可读:${v.file}(参数 ${apiId}.${k})`);
        }
      }
    }
  }
  if (dataProblems.length) return fail('DRY_RUN_FAILED', '数据规则校验未通过', { missing: dataProblems });
  if (!docker.hasImage()) {
    return fail('NO_IMAGE', 'runner 镜像未构建', { missing: ['调用 loadtest_run action=build_image'] });
  }
  const ts = runStamp();
  const runDir = path.join(files.runsDir(entry.dir), ts);
  fs.mkdirSync(runDir, { recursive: true });
  const harnessRel = writeHarnessWrapper(entry, taskId);
  const csv = path.join(runDir, 'dry');
  // 容器内只挂载了 /work(工程目录),CSV 前缀须用相对路径;宿主读取仍用 csv 绝对路径。
  const csvContainer = `runs/${ts}/dry`;
  const r = docker.runForeground({
    projectDir: entry.dir,
    scriptRel: harnessRel,
    host: env.base_url,
    csvPrefix: csvContainer,
    users: 1, spawnRate: 1, duration: '15s', fullHistory: true,
  });
  const stats = parseStatsHistory(`${csv}_stats_history.csv`);
  const failuresFile = `${csv}_failures.csv`;
  const failures = fs.existsSync(failuresFile)
    ? fs.readFileSync(failuresFile, 'utf8').split('\n').filter(Boolean).slice(1)
      .map((l) => { const c = l.split(','); return { method: c[0], name: c[1], error: c[2], n: Number(c[3] || 0) }; })
      .filter((f) => f.n > 0)
    : [];
  const metricCheck = checkTaskMetrics(entry.dir, doc, stats.groups);
  const ok = r.exit === 0 && failures.length === 0 && stats.groups.length > 0 && metricCheck.ok;

  doc.status = ok ? 'ready' : 'generated';
  doc.last_dry_run = {
    at: new Date().toISOString(), env: envName, ok,
    stats, failures, metric_check: metricCheck, stderr: r.stderrTail, stdout: r.stdoutTail,
  };
  writeTask(entry.dir, taskId, doc);

  if (!ok) {
    return fail('DRY_RUN_FAILED', '试跑未通过,请让 agent 根据 failures/stderr 修复脚本后重试', {
      stats, failures, metric_check: metricCheck, stderr: r.stderrTail, stdout: r.stdoutTail,
    });
  }
  return { ok: true, task: { id: taskId, status: 'ready' }, stats, metric_check: metricCheck, next: '调用 loadtest_run action=start 正式压测' };
}

/* ================= 执行(runs/<ts>/run.json) ================= */

function runStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ---------- 执行辅助 ---------- */

/** 同工程同时只允许一个 running(设计 §2.3)。 */
function activeRunId(entry) {
  for (const id of listDirs(files.runsDir(entry.dir))) {
    const run = readJson(path.join(files.runsDir(entry.dir), id, 'run.json'), null);
    if (run && run.status === 'running') return id;
  }
  return null;
}

/** 分片独占数据参数:行数必须 ≥ 并发数,否则同一时刻会复用(下游回调错乱隐患)。 */
function partitionedPrecheck(entry, doc, usersNeeded) {
  const problems = [];
  for (const apiId of doc.apis || []) {
    const card = readJson(files.api(entry.dir, apiId), null);
    if (!card) continue;
    for (const [k, v] of Object.entries(card.params || {})) {
      if (v.source === 'data' && v.strategy === 'partitioned') {
        let rows = 0;
        try {
          rows = Math.max(0, fs.readFileSync(path.join(entry.dir, 'data', v.file || ''), 'utf8').split('\n').filter(Boolean).length - 1);
        } catch { /* 文件缺失按 0 行 */ }
        if (rows < usersNeeded) {
          problems.push(`分片独占数据不足:${v.file} 仅 ${rows} 行,需要 ≥ ${usersNeeded} 行(参数 ${apiId}.${k})`);
        }
      }
    }
  }
  return problems;
}

function statusMetricsEnabled(doc) {
  return normalizeOutputMetrics(doc?.output_metrics).includes('http_4xx_rate')
    || normalizeMetrics(doc?.metrics).some((m) => m.type === 'HTTP_4XX');
}

/** 试跑也经过 Harness 包装器,确保内置指标与正式执行使用同一套采集逻辑。 */
function writeHarnessWrapper(entry, taskId) {
  const wrapperRel = `tasks/${taskId}/.lb-harness.py`;
  const enabled = statusMetricsEnabled(taskDoc(entry.dir, taskId) || {});
  const py = [
    '# LoadBench 运行时 Harness wrapper(每次试跑覆盖,勿手改)',
    'import os',
    `os.environ["LOADBENCH_HTTP_STATUS"] = ${JSON.stringify(enabled ? '1' : '0')}`,
    'import importlib.util',
    'from locust import User',
    `spec = importlib.util.spec_from_file_location("task_lf", "/work/tasks/${taskId}/locustfile.py")`,
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'for _k, _v in list(vars(m).items()):',
    '    if isinstance(_v, type) and issubclass(_v, User) and _v is not User:',
    '        globals()[_k] = _v',
    'del _k, _v',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(entry.dir, wrapperRel), py, 'utf8');
  return wrapperRel;
}

/** 生成 LoadTestShape wrapper(写在任务目录内,随 rsync 同步到远端 master)。 */
function writeShapeWrapper(entry, taskId, params, durationS) {
  const wrapperRel = `tasks/${taskId}/.lb-shape.py`;
  const rpsTarget = params.mode === 'rps' ? Math.max(1, params.peak) : 0;
  const statusEnabled = statusMetricsEnabled(taskDoc(entry.dir, taskId) || {});
  const py = [
    '# LoadBench 运行时生成的加压形状 wrapper(每次执行覆盖,勿手改)',
    'import os',
    `os.environ["LOADBENCH_HTTP_STATUS"] = ${JSON.stringify(statusEnabled ? '1' : '0')}`,
    'import importlib.util',
    'from locust import User, constant_throughput',
    'from loadbench_helpers import build_shape',
    '',
    `spec = importlib.util.spec_from_file_location("task_lf", "/work/tasks/${taskId}/locustfile.py")`,
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'for _k, _v in list(vars(m).items()):',
    '    if isinstance(_v, type) and issubclass(_v, User) and _v is not User:',
    '        globals()[_k] = _v',
    'del _k, _v  # 避免泄漏的循环变量被 locust 误收为重复 User 类',
    '',
    `_Shape, _pacing = build_shape(ramp=${JSON.stringify(params.ramp)}, initial=${params.initial}, step=${params.step}, peak=${params.peak}, duration_s=${durationS}, mode=${JSON.stringify(params.mode)}, rps=${rpsTarget})`,
    'if _pacing:',
    '    for _k, _v in list(globals().items()):',
    '        if isinstance(_v, type) and issubclass(_v, User) and _v is not User:',
    '            _v.wait_time = constant_throughput(_pacing)',
    '    del _k, _v',
    'LoadTestShape = _Shape',
    'del _Shape  # 避免 locust 把同一 shape 类识别为两个',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(entry.dir, wrapperRel), py, 'utf8');
  return wrapperRel;
}

/** 实际拉起 master/worker(批准后与直接启动共用)。成功返回 null,失败返回 fail 对象。 */
function launchRun(entry, runDir, run) {
  const envs = readJson(files.envs(entry.dir), { envs: {} }).envs || {};
  const env = envs[run.env];
  if (!env) return fail('ENV_NOT_FOUND', `环境不存在:${run.env}`);
  const task = run.task;
  const params = run.params;
  const ts = path.basename(runDir);
  const csvContainer = `runs/${ts}/stats`;
  const distributed = (run.workersPlan || []).length > 0;
  const remoteDir = `loadbench/${path.basename(entry.dir)}`;
  const spawnRate = params.initial >= params.peak ? params.peak : Math.max(1, params.step);
  const durationS = docker.parseDur(params.duration);
  const shapeRel = run.shape_rel;
  let container = null;
  const remoteWorkers = [];
  let masterHost = null;
  let remoteMaster = null;

  if (run.master_machine) {
    const mm = findMachine(run.master_machine);
    if (!mm) return fail('MACHINE_NOT_FOUND', `master 机器不存在:${run.master_machine}`);
    const sync = ssh.syncProject(mm, entry.dir, remoteDir);
    if (!sync.ok) return fail('SYNC_FAILED', `同步工程到 ${mm.name} 失败:${sync.message}`);
    masterHost = run.master_host || mm.host;
    const mname = `lb-master-${ts}`;
    const mr = ssh.startMaster(mm, {
      name: mname, remoteDir, scriptRel: `tasks/${task}/locustfile.py`,
      host: env.base_url, csvPrefix: csvContainer,
      users: params.peak, spawnRate, duration: params.duration,
      expectWorkers: distributed ? run.workersPlan.length : 0,
      shapeRel,
    });
    if (!mr.ok) return fail('MASTER_FAILED', `远端 master 启动失败:${mr.message}`);
    remoteMaster = { machine: mm.id, name: mm.name, container: mname };
    container = `remote:${mm.name}/${mname}`;
  } else if (distributed) {
    masterHost = run.master_host || detectLocalIP();
    if (!masterHost) return fail('NO_MASTER_IP', '无法确定本机局域网 IP,请显式传 master_host(或改用 master_machine 全远端模式)');
    container = docker.startDetachedMaster({
      runId: ts, projectDir: entry.dir,
      scriptRel: `tasks/${task}/locustfile.py`,
      host: env.base_url, csvPrefix: csvContainer,
      users: params.peak, spawnRate, duration: params.duration,
      expectWorkers: run.workersPlan.length, shapeRel,
    });
  }

  if (distributed) {
    for (const wid of run.workersPlan) {
      const m = findMachine(wid);
      const rollback = () => {
        if (remoteMaster) { const mm = findMachine(remoteMaster.machine); if (mm) ssh.stopWorker(mm, remoteMaster.container); }
        else if (container) docker.stopContainer(container);
        for (const w of remoteWorkers) ssh.stopWorker(findMachine(w.machine), w.container);
      };
      if (!m) { rollback(); return fail('MACHINE_NOT_FOUND', `worker 机器不存在:${wid}`); }
      const sync = ssh.syncProject(m, entry.dir, remoteDir);
      if (!sync.ok) { rollback(); return fail('SYNC_FAILED', `同步工程到 ${m.name} 失败:${sync.message}`); }
      const wname = `lb-worker-${ts}-${m.id.slice(-4)}`;
      const wr = ssh.startWorker(m, { name: wname, remoteDir, scriptRel: `tasks/${task}/locustfile.py`, masterHost });
      if (!wr.ok) { rollback(); return fail('WORKER_FAILED', `启动 worker ${m.name} 失败:${wr.message}`); }
      remoteWorkers.push({ machine: m.id, name: m.name, container: wname });
    }
  }

  if (!run.master_machine && !distributed) {
    container = docker.startDetached({
      runId: ts, projectDir: entry.dir,
      scriptRel: `tasks/${task}/locustfile.py`,
      host: env.base_url, csvPrefix: csvContainer,
      users: params.peak, spawnRate, duration: params.duration, shapeRel,
    });
  }

  run.container = container;
  run.workers = remoteWorkers;
  run.master_host = masterHost;
  run.master = remoteMaster;
  run.remote_dir = remoteMaster ? remoteDir : null;
  run.status = 'running';
  run.started_at = new Date().toISOString();
  delete run.workersPlan;
  delete run.master_machine;
  writeJson(path.join(runDir, 'run.json'), run);
  return null;
}

export function startRun(projectId, { task, env: envName, mode, ramp, initial, step, peak, duration, workers, master_host, master_machine } = {}) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  if (!task) return fail('MISSING', '缺少 task', { missing: ['task:任务 id'] });
  const doc = taskDoc(entry.dir, task);
  if (!doc) return fail('TASK_NOT_FOUND', `任务不存在:${task}`);
  // 硬闸门:试跑通过(ready)才允许执行
  if (doc.status !== 'ready') {
    return fail('BAD_STATE', `任务状态 ${doc.status} 不能执行:先通过 dry_run 试跑(ready)`, {
      missing: ['loadtest_task action=dry_run 通过'],
    });
  }
  const envs = readJson(files.envs(entry.dir), { envs: {} }).envs || {};
  const env = envs[envName];
  if (!env) return fail('ENV_NOT_FOUND', `环境不存在:${envName}(已有:${Object.keys(envs).join(', ') || '无'})`);

  // 互斥:同工程同时只允许一个 running
  const running = activeRunId(entry);
  if (running) return fail('RUN_ACTIVE', `已有执行进行中:${running},先 stop 或等其结束`);

  // 分布式/远端:机器与镜像版本前置检查
  if ((workers && workers.length > 0) || master_machine) {
    const problems = [];
    const ids = [...(workers || []), ...(master_machine ? [master_machine] : [])];
    for (const wid of ids) {
      const m = findMachine(wid);
      if (!m) { problems.push(`发压机不存在:${wid}`); continue; }
      if (m.image !== docker.imageTag()) problems.push(`${m.name} 镜像未分发或版本落后(先 loadtest_machine action=push_image)`);
    }
    if (problems.length) return fail('PRECHECK_FAILED', '分布式前置检查未通过', { missing: problems });
  }
  if (!master_machine && !docker.hasImage()) {
    return fail('NO_IMAGE', 'runner 镜像未构建', { missing: ['调用 loadtest_run action=build_image'] });
  }

  const d = doc.defaults || {};
  const params = {
    mode: mode ?? d.mode ?? 'vu',
    ramp: ramp ?? d.ramp ?? 'stair',
    initial: Number(initial ?? d.initial ?? 1),
    step: Number(step ?? d.step ?? 1),
    peak: Number(peak ?? d.peak ?? 10),
    duration: String(duration ?? d.duration ?? '1m'),
    workers: workers ?? [],
  };

  // 数据预检:分片独占行数 ≥ 并发数
  const usersNeeded = params.mode === 'rps' ? Math.max(1, Math.min(params.peak, 100)) : params.peak;
  const dataProblems = partitionedPrecheck(entry, doc, usersNeeded);
  if (dataProblems.length) return fail('PRECHECK_FAILED', '数据前置检查未通过', { missing: dataProblems });

  const ts = runStamp();
  const runDir = path.join(files.runsDir(entry.dir), ts);
  fs.mkdirSync(runDir, { recursive: true });
  const shapeRel = writeShapeWrapper(entry, task, params, docker.parseDur(params.duration));

  const run = {
    task, env: envName, params, image: docker.imageTag(),
    container: null, csv_prefix: path.join(runDir, 'stats'),
    shape_rel: shapeRel,
    workers: [], workersPlan: workers ?? [], master_machine: master_machine ?? null,
    master_host: master_host ?? null,
    status: 'created', started_at: null,
    created_at: new Date().toISOString(),
  };

  // 生产环境:落待批准记录,由界面人工批准后才拉起
  if (env.production) {
    run.status = 'awaiting_approval';
    writeJson(path.join(runDir, 'run.json'), run);
    return {
      ok: true, approval_required: true,
      run: { id: ts, status: 'awaiting_approval', task, env: envName, dir: runDir },
      run_dir: runDir,
      message: '生产环境:执行计划已就绪,请在右侧「执行记录·报告」中由用户亲自点「批准执行」(agent 无权代批准)',
    };
  }

  writeJson(path.join(runDir, 'run.json'), run);
  const launchErr = launchRun(entry, runDir, run);
  if (launchErr) return launchErr;
  return {
    ok: true, run: { id: ts, ...run, dir: runDir }, run_dir: runDir, status: 'running',
    note: `每次执行独立目录,产物(原始 CSV/报告)都在 ${runDir}`,
  };
}

/** 生产批准(UI-only,经面板 POST;不注册为 agent 工具)。 */
export function approveRun(projectId, runId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const runDir = path.join(files.runsDir(entry.dir), runId);
  const run = readJson(path.join(runDir, 'run.json'), null);
  if (!run) return fail('RUN_NOT_FOUND', `执行不存在:${runId}`);
  if (run.status !== 'awaiting_approval') return fail('BAD_STATE', `状态 ${run.status} 不能批准`);
  const running = activeRunId(entry);
  if (running) return fail('RUN_ACTIVE', `已有执行进行中:${running}`);
  run.approved_at = new Date().toISOString();
  const launchErr = launchRun(entry, runDir, run);
  if (launchErr) return launchErr;
  return { ok: true, run: { id: runId, status: 'running', dir: runDir }, run_dir: runDir };
}

export function stopRun(projectId, runId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const runDir = path.join(files.runsDir(entry.dir), runId);
  const run = readJson(path.join(runDir, 'run.json'), null);
  if (!run) return fail('RUN_NOT_FOUND', `执行不存在:${runId}`);
  if (run.status === 'awaiting_approval') {
    run.status = 'cancelled';
    run.stopped_at = new Date().toISOString();
    writeJson(path.join(runDir, 'run.json'), run);
    return { ok: true, run: { id: runId, status: 'cancelled', dir: runDir }, run_dir: runDir };
  }
  if (run.status === 'running') {
    if (run.master) {
      const mm = findMachine(run.master.machine);
      if (mm) { ssh.fetchRunDir(mm, run.remote_dir, `runs/${runId}`, runDir); ssh.stopWorker(mm, run.master.container); }
    } else {
      docker.stopContainer(run.container);
    }
    for (const w of run.workers || []) {
      const m = findMachine(w.machine);
      if (m) ssh.stopWorker(m, w.container);
    }
    run.status = 'stopped';
    run.stopped_at = new Date().toISOString();
    writeJson(path.join(runDir, 'run.json'), run);
    try { writeReportFile(runDir, run); } catch { /* 报告失败不阻断 */ }
  }
  return { ok: true, run: { id: runId, status: run.status, dir: runDir }, run_dir: runDir };
}

export function getStats(projectId, runId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const runDir = path.join(files.runsDir(entry.dir), runId);
  let run = readJson(path.join(runDir, 'run.json'), null);
  if (!run) return fail('RUN_NOT_FOUND', `执行不存在:${runId}`);
  run = refreshRunStatus(runDir, run);
  if (run.master && run.status === 'running') syncRemoteStats(run);
  const stats = parseStatsHistory(`${run.csv_prefix}_stats_history.csv`);
  return { ok: true, run: { id: runId, status: run.status, dir: runDir }, run_dir: runDir, ...stats };
}

export function listRuns(projectId, taskId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const runs = listDirs(files.runsDir(entry.dir)).sort().reverse()
    .map((id) => {
      const runDir = path.join(files.runsDir(entry.dir), id);
      let run = readJson(path.join(runDir, 'run.json'), null);
      if (!run) return null;
      run = refreshRunStatus(runDir, run);
      return {
        id, task: run.task, env: run.env, status: run.status,
        started_at: run.started_at, finished_at: run.finished_at ?? run.stopped_at ?? null,
        dir: runDir,
        remote_dir: run.remote_dir ?? null,
        artifacts: listArtifacts(runDir).map((a) => a.name),
        has_report: fs.existsSync(path.join(runDir, 'report.md')),
      };
    })
    .filter(Boolean)
    .filter((r) => !taskId || r.task === taskId);
  return { ok: true, runs };
}

export function buildRunnerImage() {
  return docker.buildImage();
}

/* ================= 面板查询(只读) ================= */

export function listData(projectId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const dir = files.dataDir(entry.dir);
  const reg = readJson(path.join(entry.dir, 'data.json'), { items: {} });
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => !f.startsWith('.')); } catch { /* empty */ }
  const items = names.map((name) => {
    const fp = path.join(dir, name);
    let st = null;
    try { st = fs.statSync(fp); } catch { /* gone */ }
    const item = {
      name,
      rel: `data/${name}`,
      path: fp,
      machine: LOCAL_HOST,
      size: st ? st.size : null,
      mtime: st ? st.mtime.toISOString() : null,
      dir: st ? st.isDirectory() : false,
      kind: st && st.isDirectory() ? 'dir' : fileKind(name),
      rule: reg.items?.[name]?.rule ?? null,
    };
    if (item.kind === 'dir' && st) {
      try { item.files = fs.readdirSync(fp).length; } catch { /* unreadable */ }
    }
    if (item.kind === 'csv' && st && st.isFile()) {
      try {
        const lines = fs.readFileSync(fp, 'utf8').split('\n').filter(Boolean);
        item.rows = Math.max(0, lines.length - 1);
        item.columns = (lines[0] || '').split(',').map((s) => s.trim());
        item.preview = {
          header: item.columns,
          rows: lines.slice(1, 4).map((l) => l.split(',')),
        };
      } catch { /* unreadable */ }
    }
    return item;
  });
  return { ok: true, machine: LOCAL_HOST, data_dir: dir, data: items };
}

/* ================= 发压机池(全局,存注册表) ================= */

/**
 * 面板预览/下载:把工程内相对路径解析为绝对路径并做白名单校验。
 * 只允许 data/ 与 runs/ 下的文件(报告、CSV、图片、视频),禁止越界与其它扩展名。
 */
export function resolveProjectFile(projectId, rel) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  if (!rel || typeof rel !== 'string') return fail('MISSING', '缺少 rel(工程内相对路径,如 data/a.jpg)');
  const root = path.resolve(entry.dir);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return fail('FORBIDDEN', '路径越界');
  const relNorm = path.relative(root, abs).split(path.sep).join('/');
  const top = relNorm.split('/')[0];
  if (!['data', 'runs'].includes(top)) return fail('FORBIDDEN', '仅允许读取 data/ 与 runs/ 下的文件');
  let st;
  try { st = fs.statSync(abs); } catch { return fail('NOT_FOUND', `文件不存在:${relNorm}`); }
  if (!st.isFile()) return fail('NOT_FILE', `不是文件:${relNorm}`);
  const ext = path.extname(abs).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) return fail('BAD_TYPE', `不支持预览的文件类型:${ext || '(无扩展名)'}`);
  return { ok: true, path: abs, rel: relNorm, size: st.size, mtime: st.mtime.toISOString(), mime };
}


export function registerData(projectId, { file, rule, copy_from } = {}) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  if (!file) return fail('MISSING', '缺少 file', { missing: ['file:数据文件名(存于工程 data/ 下)'] });
  const dest = path.join(files.dataDir(entry.dir), file);
  if (copy_from) {
    const src = expandHome(copy_from);
    if (!fs.existsSync(src)) return fail('DATA_MISSING', `源文件不存在:${src}`);
    fs.mkdirSync(files.dataDir(entry.dir), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  if (!fs.existsSync(dest)) {
    return fail('DATA_MISSING', `数据文件不存在:data/${file}(可用 copy_from 从其他路径拷入)`, { missing: [`data/${file}`] });
  }
  let rows = null, columns = null;
  if (file.endsWith('.csv')) {
    try {
      const lines = fs.readFileSync(dest, 'utf8').split('\n').filter(Boolean);
      columns = (lines[0] || '').split(',').map((s) => s.trim());
      rows = Math.max(0, lines.length - 1);
    } catch { /* 非文本 */ }
  }
  const regFile = path.join(entry.dir, 'data.json');
  const reg = readJson(regFile, { items: {} });
  reg.items = reg.items || {};
  reg.items[file] = { rule: rule ?? null, rows, columns, registered_at: new Date().toISOString() };
  writeJson(regFile, reg);
  return {
    ok: true, file, rows, columns, rule: rule ?? null,
    note: rows != null ? `共 ${rows} 行;分片独占策略要求行数 ≥ 并发数` : '非 CSV 文件,未统计行数',
  };
}

export function checkData(projectId, { file, min_rows } = {}) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  if (!file) return fail('MISSING', '缺少 file', { missing: ['file'] });
  const fp = path.join(files.dataDir(entry.dir), file);
  if (!fs.existsSync(fp)) return fail('DATA_MISSING', `数据文件不存在:data/${file}`);
  let rows = null, columns = null;
  if (file.endsWith('.csv')) {
    const lines = fs.readFileSync(fp, 'utf8').split('\n').filter(Boolean);
    columns = (lines[0] || '').split(',').map((s) => s.trim());
    rows = Math.max(0, lines.length - 1);
  }
  const need = Number(min_rows || 0);
  return {
    ok: rows == null || rows >= need, file, rows, columns,
    min_rows: need || null,
    message: rows == null ? '非 CSV,未校验行数' : (rows >= need ? `行数达标(${rows} ≥ ${need})` : `行数不足:${rows} < ${need}`),
  };
}

export function listMachines() {
  const reg = readRegistry();
  return {
    ok: true,
    machines: (reg.machines || []).map((m) => ({
      id: m.id, name: m.name, host: m.host, user: m.user, port: m.port || 22,
      role: m.role || 'worker', image: m.image ?? null, last_test: m.last_test ?? null,
    })),
  };
}

export function addMachine({ name, host, user, port, role } = {}) {
  if (!name || !host || !user) {
    return fail('MISSING', '缺少必填项', { missing: ['name:名称', 'host:IP 或域名', 'user:SSH 用户'].filter((s) => {
      const k = s.split(':')[0];
      return !{ name, host, user }[k];
    }) });
  }
  const reg = readRegistry();
  reg.machines = reg.machines || [];
  if (reg.machines.some((m) => m.host === host)) return fail('EXISTS', `该地址已注册:${host}`);
  const m = { id: newId('m'), name, host, user, port: port || 22, role: role || 'worker', image: null, last_test: null };
  reg.machines.push(m);
  writeRegistry(reg);
  return { ok: true, machine: m, next: '调用 loadtest_machine action=test 验证连通性' };
}

function findMachine(idOrHost) {
  const reg = readRegistry();
  return (reg.machines || []).find((m) => m.id === idOrHost || m.host === idOrHost || m.name === idOrHost) || null;
}

function saveMachine(updated) {
  const reg = readRegistry();
  reg.machines = (reg.machines || []).map((m) => (m.id === updated.id ? updated : m));
  writeRegistry(reg);
}

export function testMachineById(idOrHost) {
  const m = findMachine(idOrHost);
  if (!m) return fail('MACHINE_NOT_FOUND', `发压机不存在:${idOrHost}`);
  const r = ssh.testMachine(m);
  m.last_test = { at: new Date().toISOString(), ok: r.ok, message: r.message };
  if (r.ok && r.image) m.image = docker.imageTag();
  saveMachine(m);
  return { ok: r.ok, machine: { id: m.id, name: m.name, host: m.host }, ...r };
}

export function pushImageToMachine(idOrHost) {
  const m = findMachine(idOrHost);
  if (!m) return fail('MACHINE_NOT_FOUND', `发压机不存在:${idOrHost}`);
  if (!docker.hasImage()) return fail('NO_IMAGE', '本机 runner 镜像未构建', { missing: ['loadtest_run action=build_image'] });
  const r = ssh.pushImage(m, docker.imageTag());
  if (!r.ok) return fail('PUSH_FAILED', `镜像分发失败:${r.message}`);
  m.image = docker.imageTag();
  saveMachine(m);
  return { ok: true, machine: { id: m.id, name: m.name }, image: docker.imageTag() };
}

/** 本机局域网 IP(worker 回连 master 用)。 */
function detectLocalIP() {
  for (const iface of ['en0', 'en1']) {
    const r = spawnSync('ipconfig', ['getifaddr', iface], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

/* ================= 执行收尾与报告 ================= */

/** 远端 master 的执行:把远端 runs/<ts>/ 拉回本地再读。 */
function syncRemoteStats(run) {
  if (!run.master) return;
  const m = findMachine(run.master.machine);
  if (!m) return;
  const localRunDir = path.dirname(run.csv_prefix);
  ssh.fetchRunDir(m, run.remote_dir, `runs/${path.basename(localRunDir)}`, localRunDir);
}

/** master(本地或远端)是否还在跑。 */
function masterRunning(run) {
  if (run.master) {
    const m = findMachine(run.master.machine);
    return m ? ssh.remoteContainerRunning(m, run.master.container) : false;
  }
  return run.container ? docker.isRunning(run.container) : false;
}

/** running 的容器已退出时,自动收尾;带启动宽限,避免 Docker 冷启动慢导致误判。 */
function refreshRunStatus(runDir, run) {
  if (run.status === 'running') {
    if (run.master) syncRemoteStats(run);
    const hist = `${run.csv_prefix}_stats_history.csv`;
    const hasData = fs.existsSync(hist);
    if (!masterRunning(run)) {
      const elapsedS = (Date.now() - new Date(run.started_at).getTime()) / 1000;
      const budget = docker.parseDur(run.params?.duration || '10m') + 180; // 时长 + 启动/收尾宽限
      if (!hasData && elapsedS < budget) return run; // 容器可能还在启动,保持 running
      run.status = hasData ? 'finished' : 'failed';
      let end = new Date().toISOString();
      if (hasData) {
        try {
          const lines = fs.readFileSync(hist, 'utf8').split('\n').filter(Boolean);
          const lastTs = Number(lines[lines.length - 1]?.split(',')[0]);
          if (lastTs > 0) end = new Date(lastTs * 1000).toISOString();
        } catch { /* keep now */ }
      }
      run.finished_at = end;
      writeJson(path.join(runDir, 'run.json'), run);
      if (hasData) { try { writeReportFile(runDir, run); } catch { /* 报告失败不阻断 */ } }
    }
  }
  return run;
}

/** 把报告渲染为 markdown 落盘 runs/<ts>/report.md。 */
function writeReportFile(runDir, run) {
  const entryDir = path.dirname(path.dirname(runDir));
  const projectId = (readRegistry().projects.find((p) => p.dir === entryDir) || {}).id;
  if (!projectId) return;
  const r = getReport(projectId, path.basename(runDir));
  if (!r.ok) return;
  const { summary, groups } = r;
  const L = [];
  L.push(`# 压测报告 ${path.basename(runDir)}`, '');
  L.push(`- 任务 × 环境:${r.run.task} × ${r.run.env}`);
  L.push(`- 开始:${summary.started_at}  结束:${summary.finished_at ?? '—'}  时长:${summary.duration_s ?? '—'}s`);
  L.push(`- 总请求:${summary.total_requests}  成功:${summary.success_requests}  失败:${summary.total_failures}  成功率:${summary.success_rate.toFixed(2)}%`);
  L.push(`- 平均 RPS:${summary.avg_rps.toFixed(1)}  峰值用户:${summary.peak_users}`);
  L.push(`- 发压机:${(r.run.workers || []).join(' + ') || '本机单机'}`, '');
  L.push(`- 产物目录:\`${runDir}\``);
  const arts = listArtifacts(runDir);
  if (arts.length) L.push(`- 产物文件:${arts.map((a) => `${a.name}(${(a.size / 1024).toFixed(1)}KB)`).join('、')}`, '');
  if (run.remote_dir) L.push(`- 远端执行目录(远端 master):\`${run.remote_dir}\``, '');
  if (r.metric_check) {
    const mc = r.metric_check;
    L.push(`- 指标核对:${mc.ok ? '✓ 声明指标均已产出' : '✗ 有声明指标未产出'}(声明 ${mc.declared.length} 项,实测 ${mc.observed.length} 项)`);
    if (mc.missing.length) L.push(`- 缺失指标:${mc.missing.map((m) => `${m.type} · ${m.name}`).join(', ')}`);
    if (mc.unexpected.length) L.push(`- 额外指标:${mc.unexpected.map((m) => `${m.type} · ${m.name}`).join(', ')}`, '');
  }
  L.push('| 指标 | 类型 | 请求数 | 失败 | 成功率/4xx占比 | 平均延迟 | P50 | P95 | P99 | 峰值RPS |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const g of groups) {
    const rate = isRatioMetricGroup(g)
      ? `4xx占比 ${g.error_rate.toFixed(2)}%`
      : `${g.success_rate.toFixed(2)}%`;
    L.push(`| ${g.type} · ${g.name} | ${g.custom ? '自定义' : 'HTTP'} | ${g.total} | ${g.failures} | ${rate} | ${Math.round(g.avg_latency || 0)}ms | ${g.p50 || 0}ms | ${g.p95 || 0}ms | ${g.p99 || 0}ms | ${g.peak_rps.toFixed(1)} |`);
  }
  fs.writeFileSync(path.join(runDir, 'report.md'), L.join('\n') + '\n', 'utf8');
}

const HTTP_TYPES = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];
const RATIO_METRIC_TYPES = new Set(['HTTP_4XX']);

function isRatioMetricGroup(group) {
  return RATIO_METRIC_TYPES.has(group.type);
}

/** 报告:概要 + 各指标组的时间序列(图表数据)。 */
export function getReport(projectId, runId) {
  let entry;
  try { entry = requireProject(projectId); } catch (e) { return fail(e.code || 'ERROR', e.message); }
  const runDir = path.join(files.runsDir(entry.dir), runId);
  let run = readJson(path.join(runDir, 'run.json'), null);
  if (!run) return fail('RUN_NOT_FOUND', `执行不存在:${runId}`);
  run = refreshRunStatus(runDir, run);

  const hist = `${run.csv_prefix}_stats_history.csv`;
  if (!fs.existsSync(hist)) return fail('NO_STATS', '该执行没有指标数据(可能未成功启动)');
  const lines = fs.readFileSync(hist, 'utf8').split('\n').filter(Boolean);
  const header = lines[0].split(',');
  const idx = (n) => header.indexOf(n);
  const ci = { ts: idx('Timestamp'), type: idx('Type'), name: idx('Name'), rps: idx('Requests/s'), p50: idx('50%'), p95: idx('95%'), p99: idx('99%'), avg: idx('Total Average Response Time'), fails: idx('Total Failure Count'), total: idx('Total Request Count'), users: idx('User Count') };

  const series = new Map(); // key -> {type,name,points:[]}
  let t0 = null, t1 = null, peakUsers = 0;
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const ts = Number(c[ci.ts]);
    if (!t0) t0 = ts;
    t1 = ts;
    peakUsers = Math.max(peakUsers, Number(c[ci.users] || 0));
    if (!c[ci.type] || c[ci.name] === 'Aggregated') continue;
    const key = `${c[ci.type]}|${c[ci.name]}`;
    if (!series.has(key)) series.set(key, { type: c[ci.type], name: c[ci.name], points: [] });
    series.get(key).points.push({
      t: ts,
      rps: Number(c[ci.rps] || 0),
      avg: Number(c[ci.avg]) || 0,
      p50: Number(c[ci.p50]) || 0,
      p95: Number(c[ci.p95]) || 0,
      p99: Number(c[ci.p99]) || 0,
      fails: Number(c[ci.fails] || 0),
      total: Number(c[ci.total] || 0),
    });
  }

  // 降采样到 ≤80 点
  const down = (pts) => {
    if (pts.length <= 80) return pts;
    const step = Math.ceil(pts.length / 80);
    return pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  };

  // 最终汇总优先于 history 最后一行:只在启动阶段执行过的指标(如登录)后续 history 分位可能回落为 0。
  const finalByKey = new Map();
  const finalCsv = `${run.csv_prefix}_stats.csv`;
  if (fs.existsSync(finalCsv)) {
    const fl = fs.readFileSync(finalCsv, 'utf8').split('\n').filter(Boolean);
    const fh = fl[0].split(',');
    const fi = (n) => fh.indexOf(n);
    for (let i = 1; i < fl.length; i++) {
      const c = fl[i].split(',');
      if (!c[fi('Type')] || c[fi('Name')] === 'Aggregated') continue;
      finalByKey.set(`${c[fi('Type')]}|${c[fi('Name')]}`, {
        total: Number(c[fi('Request Count')] || 0),
        failures: Number(c[fi('Failure Count')] || 0),
        avg: Number(c[fi('Average Response Time')] || 0),
        p50: Number(c[fi('50%')] || 0),
        p95: Number(c[fi('95%')] || 0),
        p99: Number(c[fi('99%')] || 0),
      });
    }
  }

  const groups = [...series.values()].map((g) => {
    const last = g.points[g.points.length - 1] || { fails: 0, total: 0, avg: 0, p50: 0, p95: 0, p99: 0 };
    const final = finalByKey.get(`${g.type}|${g.name}`) || {};
    const total = final.total ?? last.total;
    const failures = final.failures ?? last.fails;
    const peakRps = Math.max(...g.points.map((p) => p.rps), 0);
    return {
      type: g.type, name: g.name,
      custom: !HTTP_TYPES.includes(g.type),
      total, failures,
      success_rate: total > 0 ? (1 - failures / total) * 100 : 100,
      failure_rate: total > 0 ? (failures / total) * 100 : 0,
      metric_kind: isRatioMetricGroup(g) ? 'error_ratio' : 'standard',
      sample_count: total,
      error_count: failures,
      error_rate: total > 0 ? (failures / total) * 100 : 0,
      peak_rps: peakRps,
      avg_latency: final.avg ?? last.avg ?? 0,
      p50: final.p50 ?? last.p50 ?? 0,
      p95: final.p95 ?? last.p95 ?? 0,
      p99: final.p99 ?? last.p99 ?? 0,
      last_p95: final.p95 ?? last.p95 ?? 0,
      series: down(g.points).map((p) => ({ t: p.t, rps: p.rps, p95: p.p95 })),
    };
  });

  // HTTP_4XX 等比例镜像组只用于分母/错误占比,不应再次计入业务总请求数。
  const businessGroups = groups.filter((g) => !isRatioMetricGroup(g));
  const totalReq = businessGroups.reduce((s, g) => s + g.total, 0);
  const totalFail = businessGroups.reduce((s, g) => s + g.failures, 0);
  const durationS = t0 && t1 ? t1 - t0 : null;
  const task = taskDoc(entry.dir, run.task) || { id: run.task, apis: [] };
  const metricCheck = checkTaskMetrics(entry.dir, task, groups);
  return {
    ok: true,
    run: {
      id: runId, task: run.task, env: run.env, params: run.params,
      status: run.status, workers: (run.workers || []).map((w) => w.name),
      started_at: run.started_at, finished_at: run.finished_at ?? run.stopped_at ?? null,
      dir: runDir,
      remote_dir: run.remote_dir ?? null,
      container: run.container ?? null,
      artifacts: listArtifacts(runDir),
    },
    run_dir: runDir,
    artifacts: listArtifacts(runDir),
    summary: {
      started_at: t0 ? new Date(t0 * 1000).toISOString() : run.started_at,
      finished_at: t1 ? new Date(t1 * 1000).toISOString() : (run.finished_at ?? null),
      duration_s: durationS,
      total_requests: totalReq,
      total_failures: totalFail,
      success_rate: totalReq > 0 ? (1 - totalFail / totalReq) * 100 : 100,
      success_requests: totalReq - totalFail,
      avg_rps: durationS > 0 ? totalReq / durationS : 0,
      peak_users: peakUsers,
    },
    groups,
    metric_check: metricCheck,
  };
}
