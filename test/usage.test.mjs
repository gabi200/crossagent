import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { recordRun, setExact, markExhausted, providerStatus, allStatus } from '../skills/crossagent/lib/usage.mjs';

const USAGE = fileURLToPath(new URL('../skills/crossagent/lib/usage.mjs', import.meta.url));
const cfg = { warn_at: 80, handoff_at: 95, google_daily_cap: 1500, deepseek_budget: { amount_usd: null, period: 'month' }, cooldown_minutes: 60 };

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-usage-'));
  return { home, env: { ...process.env, CROSSAGENT_HOME: home } };
}
const T = new Date(2026, 5, 10, 12, 0, 0).getTime();

test('google estimate from requests', () => {
  const { env } = setup();
  for (let i = 0; i < 1200; i++) recordRun('google', {}, { env, now: T });
  const s = providerStatus('google', cfg, { env, now: T });
  assert.equal(s.percent, 80);
  assert.equal(s.fidelity, 'estimated');
  assert.equal(s.warn, true);
});

test('google counter resets next day', () => {
  const { env } = setup();
  for (let i = 0; i < 300; i++) recordRun('google', {}, { env, now: T });
  const s = providerStatus('google', cfg, { env, now: T + 24 * 3600 * 1000 });
  assert.equal(s.percent, 0);
});

test('deepseek spend against monthly budget', () => {
  const { env } = setup();
  recordRun('deepseek', { costUsd: 9.5 }, { env, now: T });
  const c = { ...cfg, deepseek_budget: { amount_usd: 10, period: 'month' } };
  const s = providerStatus('deepseek', c, { env, now: T + 3 * 24 * 3600 * 1000 });
  assert.equal(s.percent, 95);
  assert.equal(s.fidelity, 'spend');
});

test('deepseek unknown without budget', () => {
  const { env } = setup();
  recordRun('deepseek', { costUsd: 1 }, { env, now: T });
  const s = providerStatus('deepseek', cfg, { env, now: T });
  assert.equal(s.fidelity, 'unknown');
  assert.equal(s.percent, null);
});

test('anthropic exact takes max of windows', () => {
  const { env } = setup();
  setExact('anthropic', { percent5h: 40, percent7d: 70 }, { env, now: T });
  const s = providerStatus('anthropic', cfg, { env, now: T });
  assert.equal(s.percent, 70);
  assert.equal(s.fidelity, 'exact');
});

test('exact window past reset is dropped', () => {
  const { env } = setup();
  const resets = Math.floor(T / 1000) + 100;
  setExact('anthropic', { percent5h: 90, resetsAt5h: resets, percent7d: 30, resetsAt7d: resets + 10000 }, { env, now: T });
  assert.equal(providerStatus('anthropic', cfg, { env, now: T }).percent, 90);
  const s = providerStatus('anthropic', cfg, { env, now: T + 200 * 1000 });
  assert.equal(s.percent, 30);
  const s2 = providerStatus('anthropic', cfg, { env, now: T + 20000 * 1000 });
  assert.equal(s2.percent, null);
  assert.equal(s2.fidelity, 'unknown');
});

test('calibrated drift adds tokens since last reading', () => {
  const { env } = setup();
  setExact('openai', { percent5h: 10 }, { env, now: T });
  recordRun('openai', { inputTokens: 60000, outputTokens: 40000 }, { env, now: T });
  setExact('openai', { percent5h: 20 }, { env, now: T });
  recordRun('openai', { inputTokens: 50000 }, { env, now: T });
  assert.equal(providerStatus('openai', cfg, { env, now: T }).percent, 25);
});

test('exhaustion expires', () => {
  const { env } = setup();
  markExhausted('anthropic', T + 1000, { env, now: T });
  const a = providerStatus('anthropic', cfg, { env, now: T + 500 });
  assert.equal(a.exhausted, true);
  assert.equal(a.resetsAt, T + 1000);
  assert.equal(providerStatus('anthropic', cfg, { env, now: T + 1500 }).exhausted, false);
  assert.deepEqual(Object.keys(allStatus(cfg, { env, now: T })).sort(), ['anthropic', 'deepseek', 'google', 'openai']);
});

test('parallel recordRun loses nothing', async () => {
  const { home, env } = setup();
  const worker = path.join(home, 'worker.mjs');
  fs.writeFileSync(worker, `import { recordRun } from ${JSON.stringify(pathToFileURL(USAGE).href)};
for (let i = 0; i < 5; i++) recordRun('google', {}, { now: ${T} });
process.exit(0);`);
  await Promise.all([1, 2, 3, 4].map(() => new Promise((res, rej) => {
    const c = fork(worker, [], { env });
    c.on('exit', code => (code === 0 ? res() : rej(new Error('worker exit ' + code))));
  })));
  const s = providerStatus('google', { ...cfg, google_daily_cap: 100 }, { env, now: T });
  assert.equal(s.percent, 20);
});

test('corrupt usage.json recovers', () => {
  const { home, env } = setup();
  fs.writeFileSync(path.join(home, 'usage.json'), '{garbage');
  recordRun('google', {}, { env, now: T });
  assert.ok(fs.readdirSync(home).some(f => f.startsWith('usage.json.corrupt-')));
  assert.equal(providerStatus('google', { ...cfg, google_daily_cap: 100 }, { env, now: T }).percent, 1);
});

function makeStale(home) {
  const lock = path.join(home, 'usage.json.lock');
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(lock, old, old);
}

test('stale lock is stolen', () => {
  const { home, env } = setup();
  makeStale(home);
  recordRun('google', {}, { env, now: T });
  assert.equal(providerStatus('google', { ...cfg, google_daily_cap: 100 }, { env, now: T }).percent, 1);
  assert.equal(fs.existsSync(path.join(home, 'usage.json.lock')), false);
});

test('workers racing on a stale lock lose nothing', async () => {
  const { home, env } = setup();
  makeStale(home);
  const worker = path.join(home, 'worker.mjs');
  fs.writeFileSync(worker, `import { recordRun } from ${JSON.stringify(pathToFileURL(USAGE).href)};
for (let i = 0; i < 5; i++) recordRun('google', {}, { now: ${T} });
process.exit(0);`);
  await Promise.all([1, 2, 3, 4, 5, 6].map(() => new Promise((res, rej) => {
    const c = fork(worker, [], { env });
    c.on('exit', code => (code === 0 ? res() : rej(new Error('worker exit ' + code))));
  })));
  assert.equal(providerStatus('google', { ...cfg, google_daily_cap: 100 }, { env, now: T }).percent, 30);
});
