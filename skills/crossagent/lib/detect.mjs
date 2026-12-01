import fs from 'node:fs';
import path from 'node:path';
import { spawnHarness } from './spawn.mjs';
import { stateDir } from './paths.mjs';
import { readJson, writeJsonAtomic } from './fsutil.mjs';

export const HARNESS_NAMES = ['claude', 'gemini', 'agy', 'codex', 'opencode'];

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

export function defaultWhich(name, env = process.env) {
  const win = process.platform === 'win32';
  const pathVar = env.PATH ?? env.Path ?? '';
  const exts = win ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const full = path.join(dir, name + ext);
      if (!isFile(full)) continue;
      if (!win) {
        try { fs.accessSync(full, fs.constants.X_OK); } catch { continue; }
      }
      return full;
    }
  }
  return null;
}

export async function defaultExec(file) {
  const r = await spawnHarness({ path: file, args: ['--version'], cwd: process.cwd(), stdin: null, timeoutMs: 15000 });
  if (r.killed || r.code !== 0) throw new Error(`--version failed for ${file}`);
  return r.stdout || r.stderr;
}

export async function detectHarnesses({ which = defaultWhich, exec = defaultExec } = {}) {
  const out = [];
  for (const name of HARNESS_NAMES) {
    const p = which(name);
    if (!p) continue;
    let version = null;
    try {
      const text = await exec(p);
      version = String(text).split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;
    } catch { /* leave null */ }
    out.push({ name, path: p, version });
  }
  return out;
}

const file = (projectDir) => path.join(stateDir(projectDir), 'harnesses.json');

export function writeHarnesses(projectDir, harnesses) {
  writeJsonAtomic(file(projectDir), harnesses);
}

export function readHarnesses(projectDir) {
  return readJson(file(projectDir), []);
}
