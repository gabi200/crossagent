import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  composeRunHandoff, writeRunHandoff, writeOrchestratorHandoff,
  readOrchestratorHandoff, appendLog,
} from '../skills/crossagent/lib/handoff.mjs';

const base = {
  runId: 'r1', task: 'Build the thing', progress: '- [x] a\n- [ ] b',
  diff: 'diff --git a/x b/x\n+hi', outputTail: 'tail text', reason: 'limit',
  from: { modelKey: 'anthropic/sonnet', harness: 'claude' },
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ca-handoff-'));

test('run handoff has sections in order', () => {
  const md = composeRunHandoff(base);
  const heads = ['# Handoff: r1', '## Why', '## Original task', '## Progress so far',
    '## Changes made', '## Last output', '## Next step'];
  let last = -1;
  for (const h of heads) {
    const i = md.indexOf(h);
    assert.ok(i > last, `${h} out of order`);
    last = i;
  }
  assert.match(md, /Continue the original task from where the progress section stops\. Do not redo finished items\./);
  assert.match(md, /anthropic\/sonnet/);
});

test('missing progress says so', () => {
  const md = composeRunHandoff({ ...base, progress: null });
  assert.match(md, /_No progress file was written\._/);
});

test('long diff truncated with count', () => {
  const diff = Array.from({ length: 2500 }, (_, i) => `+line${i}`).join('\n');
  const md = composeRunHandoff({ ...base, diff });
  assert.match(md, /… 500 more lines/);
  assert.ok(md.includes('+line1999'));
  assert.ok(!md.includes('+line2000\n'));
});

test('diff containing backtick fences stays enclosed', () => {
  const md = composeRunHandoff({ ...base, diff: '+```js\n+x\n+```' });
  assert.match(md, /````diff\n/);
});

test('orchestrator handoff overwrites and round-trips', () => {
  const dir = tmp();
  assert.equal(readOrchestratorHandoff(dir), null);
  const p = writeOrchestratorHandoff(dir, { goal: 'G1', done: ['d1'], inProgress: ['p1'], next: ['n1'], openDecisions: ['o1'], runs: ['r1'] });
  assert.equal(p, path.join(dir, '.crossagent', 'handoff', 'orchestrator.md'));
  const first = readOrchestratorHandoff(dir);
  assert.match(first, /G1/);
  assert.match(first, /\d{4}-\d\d-\d\dT/);
  writeOrchestratorHandoff(dir, { goal: 'G2', done: [], inProgress: [], next: [], openDecisions: [], runs: [] });
  const second = readOrchestratorHandoff(dir);
  assert.match(second, /G2/);
  assert.ok(!second.includes('G1'));
});

test('writeRunHandoff writes to handoff/<runId>.md', () => {
  const dir = tmp();
  const p = writeRunHandoff(dir, 'r9', 'hello');
  assert.equal(p, path.join(dir, '.crossagent', 'handoff', 'r9.md'));
  assert.equal(fs.readFileSync(p, 'utf8'), 'hello');
});

test('appendLog appends, never truncates', () => {
  const dir = tmp();
  appendLog(dir, { kind: 'decision', text: 'one' });
  appendLog(dir, { kind: 'ruling', text: 'two' });
  const log = fs.readFileSync(path.join(dir, '.crossagent', 'log.md'), 'utf8');
  assert.match(log, /### \d{4}-\d\d-\d\dT[^\n]* decision\n+one/);
  assert.match(log, /### \S+ ruling\n+two/);
  assert.equal(log.match(/^### /gm).length, 2);
});
