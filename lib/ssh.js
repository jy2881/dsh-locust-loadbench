/**
 * SSH 执行层:发压机的连通测试、镜像分发、工程同步、worker 启停。
 * 认证走系统 ssh(密钥/ssh-agent);BatchMode 保证不会卡在交互式密码提示。
 */
import { spawnSync } from 'node:child_process';

const OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new'];

function target(m) {
  return `${m.user}@${m.host}`;
}

export function sshExec(m, cmd, timeout = 20000) {
  const r = spawnSync('ssh', [...OPTS, '-p', String(m.port || 22), target(m), cmd], { encoding: 'utf8', timeout });
  return { ok: r.status === 0, stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim(), code: r.status };
}

export function testMachine(m) {
  const r = sshExec(m, 'echo LB_OK; docker version --format "{{.Server.Version}}" 2>/dev/null || echo NO_DOCKER; docker image inspect loadbench-runner:0.1.0 --format "{{.Id}}" 2>/dev/null || echo NO_IMAGE');
  if (!r.ok) {
    return { ok: false, message: `SSH 失败:${r.stderr.split('\n')[0] || 'exit ' + r.code}(检查密钥/用户/网络)` };
  }
  const lines = r.stdout.split('\n');
  const docker = lines.find((l) => l && l !== 'LB_OK' && l !== 'NO_DOCKER' && l !== 'NO_IMAGE' && /^[\d.]+$/.test(l)) || null;
  const hasImage = !r.stdout.includes('NO_IMAGE');
  return {
    ok: true,
    docker: r.stdout.includes('NO_DOCKER') ? null : docker,
    image: hasImage,
    message: r.stdout.includes('NO_DOCKER') ? 'SSH 通,但未安装 Docker' : `SSH 通,Docker ${docker || '?'}${hasImage ? ',镜像已在位' : ',镜像未分发'}`,
  };
}

/** docker save | gzip | ssh 'gunzip | docker load' */
export function pushImage(m, image) {
  const cmd = `docker save ${image} | gzip | ssh ${OPTS.join(' ')} -p ${m.port || 22} ${target(m)} 'gunzip | docker load'`;
  const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', timeout: 600000 });
  if (r.status !== 0) return { ok: false, message: (r.stderr || '').split('\n').slice(-3).join(' ') };
  return { ok: true };
}

/** rsync 工程目录(排除 runs/)到远端。 */
export function syncProject(m, projectDir, remoteDir) {
  const mk = sshExec(m, `mkdir -p ${remoteDir}`);
  if (!mk.ok) return { ok: false, message: `远端建目录失败:${mk.stderr}` };
  const r = spawnSync('rsync', [
    '-az', '--delete', '--exclude', 'runs/', '--exclude', '.git/',
    '-e', `ssh ${OPTS.join(' ')} -p ${m.port || 22}`,
    `${projectDir}/`, `${target(m)}:${remoteDir}/`,
  ], { encoding: 'utf8', timeout: 300000 });
  if (r.status !== 0) return { ok: false, message: (r.stderr || '').split('\n').slice(-3).join(' ') };
  return { ok: true };
}

export function startWorker(m, { name, remoteDir, scriptRel, masterHost }) {
  const cmd = [
    `docker rm -f ${name} 2>/dev/null;`,
    `docker run -d --name ${name}`,
    `-v ${remoteDir}:/work -w /work`,
    `loadbench-runner:0.1.0`,
    `-f ${scriptRel} --worker --master-host ${masterHost}`,
  ].join(' ');
  const r = sshExec(m, cmd, 30000);
  if (!r.ok) return { ok: false, message: r.stderr.split('\n').slice(-2).join(' ') };
  return { ok: true, container: name };
}

export function stopWorker(m, name) {
  const r = sshExec(m, `docker stop -t 3 ${name} 2>/dev/null; docker rm -f ${name} 2>/dev/null; echo done`, 30000);
  return { ok: r.ok };
}

export function workerRunning(m, name) {
  const r = sshExec(m, `docker inspect -f '{{.State.Running}}' ${name} 2>/dev/null || echo false`);
  return r.ok && r.stdout === 'true';
}

/** 在远端机器上启动 master(NAT 场景:Mac 无法被回连时,master 也放远端)。 */
export function startMaster(m, { name, remoteDir, scriptRel, host, csvPrefix, users, spawnRate, duration, expectWorkers, shapeRel }) {
  const cmd = [
    `docker rm -f ${name} 2>/dev/null;`,
    `docker run -d --name ${name}`,
    `-p 5557:5557 -p 5558:5558`,
    `-v ${remoteDir}:/work -w /work`,
    `loadbench-runner:0.1.0`,
    `-f ${shapeRel || scriptRel} --host ${host} --headless --master`,
    `--expect-workers ${expectWorkers}`,
    `--csv ${csvPrefix} --csv-full-history`,
    `-u ${users} -r ${spawnRate} -t ${shapeRel ? Math.round(durationSeconds(duration) + 30) + 's' : duration}`,
  ].join(' ');
  const r = sshExec(m, cmd, 30000);
  if (!r.ok) return { ok: false, message: r.stderr.split('\n').slice(-2).join(' ') };
  return { ok: true, container: name };
}

function durationSeconds(s) {
  const m = /^(\d+)(ms|s|m|h)?$/.exec(String(s || '10m'));
  if (!m) return 600;
  const n = Number(m[1]);
  const u = m[2] || 'm';
  return u === 'ms' ? n / 1000 : u === 's' ? n : u === 'h' ? n * 3600 : n * 60;
}

/** 把远端 runs/<ts>/ 目录拉回本地(统计 CSV)。 */
export function fetchRunDir(m, remoteDir, runRel, localRunDir) {
  const r = spawnSync('rsync', [
    '-az',
    '-e', `ssh ${OPTS.join(' ')} -p ${m.port || 22}`,
    `${target(m)}:${remoteDir}/${runRel}/`, `${localRunDir}/`,
  ], { encoding: 'utf8', timeout: 60000 });
  return { ok: r.status === 0, message: r.status === 0 ? '' : (r.stderr || '').split('\n').slice(-2).join(' ') };
}

export function remoteContainerRunning(m, name) {
  const r = sshExec(m, `docker inspect -f '{{.State.Running}}' ${name} 2>/dev/null || echo false`);
  return r.ok && r.stdout === 'true';
}
