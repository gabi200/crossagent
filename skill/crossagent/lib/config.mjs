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

// Keys that grant access or spend money: a cloned repo's project config must not set them.
export const GLOBAL_ONLY = ['permissions', 'deepseek_budget', 'deepseek_run_cap_usd', 'chain_command'];
const PERMISSIONS = ['read', 'edit', 'full'];

const scopeFile = (projectDir, scope, env) =>
  path.join(scope === 'global' ? homeDir(env) : stateDir(projectDir), 'config.json');

export function readScopeConfig(projectDir, scope, env = process.env) {
  return readObj(scopeFile(projectDir, scope, env));
}

export function loadConfig(projectDir, env = process.env, { warn = (m) => process.stderr.write(`${m}
`) } = {}) {
  const global = readScopeConfig(projectDir, 'global', env);
  const project = readScopeConfig(projectDir, 'project', env);
  const ignored = GLOBAL_ONLY.filter((k) => k in project);
  if (ignored.length) {
    for (const k of ignored) delete project[k];
    warn(`crossagent: ignoring ${ignored.join(', ')} in the project config: these keys are global-only (set them with --global)`);
  }
  const config = merge(merge(structuredClone(DEFAULTS), global), project);
  if (!PERMISSIONS.includes(config.permissions)) {
    throw new Error(`config: permissions is ${JSON.stringify(config.permissions)}; it must be read, edit or full`);
  }
  return config;
}

export function saveConfig(projectDir, patch, scope, env = process.env) {
  const file = scopeFile(projectDir, scope, env);
  writeJsonAtomic(file, merge(readObj(file), patch));
}
