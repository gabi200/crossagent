import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, saveConfig } from '../skill/crossagent/lib/config.mjs';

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
  const { proj, projCfg } = setup();
  put(projCfg, { deepseek_budget: { amount_usd: 5 } });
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
