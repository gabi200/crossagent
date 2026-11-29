import { TASK_PROMPT, parseJson, fail, resetFromDuration } from './common.mjs';

export const name = 'gemini';

const APPROVAL = { read: 'plan', edit: 'auto_edit', full: 'yolo' };

export function buildCommand({ modelId, taskFile, permissions }) {
  return {
    args: ['-p', TASK_PROMPT(taskFile), '-m', modelId, '-o', 'json', '--approval-mode', APPROVAL[permissions]],
    stdin: null,
  };
}

export function parseResult({ stdout, stderr, code }) {
  const j = parseJson(stdout);
  if (!j || j.error || code !== 0 || typeof j.response !== 'string') {
    const err = j ? `${j.error?.type ?? ''} ${j.error?.message ?? ''}\n${stderr}` : `${stdout}\n${stderr}`;
    return fail(err, resetFromDuration(err));
  }
  let inputTokens = 0;
  let outputTokens = 0;
  for (const m of Object.values(j.stats?.models ?? {})) {
    inputTokens += m.tokens?.input ?? 0;
    outputTokens += m.tokens?.candidates ?? 0;
  }
  return { ok: true, text: j.response, usage: { inputTokens, outputTokens, costUsd: null }, failure: null, resetsAt: null };
}
