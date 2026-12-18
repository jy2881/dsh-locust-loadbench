/**
 * LoadBench Host 入口。
 * 业务实现全部在 lib/service.js;这里只做 agent 工具的薄封装(一个操作,两个调用方)。
 * 工具定义按 ToolDefinition 契约手写(本地 bundle 无法 import @deepseek-ai/dsh-tools)。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as svc from './lib/service.js';
import { runDoctor } from './lib/doctor.js';

const BUNDLE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** 统一的 JSON 字符串输出工具定义工厂。 */
function jsonTool({ name, description, properties, required, run }) {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const a = args && typeof args === 'object' ? args : {};
      try {
        return JSON.stringify(await run(a, exec));
      } catch (e) {
        return JSON.stringify({ ok: false, code: e.code || 'ERROR', message: e.message });
      }
    },
  };
}

const projectTool = () =>
  jsonTool({
    name: 'loadtest_project',
    description:
      '管理压测工程。action=list 列出已注册工程;create 新建工程(脚手架目录);overview 查看准备度(环境/接口/任务/数据)与最近执行;delete 删除工程(默认仅注销注册,remove_dir=true 连目录一起删,有执行进行中会拒绝)。',
    properties: {
      action: { type: 'string', description: 'list | create | overview | delete' },
      name: { type: 'string', description: 'create:工程名称' },
      dir: { type: 'string', description: 'create:工程目录绝对路径(或 ~/ 开头)' },
      goal: { type: 'string', description: 'create:一句话压测目标' },
      project_id: { type: 'string', description: 'overview/delete:工程 id' },
      remove_dir: { type: 'boolean', description: 'delete:是否同时删除工程目录(默认 false 仅注销)' },
    },
    required: ['action'],
    run: (a) => {
      if (a.action === 'list') return svc.listProjects();
      if (a.action === 'create') return svc.createProject({ name: a.name, dir: a.dir, goal: a.goal });
      if (a.action === 'overview') return svc.getOverview(a.project_id);
      if (a.action === 'delete') return svc.deleteProject(a.project_id, { remove_dir: a.remove_dir });
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 list | create | overview | delete' };
    },
  });

const envTool = () =>
  jsonTool({
    name: 'loadtest_env',
    description:
      '管理工程环境(测试/预发/生产)。action=upsert 新增或更新环境;list 列出环境。production=true 的环境执行时需要用户在界面亲自确认。',
    properties: {
      action: { type: 'string', description: 'upsert | list' },
      project_id: { type: 'string', description: '工程 id' },
      name: { type: 'string', description: 'upsert:环境名,如 staging' },
      base_url: { type: 'string', description: 'upsert:环境地址,http(s):// 开头' },
      headers: { type: 'object', description: 'upsert:公共请求头(可选)' },
      production: { type: 'boolean', description: 'upsert:是否生产环境(可选)' },
    },
    required: ['action', 'project_id'],
    run: (a) => {
      if (a.action === 'list') return svc.listEnvs(a.project_id);
      if (a.action === 'upsert') {
        return svc.upsertEnv(a.project_id, {
          name: a.name, base_url: a.base_url, headers: a.headers, production: a.production,
        });
      }
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 upsert | list' };
    },
  });

const apiTool = () =>
  jsonTool({
    name: 'loadtest_api',
    description:
      '管理接口卡(状态机 draft→validated→verified→committed)。action=save 提交接口卡(schema 校验,缺项在 missing 中返回,需逐项与用户确认后重交);dry_run 对指定环境发单次真实请求验证;commit 完成录入(需 verified);list 列出接口。',
    properties: {
      action: { type: 'string', description: 'save | dry_run | commit | list' },
      project_id: { type: 'string', description: '工程 id' },
      card: {
        type: 'object',
        description:
          'save:接口卡。字段:id, protocol(http|ws|async-http), method, path, auth?, params?(每个参数须声明 source: data|random|upstream|const), metrics?(缺省按协议给默认), monitor?',
      },
      api_id: { type: 'string', description: 'dry_run/commit:接口 id' },
      env: { type: 'string', description: 'dry_run:目标环境名' },
    },
    required: ['action', 'project_id'],
    run: (a) => {
      if (a.action === 'save') return svc.saveApi(a.project_id, a.card);
      if (a.action === 'dry_run') return svc.dryRunApi(a.project_id, a.api_id, a.env);
      if (a.action === 'commit') return svc.commitApi(a.project_id, a.api_id);
      if (a.action === 'list') return svc.listApis(a.project_id);
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 save | dry_run | commit | list' };
    },
  });

const taskTool = () =>
  jsonTool({
    name: 'loadtest_task',
    description:
      '管理压测任务(状态机 draft→generated→ready)。action=create 创建任务(编排描述,可声明 metrics);mark_generated 标记脚本已生成(需先由 agent 写入 tasks/<id>/locustfile.py);dry_run 用 1 个虚拟用户试跑 15 秒做五重校验(连通/失败率/指标/数据/声明指标产出),通过后任务 ready;list 列出任务。',
    properties: {
      action: { type: 'string', description: 'create | mark_generated | dry_run | list' },
      project_id: { type: 'string', description: '工程 id' },
      id: { type: 'string', description: '任务 id,如 task-ab-serial' },
      description: { type: 'string', description: 'create:编排的自然语言描述' },
      apis: { type: 'array', description: 'create:组合的接口 id 列表' },
      flow: { type: 'string', description: 'create:serial | parallel | mixed(可选)' },
      data_rules: { type: 'array', description: 'create:数据规则描述(可选)' },
      metrics: { type: 'array', description: 'create:声明统计对象(接口/事件)的 {type,name};例如 [{type:"POST",name:"/api/process/images"},{type:"EVENT",name:"video_done"}]。未提供时从脚本 name=/report_metric 自动推断' },
      output_metrics: { type: 'array', description: 'create:声明输出指标维度,如 rps、request_count、success_rate、failure_rate、avg_latency、p50_latency、p95_latency、p99_latency;缺省输出完整标准指标集' },
      env: { type: 'string', description: 'dry_run:目标环境名' },
    },
    required: ['action', 'project_id'],
    run: (a) => {
      if (a.action === 'create') return svc.createTask(a.project_id, { id: a.id, description: a.description, apis: a.apis, flow: a.flow, data_rules: a.data_rules, metrics: a.metrics, output_metrics: a.output_metrics });
      if (a.action === 'mark_generated') return svc.markGenerated(a.project_id, a.id);
      if (a.action === 'dry_run') return svc.dryRun(a.project_id, a.id, a.env);
      if (a.action === 'list') return svc.listTasks(a.project_id);
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 create | mark_generated | dry_run | list' };
    },
  });

const runTool = () =>
  jsonTool({
    name: 'loadtest_run',
    description:
      '构建镜像并执行压测。action=build_image 构建 runner 镜像;start 启动正式压测(任务须 ready;生产环境需用户在界面批准);stop 停止;stats 查看实时指标快照(按 type,name 分组);list 列出执行记录。参数缺省时读任务 defaults。',
    properties: {
      action: { type: 'string', description: 'build_image | start | stop | stats | list' },
      project_id: { type: 'string', description: '工程 id' },
      task: { type: 'string', description: 'start:任务 id' },
      env: { type: 'string', description: 'start:环境名' },
      mode: { type: 'string', description: 'start:vu | rps(可选)' },
      ramp: { type: 'string', description: 'start:stair | const | burst(可选)' },
      initial: { type: 'number', description: 'start:初始并发(可选)' },
      step: { type: 'number', description: 'start:阶梯步长(可选)' },
      peak: { type: 'number', description: 'start:峰值并发(可选)' },
      duration: { type: 'string', description: 'start:时长,如 1m/30s(可选)' },
      workers: { type: 'array', description: 'start:分布式 worker 机器 id/host 列表(可选;空=单机)' },
      master_machine: { type: 'string', description: 'start:master 也跑在该机器上(NAT 场景,worker 无法回连本机时用;可选)' },
      master_host: { type: 'string', description: 'start:worker 回连 master 的 IP(可选,默认自动探测或取 master 机器地址)' },
      run_id: { type: 'string', description: 'stop/stats:执行 id' },
    },
    required: ['action', 'project_id'],
    run: (a) => {
      if (a.action === 'build_image') return svc.buildRunnerImage();
      if (a.action === 'start') return svc.startRun(a.project_id, { task: a.task, env: a.env, mode: a.mode, ramp: a.ramp, initial: a.initial, step: a.step, peak: a.peak, duration: a.duration, workers: a.workers, master_host: a.master_host, master_machine: a.master_machine });
      if (a.action === 'stop') return svc.stopRun(a.project_id, a.run_id);
      if (a.action === 'stats') return svc.getStats(a.project_id, a.run_id);
      if (a.action === 'list') return svc.listRuns(a.project_id);
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 build_image | start | stop | stats | list' };
    },
  });

const dataTool = () =>
  jsonTool({
    name: 'loadtest_data',
    description:
      '管理压测数据文件。action=register 登记数据文件(可 copy_from 从其他路径拷入工程 data/,CSV 自动统计行数/列名,可附取值规则描述);check 校验行数是否满足并发(分片独占要求行数≥并发数);list 列出数据文件(含本机绝对路径、所在机器、大小/行数/列,面板可直接预览图片与视频)。',
    properties: {
      action: { type: 'string', description: 'register | check | list' },
      project_id: { type: 'string', description: '工程 id' },
      file: { type: 'string', description: '数据文件名(工程 data/ 下),如 users.csv' },
      copy_from: { type: 'string', description: 'register:可选,源文件绝对路径,拷入工程 data/' },
      rule: { type: 'string', description: 'register:可选,取值规则的自然语言描述' },
      min_rows: { type: 'number', description: 'check:要求的最小行数(通常为并发数)' },
    },
    required: ['action', 'project_id'],
    run: (a) => {
      if (a.action === 'register') return svc.registerData(a.project_id, { file: a.file, rule: a.rule, copy_from: a.copy_from });
      if (a.action === 'check') return svc.checkData(a.project_id, { file: a.file, min_rows: a.min_rows });
      if (a.action === 'list') return svc.listData(a.project_id);
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 register | check | list' };
    },
  });

const reportTool = () =>
  jsonTool({
    name: 'loadtest_report',
    description:
      '读取压测报告。action=get 返回指定执行的完整报告:概要(开始/结束时间、时长、总请求、成功数、成功率、平均RPS、峰值用户)+ 按(type,name)分组的指标(含自定义上报指标与时间序列)+ 产物目录(run.dir 绝对路径与 run.artifacts 文件清单)。用于结果解读,并应把产物目录告知用户。',
    properties: {
      action: { type: 'string', description: 'get' },
      project_id: { type: 'string', description: '工程 id' },
      run_id: { type: 'string', description: '执行 id' },
    },
    required: ['action', 'project_id', 'run_id'],
    run: (a) => {
      if (a.action === 'get') return svc.getReport(a.project_id, a.run_id);
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 get' };
    },
  });

const machineTool = () =>
  jsonTool({
    name: 'loadtest_machine',
    description:
      '管理发压机池(全局)。action=list 列出;add 注册(需 name/host/user,SSH 私钥用系统默认或 ssh-agent);test SSH 连通性+Docker 检测;push_image 把本机 runner 镜像分发到该机器(docker save→ssh→docker load)。分布式压测前每台 worker 必须 test 通过且镜像版本一致。',
    properties: {
      action: { type: 'string', description: 'list | add | test | push_image' },
      name: { type: 'string', description: 'add:名称,如 w1-机房A' },
      host: { type: 'string', description: 'add:IP 或域名' },
      user: { type: 'string', description: 'add:SSH 用户' },
      port: { type: 'number', description: 'add:SSH 端口(默认 22)' },
      role: { type: 'string', description: 'add:worker(默认)' },
      machine: { type: 'string', description: 'test/push_image:机器 id、名称或 host' },
    },
    required: ['action'],
    run: (a) => {
      if (a.action === 'list') return svc.listMachines();
      if (a.action === 'add') return svc.addMachine({ name: a.name, host: a.host, user: a.user, port: a.port, role: a.role });
      if (a.action === 'test') return svc.testMachineById(a.machine);
      if (a.action === 'push_image') return svc.pushImageToMachine(a.machine);
      return { ok: false, code: 'BAD_ACTION', message: 'action 必须是 list | add | test | push_image' };
    },
  });

const doctorTool = (ctx) =>
  jsonTool({
    name: 'loadtest_doctor',
    description:
      'LoadBench Harness 预检。检查当前 agent 是否真实拥有文件/终端/结构化提问/压测工具,三个 loadbench skill 是否可加载,Docker 与 runner 镜像是否可用,工程目录是否存在。返回 ready 与 blockers;任何阻塞都必须先修复,不能改成让用户手工执行本地命令。可传 project_id 检查指定工程。',
    properties: {
      project_id: { type: 'string', description: '可选,检查指定工程目录' },
    },
    required: [],
    run: (_a, exec) => runDoctor(ctx, exec),
  });

export const name = 'loadbench';
export const inject = ['tools'];

/* ---------- 面板数据桥:GET /loadbench/api?action=X&args={...}(只读,不写会话日志) ---------- */

const PANEL_ACTIONS = {
  projects: (a) => svc.listProjects(a),
  overview: (a) => svc.getOverview(a.project_id),
  apis: (a) => svc.listApis(a.project_id),
  tasks: (a) => svc.listTasks(a.project_id),
  envs: (a) => svc.listEnvs(a.project_id),
  data: (a) => svc.listData(a.project_id),
  runs: (a) => svc.listRuns(a.project_id, a.task),
  stats: (a) => svc.getStats(a.project_id, a.run_id),
  report: (a) => svc.getReport(a.project_id, a.run_id),
  machines: () => svc.listMachines(),
};

function loopbackFence(req) {
  const host = String(req.headers.host || '');
  return /^(127\.|localhost|\[::1\])/.test(host);
}

/** 传给 connection.admit 的请求事实:补全绝对 URL(与宿主 webserver/authorize 一致)。 */
function admissionFacts(req) {
  const host = req.headers.host || 'localhost';
  const scheme = req.socket && req.socket.encrypted ? 'https' : 'http';
  let url;
  try { url = new URL(req.url || '/', `${scheme}://${host}`).href; }
  catch { url = `${scheme}://localhost/`; }
  return { method: req.method || 'GET', headers: req.headers, socket: req.socket, url };
}

/**
 * 宿主路由准入:优先走 ctx.connection.requestRejection / admit(Host/Origin + 登录态鉴权);
 * 无 connection 服务或无准入方法的老宿主回退到 loopbackFence。准入函数抛错时按 403 拒绝(失败关闭)。
 * @returns {number | undefined} 拒绝状态码(401/403),undefined 表示放行。
 */
function hostRejection(readConnection, req) {
  const connection = typeof readConnection === 'function' ? readConnection() : undefined;
  if (connection) {
    try {
      if (typeof connection.requestRejection === 'function') {
        const status = connection.requestRejection(req);
        return typeof status === 'number' ? status : undefined;
      }
      if (typeof connection.admit === 'function') {
        const answer = connection.admit(admissionFacts(req));
        if (answer && typeof answer.rejection === 'number') return answer.rejection;
        return answer && answer.peer ? undefined : 403;
      }
    } catch {
      return 403;
    }
  }
  return loopbackFence(req) ? undefined : 403;
}

/** 在 handler 入口执行准入;被拒绝时已写好响应并返回 true。 */
function rejectUnadmitted(readConnection, req, res) {
  const status = hostRejection(readConnection, req);
  if (status === undefined) return false;
  res.writeHead(status, { 'cache-control': 'no-store' });
  res.end();
  return true;
}

/** UI-only 变更动作(不注册为 agent 工具;仅面板 POST 可达)。 */
const PANEL_POST_ACTIONS = {
  approve_run: (a) => svc.approveRun(a.project_id, a.run_id),
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 65536) reject(new Error('body too large')); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function registerApiRoute(ctx, webServer, readConnection) {
  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/loadbench/api',
    handler: async (req, res) => {
      const send = (code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      };
      if (rejectUnadmitted(readConnection, req, res)) return;
      const url = new URL(req.url || '/', 'http://dsh.internal');

      if (req.method === 'POST') {
        let payload = {};
        try { payload = JSON.parse(await readBody(req)); } catch { return send(200, { ok: false, code: 'BAD_JSON', message: 'body 必须是 JSON' }); }
        const fn = PANEL_POST_ACTIONS[payload.action];
        if (!fn) return send(200, { ok: false, code: 'BAD_ACTION', message: `未知 POST action:${payload.action}` });
        try { return send(200, await fn(payload.args || {})); } catch (e) { return send(200, { ok: false, code: e.code || 'ERROR', message: e.message }); }
      }

      if (req.method !== 'GET') return send(405, { ok: false, message: 'method not allowed' });
      const action = url.searchParams.get('action') || '';
      const fn = PANEL_ACTIONS[action];
      if (!fn) return send(200, { ok: false, code: 'BAD_ACTION', message: `未知 action:${action}` });
      let args = {};
      const raw = url.searchParams.get('args');
      if (raw) {
        try { args = JSON.parse(raw); } catch { return send(200, { ok: false, code: 'BAD_JSON', message: 'args 必须是 JSON' }); }
      }
      try {
        const result = await fn(args);
        send(200, result);
      } catch (e) {
        send(200, { ok: false, code: e.code || 'ERROR', message: e.message });
      }
    },
  }), 'loadbench: api route');
}

/* ---------- 面板文件预览:GET /loadbench/file?project_id=X&rel=data/a.png(只读,白名单) ---------- */

function registerFileRoute(ctx, webServer, readConnection) {
  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/loadbench/file',
    handler: async (req, res) => {
      const deny = (code, msg) => {
        res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(msg);
      };
      if (rejectUnadmitted(readConnection, req, res)) return;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405, 'method not allowed');
      const url = new URL(req.url || '/', 'http://dsh.internal');
      const r = svc.resolveProjectFile(url.searchParams.get('project_id') || '', url.searchParams.get('rel') || '');
      if (!r.ok) return deny(r.code === 'FORBIDDEN' ? 403 : 404, r.message);

      const headers = { 'content-type': r.mime, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
      if (m && (m[1] || m[2])) {
        let start = m[1] ? Number(m[1]) : null;
        let end = m[2] ? Number(m[2]) : null;
        if (start == null) { start = Math.max(0, r.size - (end || 0)); end = r.size - 1; }
        else if (end == null || end >= r.size) end = r.size - 1;
        if (start > end || start >= r.size) {
          res.writeHead(416, { 'content-range': `bytes */${r.size}` });
          return res.end();
        }
        headers['content-range'] = `bytes ${start}-${end}/${r.size}`;
        headers['content-length'] = String(end - start + 1);
        res.writeHead(206, headers);
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(r.path, { start, end }).on('error', () => res.destroy()).pipe(res);
      }
      headers['content-length'] = String(r.size);
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(r.path).on('error', () => res.destroy()).pipe(res);
    },
  }), 'loadbench: file route');
}

/* ---------- 随 bundle 分发的 skills(注册进 DSH 技能目录) ---------- */

function parseSkillFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    if (!m) return null;
    const name = /^name:\s*(.+)$/m.exec(m[1])?.[1]?.trim();
    const description = /^description:\s*(.+)$/m.exec(m[1])?.[1]?.trim();
    if (!name || !description) return null;
    return { name, description, content: m[2].trim() };
  } catch {
    return null;
  }
}

function registerBundledSkills(ctx) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : undefined;
  if (!skills || typeof skills.register !== 'function') return;
  const root = path.join(BUNDLE_DIR, 'skills');
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return; }
  for (const d of dirs) {
    const file = path.join(root, d, 'SKILL.md');
    const s = parseSkillFile(file);
    if (!s) continue;
    try {
      ctx.effect(() => skills.register({
        name: s.name,
        description: s.description,
        content: s.content,
        path: file,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: path.join(root, d) },
      }), `loadbench: skill ${s.name}`);
    } catch { /* 与既有同名 skill 冲突时跳过 */ }
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(projectTool()), 'loadbench: loadtest_project');
  ctx.effect(() => ctx.tools.register(envTool()), 'loadbench: loadtest_env');
  ctx.effect(() => ctx.tools.register(apiTool()), 'loadbench: loadtest_api');
  ctx.effect(() => ctx.tools.register(taskTool()), 'loadbench: loadtest_task');
  ctx.effect(() => ctx.tools.register(runTool()), 'loadbench: loadtest_run');
  ctx.effect(() => ctx.tools.register(dataTool()), 'loadbench: loadtest_data');
  ctx.effect(() => ctx.tools.register(reportTool()), 'loadbench: loadtest_report');
  ctx.effect(() => ctx.tools.register(machineTool()), 'loadbench: loadtest_machine');
  ctx.effect(() => ctx.tools.register(doctorTool(ctx)), 'loadbench: loadtest_doctor');

  // DSH 0.2.3+ 的 connection.admit 内部读取 connection.authentication,必须在声明了该依赖的作用域里调用;
  // 旧宿主(无 connection.authentication)保持冷作用域,回退到本插件 ctx 上的 requestRejection。
  let gateCtx;
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['connection', 'connection.authentication'], (loginCtx) => {
        gateCtx = loginCtx;
        return () => { if (gateCtx === loginCtx) gateCtx = undefined; };
      });
    } catch { /* 老版本 Cordis 不支持该依赖声明时走 ctx.get */ }
  }
  const readConnection = () => {
    const reader = gateCtx || ctx;
    return typeof reader.get === 'function' ? reader.get('connection') : undefined;
  };

  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
  if (webServer) { registerApiRoute(ctx, webServer, readConnection); registerFileRoute(ctx, webServer, readConnection); }
  registerBundledSkills(ctx);
}
