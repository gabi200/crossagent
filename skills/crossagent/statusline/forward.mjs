#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const fmt = (n) => (n == null ? '?' : `${Math.round(n * 10) / 10}%`);

function chainCommand(env) {
  if (env.CROSSAGENT_CHAIN_COMMAND) return env.CROSSAGENT_CHAIN_COMMAND;
  // Global config only: a project's config must not be able to make this run commands.
  try {
    const home = env.CROSSAGENT_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.crossagent');
    return JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).chain_command || null;
  } catch {
    return null;
  }
}

async function main() {
  let stdin = '';
  try { stdin = fs.readFileSync(0, 'utf8'); } catch { /* no stdin */ }
  let line = '';
  try {
    const rl = JSON.parse(stdin).rate_limits;
    if (rl && typeof rl === 'object') {
      const limits = {
        percent5h: num(rl.five_hour?.used_percentage), resetsAt5h: num(rl.five_hour?.resets_at),
        percent7d: num(rl.seven_day?.used_percentage), resetsAt7d: num(rl.seven_day?.resets_at),
      };
      if (limits.percent5h != null || limits.percent7d != null) {
        const { setExact } = await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'usage.mjs')).href);
        setExact('anthropic', limits);
        line = `Claude 5h ${fmt(limits.percent5h)} · 7d ${fmt(limits.percent7d)}`;
      }
    }
  } catch { /* garbage input: stay silent */ }
  try {
    const cmd = chainCommand(process.env);
    if (cmd) {
      const r = spawnSync(cmd, { shell: true, input: stdin, encoding: 'utf8', timeout: 5000, windowsHide: true });
      if (r.stdout) line = r.stdout.replace(/\s+$/, '');
    }
  } catch { /* keep the fallback line */ }
  process.stdout.write(`${line}\n`);
}

main().catch(() => process.stdout.write('\n')).finally(() => { process.exitCode = 0; });
