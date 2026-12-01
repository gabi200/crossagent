import { TASK_PROMPT, parseJson, fail, resetFromDuration } from './common.mjs';

export const name = 'agy';

// agy has --mode plan|accept-edits|auto; full uses the bypass flag.
const PERMS = {
  read: ['--mode', 'plan'],
  edit: ['--mode', 'accept-edits'],
  full: ['--dangerously-skip-permissions'],
};

export function buildCommand({ modelId, taskFile, permissions }) {
  return {
    args: ['--print', TASK_PROMPT(taskFile), '--model', modelId, '--output-format', 'json', ...PERMS[permissions]],
    stdin: null,
  };
}

export function parseResult({ stdout, stderr, code }) {
  const j = parseJson(stdout);
  if (!j || j.status !== 'SUCCESS' || code !== 0) {
    const err = j ? `${j.error ?? ''}\n${stderr}` : `${stdout}\n${stderr}`;
    return fail(err, resetFromDuration(err));
  }
  return {
    ok: true,
    text: String(j.response ?? '').trim(),
    usage: { inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0, costUsd: null },
    failure: null,
    resetsAt: null,
  };
}
