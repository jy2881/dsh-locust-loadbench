/**
 * 面板路由集成测试:用假 ctx 挂载 index.js 的 /loadbench/api 与 /loadbench/file,
 * 在真实 http server 上验证「数据元信息 + 产物目录 + 文件预览(含 Range/越界)」契约。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import * as svc from '../lib/service.js';
import { apply } from '../index.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let server;
let origin;
let projectId;
let projectDir;

function bootFakeCtx(routes, connection) {
  const ws = { register: (route) => { routes.set(route.path, route); return () => {}; } };
  const ctx = {
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; },
    get: (name) => (name === 'webServer' ? ws : name === 'connection' ? connection : undefined),
    tools: { register: () => () => {} },
  };
  apply(ctx);
}

async function get(urlPath) {
  const res = await fetch(`${origin}${urlPath}`);
  return { status: res.status, headers: res.headers, text: await res.text() };
}

before(async () => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loadbench-routes-'));
  const created = svc.createProject({ name: 'route-test', dir: projectDir, goal: 'route test' });
  assert.equal(created.ok, true);
  projectId = created.project.id;

  fs.writeFileSync(path.join(projectDir, 'data', 'pic.png'), PNG);
  fs.writeFileSync(path.join(projectDir, 'data', '中文 图片.png'), PNG);
  fs.writeFileSync(path.join(projectDir, 'data', 'users.csv'), 'id,name\n1,a\n2,b\n');
  fs.writeFileSync(path.join(projectDir, 'data', 'blob.exe'), 'no');

  // 最小可用执行记录
  const runDir = path.join(projectDir, 'runs', '20260101-000000');
  fs.mkdirSync(runDir, { recursive: true });
  const csvPrefix = path.join(runDir, 'stats');
  fs.writeFileSync(`${csvPrefix}_stats.csv`, [
    'Type,Name,Request Count,Failure Count,50%,95%,99%,Average Response Time',
    'GET,/ping,10,0,3,5,7,4',
    '',
  ].join('\n'));
  fs.writeFileSync(`${csvPrefix}_stats_history.csv`, [
    'Timestamp,User Count,Type,Name,Requests/s,50%,95%,99%,Total Average Response Time,Total Request Count,Total Failure Count',
    '1767225600,1,GET,/ping,1.0,3,5,7,4,5,0',
    '1767225601,2,GET,/ping,2.0,3,5,7,4,10,0',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({
    task: 'task-ping', env: 'local', csv_prefix: csvPrefix, status: 'finished',
    started_at: '2026-01-01T00:00:00.000Z', finished_at: '2026-01-01T00:00:03.000Z',
    workers: [], params: {},
  }));

  const routes = new Map();
  bootFakeCtx(routes);
  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const route = routes.get(url.pathname);
    if (!route) { res.writeHead(404); return res.end('no route'); }
    return route.handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  try { svc.deleteProject(projectId, { remove_dir: true }); } catch { /* ignore */ }
});

test('data 接口返回机器、绝对路径、CSV 预览与图片类型', async () => {
  const r = await get(`/loadbench/api?action=data&args=${encodeURIComponent(JSON.stringify({ project_id: projectId }))}`);
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  assert.equal(body.ok, true);
  assert.equal(body.machine, os.hostname());
  assert.equal(body.data_dir, path.join(projectDir, 'data'));

  const png = body.data.find((d) => d.name === 'pic.png');
  assert.equal(png.kind, 'image');
  assert.equal(png.path, path.join(projectDir, 'data', 'pic.png'));
  assert.equal(png.machine, os.hostname());
  assert.equal(png.rel, 'data/pic.png');

  const csv = body.data.find((d) => d.name === 'users.csv');
  assert.equal(csv.kind, 'csv');
  assert.equal(csv.rows, 2);
  assert.deepEqual(csv.columns, ['id', 'name']);
  assert.deepEqual(csv.preview.rows[0], ['1', 'a']);
});

test('report 接口返回产物目录与文件清单', async () => {
  const r = await get(`/loadbench/api?action=report&args=${encodeURIComponent(JSON.stringify({ project_id: projectId, run_id: '20260101-000000' }))}`);
  const body = JSON.parse(r.text);
  assert.equal(body.ok, true);
  assert.equal(body.run_dir, path.join(projectDir, 'runs', '20260101-000000'));
  assert.equal(body.run.dir, body.run_dir);
  const names = body.run.artifacts.map((a) => a.name);
  assert.ok(names.includes('run.json'));
  assert.ok(names.includes('stats_stats.csv'));
  assert.ok(body.run.artifacts.every((a) => typeof a.size === 'number'));
});

test('runs 列表带每轮绝对目录', async () => {
  const r = await get(`/loadbench/api?action=runs&args=${encodeURIComponent(JSON.stringify({ project_id: projectId }))}`);
  const body = JSON.parse(r.text);
  assert.equal(body.ok, true);
  assert.equal(body.runs[0].dir, path.join(projectDir, 'runs', '20260101-000000'));
  assert.ok(Array.isArray(body.runs[0].artifacts));
});

test('file 路由:图片预览、Range 分段、越界与类型白名单', async () => {
  const ok = await fetch(`${origin}/loadbench/file?project_id=${projectId}&rel=${encodeURIComponent('data/pic.png')}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.equal((await ok.arrayBuffer()).byteLength, PNG.length);

  const range = await fetch(`${origin}/loadbench/file?project_id=${projectId}&rel=${encodeURIComponent('data/pic.png')}`, {
    headers: { range: 'bytes=0-3' },
  });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 0-3/${PNG.length}`);
  assert.equal((await range.arrayBuffer()).byteLength, 4);

  const traversal = await get(`/loadbench/file?project_id=${projectId}&rel=${encodeURIComponent('../../etc/passwd')}`);
  assert.equal(traversal.status, 403);

  const outside = await get(`/loadbench/file?project_id=${projectId}&rel=${encodeURIComponent('project.json')}`);
  assert.equal(outside.status, 403);

  const badType = await get(`/loadbench/file?project_id=${projectId}&rel=${encodeURIComponent('data/blob.exe')}`);
  assert.equal(badType.status, 404);

  const unicode = await fetch(`${origin}/loadbench/file?project_id=${projectId}&rel=${encodeURIComponent('data/中文 图片.png')}`);
  assert.equal(unicode.status, 200);
  assert.equal((await unicode.arrayBuffer()).byteLength, PNG.length);
});

test('未知 GET action 返回 BAD_ACTION 而不是崩', async () => {
  const r = await get('/loadbench/api?action=nope');
  const body = JSON.parse(r.text);
  assert.equal(body.ok, false);
  assert.equal(body.code, 'BAD_ACTION');
});

/** 挂载带指定 connection 服务的独立路由服务器,验证宿主准入契约。 */
async function withGateServer(connection, fn) {
  const routes = new Map();
  bootFakeCtx(routes, connection);
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const route = routes.get(url.pathname);
    if (!route) { res.writeHead(404); return res.end('no route'); }
    return route.handler(req, res);
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

const apiUrl = (base) => `${base}/loadbench/api?action=projects`;
const fileUrl = (base) => `${base}/loadbench/file?project_id=${projectId}&rel=${encodeURIComponent('data/pic.png')}`;

/** undici fetch 会忽略自定义 Host 头;需要模拟非回环 Host 时用原生 http.request。 */
function rawGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers: { connection: 'close', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('宿主准入 requestRejection:拒绝时 api 与 file 均返回对应状态码', async () => {
  for (const code of [401, 403]) {
    await withGateServer({ requestRejection: () => code }, async (base) => {
      const a = await fetch(apiUrl(base));
      assert.equal(a.status, code);
      const f = await fetch(fileUrl(base));
      assert.equal(f.status, code);
    });
  }
});

test('宿主准入 requestRejection:放行后由宿主信任域接管(不再强制回环 Host)', async () => {
  let seenHost = null;
  await withGateServer({
    requestRejection: (req) => { seenHost = req.headers.host; return undefined; },
  }, async (base) => {
    const a = await rawGet(apiUrl(base), { host: 'dsh.trusted.internal:3080' });
    assert.equal(a.status, 200);
    assert.equal(JSON.parse(a.body.toString('utf8')).ok, true);
    assert.equal(seenHost, 'dsh.trusted.internal:3080');

    const f = await rawGet(fileUrl(base), { host: 'dsh.trusted.internal:3080' });
    assert.equal(f.status, 200);
    assert.equal(f.body.byteLength, PNG.length);
  });
});

test('宿主准入 requestRejection:准入函数抛错时失败关闭返回 403', async () => {
  await withGateServer({
    requestRejection: () => { throw new Error('missing inject'); },
  }, async (base) => {
    assert.equal((await fetch(apiUrl(base))).status, 403);
    assert.equal((await fetch(fileUrl(base))).status, 403);
  });
});

test('宿主准入 admit(0.2.3+ 形态):传入绝对 URL,按 rejection / peer 判定', async () => {
  const facts = [];
  await withGateServer({
    admit: (req) => {
      facts.push(req);
      return req.headers['x-test-deny'] === '1' ? { rejection: 401 } : { peer: { id: 'owner' } };
    },
  }, async (base) => {
    const denied = await fetch(apiUrl(base), { headers: { 'x-test-deny': '1' } });
    assert.equal(denied.status, 401);

    const ok = await fetch(apiUrl(base));
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(await ok.text()).ok, true);

    const file = await fetch(fileUrl(base));
    assert.equal(file.status, 200);
    assert.ok(facts.length >= 3);
    assert.ok(facts.every((f) => typeof f.url === 'string' && f.url.startsWith('http://')));
  });
});

test('宿主准入 admit:抛错时失败关闭返回 403', async () => {
  await withGateServer({
    admit: () => { throw new Error('cannot get property "connection.authentication" without inject'); },
  }, async (base) => {
    assert.equal((await fetch(apiUrl(base))).status, 403);
    assert.equal((await fetch(fileUrl(base))).status, 403);
  });
});

test('无 connection 的老宿主:回退回环围栏,拒绝非回环 Host', async () => {
  await withGateServer(undefined, async (base) => {
    assert.equal((await fetch(apiUrl(base))).status, 200);
    assert.equal((await rawGet(apiUrl(base), { host: 'untrusted.example:3080' })).status, 403);
    assert.equal((await rawGet(fileUrl(base), { host: 'untrusted.example:3080' })).status, 403);
  });
});
