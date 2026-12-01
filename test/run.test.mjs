import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runTask, listRuns, killLiveChildren, liveChildCount, markLiveRunsInterrupted } from '../skills/crossagent/lib/run.mjs';
import { spawnHarness } from '../skills/crossagent/lib/spawn.mjs';
import { ADAPTERS } from '../skills/crossagent/lib/harnesses/index.mjs';
import { recordRun, setExact, providerStatus } from '../skills/crossagent/lib/usage.mjs';
import { loadConfig, GLOBAL_ONLY } from '../skills/crossagent/lib/config.mjs';
import { worktreeDiff } from '../skills/crossagent/lib/worktree.mjs';

const FAKE = fileURLToPath(new URL('./fixtures/fakecli.mjs', import.meta.url));
const HARNESSES = ['claude', 'gemini', 'agy', 'codex', 'opencode'];
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const ROUTING = {
  models: {
    'a-model': { provider: 'anthropic', tier: 2, harnesses: { claude: 'a-id' } },
    'g-model': { provider: 'google', tier: 2, harnesses: { gemini: 'g-id', agy: 'g-id-agy' } },
    'd-model': { provider: 'deepseek', tier: 2, harnesses: { opencode: 'd-id' } },
  },
  types: {
    coding: ['a-model', 'g-model', 'd-model'],
    creative: ['g-model', 'a-model'],
    cheap: ['d-model', 'a-model'],
  },
};

function setup({ repo = false, config = {} } = {}) {
  const dir = tmp('ca-run-');
  const home = tmp('ca-runhome-');
  const env = { ...process.env, CROSSAGENT_HOME: home };
  const state = path.join(dir, '.crossagent');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'harnesses.json'),
    JSON.stringify(HARNESSES.map((name) => ({ name, path: process.execPath, version: 'fake' }))));
  // Global-only keys are ignored in the project config, so they go in the home config.
  const globalPart = Object.fromEntries(Object.entries(config).filter(([k]) => GLOBAL_ONLY.includes(k)));
  const projectPart = Object.fromEntries(Object.entries(config).filter(([k]) => !GLOBAL_ONLY.includes(k)));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(globalPart));
  fs.writeFileSync(path.join(state, 'config.json'),
    JSON.stringify({ allowed_models: Object.keys(ROUTING.models), ...projectPart }));
  if (repo) {
    git(dir, 'init', '-q');
    fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n');
    git(dir, 'add', 'README.md');
    git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  }
  return { dir, home, env, log: path.join(home, 'fake.log') };
}

// Every harness runs the fake CLI through real spawnHarness; output is parsed by the real claude adapter.
// `modes` maps a modelId to a FAKE_MODE; `extra` are additional fake CLI args.
function fakeAdapters(log, modes = {}, extra = []) {
  const out = {};
  for (const name of HARNESSES) {
    out[name] = {
      name,
      buildCommand(o) {
        const base = ADAPTERS.claude.buildCommand(o);
        return { args: [FAKE, '--mode', modes[o.modelId] ?? 'ok', '--log', log, ...extra, ...base.args], stdin: null };
      },
      parseResult: ADAPTERS.claude.parseResult,
    };
  }
  return out;
}

const readLog = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const logMd = (dir) => fs.readFileSync(path.join(dir, '.crossagent', 'log.md'), 'utf8');

test('ok run writes output and meta, status done', async () => {
  const s = setup();
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Do the thing', type: 'coding', tier: 1,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, {}, ['--progress']) },
  });
  assert.equal(rec.status, 'done');
  assert.equal(rec.modelKey, 'a-model');
  assert.equal(rec.provider, 'anthropic');
  assert.equal(rec.harness, 'claude');
  assert.equal(rec.degraded, false);
  assert.equal(rec.attempts.length, 1);
  assert.equal(rec.attempts[0].outcome, 'ok');
  assert.equal(rec.worktree, null);
  assert.equal(rec.handoffFile, null);
  assert.match(rec.runId, /^\d{8}-\d{6}-[0-9a-f]{4}$/);
  assert.equal(fs.readFileSync(rec.outputFile, 'utf8').trim(), 'fake done: a-id');
  const runDir = path.join(s.dir, '.crossagent', 'runs', rec.runId);
  const task = fs.readFileSync(path.join(runDir, 'task.md'), 'utf8');
  assert.match(task, /Do the thing/);
  assert.ok(task.includes(path.join(s.dir, `.crossagent-progress-${rec.runId}.md`)));
  assert.match(task, /Done/);
  assert.match(task, /Doing/);
  assert.match(task, /Next/);
  assert.match(fs.readFileSync(path.join(runDir, 'progress.md'), 'utf8'), /step one/);
  assert.equal(fs.existsSync(path.join(s.dir, `.crossagent-progress-${rec.runId}.md`)), false);
  const meta = JSON.parse(fs.readFileSync(path.join(runDir, 'meta.json'), 'utf8'));
  assert.equal(meta.status, 'done');
  assert.equal(meta.runId, rec.runId);
  assert.deepEqual(listRuns(s.dir).map((r) => r.runId), [rec.runId]);
  assert.equal(readLog(s.log)[0].cwd && fs.realpathSync(readLog(s.log)[0].cwd), fs.realpathSync(s.dir));
});

test('no eligible model fails and logs a warning', async () => {
  const s = setup({ config: { allowed_models: [] } });
  const rec = await runTask({ projectDir: s.dir, taskText: 't', type: 'coding', deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log) } });
  assert.equal(rec.status, 'failed');
  assert.equal(rec.attempts.length, 0);
  assert.match(logMd(s.dir), /warning/);
});

test('limit reroutes to next model with handoff', async () => {
  const s = setup();
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Build it', type: 'coding', tier: 1,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'limit' }, ['--progress']) },
  });
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.attempts.map((a) => [a.modelKey, a.outcome]), [['a-model', 'limit'], ['g-model', 'ok']]);
  assert.equal(rec.modelKey, 'g-model');
  const calls = readLog(s.log);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[0].task, /# Handoff:/);
  assert.match(calls[1].task, /# Handoff:/);
  assert.match(calls[1].task, /Build it/);
  assert.match(calls[1].task, /step one/);
  assert.ok(calls[1].task.includes(path.join(s.dir, `.crossagent-progress-${rec.runId}.md`)));
  const st = providerStatus('anthropic', loadConfig(s.dir, s.env), { env: s.env });
  assert.equal(st.exhausted, true);
  assert.ok(st.resetsAt > Date.now() + 3000 * 1000);
  assert.ok(fs.existsSync(rec.handoffFile));
  assert.match(logMd(s.dir), /reroute/);
});

test('stops after max_reroutes', async () => {
  const s = setup({ config: { max_reroutes: 1 } });
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Build it', type: 'coding',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'limit', 'g-id': 'limit', 'd-id': 'limit' }) },
  });
  assert.equal(rec.status, 'handed-off');
  assert.deepEqual(rec.attempts.map((a) => a.outcome), ['limit', 'limit']);
  assert.ok(rec.handoffFile && fs.existsSync(rec.handoffFile));
  assert.match(fs.readFileSync(rec.handoffFile, 'utf8'), /# Handoff:/);
});

test('auth failure reroutes without exhausting provider and logs warning', async () => {
  const s = setup();
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Write a poem', type: 'creative',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'g-id': 'auth' }) },
  });
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.attempts.map((a) => [a.modelKey, a.harness, a.outcome]),
    [['g-model', 'gemini', 'auth'], ['g-model', 'agy', 'ok']]);
  assert.equal(rec.handoffFile, null);
  assert.equal(providerStatus('google', loadConfig(s.dir, s.env), { env: s.env }).exhausted, false);
  assert.doesNotMatch(readLog(s.log)[1].task, /# Handoff:/);
  const log = logMd(s.dir);
  assert.match(log, /warning/);
  assert.match(log, /log in/i);
  assert.match(log, /gemini/);
});

test('writes in git repo uses a worktree; main tree untouched', async () => {
  const s = setup({ repo: true });
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Add a file', type: 'coding', writes: true,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, {}, ['--write', 'out.txt']) },
  });
  assert.equal(rec.status, 'done');
  assert.equal(path.resolve(rec.worktree), path.resolve(s.dir, '.crossagent', 'worktrees', rec.runId));
  assert.ok(fs.existsSync(path.join(rec.worktree, 'out.txt')));
  assert.equal(fs.existsSync(path.join(s.dir, 'out.txt')), false);
  assert.equal(git(s.dir, 'status', '--porcelain'), '');
  assert.equal(fs.realpathSync(readLog(s.log)[0].cwd), fs.realpathSync(rec.worktree));
  assert.match(worktreeDiff(rec.worktree), /out\.txt/);
});

test('writes outside git serialises', async () => {
  const s = setup();
  const deps = { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, {}, ['--sleep', '400']), lockRetryMs: 25 };
  const [r1, r2] = await Promise.all([
    runTask({ projectDir: s.dir, taskText: 'one', type: 'coding', writes: true, deps }),
    runTask({ projectDir: s.dir, taskText: 'two', type: 'coding', writes: true, deps }),
  ]);
  assert.equal(r1.status, 'done');
  assert.equal(r2.status, 'done');
  assert.equal(r1.worktree, null);
  const [a, b] = readLog(s.log).sort((x, y) => x.start - y.start);
  assert.ok(a.end <= b.start, `runs overlapped: ${JSON.stringify([a, b])}`);
  assert.equal(fs.existsSync(path.join(s.dir, '.crossagent', 'write.lock')), false);
});

test('deepseek refused when budget would be exceeded', async () => {
  const s = setup({ config: { deepseek_budget: { amount_usd: 1, period: 'month' }, deepseek_run_cap_usd: 0.5 } });
  const deps = { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log) };
  recordRun('deepseek', { costUsd: 0.2 }, { env: s.env });
  const okRun = await runTask({ projectDir: s.dir, taskText: 't', type: 'cheap', deps });
  assert.equal(okRun.modelKey, 'd-model');
  recordRun('deepseek', { costUsd: 0.6 }, { env: s.env });
  const rec = await runTask({ projectDir: s.dir, taskText: 't', type: 'cheap', deps });
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.attempts.map((a) => [a.modelKey, a.outcome]), [['d-model', 'refused'], ['a-model', 'ok']]);
  assert.deepEqual(readLog(s.log).map((c) => c.model), ['d-id', 'a-id']);
  assert.match(logMd(s.dir), /budget/i);
});

test('exact provider over handoff_at is stopped', async () => {
  const s = setup();
  let first = true;
  const spawnSpy = (o) => spawnHarness({
    ...o,
    onSpawn(child) {
      o.onSpawn(child);
      if (first) {
        first = false;
        setExact('anthropic', { percent5h: 97, resetsAt5h: Math.floor(Date.now() / 1000) + 3600 }, { env: s.env });
      }
    },
  });
  const t0 = Date.now();
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Long job', type: 'coding',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'slow' }), spawnHarness: spawnSpy, pollMs: 50 },
  });
  assert.ok(Date.now() - t0 < 20000);
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.attempts.map((a) => [a.modelKey, a.outcome]), [['a-model', 'stopped'], ['g-model', 'ok']]);
  assert.ok(fs.existsSync(rec.handoffFile));
  assert.match(fs.readFileSync(rec.handoffFile, 'utf8'), /stopped/);
});

test('killLiveChildren kills running harnesses and signal handlers are removed afterwards', async () => {
  const s = setup();
  const base = process.listenerCount('SIGINT');
  let during = null;
  const spawnSpy = (o) => spawnHarness({
    ...o,
    onSpawn(child) {
      o.onSpawn(child);
      during = { sigint: process.listenerCount('SIGINT'), sigterm: process.listenerCount('SIGTERM'), live: liveChildCount() };
      setTimeout(() => killLiveChildren(), 200);
    },
  });
  const t0 = Date.now();
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Long job', type: 'coding',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'slow' }), spawnHarness: spawnSpy },
  });
  assert.ok(Date.now() - t0 < 20000);
  assert.deepEqual(during, { sigint: base + 1, sigterm: process.listenerCount('SIGTERM') + 1, live: 1 });
  assert.equal(rec.attempts[0].outcome, 'error');
  assert.equal(rec.status, 'failed');
  assert.equal(process.listenerCount('SIGINT'), base);
  assert.equal(liveChildCount(), 0);
});

test('worktree run in a repo subfolder: cwd is the subfolder, progress read from cwd, base recorded', async () => {
  const s = setup({ repo: true });
  const proj = path.join(s.dir, 'pkg');
  fs.mkdirSync(path.join(proj, '.crossagent'), { recursive: true });
  for (const f of ['harnesses.json', 'config.json']) fs.copyFileSync(path.join(s.dir, '.crossagent', f), path.join(proj, '.crossagent', f));
  fs.writeFileSync(path.join(proj, 'a.txt'), 'a\n');
  git(s.dir, 'add', '.');
  git(s.dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'pkg');
  const rec = await runTask({
    projectDir: proj, taskText: 'Build', type: 'coding', writes: true,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'limit' }, ['--progress', '--write', 'out.txt']) },
  });
  assert.equal(rec.status, 'done');
  const calls = readLog(s.log);
  assert.equal(fs.realpathSync(calls[0].cwd), fs.realpathSync(path.join(rec.worktree, 'pkg')));
  assert.match(calls[1].task, /step one/);
  assert.ok(calls[0].task.includes(path.join(rec.worktree, 'pkg', `.crossagent-progress-${rec.runId}.md`)));
  assert.match(rec.worktreeBase, /^[0-9a-f]{40}$/);
  assert.match(fs.readFileSync(path.join(proj, '.crossagent', 'runs', rec.runId, 'progress.md'), 'utf8'), /step one/);
});

test('write-lock wait times out with a stale lock and a stuck steal guard', async () => {
  const s = setup();
  const state = path.join(s.dir, '.crossagent');
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(path.join(state, 'write.lock'), String(dead));
  const guard = path.join(state, 'write.lock.steal');
  fs.mkdirSync(guard); // a directory cannot be unlinked, so the guard stays stuck
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(guard, old, old);
  const t0 = Date.now();
  const rec = await runTask({
    projectDir: s.dir, taskText: 't', type: 'coding', writes: true,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log), lockTimeoutMs: 300, lockRetryMs: 20 },
  });
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(rec.status, 'failed');
  assert.match(rec.error, /timed out/);
  assert.equal(readLog(s.log).length, 0);
});

test('stale write lock with a dead owner is taken over', async () => {
  const s = setup();
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(path.join(s.dir, '.crossagent', 'write.lock'), String(dead));
  const rec = await runTask({
    projectDir: s.dir, taskText: 't', type: 'coding', writes: true,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log), lockTimeoutMs: 2000, lockRetryMs: 20 },
  });
  assert.equal(rec.status, 'done');
});

test('ineligible pinned model logs a warning and falls back to the type route', async () => {
  const s = setup({ config: { allowed_models: ['g-model'] } });
  const rec = await runTask({
    projectDir: s.dir, taskText: 't', type: 'coding', modelKey: 'a-model',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log) },
  });
  assert.equal(rec.status, 'done');
  assert.equal(rec.modelKey, 'g-model');
  assert.match(logMd(s.dir), /a-model[^\n]*not in allowed_models/);
});

test('pinned eligible model is used ahead of the type order', async () => {
  const s = setup();
  const rec = await runTask({
    projectDir: s.dir, taskText: 't', type: 'coding', modelKey: 'd-model',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log) },
  });
  assert.equal(rec.modelKey, 'd-model');
});

test('run timeout is treated as stopped and reroutes with a handoff', async () => {
  const s = setup({ config: { run_timeout_minutes: 0.005 } });
  const t0 = Date.now();
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Long job', type: 'coding',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'slow' }) },
  });
  assert.ok(Date.now() - t0 < 20000);
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.attempts.map((a) => [a.modelKey, a.outcome]), [['a-model', 'stopped'], ['g-model', 'ok']]);
  assert.ok(fs.existsSync(rec.handoffFile));
});

test('markLiveRunsInterrupted marks live runs failed and interrupted in meta.json', async () => {
  const s = setup();
  let seen = null;
  const spawnSpy = (o) => spawnHarness({
    ...o,
    onSpawn(child) {
      o.onSpawn(child);
      setTimeout(() => {
        markLiveRunsInterrupted();
        const [m] = listRuns(s.dir);
        seen = { status: m.status, interrupted: m.interrupted, ended: typeof m.endedAt === 'number' };
        killLiveChildren();
      }, 200);
    },
  });
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Long job', type: 'coding',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'slow' }), spawnHarness: spawnSpy },
  });
  assert.deepEqual(seen, { status: 'failed', interrupted: true, ended: true });
  assert.equal(rec.interrupted, true);
});

test('concurrent read-only runs in the same dir keep separate progress files', async () => {
  const s = setup({ repo: true });
  const deps = { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, {}, ['--progress', '--sleep', '400']) };
  const [r1, r2] = await Promise.all([
    runTask({ projectDir: s.dir, taskText: 'task-alpha', type: 'coding', deps }),
    runTask({ projectDir: s.dir, taskText: 'task-beta', type: 'coding', deps }),
  ]);
  const calls = readLog(s.log);
  const t = (c) => /Keep `(.+?)` current/.exec(c.task)[1];
  assert.notEqual(t(calls[0]), t(calls[1]));
  for (const [rec, name] of [[r1, 'task-alpha'], [r2, 'task-beta']]) {
    assert.equal(rec.status, 'done');
    assert.equal(fs.readFileSync(path.join(s.dir, '.crossagent', 'runs', rec.runId, 'progress.md'), 'utf8').includes(`step one (${name})`), true);
    assert.equal(fs.existsSync(path.join(s.dir, `.crossagent-progress-${rec.runId}.md`)), false);
  }
  assert.equal(git(s.dir, 'status', '--porcelain'), '');
});

test('codex attempts sync Codex limits; a throwing sync only logs a warning', async () => {
  const s = setup({ config: { allowed_models: ['x-model'] } });
  const routing = { models: { 'x-model': { provider: 'openai', tier: 2, harnesses: { codex: 'x-id' } } }, types: { coding: ['x-model'] } };
  const calls = [];
  const base = { env: s.env, routing, adapters: fakeAdapters(s.log) };
  const ok = await runTask({ projectDir: s.dir, taskText: 't', type: 'coding', deps: { ...base, syncCodex: (o) => calls.push(o) } });
  assert.equal(ok.status, 'done');
  assert.equal(calls.length, 1);
  const bad = await runTask({ projectDir: s.dir, taskText: 't', type: 'coding', deps: { ...base, syncCodex: () => { throw new Error('boom'); } } });
  assert.equal(bad.status, 'done');
  assert.match(logMd(s.dir), /could not read Codex rate limits: boom/);
});

test('model not available reroutes without handoff, exhaustion or reroute budget', async () => {
  const s = setup({ config: { max_reroutes: 0 } });
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Build it', type: 'coding',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'model' }) },
  });
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.attempts.map((a) => [a.modelKey, a.outcome]), [['a-model', 'model'], ['g-model', 'ok']]);
  assert.equal(rec.handoffFile, null);
  assert.equal(rec.reroutes, 0);
  assert.equal(fs.existsSync(path.join(s.dir, '.crossagent', 'handoff')), false);
  assert.equal(providerStatus('anthropic', loadConfig(s.dir, s.env), { env: s.env }).exhausted, false);
  assert.doesNotMatch(readLog(s.log)[1].task, /# Handoff:/);
  const log = logMd(s.dir);
  assert.match(log, /a-model is not available via claude: [^\n]*selected model/);
  assert.match(log, /crossagent config deny a-model/);
  assert.doesNotMatch(log, / reroute\n/);
});

test('every model rejected fails with no handoff', async () => {
  const s = setup();
  const rec = await runTask({
    projectDir: s.dir, taskText: 't', type: 'creative',
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'g-id': 'model', 'a-id': 'model' }) },
  });
  assert.equal(rec.status, 'failed');
  assert.deepEqual(rec.attempts.map((a) => [a.modelKey, a.outcome]), [['g-model', 'model'], ['a-model', 'model']]);
  assert.equal(rec.handoffFile, null);
});

test('R21: excludeModels passed in are never routed to', async () => {
  const s = setup();
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Review', type: 'coding', tier: 1, excludeModels: ['a-model'],
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log) },
  });
  assert.equal(rec.status, 'done');
  assert.equal(rec.modelKey, 'g-model');
});

test('C2: the task file handed to the CLI lives in the run cwd and is removed after a read-only run', async () => {
  const s = setup({ repo: true });
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Look around', type: 'coding', tier: 1,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log, { 'a-id': 'limit' }) },
  });
  assert.equal(rec.status, 'done');
  const calls = readLog(s.log);
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(path.basename(c.taskFile), `.crossagent-task-${rec.runId}.md`);
    assert.equal(fs.realpathSync(path.dirname(c.taskFile)), fs.realpathSync(s.dir));
  }
  assert.match(calls[1].task, /# Handoff:/);
  const runDir = path.join(s.dir, '.crossagent', 'runs', rec.runId);
  assert.match(fs.readFileSync(path.join(runDir, 'task.md'), 'utf8'), /Look around/);
  assert.match(fs.readFileSync(path.join(runDir, 'task-2.md'), 'utf8'), /# Handoff:/);
  assert.equal(fs.existsSync(path.join(s.dir, `.crossagent-task-${rec.runId}.md`)), false);
  assert.equal(git(s.dir, 'status', '--porcelain'), '');
});

test('C2: a writing run gets its task file inside the worktree, git-excluded', async () => {
  const s = setup({ repo: true });
  const rec = await runTask({
    projectDir: s.dir, taskText: 'Add a file', type: 'coding', writes: true,
    deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log) },
  });
  assert.equal(rec.status, 'done');
  const [c] = readLog(s.log);
  assert.equal(fs.realpathSync(path.dirname(c.taskFile)), fs.realpathSync(rec.worktree));
  assert.match(c.task, /Add a file/);
  assert.equal(git(rec.worktree, 'status', '--porcelain'), '');
});

test('I4: meta records pid and hostname; a running run whose pid is gone is reported failed (orphaned) and persisted', async () => {
  const s = setup();
  const rec = await runTask({ projectDir: s.dir, taskText: 't', type: 'coding', deps: { env: s.env, routing: ROUTING, adapters: fakeAdapters(s.log) } });
  assert.equal(rec.pid, process.pid);
  assert.equal(rec.hostname, os.hostname());
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const dir = path.join(s.dir, '.crossagent', 'runs', 'r-dead');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ runId: 'r-dead', status: 'running', pid: dead, hostname: os.hostname(), attempts: [] }));
  const other = path.join(s.dir, '.crossagent', 'runs', 'r-other');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'meta.json'), JSON.stringify({ runId: 'r-other', status: 'running', pid: dead, hostname: 'some-other-host', attempts: [] }));
  const runs = listRuns(s.dir);
  const d = runs.find((r) => r.runId === 'r-dead');
  assert.equal(d.status, 'failed');
  assert.equal(d.orphaned, true);
  assert.equal(runs.find((r) => r.runId === 'r-other').status, 'running');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).orphaned, true);
});
