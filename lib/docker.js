/**
 * Docker runner:构建镜像、前台/后台运行 Locust、停止容器。
 * 单机版;master/worker 分布式在步骤 6 加入。
 */
import { spawnSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IMAGE = 'loadbench-runner:0.1.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));

export function imageTag() {
  return IMAGE;
}

export function buildImage() {
  const r = spawnSync('docker', ['build', '-t', IMAGE, path.join(HERE, '..', 'docker')], {
    encoding: 'utf8', timeout: 600000,
  });
  if (r.status !== 0) {
    return { ok: false, code: 'BUILD_FAILED', message: (r.stderr || r.stdout || '').slice(-800) };
  }
  return { ok: true, image: IMAGE };
}

export function hasImage() {
  const r = spawnSync('docker', ['image', 'inspect', IMAGE], { encoding: 'utf8' });
  return r.status === 0;
}

/** 容器内访问宿主机回环服务:127.0.0.1/localhost → host.docker.internal。 */
function loopbackToHost(host) {
  try {
    const u = new URL(host);
    if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) {
      u.hostname = 'host.docker.internal';
      return { host: u.toString().replace(/\/$/, ''), extra: ['--add-host', 'host.docker.internal:host-gateway'] };
    }
  } catch { /* 原样返回 */ }
  return { host, extra: [] };
}

function baseArgs(projectDir, scriptRel, host, csvPrefix) {
  const ch = loopbackToHost(host);
  return [
    'run', '--rm',
    ...ch.extra,
    '-v', `${projectDir}:/work`,
    '-w', '/work',
    IMAGE,
    '-f', scriptRel,
    '--host', ch.host,
    '--headless',
    '--csv', csvPrefix,
  ];
}

/** 有 shape 文件时:-f 指向 wrapper,时长由 shape 控制,-t 仅作兜底。 */

/** 前台运行(试跑)。返回 { ok, stats 摘要, failures, stderr 摘要 }。 */
export function runForeground({ projectDir, scriptRel, host, csvPrefix, users, spawnRate, duration, fullHistory = false }) {
  const args = baseArgs(projectDir, scriptRel, host, csvPrefix);
  args.push('-u', String(users), '-r', String(spawnRate), '-t', String(duration));
  if (fullHistory) args.push('--csv-full-history');
  const r = spawnSync('docker', args, { encoding: 'utf8', timeout: (parseDur(duration) + 30) * 1000 });
  return {
    exit: r.status,
    stdoutTail: (r.stdout || '').split('\n').slice(-8).join('\n'),
    stderrTail: (r.stderr || '').split('\n').slice(-8).join('\n'),
  };
}

/** 后台运行(正式压测)。返回容器名。shapeRel 存在时由 LoadTestShape 控制加压,-u/-r 仅作初始值。 */
export function startDetached({ runId, projectDir, scriptRel, host, csvPrefix, users, spawnRate, duration, shapeRel }) {
  const container = `lb-run-${runId}`;
  const ch = loopbackToHost(host);
  const args = [
    'run', '-d', '--name', container,
    ...ch.extra,
    '-v', `${projectDir}:/work`,
    '-w', '/work',
    IMAGE,
    '-f', shapeRel || scriptRel,
    '--host', ch.host,
    '--headless',
    '--csv', csvPrefix,
    '--csv-full-history',
    '-u', String(users), '-r', String(spawnRate),
    '-t', shapeRel ? `${parseDur(duration) + 30}s` : String(duration),
  ];
  const p = spawn('docker', args, { stdio: 'ignore', detached: true });
  p.unref();
  return container;
}

/** 后台运行 master(分布式):发布 5557/5558 给 worker,等待 expectWorkers 台接入。 */
export function startDetachedMaster({ runId, projectDir, scriptRel, host, csvPrefix, users, spawnRate, duration, expectWorkers, shapeRel }) {
  const container = `lb-run-${runId}`;
  const ch = loopbackToHost(host);
  const args = [
    'run', '-d', '--name', container,
    ...ch.extra,
    '-p', '5557:5557', '-p', '5558:5558',
    '-v', `${projectDir}:/work`,
    '-w', '/work',
    IMAGE,
    '-f', shapeRel || scriptRel,
    '--host', ch.host,
    '--headless',
    '--master',
    '--expect-workers', String(expectWorkers),
    '--csv', csvPrefix,
    '--csv-full-history',
    '-u', String(users), '-r', String(spawnRate),
    '-t', shapeRel ? `${parseDur(duration) + 30}s` : String(duration),
  ];
  const p = spawn('docker', args, { stdio: 'ignore', detached: true });
  p.unref();
  return container;
}

export function stopContainer(container) {
  const r = spawnSync('docker', ['stop', '-t', '3', container], { encoding: 'utf8' });
  return r.status === 0;
}

export function isRunning(container) {
  const r = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', container], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === 'true';
}

/** 解析 "10m"/"30s"/"1h" → 秒。 */
export function parseDur(s) {
  const m = /^(\d+)(ms|s|m|h)?$/.exec(String(s || '10m'));
  if (!m) return 600;
  const n = Number(m[1]);
  const u = m[2] || 'm';
  return u === 'ms' ? n / 1000 : u === 's' ? n : u === 'h' ? n * 3600 : n * 60;
}
