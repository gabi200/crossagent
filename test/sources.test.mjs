import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readCodexRateLimits, syncCodex } from '../skills/crossagent/lib/sources/codex.mjs';
import { fetchDeepseekBalance } from '../skills/crossagent/lib/sources/deepseek.mjs';

const FWD = fileURLToPath(new URL('../skills/crossagent/statusline/forward.mjs', import.meta.url));
const FIX = (n) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ca-src-'));
const usageOf = (home) => JSON.parse(fs.readFileSync(path.join(home, 'usage.json'), 'utf8')).providers;

function putSession(root, day, name, content, mtime) {
  const dir = path.join(root, ...day.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, content);
  fs.utimesSync(f, mtime, mtime);
  return f;
}

test('codex reader picks newest file and last rate_limits entry', () => {
  const root = tmp();
  const fixture = fs.readFileSync(FIX('codex-session.jsonl'), 'utf8');
  const stale = fixture.replaceAll('42.5', '99');
  putSession(root, '2026/11/28', 'old.jsonl', stale, new Date(2026, 10, 28));
  putSession(root, '2026/11/29', 'new.jsonl', fixture, new Date(2026, 10, 29));
  assert.deepEqual(readCodexRateLimits(root), { percent5h: 42.5, percent7d: 12, resetsAt5h: 1900001000, resetsAt7d: 1900501000 });
});

test('codex reader handles a single long window and returns null with no sessions', () => {
  const root = tmp();
  assert.equal(readCodexRateLimits(root), null);
  assert.equal(readCodexRateLimits(path.join(root, 'missing')), null);
  const line = JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 7, window_minutes: 43200, resets_at: 5 }, secondary: null } } });
  putSession(root, '2026/11/29', 'a.jsonl', `garbage\n${line}\n`, new Date());
  assert.deepEqual(readCodexRateLimits(root), { percent5h: null, percent7d: 7, resetsAt5h: null, resetsAt7d: 5 });
});

test('syncCodex records exact openai usage', () => {
  const root = tmp();
  const home = tmp();
  putSession(root, '2026/11/29', 'a.jsonl', fs.readFileSync(FIX('codex-session.jsonl'), 'utf8'), new Date());
  assert.ok(syncCodex({ sessionsDir: root, env: { ...process.env, CROSSAGENT_HOME: home } }));
  assert.equal(usageOf(home).openai.exact.percent5h, 42.5);
  assert.equal(syncCodex({ sessionsDir: path.join(root, 'none'), env: { ...process.env, CROSSAGENT_HOME: home } }), null);
});

function forward(stdin, extraEnv = {}, home = tmp()) {
  const r = spawnSync(process.execPath, [FWD], { input: stdin, encoding: 'utf8', env: { ...process.env, CROSSAGENT_HOME: home, ...extraEnv } });
  return { ...r, home };
}

test('statusline forward records exact anthropic usage', () => {
  const r = forward(fs.readFileSync(FIX('statusline.json'), 'utf8'));
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'Claude 5h 23.5% · 7d 41.2%');
  const e = usageOf(r.home).anthropic.exact;
  assert.equal(e.percent5h, 23.5);
  assert.equal(e.resetsAt7d, 1900500000);
});

test('statusline forward tolerates missing rate_limits and garbage stdin (exit 0)', () => {
  for (const input of ['not json', '', '{"model":{}}', '{"rate_limits":{"five_hour":{"used_percentage":5}}}']) {
    const r = forward(input);
    assert.equal(r.status, 0, input);
    assert.equal(r.stderr, '');
  }
  const home = tmp();
  forward('not json', {}, home);
  assert.equal(fs.existsSync(path.join(home, 'usage.json')), false);
  assert.equal(usageOf(forward('{"rate_limits":{"five_hour":{"used_percentage":5}}}').home).anthropic.exact.percent5h, 5);
});

test('statusline chains previous command output', () => {
  const stdin = fs.readFileSync(FIX('statusline.json'), 'utf8');
  const cmd = `"${process.execPath}" -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log('chained '+JSON.parse(s).session_id))"`;
  const viaEnv = forward(stdin, { CROSSAGENT_CHAIN_COMMAND: cmd });
  assert.equal(viaEnv.stdout.trim(), 'chained synthetic');
  assert.equal(usageOf(viaEnv.home).anthropic.exact.percent5h, 23.5);
  const home = tmp();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ chain_command: cmd }));
  assert.equal(forward(stdin, {}, home).stdout.trim(), 'chained synthetic');
});

test('deepseek balance parses response', async () => {
  let seen;
  const fetchStub = async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => ({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '12.34', granted_balance: '0', topped_up_balance: '12.34' }] }) };
  };
  assert.deepEqual(await fetchDeepseekBalance({ apiKey: 'k', fetch: fetchStub }), { currency: 'USD', total: 12.34 });
  assert.equal(seen.url, 'https://api.deepseek.com/user/balance');
  assert.equal(seen.init.headers.Authorization, 'Bearer k');
  assert.equal(await fetchDeepseekBalance({ apiKey: '', fetch: fetchStub }), null);
  assert.equal(await fetchDeepseekBalance({ apiKey: 'k', fetch: async () => ({ ok: false, status: 401 }) }), null);
  assert.equal(await fetchDeepseekBalance({ apiKey: 'k', fetch: async () => { throw new Error('net'); } }), null);
});

test('deepseek balance aborts a hung request within the timeout', async () => {
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const t0 = Date.now();
  assert.equal(await fetchDeepseekBalance({ apiKey: 'k', fetch: hang, timeoutMs: 50 }), null);
  assert.ok(Date.now() - t0 < 1000);
});
