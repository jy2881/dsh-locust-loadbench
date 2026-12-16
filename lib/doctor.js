/**
 * LoadBench Harness 预检:在新会话/压测前证明能力与运行环境真实可用。
 * 不允许因缺工具而静默降级成“请用户手工执行”。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import * as docker from './docker.js';
import { readRegistry } from './store.js';

const REQUIRED_LOADTEST_TOOLS = [
  'loadtest_project', 'loadtest_env', 'loadtest_api', 'loadtest_task',
  'loadtest_run', 'loadtest_data', 'loadtest_report', 'loadtest_machine',
];
const REQUIRED_GENERAL_TOOLS = ['read', 'write', 'edit', 'glob', 'grep', 'ask_user_question', 'skill'];

function toolVisible(ctx, name, agent) {
  try {
    return !!ctx.tools?.get(name, agent);
  } catch {
    return false;
  }
}

function checkDocker() {
  const daemon = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', timeout: 8000 });
  const available = daemon.status === 0;
  return {
    available,
    version: available ? daemon.stdout.trim() : null,
    image: docker.hasImage(),
    error: available ? null : (daemon.stderr || daemon.stdout || 'Docker daemon 不可用').split('\n').slice(-1)[0],
  };
}

export async function runDoctor(ctx, exec = {}, projectId) {
  const agent = exec.agent;
  const missingTools = [];
  for (const name of REQUIRED_GENERAL_TOOLS) {
    if (!toolVisible(ctx, name, agent)) missingTools.push(name);
  }
  // Windows 用 pwsh,其它平台用 bash;二者满足一个即可。
  if (!toolVisible(ctx, 'bash', agent) && !toolVisible(ctx, 'pwsh', agent)) missingTools.push('bash|pwsh');
  for (const name of REQUIRED_LOADTEST_TOOLS) {
    if (!toolVisible(ctx, name, agent)) missingTools.push(name);
  }

  let skills = [];
  let missingSkills = [];
  try {
    const registry = ctx.get('skills');
    if (registry) {
      const all = await registry.list({});
      skills = all.map((s) => s.name);
      missingSkills = ['loadbench-intake', 'loadbench-task', 'loadbench-run'].filter((n) => !skills.includes(n));
    } else {
      missingSkills = ['skills registry'];
    }
  } catch (e) {
    missingSkills = [`skills registry: ${e.message}`];
  }

  const dockerInfo = checkDocker();
  const registry = readRegistry();
  const projects = registry.projects.map((p) => ({ id: p.id, name: p.name, dir: p.dir, exists: fs.existsSync(p.dir) }));
  const missingProjectDirs = projects.filter((p) => !p.exists).map((p) => p.id);
  const target = projectId ? projects.find((p) => p.id === projectId) : null;
  if (projectId && !target) missingProjectDirs.push(`${projectId}(未注册)`);

  const blockers = [];
  if (missingTools.length) blockers.push(`缺少工具: ${missingTools.join(', ')}`);
  if (missingSkills.length) blockers.push(`缺少压测 skill: ${missingSkills.join(', ')}`);
  if (!dockerInfo.available) blockers.push(`Docker 不可用: ${dockerInfo.error}`);
  if (!dockerInfo.image) blockers.push('runner 镜像未构建: 调用 loadtest_run action=build_image');
  if (missingProjectDirs.length) blockers.push(`工程目录不可用: ${missingProjectDirs.join(', ')}`);

  return {
    ok: blockers.length === 0,
    ready: blockers.length === 0,
    capabilities: {
      tools_ok: missingTools.length === 0,
      missing_tools: missingTools,
      skills_ok: missingSkills.length === 0,
      missing_skills: missingSkills,
      loadbench_skills: skills.filter((n) => n.startsWith('loadbench-')),
    },
    docker: dockerInfo,
    projects,
    project_id: projectId ?? null,
    blockers,
    next: blockers.length === 0
      ? 'Harness 已就绪,可以录入/编排/试跑/执行'
      : '先按 blockers 修复;不要降级为让用户手工执行本地命令',
  };
}
