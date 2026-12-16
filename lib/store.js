/**
 * LoadBench 存储层:注册表 + 工程目录读写。
 * 只用 Node 内置模块;所有写操作原子化(临时文件 + rename)。
 *
 * 文件格式说明:设计文档原定 YAML;因本地 bundle 无法引入 YAML 依赖,
 * 统一改用 JSON(同样满足可读、可 git、可被 agent 直接读写)。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const REGISTRY_DIR = path.join(os.homedir(), '.dsh', 'loadbench');
const REGISTRY_FILE = path.join(REGISTRY_DIR, 'registry.json');

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function readRegistry() {
  const reg = readJson(REGISTRY_FILE, null);
  return reg && Array.isArray(reg.projects) ? reg : { projects: [] };
}

export function writeRegistry(reg) {
  writeJson(REGISTRY_FILE, reg);
}

export function slugify(text, fallback = 'project') {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || fallback;
}

export function newId(prefix) {
  return `${prefix}-${crypto.randomBytes(3).toString('hex')}`;
}

/** 找到已注册工程;返回 { entry, dir } 或抛错。 */
export function requireProject(projectId) {
  const reg = readRegistry();
  const entry = reg.projects.find((p) => p.id === projectId);
  if (!entry) {
    const err = new Error(`工程不存在:${projectId}(先用 loadtest_project action=list 查看已注册工程)`);
    err.code = 'PROJECT_NOT_FOUND';
    throw err;
  }
  return entry;
}

/* ---------- 工程内文件 ---------- */

export const files = {
  project: (dir) => path.join(dir, 'project.json'),
  envs: (dir) => path.join(dir, 'envs.json'),
  api: (dir, id) => path.join(dir, 'apis', `${id}.json`),
  apisDir: (dir) => path.join(dir, 'apis'),
  task: (dir, id) => path.join(dir, 'tasks', id, 'task.json'),
  tasksDir: (dir) => path.join(dir, 'tasks'),
  runsDir: (dir) => path.join(dir, 'runs'),
  dataDir: (dir) => path.join(dir, 'data'),
};

export function listJsonFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
}

export function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/** 文件内容指纹(人工修改检测用):只哈希内容,与 mtime 无关。 */
export function fileHash(file) {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
  } catch {
    return null;
  }
}

export function hashText(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 8);
}
