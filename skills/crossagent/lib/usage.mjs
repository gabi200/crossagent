import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from './paths.mjs';
import { readJson, writeJsonAtomic } from './fsutil.mjs';

const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 30000;
const KEEP_DAYS = 62;

function usageFile(env) {
  return path.join(homeDir(env), 'usage.json');
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Removing a stale lock is serialized by a second short-lived lock, and the age is
// re-checked while holding it, so a waiter can never delete a lock another waiter just took.
function stealStale(lock) {
  const guard = `${lock}.steal`;
  let fd;
  try {
    fd = fs.openSync(guard, 'wx');
  } catch {
    try {
      if (Date.now() - fs.statSync(guard).mtimeMs > LOCK_STALE_MS) fs.unlinkSync(guard);
    } catch { /* guard gone */ }
    return false;
  }
  try {
    fs.closeSync(fd);
    if (Date.now() - fs.statSync(lock).mtimeMs <= LOCK_STALE_MS) return false;
    fs.unlinkSync(lock);
    return true;
  } catch {
    return false;
  } finally {
    try { fs.unlinkSync(guard); } catch { /* already gone */ }
  }
}

function withLock(file, fn) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
      if (stealStale(lock)) continue;
      if (Date.now() - start > LOCK_TIMEOUT_MS) throw new Error(`timed out waiting for ${lock}`);
      sleepSync(LOCK_RETRY_MS);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.unlinkSync(lock); } catch { /* already gone */ }
  }
}

function update(env, mutate) {
  const file = usageFile(env);
  withLock(file, () => {
    const data = readJson(file, { providers: {} });
    if (!data || typeof data !== 'object' || typeof data.providers !== 'object' || !data.providers) data.providers = {};
    mutate(data.providers);
    writeJsonAtomic(file, data);
  });
}

function entry(providers, name) {
  const p = providers[name] ||= {};
  p.tokens ||= 0;
  p.days ||= {};
  return p;
}

function dayKey(now) {
  const d = new Date(now);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function recordRun(provider, { inputTokens = 0, outputTokens = 0, costUsd = 0, requests = 1 } = {}, { env = process.env, now = Date.now() } = {}) {
  update(env, providers => {
    const p = entry(providers, provider);
    p.tokens += inputTokens + outputTokens;
    const key = dayKey(now);
    const day = p.days[key] ||= { requests: 0, costUsd: 0 };
    day.requests += requests;
    day.costUsd += costUsd;
    const keys = Object.keys(p.days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete p.days[k];
  });
}

export function setExact(provider, { percent5h, percent7d, resetsAt5h, resetsAt7d } = {}, { env = process.env } = {}) {
  update(env, providers => {
    const p = entry(providers, provider);
    const exact = { tokens_at_exact: p.tokens };
    if (percent5h != null) Object.assign(exact, { percent5h, resetsAt5h: resetsAt5h ?? null });
    if (percent7d != null) Object.assign(exact, { percent7d, resetsAt7d: resetsAt7d ?? null });
    p.prev_exact = p.exact ? { percent: maxPercent(p.exact), tokens: p.exact.tokens_at_exact } : p.prev_exact;
    p.exact = exact;
  });
}

export function markExhausted(provider, untilEpochMs, { env = process.env } = {}) {
  update(env, providers => {
    entry(providers, provider).exhausted_until = untilEpochMs;
  });
}

function maxPercent(exact) {
  const vals = [exact.percent5h, exact.percent7d].filter(v => typeof v === 'number');
  return vals.length ? Math.max(...vals) : null;
}

function exactStatus(p, now) {
  const e = p.exact;
  if (!e) return null;
  const live = [];
  for (const w of ['5h', '7d']) {
    const pct = e[`percent${w}`];
    if (typeof pct !== 'number') continue;
    const resets = e[`resetsAt${w}`];
    if (resets != null && resets * 1000 <= now) continue;
    live.push({ pct, resetsMs: resets != null ? resets * 1000 : null });
  }
  if (!live.length) return null;
  let percent = Math.max(...live.map(w => w.pct));
  const prev = p.prev_exact;
  if (prev && prev.percent != null) {
    const cur = maxPercent(e);
    const dPct = cur - prev.percent;
    const dTok = e.tokens_at_exact - prev.tokens;
    if (dPct > 0 && dTok > 0) {
      percent += Math.max(0, p.tokens - e.tokens_at_exact) / (dTok / dPct);
    }
  }
  const resets = live.map(w => w.resetsMs).filter(v => v != null);
  return { percent, resetsAt: resets.length ? Math.min(...resets) : null };
}

function round(n) {
  return Math.round(n * 100) / 100;
}

export function providerStatus(provider, config, { env = process.env, now = Date.now() } = {}) {
  const data = readJson(usageFile(env), { providers: {} });
  const p = data?.providers?.[provider] || {};
  let percent = null;
  let fidelity = 'unknown';
  let resetsAt = null;
  const today = dayKey(now);

  if (provider === 'anthropic' || provider === 'openai') {
    const ex = exactStatus(p, now);
    if (ex) {
      percent = ex.percent;
      resetsAt = ex.resetsAt;
      fidelity = 'exact';
    }
  } else if (provider === 'google') {
    const cap = config.google_daily_cap;
    if (cap > 0) {
      percent = ((p.days?.[today]?.requests || 0) / cap) * 100;
      fidelity = 'estimated';
      const d = new Date(now);
      resetsAt = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    }
  } else if (provider === 'deepseek') {
    const { amount_usd: amount, period } = config.deepseek_budget || {};
    if (amount > 0) {
      const prefix = period === 'day' ? today : today.slice(0, 7);
      let spend = 0;
      for (const [k, v] of Object.entries(p.days || {})) if (k.startsWith(prefix)) spend += v.costUsd || 0;
      percent = (spend / amount) * 100;
      fidelity = 'spend';
    }
  }

  if (percent != null) percent = round(percent);
  const exhausted = typeof p.exhausted_until === 'number' && p.exhausted_until > now;
  if (exhausted) resetsAt = p.exhausted_until;
  return { percent, fidelity, exhausted, resetsAt, warn: percent != null && percent >= config.warn_at };
}

export function allStatus(config, opts = {}) {
  const out = {};
  for (const name of ['anthropic', 'google', 'openai', 'deepseek']) out[name] = providerStatus(name, config, opts);
  return out;
}
