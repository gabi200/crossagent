import path from 'node:path';
import { homeDir, stateDir } from './paths.mjs';
import { readJson, writeJsonAtomic } from './fsutil.mjs';

export const DEFAULTS = {
  warn_at: 80,
  handoff_at: 95,
  allowed_models: [],
  claude_plan: null,
  google_daily_cap: 1500,
  deepseek_budget: { amount_usd: null, period: 'month' },
  deepseek_run_cap_usd: 0.5,
  max_reroutes: 2,
  cooldown_minutes: 60,
  run_timeout_minutes: 60,
  permissions: 'edit',
  chain_command: null,
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : v;
  }
  return out;
}

function readObj(file) {
  const v = readJson(file, {});
  return isObj(v) ? v : {};
}

export function loadConfig(projectDir, env = process.env) {
  const global = readObj(path.join(homeDir(env), 'config.json'));
  const project = readObj(path.join(stateDir(projectDir), 'config.json'));
  return merge(merge(structuredClone(DEFAULTS), global), project);
}

export function saveConfig(projectDir, patch, scope, env = process.env) {
  const dir = scope === 'global' ? homeDir(env) : stateDir(projectDir);
  const file = path.join(dir, 'config.json');
  writeJsonAtomic(file, merge(readObj(file), patch));
}
