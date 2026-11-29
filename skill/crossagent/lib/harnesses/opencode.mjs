import { TASK_PROMPT, parseJsonLines, fail, resetFromDuration } from './common.mjs';

export const name = 'opencode';

// read uses the built-in read-only "plan" agent; edit is the default agent;
// full auto-approves every permission request.
const PERMS = { read: ['--agent', 'plan'], edit: [], full: ['--auto'] };

export function buildCommand({ modelId, taskFile, permissions }) {
  return {
    args: ['run', '-m', modelId, '--format', 'json', ...PERMS[permissions], TASK_PROMPT(taskFile)],
    stdin: null,
  };
}

export function parseResult({ stdout, stderr, code }) {
  const events = parseJsonLines(stdout);
  const all = `${stdout}\n${stderr}`;
  const errored = events.some((e) => e.type === 'error');
  const finished = events.some((e) => e.type === 'step_finish');
  if (errored || !finished || code !== 0) return fail(all, resetFromDuration(all));
  let text = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  for (const e of events) {
    if (e.type === 'text') text += e.part?.text ?? '';
    if (e.type === 'step_finish') {
      inputTokens += (e.part?.tokens?.input ?? 0) + (e.part?.tokens?.cache?.read ?? 0) + (e.part?.tokens?.cache?.write ?? 0);
      outputTokens += e.part?.tokens?.output ?? 0;
      cost += e.part?.cost ?? 0;
    }
  }
  return { ok: true, text, usage: { inputTokens, outputTokens, costUsd: cost }, failure: null, resetsAt: null };
}
