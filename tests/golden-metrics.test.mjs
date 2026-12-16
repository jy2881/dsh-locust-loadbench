import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as svc from '../lib/service.js';

const dir = path.join(os.tmpdir(), `loadbench-golden-${process.pid}`);
fs.rmSync(dir, { recursive: true, force: true });
const created = svc.createProject({ name: 'lb-golden', dir, goal: 'golden metric regression' });
assert.equal(created.ok, true);
const projectId = created.project.id;

const HISTORY_HEADER = 'Timestamp,User Count,Type,Name,Requests/s,Failures/s,50%,66%,75%,80%,90%,95%,98%,99%,99.9%,99.99%,100%,Total Request Count,Total Failure Count,Total Average Response Time,Total Min Response Time,Total Max Response Time,Total Average Content Size';
const STATS_HEADER = 'Type,Name,Request Count,Failure Count,Median Response Time,Average Response Time,Min Response Time,Max Response Time,Average Content Size,Requests/s,Failures/s,50%,66%,75%,80%,90%,95%,98%,99%,99.9%,99.99%,100%';

function writeRun(runId, { login4xx = 0, images4xx = 0, imageFailures = 0 } = {}) {
  const runDir = path.join(dir, 'runs', runId);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({
    task: 'golden-task', env: 'local', status: 'finished',
    params: { duration: '1m' }, workers: [], csv_prefix: path.join(runDir, 'stats'),
  }));
  const rows = [
    ['POST', '/api/auth/login', 10, 0, 100, 100, 200, 200],
    ['POST', '/api/process/images', 89, imageFailures, 500, 500, 1000, 1200],
    ['HTTP_4XX', '/api/auth/login', 10, login4xx, 100, 100, 200, 200],
    ['HTTP_4XX', '/api/process/images', 89, images4xx, 500, 500, 1000, 1200],
  ];
  const history = [HISTORY_HEADER];
  const stats = [STATS_HEADER];
  for (const [type, name, total, failures, avg, p50, p95, p99] of rows) {
    const rps = total / 60;
    history.push([
      1700000000, 1, type, name, rps, failures / 60,
      p50, p50, p95, p95, p95, p95, p99, p99, p99, p99, p99,
      total, failures, p50, avg, 1, p99, 0,
    ].join(','));
    stats.push([
      type, name, total, failures, p50, avg, 1, p99, 0, rps, failures / 60,
      p50, p50, p95, p95, p95, p95, p99, p99, p99, p99, p99,
    ].join(','));
  }
  fs.writeFileSync(path.join(runDir, 'stats_stats_history.csv'), history.join('\n') + '\n');
  fs.writeFileSync(path.join(runDir, 'stats_stats.csv'), stats.join('\n') + '\n');
}

writeRun('zero');
writeRun('nonzero', { login4xx: 2, images4xx: 8, imageFailures: 8 });
writeRun('fivexx', { imageFailures: 3 });

function ratio(report, name) {
  return report.groups.find((g) => g.type === 'HTTP_4XX' && g.name === name);
}

test('零 4xx:错误数为 0,占比为 0,总请求不重复', () => {
  const r = svc.getReport(projectId, 'zero');
  assert.equal(r.summary.total_requests, 99);
  assert.equal(ratio(r, '/api/process/images').error_count, 0);
  assert.equal(ratio(r, '/api/process/images').error_rate, 0);
  assert.equal(ratio(r, '/api/process/images').metric_kind, 'error_ratio');
});

test('非零 4xx:按比例计算,错误数不重复进入业务汇总', () => {
  const r = svc.getReport(projectId, 'nonzero');
  assert.equal(ratio(r, '/api/auth/login').error_count, 2);
  assert.equal(ratio(r, '/api/auth/login').error_rate, 20);
  assert.ok(Math.abs(ratio(r, '/api/process/images').error_rate - 8 / 89 * 100) < 1e-9);
  assert.equal(r.summary.total_requests, 99);
  assert.equal(r.summary.total_failures, 8);
});

test('5xx/网络错误不混入 4xx 分子', () => {
  const r = svc.getReport(projectId, 'fivexx');
  assert.equal(ratio(r, '/api/process/images').error_count, 0);
  assert.equal(ratio(r, '/api/process/images').error_rate, 0);
  assert.equal(r.summary.total_failures, 3);
});

test('声明指标未产出时,报告必须明确 missing', () => {
  const taskDir = path.join(dir, 'tasks', 'golden-task');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'task.json'), JSON.stringify({
    id: 'golden-task', metrics: [{ type: 'EVENT', name: 'never_emitted' }],
  }));
  const r = svc.getReport(projectId, 'zero');
  assert.equal(r.metric_check.ok, false);
  assert.equal(r.metric_check.missing[0].name, 'never_emitted');
});

test.after(() => {
  const removed = svc.deleteProject(projectId, { remove_dir: true });
  assert.equal(removed.ok, true);
  assert.equal(fs.existsSync(dir), false);
});
