import { TASK_PROMPT, parseJsonLines, fail, resetFromDuration } from './common.mjs';

export const name = 'codex';

const SANDBOX = { read: 'read-only', edit: 'workspace-write', full: 'danger-full-access' };

export function buildCommand({ modelId, taskFile, permissions }) {
  return {
    args: ['exec', '--json', '-m', modelId, '-s', SANDBOX[permissions], '--skip-git-repo-check', TASK_PROMPT(taskFile)],
    stdin: null,
  };
}

function resetsAtOf(text, now = Date.now()) {
  const abs = /resets_at\\*"?\s*:\s*(\d{9,})/.exec(text);
  if (abs) return Number(abs[1]) * 1000;
  const rel = /resets_in_seconds\\*"?\s*:\s*(\d+)/.exec(text);
  if (rel) return now + Number(rel[1]) * 1000;
  return resetFromDuration(text, now);
}

export function parseResult({ stdout, stderr, code }) {
  const events = parseJsonLines(stdout);
  const done = events.find((e) => e.type === 'turn.completed');
  const failed = events.some((e) => e.type === 'turn.failed');
  let text = '';
  for (const e of events) {
    if (e.type === 'item.completed' && e.item?.type === 'agent_message') text = e.item.text ?? text;
  }
  if (!done || failed || code !== 0) {
    // Error events and turn.failed only; agent messages and tool output are never classified.
    const err = events
      .filter((e) => e.type === 'error' || e.type === 'turn.failed')
      .map((e) => (e.type === 'error' ? e.message : e.error?.message))
      .concat(stderr)
      .join('\n');
    return fail(err, resetsAtOf(err));
  }
  const u = done.usage ?? {};
  return {
    ok: true,
    text,
    usage: { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, costUsd: null },
    failure: null,
    resetsAt: null,
  };
}
