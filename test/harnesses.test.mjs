import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ADAPTERS, TASK_PROMPT } from '../skill/crossagent/lib/harnesses/index.mjs';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'harnesses');
const fx = (h, f) => readFileSync(path.join(FIX, h, f), 'utf8');
const OK_FILE = { claude: 'ok.json', gemini: 'ok.json', agy: 'ok.json', codex: 'ok.jsonl', opencode: 'ok.jsonl' };
const TF = '/work/.crossagent/tasks/t1.md';
const P = TASK_PROMPT(TF);

const EXPECT = {
  claude: {
    read: ['-p', P, '--model', 'm1', '--output-format', 'json', '--permission-mode', 'plan'],
    edit: ['-p', P, '--model', 'm1', '--output-format', 'json', '--permission-mode', 'acceptEdits'],
    full: ['-p', P, '--model', 'm1', '--output-format', 'json', '--dangerously-skip-permissions'],
  },
  gemini: {
    read: ['-p', P, '-m', 'm1', '-o', 'json', '--approval-mode', 'plan'],
    edit: ['-p', P, '-m', 'm1', '-o', 'json', '--approval-mode', 'auto_edit'],
    full: ['-p', P, '-m', 'm1', '-o', 'json', '--approval-mode', 'yolo'],
  },
  agy: {
    read: ['--print', P, '--model', 'm1', '--output-format', 'json', '--mode', 'plan'],
    edit: ['--print', P, '--model', 'm1', '--output-format', 'json', '--mode', 'accept-edits'],
    full: ['--print', P, '--model', 'm1', '--output-format', 'json', '--dangerously-skip-permissions'],
  },
  codex: {
    read: ['exec', '--json', '-m', 'm1', '-s', 'read-only', P],
    edit: ['exec', '--json', '-m', 'm1', '-s', 'workspace-write', P],
    full: ['exec', '--json', '-m', 'm1', '-s', 'danger-full-access', P],
  },
  opencode: {
    read: ['run', '-m', 'm1', '--format', 'json', '--agent', 'plan', P],
    edit: ['run', '-m', 'm1', '--format', 'json', P],
    full: ['run', '-m', 'm1', '--format', 'json', '--auto', P],
  },
};

test('TASK_PROMPT text', () => {
  assert.equal(P, 'Read the task in ' + TF + ' and do it. Keep the progress file named there up to date.');
});

test('ADAPTERS has all five with matching names', () => {
  assert.deepEqual(Object.keys(ADAPTERS).sort(), ['agy', 'claude', 'codex', 'gemini', 'opencode']);
  for (const [k, a] of Object.entries(ADAPTERS)) assert.equal(a.name, k);
});

for (const [h, a] of Object.entries(ADAPTERS)) {
  test(`${h}: builds expected args`, () => {
    for (const perm of ['read', 'edit', 'full']) {
      const c = a.buildCommand({ modelId: 'm1', taskFile: TF, cwd: '/work', permissions: perm });
      assert.deepEqual(c.args, EXPECT[h][perm], perm);
      assert.equal(c.stdin, null);
    }
  });

  test(`${h}: prompt is a fixed one-liner`, () => {
    // The task body (quotes, newlines, 40k chars) lives in the file, never in argv.
    const nasty = 'say "hi"\n`rm -rf`\n$(x)\n' + 'x'.repeat(40000);
    assert.ok(nasty.length > 40000);
    const { args } = a.buildCommand({ modelId: 'm1', taskFile: TF, cwd: '/work', permissions: 'edit' });
    for (const arg of args) {
      assert.ok(arg.length <= 300, `arg too long: ${arg.length}`);
      assert.ok(!/[\r\n]/.test(arg));
    }
  });

  test(`${h}: parses ok fixture`, () => {
    const r = a.parseResult({ stdout: fx(h, OK_FILE[h]), stderr: '', code: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.failure, null);
    assert.match(r.text, /OK/);
    assert.ok(r.usage.outputTokens > 0);
    assert.ok(r.usage.inputTokens > 0);
  });

  test(`${h}: limit fixture -> limit`, () => {
    const r = a.parseResult({ stdout: fx(h, 'limit.txt'), stderr: '', code: 1 });
    assert.equal(r.ok, false);
    assert.equal(r.failure, 'limit');
  });

  test(`${h}: auth fixture -> auth, not limit`, () => {
    const r = a.parseResult({ stdout: fx(h, 'auth.txt'), stderr: '', code: 1 });
    assert.equal(r.ok, false);
    assert.equal(r.failure, 'auth');
    assert.equal(r.resetsAt, null);
  });

  test(`${h}: auth text on stderr -> auth`, () => {
    const r = a.parseResult({ stdout: '', stderr: fx(h, 'auth.txt'), code: 1 });
    assert.equal(r.failure, 'auth');
  });

  test(`${h}: nonzero exit with unknown text -> error`, () => {
    const r = a.parseResult({ stdout: '', stderr: 'segmentation fault, core dumped', code: 139 });
    assert.equal(r.ok, false);
    assert.equal(r.failure, 'error');
    assert.equal(r.resetsAt, null);
  });

  test(`${h}: ok fixture with nonzero exit is not ok`, () => {
    const r = a.parseResult({ stdout: fx(h, OK_FILE[h]), stderr: '', code: 2 });
    assert.equal(r.ok, false);
  });
}

test('claude: limit parses resetsAt epoch seconds into ms', () => {
  const r = ADAPTERS.claude.parseResult({ stdout: fx('claude', 'limit.txt'), stderr: '', code: 1 });
  assert.equal(r.resetsAt, 1795996800 * 1000);
});

test('claude: ok fixture usage and cost', () => {
  const r = ADAPTERS.claude.parseResult({ stdout: fx('claude', 'ok.json'), stderr: '', code: 0 });
  assert.equal(r.text, 'OK');
  assert.equal(r.usage.outputTokens, 4);
  assert.ok(r.usage.costUsd > 0);
});

test('codex: limit parses resets_at seconds into ms', () => {
  const r = ADAPTERS.codex.parseResult({ stdout: fx('codex', 'limit.txt'), stderr: '', code: 1 });
  assert.equal(r.resetsAt, 1795996800 * 1000);
});

test('codex: config-warning error items do not fail an ok run', () => {
  const r = ADAPTERS.codex.parseResult({ stdout: fx('codex', 'ok.jsonl'), stderr: '', code: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'OK');
});

test('gemini: limit parses relative reset into ms', () => {
  const before = Date.now();
  const r = ADAPTERS.gemini.parseResult({ stdout: '', stderr: fx('gemini', 'limit.txt'), code: 1 });
  const want = (3 * 3600 + 12 * 60 + 5) * 1000;
  assert.ok(r.resetsAt >= before + want && r.resetsAt <= Date.now() + want);
});

test('agy: limit parses relative reset into ms', () => {
  const before = Date.now();
  const r = ADAPTERS.agy.parseResult({ stdout: fx('agy', 'limit.txt'), stderr: '', code: 1 });
  assert.ok(r.resetsAt >= before + 5400000 && r.resetsAt <= Date.now() + 5400000);
});

test('opencode: ok fixture reports cost', () => {
  const r = ADAPTERS.opencode.parseResult({ stdout: fx('opencode', 'ok.jsonl'), stderr: '', code: 0 });
  assert.ok(r.usage.costUsd > 0);
});

test('opencode: exit 0 with an error event is a failure', () => {
  const r = ADAPTERS.opencode.parseResult({ stdout: fx('opencode', 'auth.txt'), stderr: '', code: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.failure, 'auth');
});
