import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ADAPTERS, TASK_PROMPT } from '../skills/crossagent/lib/harnesses/index.mjs';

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
    read: ['exec', '--json', '-m', 'm1', '-s', 'read-only', '--skip-git-repo-check', P],
    edit: ['exec', '--json', '-m', 'm1', '-s', 'workspace-write', '--skip-git-repo-check', P],
    full: ['exec', '--json', '-m', 'm1', '-s', 'danger-full-access', '--skip-git-repo-check', P],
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
    // The task body (quotes, newlines, 40k chars) lives in the file; argv only carries its path.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ca-task-'));
    const taskFile = path.join(dir, 'task.md');
    const body = 'say "hi"\n`rm -rf`\n$(x)\n\'q\'\n' + 'x'.repeat(40000);
    writeFileSync(taskFile, body);
    assert.ok(readFileSync(taskFile, 'utf8').length > 40000);
    for (const perm of ['read', 'edit', 'full']) {
      const { args } = a.buildCommand({ modelId: 'm1', taskFile, cwd: dir, permissions: perm });
      assert.ok(args.some((x) => x.includes(taskFile)), 'args reference the path');
      for (const arg of args) {
        assert.ok(arg.length <= 300, `arg too long: ${arg.length}`);
        assert.ok(!/[\r\n]/.test(arg));
        assert.ok(!arg.includes('rm -rf'));
      }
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

// Agent transcript text must never drive classification. Each case is a failed run
// (killed / segfault) whose reply mentions limit-ish and auth-ish words.
const NOISE = 'implement rate limiting: quota check, 429 handler, 401 -> /login redirect, usage limit page';
const TRANSCRIPTS = {
  claude: JSON.stringify({ type: 'result', is_error: false, result: NOISE, usage: { input_tokens: 1, output_tokens: 1 } }),
  gemini: JSON.stringify({ response: NOISE }),
  agy: JSON.stringify({ status: 'SUCCESS', response: NOISE }),
  codex: [
    JSON.stringify({ type: 'thread.started', thread_id: 't' }),
    JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: NOISE } }),
    JSON.stringify({ type: 'item.completed', item: { id: 'j', type: 'command_execution', aggregated_output: NOISE } }),
  ].join('\n'),
  opencode: [
    JSON.stringify({ type: 'step_start', part: {} }),
    JSON.stringify({ type: 'text', part: { text: NOISE } }),
  ].join('\n'),
};

for (const h of Object.keys(ADAPTERS)) {
  test(`${h}: failed run whose transcript mentions rate limit/quota/401 -> error`, () => {
    const r = ADAPTERS[h].parseResult({ stdout: TRANSCRIPTS[h], stderr: 'process killed by timeout', code: 137 });
    assert.equal(r.ok, false);
    assert.equal(r.failure, 'error');
    assert.equal(r.resetsAt, null);
  });
}

const OK_NOISE = {
  claude: JSON.stringify({ type: 'result', is_error: false, result: 'you hit the rate limit', usage: { input_tokens: 1, output_tokens: 3 } }),
  gemini: JSON.stringify({ response: 'you hit the rate limit', stats: { models: {} } }),
  agy: JSON.stringify({ status: 'SUCCESS', response: 'you hit the rate limit', usage: { input_tokens: 1, output_tokens: 3 } }),
  codex: [
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'you hit the rate limit (429, quota)' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 3 } }),
  ].join('\n'),
  opencode: [
    JSON.stringify({ type: 'text', part: { text: 'you hit the rate limit' } }),
    JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 3 }, cost: 0 } }),
  ].join('\n'),
};

for (const h of Object.keys(ADAPTERS)) {
  test(`${h}: exit 0 reply saying "you hit the rate limit" stays ok`, () => {
    const r = ADAPTERS[h].parseResult({ stdout: OK_NOISE[h], stderr: '', code: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.failure, null);
    assert.match(r.text, /rate limit/);
  });
}

const MODEL_FILE = { claude: 'model.json', gemini: 'model.json', agy: 'model.json', codex: 'model.jsonl', opencode: 'model.jsonl' };
for (const h of Object.keys(ADAPTERS)) {
  test(`${h}: model-rejection fixture -> model`, () => {
    const stderr = h === 'claude' ? fx('claude', 'model.stderr.txt') : '';
    const r = ADAPTERS[h].parseResult({ stdout: fx(h, MODEL_FILE[h]), stderr, code: 1 });
    assert.equal(r.ok, false);
    assert.equal(r.failure, 'model');
    assert.equal(r.resetsAt, null);
    assert.ok(r.detail && r.detail.length <= 200, `detail: ${r.detail}`);
  });

  test(`${h}: model text on stderr -> model; auth fixture still auth`, () => {
    assert.equal(ADAPTERS[h].parseResult({ stdout: '', stderr: fx(h, MODEL_FILE[h]), code: 1 }).failure, 'model');
    assert.equal(ADAPTERS[h].parseResult({ stdout: fx(h, 'auth.txt'), stderr: '', code: 1 }).failure, 'auth');
  });
}

test('classify: auth beats model, model beats limit', async () => {
  const { classify } = await import('../skills/crossagent/lib/harnesses/common.mjs');
  assert.equal(classify('401 Unauthorized; model not found'), 'auth');
  assert.equal(classify('model_not_found (429 too many requests)'), 'model');
  assert.equal(classify('ProviderModelNotFoundError: providerID=x modelID=y'), 'model');
  assert.equal(classify('unknown model: foo'), 'model');
  assert.equal(classify('invalid model foo'), 'model');
});

test('codex: model-rejection detail is the API message', () => {
  const r = ADAPTERS.codex.parseResult({ stdout: fx('codex', 'model.jsonl'), stderr: '', code: 1 });
  assert.match(r.detail, /gpt-6\.1-sol' model is not supported/);
});
