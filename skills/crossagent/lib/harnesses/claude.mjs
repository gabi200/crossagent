import { TASK_PROMPT, parseJson, fail } from './common.mjs';

export const name = 'claude';

const PERMS = {
  read: ['--permission-mode', 'plan'],
  edit: ['--permission-mode', 'acceptEdits'],
  full: ['--dangerously-skip-permissions'],
};

export function buildCommand({ modelId, taskFile, permissions }) {
  return {
    args: ['-p', TASK_PROMPT(taskFile), '--model', modelId, '--output-format', 'json', ...PERMS[permissions]],
    stdin: null,
  };
}

export function parseResult({ stdout, stderr, code }) {
  const j = parseJson(stdout);
  if (!j || typeof j !== 'object') return fail(`${stdout}\n${stderr}`);
  const u = j.usage ?? {};
  const usage = {
    inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    outputTokens: u.output_tokens ?? 0,
    costUsd: typeof j.total_cost_usd === 'number' ? j.total_cost_usd : null,
  };
  if (j.is_error || code !== 0) {
    // "Claude AI usage limit reached|<epoch seconds>"
    const m = /limit reached\|(\d{9,})/.exec(String(j.result ?? ''));
    // Only error-bearing fields are classified; a reply's text never is.
    const err = j.is_error ? [j.result, j.api_error_type, j.api_error_status, stderr] : [stderr];
    return fail(err.filter((x) => x != null).join('\n'), m && j.is_error ? Number(m[1]) * 1000 : null, usage);
  }
  return { ok: true, text: String(j.result ?? ''), usage, failure: null, resetsAt: null };
}
