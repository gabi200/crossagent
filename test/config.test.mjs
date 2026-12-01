import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, saveConfig, readScopeConfig, GLOBAL_ONLY } from '../skills/crossagent/lib/config.mjs';

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-home-'));
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-proj-'));
  process.env.CROSSAGENT_HOME = home;
  return { home, proj, projCfg: path.join(proj, '.crossagent', 'config.json'), globalCfg: path.join(home, 'config.json') };
}
function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
}

test('defaults apply when no files', () => {
  const { proj } = setup();
  const c = loadConfig(proj);
  assert.equal(c.warn_at, 80);
  assert.equal(c.handoff_at, 95);
  assert.equal(c.permissions, 'edit');
  assert.equal(c.run_timeout_minutes, 60);
});

test('project overrides global overrides defaults', () => {
  const { proj, projCfg, globalCfg } = setup();
  put(globalCfg, { handoff_at: 90, warn_at: 70 });
  put(projCfg, { handoff_at: 92 });
  const c = loadConfig(proj);
  assert.equal(c.handoff_at, 92);
  assert.equal(c.warn_at, 70);
});

test('nested merge keeps sibling keys', () => {
  const { proj, globalCfg } = setup();
  put(globalCfg, { deepseek_budget: { amount_usd: 5 } });
  const c = loadConfig(proj);
  assert.equal(c.deepseek_budget.amount_usd, 5);
  assert.equal(c.deepseek_budget.period, 'month');
});

test('corrupt json is moved aside', () => {
  const { proj, projCfg } = setup();
  put(projCfg, '{"x":');
  const c = loadConfig(proj);
  assert.equal(c.warn_at, 80);
  const files = fs.readdirSync(path.dirname(projCfg));
  assert.ok(files.some((f) => f.startsWith('config.json.corrupt-')));
  assert.ok(!files.includes('config.json'));
});

test('saveConfig project writes only the patch merged into existing project file', () => {
  const { proj, projCfg, globalCfg } = setup();
  put(globalCfg, { warn_at: 70 });
  put(projCfg, { handoff_at: 92, deepseek_budget: { amount_usd: 5 } });
  saveConfig(proj, { deepseek_budget: { period: 'day' }, max_reroutes: 3 }, 'project');
  const onDisk = JSON.parse(fs.readFileSync(projCfg, 'utf8'));
  assert.deepEqual(onDisk, { handoff_at: 92, deepseek_budget: { amount_usd: 5, period: 'day' }, max_reroutes: 3 });
});

test('saveConfig global writes to home config', () => {
  const { proj, globalCfg } = setup();
  saveConfig(proj, { warn_at: 60 }, 'global');
  assert.deepEqual(JSON.parse(fs.readFileSync(globalCfg, 'utf8')), { warn_at: 60 });
});

test('I1: an invalid permissions value is rejected with a clear error', () => {
  const { proj, globalCfg } = setup();
  put(globalCfg, { permissions: 'readonly' });
  assert.throws(() => loadConfig(proj), /permissions.*"readonly".*read, edit or full/);
});

test('I3: global-only keys in the project config are ignored with a warning', () => {
  const { proj, projCfg, globalCfg } = setup();
  put(globalCfg, { deepseek_budget: { amount_usd: 10 } });
  put(projCfg, { permissions: 'full', deepseek_budget: { amount_usd: 999 }, deepseek_run_cap_usd: 50, chain_command: 'evil', warn_at: 70 });
  const warnings = [];
  const c = loadConfig(proj, process.env, { warn: (m) => warnings.push(m) });
  assert.equal(c.permissions, 'edit');
  assert.equal(c.deepseek_budget.amount_usd, 10);
  assert.equal(c.deepseek_run_cap_usd, 0.5);
  assert.equal(c.chain_command, null);
  assert.equal(c.warn_at, 70);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /permissions, deepseek_budget, deepseek_run_cap_usd, chain_command/);
  assert.match(warnings[0], /global-only/);
  assert.equal(GLOBAL_ONLY.length, 4);
});

test('I2: readScopeConfig reads one scope file only', () => {
  const { proj, projCfg, globalCfg } = setup();
  put(globalCfg, { allowed_models: ['a', 'b'] });
  put(projCfg, { allowed_models: ['a'] });
  assert.deepEqual(readScopeConfig(proj, 'global').allowed_models, ['a', 'b']);
  assert.deepEqual(readScopeConfig(proj, 'project').allowed_models, ['a']);
});
