// Shared helpers for harness adapters: failure classification and tolerant JSON parsing.

const AUTH = /unauthenticated|authentication[_ ]error|authentication (fails|failed|required)|invalid api key|api key.{0,40}invalid|not logged in|please (log|sign) ?in|\/login|\b401\b|unauthorized|missing bearer|set an auth method|ineligibletier|provider\.auth|permission_denied/i;
const LIMIT = /usage limit|usage_limit_reached|hit your limit|rate[ _-]?limit|quota|resource_exhausted|exhausted your capacity|too many requests|\b429\b/i;

// The CLI rejected the requested model id (unknown, or not available on this plan/account).
const MODEL = /model_not_found|model[ _]?not[ _]?found|providermodelnotfound|modelnotfounderror|unrecognized_model|issue with the selected model|model unavailable|invalid model|unknown model|not recognized as a known model|model is not supported|models\/\S+ is not found/i;

// Auth is checked first: an expired login must never be mistaken for a limit or a bad model.
export function classify(text) {
  if (AUTH.test(text)) return 'auth';
  if (MODEL.test(text)) return 'model';
  if (LIMIT.test(text)) return 'limit';
  return 'error';
}

// One short human-readable line for logs: the first line naming the failure, with a JSON
// error body unwrapped to its message.
function detailOf(text, failure) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pick = (failure === 'model' && lines.find((l) => MODEL.test(l))) || lines[0] || '';
  let out = pick;
  try {
    const j = JSON.parse(pick);
    out = j?.error?.message ?? j?.message ?? (typeof j?.error === 'string' ? j.error : pick);
  } catch { /* not json */ }
  out = String(out).replace(/\s+/g, ' ').trim();
  return out.length > 200 ? `${out.slice(0, 197)}...` : out;
}

export function parseJson(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch { /* fall through to loose parse */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)); } catch { /* not json */ }
  }
  return null;
}

export function parseJsonLines(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try { out.push(JSON.parse(t)); } catch { /* skip non-json line */ }
  }
  return out;
}

// "3h12m5s" style relative delay -> epoch ms, or null.
export function resetFromDuration(text, now = Date.now()) {
  const m = /reset(?:s)? (?:after|in) ((?:\d+h)?(?:\d+m)?(?:\d+(?:\.\d+)?s)?)/i.exec(text);
  if (!m || !m[1]) return null;
  const [, h, mi, s] = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(m[1]) ?? [];
  const secs = Number(h ?? 0) * 3600 + Number(mi ?? 0) * 60 + Number(s ?? 0);
  return secs > 0 ? now + Math.round(secs * 1000) : null;
}

export function fail(text, resetsAt = null, usage) {
  const failure = classify(text);
  return {
    ok: false,
    text: '',
    usage: usage ?? { inputTokens: 0, outputTokens: 0, costUsd: null },
    failure,
    resetsAt: failure === 'limit' ? resetsAt : null,
    detail: detailOf(text, failure),
  };
}

// Fixed one-liner: the task body never goes on argv, only this pointer to the task file.
export function TASK_PROMPT(taskFile) {
  return 'Read the task in ' + taskFile + ' and do it. Keep the progress file named there up to date.';
}
