import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveConfig } from './config.mjs';
import { readJson, writeJsonAtomic } from './fsutil.mjs';
import { HARNESS_NAMES } from './detect.mjs';

const SKILL_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'crossagent';

// Where each harness discovers user-level skills (verified 2026-11 on this machine):
//   claude   ~/.claude/skills            Claude Code's documented user skills dir; exists locally.
//   codex    ~/.codex/skills             codex.exe embeds "$CODEX_HOME/skills, or ~/.codex/skills when
//                                        CODEX_HOME is unset" in its skill-creator prompt; dir exists locally.
//   opencode ~/.config/opencode/skills   opencode's global skills dir; exists locally.
//   gemini   ~/.gemini/skills            Gemini CLI user skills dir; exists locally.
//   agy      ~/.agents/skills            Antigravity CLI 1.5.20's changelog (strings in agy.exe): "Added discovery of
//                                        user-global skills in ~/.agents/skills ... with skills in ~/.gemini taking
//                                        precedence". ~/.gemini/antigravity/skills does not exist and nothing reads it;
//                                        agy's own config skills live in ~/.gemini/config/skills. ~/.agents/skills
//                                        is the shared cross-tool dir, so agy installs there.
const SUBPATHS = {
  claude: ['.claude', 'skills'],
  codex: ['.codex', 'skills'],
  opencode: ['.config', 'opencode', 'skills'],
  gemini: ['.gemini', 'skills'],
  agy: ['.agents', 'skills'],
};

export function installTargets(home = os.homedir()) {
  return Object.fromEntries(Object.entries(SUBPATHS).map(([h, p]) => [h, path.join(home, ...p, NAME)]));
}

function isOurs(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    return !!fm && /^name:\s*["']?crossagent["']?\s*$/m.test(fm[1]);
  } catch {
    return false;
  }
}

export function installSkills({ home = os.homedir(), srcDir = SKILL_ROOT, harnesses = HARNESS_NAMES, dryRun = false, copy = fs.cpSync } = {}) {
  const targets = installTargets(home);
  for (const h of harnesses) if (!targets[h]) throw new Error(`unknown harness "${h}" (expected one of ${HARNESS_NAMES.join(', ')})`);
  const seen = new Map();
  const out = [];
  for (const harness of harnesses) {
    const target = targets[harness];
    if (seen.has(target)) { seen.get(target).harnesses.push(harness); continue; }
    const res = { harness, harnesses: [harness], target };
    seen.set(target, res);
    out.push(res);
    const exists = fs.existsSync(target);
    if (exists && !isOurs(target)) {
      Object.assign(res, { status: 'refused', message: `${target} exists but its SKILL.md does not have "name: crossagent"; not overwriting it` });
      continue;
    }
    if (dryRun) { res.status = 'dry-run'; continue; }
    // Running from an installed copy: the source is the target, nothing to do (and removing it would delete the source).
    if (path.resolve(srcDir) === path.resolve(target)) { res.status = 'current'; continue; }
    // Copy beside the target first and swap afterwards, so a failed copy never costs the user the old install.
    const tmp = `${target}.tmp-${process.pid}`;
    const old = `${target}.old-${process.pid}`;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.rmSync(tmp, { recursive: true, force: true });
      copy(srcDir, tmp, { recursive: true });
      if (exists) fs.renameSync(target, old);
      try {
        fs.renameSync(tmp, target);
      } catch (e) {
        if (exists) fs.renameSync(old, target);
        throw e;
      }
      if (exists) fs.rmSync(old, { recursive: true, force: true });
      res.status = exists ? 'updated' : 'installed';
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      Object.assign(res, { status: 'failed', message: `could not install to ${target}: ${e.message}` });
    }
  }
  return out;
}

export function installStatusline({ home = os.homedir(), env = process.env, forwardPath = path.join(SKILL_ROOT, 'statusline', 'forward.mjs') } = {}) {
  const settings = path.join(home, '.claude', 'settings.json');
  let raw = null;
  try { raw = fs.readFileSync(settings, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let data = {};
  if (raw !== null) {
    try { data = JSON.parse(raw); } catch { throw new Error(`${settings} is not valid JSON; fix it before installing the statusline`); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${settings} is not a JSON object`);
  }
  const backup = `${settings}.crossagent-bak`;
  if (raw !== null && !fs.existsSync(backup)) fs.writeFileSync(backup, raw);
  const command = `node "${forwardPath}"`;
  const previous = data.statusLine?.command;
  const chained = typeof previous === 'string' && previous && !previous.includes('forward.mjs') ? previous : null;
  if (chained) saveConfig(home, { chain_command: chained }, 'global', env);
  data.statusLine = { type: 'command', command };
  writeJsonAtomic(settings, data);
  return { settings, backup: raw !== null ? backup : null, chained, command };
}
