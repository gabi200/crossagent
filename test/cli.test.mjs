import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { main, SUBCOMMANDS } from '../skills/crossagent/lib/cli.mjs';
import { setExact, markExhausted } from '../skills/crossagent/lib/usage.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function setup({ deps = {}, env = {} } = {}) {
  const cwd = tmp('ca-cli-');
  const home = tmp('ca-clihome-');
  const out = [];
  const err = [];
  const e = { CROSSAGENT_HOME: path.join(home, '.crossagent'), PATH: process.env.PATH, ...env };
  const run = async (...argv) => {
    out.length = 0; err.length = 0;
    const code = await main(argv, {
      stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) },
      cwd, env: e, deps: { home, syncCodex: () => null, ...deps },
    });
    return { code, out: out.join(''), err: err.join('') };
  };
  return { cwd, home, env: e, run };
}

const seed = (cwd, harnesses, config) => {
  const s = path.join(cwd, '.crossagent');
  fs.mkdirSync(s, { recursive: true });
  fs.writeFileSync(path.join(s, 'harnesses.json'), JSON.stringify(harnesses.map((name) => ({ name, path: 'x', version: '1' }))));
  if (config) fs.writeFileSync(path.join(s, 'config.json'), JSON.stringify(config));
};

test('SUBCOMMANDS lists every subcommand', () => {
  for (const c of ['detect', 'config', 'route', 'brainstorm-seats', 'run', 'status', 'usage', 'handoff', 'log', 'install', 'install-statusline']) {
    assert.ok(SUBCOMMANDS.includes(c), c);
  }
});

test('unknown subcommand prints usage on stderr, exit 1', async () => {
  const t = setup();
  const r = await t.run('bogus');
  assert.equal(r.code, 1);
  assert.match(r.err, /usage/i);
  assert.equal(r.out, '');
});

test('detect writes harnesses.json and prints a table', async () => {
  const t = setup({ deps: { detectHarnesses: async () => [{ name: 'claude', path: '/bin/claude', version: '2.0' }] } });
  const r = await t.run('detect');
  assert.equal(r.code, 0);
  assert.match(r.out, /claude\s+2\.0\s+\/bin\/claude/);
  const saved = JSON.parse(fs.readFileSync(path.join(t.cwd, '.crossagent', 'harnesses.json'), 'utf8'));
  assert.equal(saved[0].name, 'claude');
  const j = await t.run('detect', '--json');
  assert.equal(JSON.parse(j.out).harnesses[0].name, 'claude');
});

test('config set/get/allow/deny', async () => {
  const t = setup();
  assert.equal((await t.run('config', 'set', 'warn_at', '70')).code, 0);
  assert.equal(JSON.parse((await t.run('config', 'get', '--json')).out).config.warn_at, 70);
  const refused = await t.run('config', 'set', 'deepseek_budget.amount_usd', '5');
  assert.equal(refused.code, 1);
  assert.match(refused.err, /global-only/);
  assert.equal((await t.run('config', 'set', 'deepseek_budget.amount_usd', '5', '--global')).code, 0);
  assert.equal(JSON.parse((await t.run('config', 'get', 'deepseek_budget', '--json')).out).value.amount_usd, 5);
  assert.equal((await t.run('config', 'set', 'chain_command', '"echo hi"', '--global')).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.env.CROSSAGENT_HOME, 'config.json'), 'utf8')).chain_command, 'echo hi');
  assert.equal((await t.run('config', 'allow', 'claude-sonnet-5.5', 'claude-haiku-5.5')).code, 0);
  assert.deepEqual(JSON.parse((await t.run('config', 'get', 'allowed_models', '--json')).out).value, ['claude-sonnet-5.5', 'claude-haiku-5.5']);
  assert.equal((await t.run('config', 'deny', 'claude-haiku-5.5')).code, 0);
  assert.deepEqual(JSON.parse((await t.run('config', 'get', 'allowed_models', '--json')).out).value, ['claude-sonnet-5.5']);
  const bad = await t.run('config', 'allow', 'no-such-model');
  assert.equal(bad.code, 1);
  assert.match(bad.err, /no-such-model/);
});

test('route prints model via harness, exit 2 when nothing eligible', async () => {
  const t = setup();
  seed(t.cwd, ['claude'], { allowed_models: ['claude-sonnet-5.5'] });
  const r = await t.run('route', '--type', 'coding');
  assert.equal(r.code, 0);
  assert.match(r.out, /^claude-sonnet-5\.5 via claude\s*$/m);
  assert.equal(JSON.parse((await t.run('route', '--type', 'coding', '--json')).out).route.harness, 'claude');
  const none = await t.run('route', '--type', 'coding', '--tier', '3');
  assert.equal(none.code, 2);
  assert.equal(JSON.parse((await t.run('route', '--type', 'coding', '--tier', '3', '--json')).out).route, null);
  const deg = await t.run('route', '--type', 'coding', '--exclude-provider', 'anthropic');
  assert.match(deg.out, /\(degraded\)/);
});

test('brainstorm-seats prints one line per seat', async () => {
  const t = setup();
  seed(t.cwd, ['claude', 'gemini'], { allowed_models: ['claude-opus-5.5', 'claude-sonnet-5.5', 'gemini-4-neon', 'gemini-4-carbon'] });
  const r = await t.run('brainstorm-seats', '--n', '2');
  assert.equal(r.code, 0);
  const lines = r.out.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], / via /);
  assert.equal(JSON.parse((await t.run('brainstorm-seats', '--n', '2', '--json')).out).seats.length, 2);
});

test('run passes options to runTask and prints runId and status', async () => {
  let got;
  const t = setup({ deps: { runTask: async (o) => { got = o; return { runId: 'r1', status: 'done', modelKey: 'm', harness: 'h', outputFile: '/o.md' }; } } });
  fs.writeFileSync(path.join(t.cwd, 'task.md'), 'do the thing');
  const r = await t.run('run', '--task', 'task.md', '--type', 'coding', '--tier', '2', '--model', 'm', '--exclude-provider', 'google', '--writes', '--wait');
  assert.equal(r.code, 0);
  assert.match(r.out, /^r1$/m);
  assert.match(r.out, /status: done/);
  assert.equal(got.taskText, 'do the thing');
  assert.equal(got.type, 'coding');
  assert.equal(got.tier, 2);
  assert.equal(got.modelKey, 'm');
  assert.equal(got.excludeProvider, 'google');
  assert.equal(got.writes, true);
  assert.equal(got.projectDir, t.cwd);
  assert.equal(JSON.parse((await t.run('run', '--task', 'task.md', '--type', 'coding', '--json', '--wait')).out).run.runId, 'r1');
});

test('run exit codes: failed 1, handed-off 3, missing task file 1', async () => {
  let status = 'failed';
  const t = setup({ deps: { runTask: async () => ({ runId: 'r', status }) } });
  fs.writeFileSync(path.join(t.cwd, 'task.md'), 'x');
  assert.equal((await t.run('run', '--task', 'task.md', '--type', 'coding', '--wait')).code, 1);
  status = 'handed-off';
  assert.equal((await t.run('run', '--task', 'task.md', '--type', 'coding', '--wait')).code, 3);
  const miss = await t.run('run', '--task', 'nope.md', '--type', 'coding');
  assert.equal(miss.code, 1);
  assert.match(miss.err, /nope\.md/);
});

test('C1: run dispatches in the background by default and prints the runId immediately', async () => {
  let call;
  let ran = false;
  const t = setup({ deps: { spawnBackground: (c) => { call = c; return { pid: 4242 }; }, runTask: async () => { ran = true; return {}; } } });
  fs.writeFileSync(path.join(t.cwd, 'task.md'), 'x');
  const r = await t.run('run', '--task', 'task.md', '--type', 'coding', '--writes');
  assert.equal(r.code, 0);
  assert.equal(ran, false);
  const id = r.out.trim();
  assert.match(id, /^\d{8}-\d{6}-[0-9a-f]{4}$/);
  assert.equal(call.cwd, t.cwd);
  assert.ok(call.args.includes('run') && call.args.includes('--writes') && call.args.includes('--wait'));
  assert.ok(!call.args.includes('--background'));
  assert.equal(call.args[call.args.indexOf('--run-id') + 1], id);
  assert.ok(path.isAbsolute(call.args[call.args.indexOf('--task') + 1]));
  const meta = JSON.parse(fs.readFileSync(path.join(t.cwd, '.crossagent', 'runs', id, 'meta.json'), 'utf8'));
  assert.equal(meta.status, 'running');
  assert.equal(meta.pid, 4242);
  assert.equal(meta.hostname, os.hostname());
  assert.equal((await t.run('run', '--task', 'task.md', '--type', 'coding', '--background')).code, 0);
  assert.equal(ran, false);
  assert.equal(JSON.parse((await t.run('run', '--task', 'task.md', '--type', 'coding', '--json')).out).background, true);
});

test('C1: a real background run detaches, records its pid and reaches a terminal status', async () => {
  const t = setup();
  fs.mkdirSync(t.env.CROSSAGENT_HOME, { recursive: true });
  fs.writeFileSync(path.join(t.env.CROSSAGENT_HOME, 'harnesses.json'), '[]');
  fs.writeFileSync(path.join(t.cwd, 'task.md'), 'x');
  const r = await t.run('run', '--task', 'task.md', '--type', 'coding');
  assert.equal(r.code, 0);
  const id = r.out.trim();
  let run;
  for (let i = 0; i < 200; i++) {
    run = JSON.parse((await t.run('status', id, '--json')).out).run;
    if (run.status !== 'running') break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(run.status, 'failed');
  assert.equal(typeof run.pid, 'number');
  assert.equal(run.orphaned, undefined);
});

test('I4: status shows a dead background run as failed (orphaned)', async () => {
  const t = setup();
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const dir = path.join(t.cwd, '.crossagent', 'runs', 'r8');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ runId: 'r8', status: 'running', pid: dead, hostname: os.hostname(), attempts: [] }));
  assert.match((await t.run('status')).out, /r8\s+failed \(orphaned\)/);
  assert.match((await t.run('status', 'r8')).out, /r8\s+failed \(orphaned\)/);
});

test('run with nothing eligible fails through the real engine', async () => {
  const t = setup();
  fs.writeFileSync(path.join(t.cwd, 'task.md'), 'x');
  const r = await t.run('run', '--task', 'task.md', '--type', 'coding', '--wait');
  assert.equal(r.code, 1);
  assert.match(r.out, /status: failed/);
});

test('status lists runs and shows one', async () => {
  const t = setup({ deps: { runTask: async () => ({}) } });
  const dir = path.join(t.cwd, '.crossagent', 'runs', 'r9');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ runId: 'r9', status: 'done', modelKey: 'm', harness: 'h', attempts: [] }));
  const all = await t.run('status');
  assert.match(all.out, /r9\s+done/);
  assert.equal(JSON.parse((await t.run('status', '--json')).out).runs.length, 1);
  assert.equal(JSON.parse((await t.run('status', 'r9', '--json')).out).run.status, 'done');
  assert.equal((await t.run('status', 'nope')).code, 1);
});

test('usage shows markers, syncs codex, skips deepseek without key', async () => {
  let synced = 0;
  let fetched = 0;
  const t = setup({ deps: { syncCodex: () => { synced++; }, fetchDeepseekBalance: async () => { fetched++; return null; } } });
  setExact('anthropic', { percent5h: 85, resetsAt5h: Math.floor(Date.now() / 1000) + 3600 }, { env: t.env });
  setExact('openai', { percent5h: 97, resetsAt5h: Math.floor(Date.now() / 1000) + 3600 }, { env: t.env });
  const r = await t.run('usage');
  assert.equal(r.code, 0);
  assert.equal(synced, 1);
  assert.equal(fetched, 0);
  assert.match(r.out, /anthropic\s+85%\s+exact.*WARN/);
  assert.match(r.out, /openai\s+97%\s+exact.*HANDOFF/);
  const j = JSON.parse((await t.run('usage', '--json')).out);
  assert.equal(j.providers.anthropic.percent, 85);
});

test('usage: codex sync error is a note, deepseek balance shown with key', async () => {
  const t = setup({
    env: { DEEPSEEK_API_KEY: 'k' },
    deps: { syncCodex: () => { throw new Error('boom'); }, fetchDeepseekBalance: async () => ({ currency: 'USD', total: 4.2 }) },
  });
  const r = await t.run('usage');
  assert.equal(r.code, 0);
  assert.match(r.out, /codex.*boom/i);
  assert.match(r.out, /4\.2.*USD|USD.*4\.2/);
  markExhausted('google', Date.now() + 60000, { env: t.env });
  assert.match((await t.run('usage')).out, /google.*EXHAUSTED/);
});

test('handoff write and read', async () => {
  const t = setup();
  assert.equal((await t.run('handoff', 'read')).code, 1);
  const f = path.join(t.cwd, 'h.json');
  fs.writeFileSync(f, JSON.stringify({ goal: 'ship it', done: ['a'], next: ['b'] }));
  const w = await t.run('handoff', 'write', '--from-json', f);
  assert.equal(w.code, 0);
  const r = await t.run('handoff', 'read');
  assert.equal(r.code, 0);
  assert.match(r.out, /ship it/);
  assert.match(JSON.parse((await t.run('handoff', 'read', '--json')).out).content, /ship it/);
});

test('log appends to the decision log', async () => {
  const t = setup();
  const r = await t.run('log', '--kind', 'decision', '--text', 'chose X');
  assert.equal(r.code, 0);
  assert.match(fs.readFileSync(path.join(t.cwd, '.crossagent', 'log.md'), 'utf8'), /decision\n\nchose X/);
  assert.equal((await t.run('log', '--kind', 'x')).code, 1);
});

test('install and install-statusline dispatch to the injected installers', async () => {
  const calls = [];
  const t = setup({ deps: {
    installSkills: (o) => { calls.push(['skills', o]); return [{ harness: 'claude', target: '/t', status: 'dry-run' }]; },
    installStatusline: (o) => { calls.push(['sl', o]); return { settings: '/s', backup: '/b', chained: null, command: 'c' }; },
  } });
  const r = await t.run('install', '--harness', 'claude', '--harness', 'codex', '--dry-run');
  assert.equal(r.code, 0);
  assert.deepEqual(calls[0][1].harnesses, ['claude', 'codex']);
  assert.equal(calls[0][1].dryRun, true);
  assert.match(r.out, /claude.*\/t/);
  assert.equal((await t.run('install-statusline')).code, 0);
  assert.equal(calls[1][0], 'sl');
});

test('install exits 1 when a target is refused', async () => {
  const t = setup({ deps: { installSkills: () => [{ harness: 'claude', target: '/t', status: 'refused', message: 'foreign' }] } });
  assert.equal((await t.run('install')).code, 1);
});

test('R21: route --exclude-model is repeatable and skips those models', async () => {
  const t = setup();
  seed(t.cwd, ['claude'], { allowed_models: ['claude-opus-5.5', 'claude-sonnet-5.5', 'claude-haiku-5.5'] });
  const r = await t.run('route', '--type', 'review', '--exclude-model', 'claude-opus-5.5');
  assert.equal(r.code, 0);
  assert.match(r.out, /^claude-sonnet-5\.5 via claude/m);
  const two = await t.run('route', '--type', 'review', '--exclude-model', 'claude-opus-5.5', '--exclude-model', 'claude-sonnet-5.5', '--json');
  assert.notEqual(JSON.parse(two.out).route?.modelKey, 'claude-sonnet-5.5');
});

test('R21: run --exclude-model reaches runTask and background args', async () => {
  let got;
  let bg;
  const t = setup({ deps: {
    runTask: async (o) => { got = o; return { runId: 'r1', status: 'done' }; },
    spawnBackground: (o) => { bg = o; },
  } });
  fs.writeFileSync(path.join(t.cwd, 'task.md'), 'x');
  assert.equal((await t.run('run', '--task', 'task.md', '--type', 'review', '--exclude-model', 'a', '--exclude-model', 'b', '--wait')).code, 0);
  assert.deepEqual(got.excludeModels, ['a', 'b']);
  await t.run('run', '--task', 'task.md', '--type', 'coding', '--wait');
  assert.deepEqual(got.excludeModels, []);
  assert.equal((await t.run('run', '--task', 'task.md', '--type', 'review', '--exclude-model', 'a', '--background')).code, 0);
  const i = bg.args.indexOf('--exclude-model');
  assert.ok(i > 0);
  assert.equal(bg.args[i + 1], 'a');
});
