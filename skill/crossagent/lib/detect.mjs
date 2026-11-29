import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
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

export function defaultExec(file) {
  return new Promise((resolve, reject) => {
    const isShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
    const opts = { timeout: 15000, windowsHide: true };
    const cb = (err, stdout, stderr) => (err ? reject(err) : resolve(stdout || stderr));
    if (isShim) {
      execFile(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${file}" --version`], { ...opts, windowsVerbatimArguments: true }, cb);
    } else {
      execFile(file, ['--version'], opts, cb);
    }
  });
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
