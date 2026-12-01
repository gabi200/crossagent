import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setExact } from '../usage.mjs';

const WEEK_MIN = 7 * 24 * 60;

function newestSession(dir) {
  let best = null;
  const walk = (d) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) {
        try {
          const m = fs.statSync(p).mtimeMs;
          if (!best || m > best.m) best = { p, m };
        } catch { /* vanished */ }
      }
    }
  };
  walk(dir);
  return best?.p ?? null;
}

// Real Codex rollout lines look like
// {"type":"event_msg","payload":{"type":"token_count","info":{...},
//  "rate_limits":{"primary":{"used_percent":0.0,"window_minutes":43200,"resets_at":<epoch s>},"secondary":null,...}}}
// Windows are not always 5h/7d (a free plan reports one 30-day window), so a window of a week or
// more is reported as the 7d value; otherwise primary is 5h and secondary is 7d.
function mapLimits(rl) {
  const out = { percent5h: null, percent7d: null, resetsAt5h: null, resetsAt7d: null };
  for (const w of [rl.primary, rl.secondary]) {
    if (!w || typeof w.used_percent !== 'number') continue;
    const long = typeof w.window_minutes === 'number' && w.window_minutes >= WEEK_MIN;
    const k = long || (w === rl.secondary) ? '7d' : '5h';
    if (out[`percent${k}`] != null) continue;
    out[`percent${k}`] = w.used_percent;
    out[`resetsAt${k}`] = typeof w.resets_at === 'number' ? w.resets_at : null;
  }
  return out.percent5h == null && out.percent7d == null ? null : out;
}

export function readCodexRateLimits(sessionsDir = path.join(os.homedir(), '.codex', 'sessions')) {
  const file = newestSession(sessionsDir);
  if (!file) return null;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"token_count"')) continue;
    let o;
    try { o = JSON.parse(lines[i]); } catch { continue; }
    const rl = o?.type === 'event_msg' && o.payload?.type === 'token_count' ? o.payload.rate_limits : null;
    const mapped = rl && mapLimits(rl);
    if (mapped) return mapped;
  }
  return null;
}

export function syncCodex({ sessionsDir, env = process.env } = {}) {
  const limits = readCodexRateLimits(sessionsDir);
  if (limits) setExact('openai', limits, { env });
  return limits;
}
