import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { stateDir } from './paths.mjs';

const GUARD_STALE_MS = 5000;

// ---- live children and signal cleanup (detached harness groups would otherwise outlive Ctrl-C)

export const live = new Set();
const liveRuns = new Map();
const interrupt = (code) => { markLiveRunsInterrupted(); killLiveChildren(); process.exit(code); };
const onSigint = () => interrupt(130);
const onSigterm = () => interrupt(143);
const onExit = () => killLiveChildren();

export function killTree(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  }
}

// Handlers are installed while any run is live (children only exist inside runs).
// `entry` is { record, save, onInterrupt? }; onInterrupt runs before the record is saved.
export function trackRun(runId, entry) {
  if (liveRuns.size === 0) {
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    process.on('exit', onExit);
  }
  liveRuns.set(runId, entry);
}

export function untrackRun(runId) {
  if (!liveRuns.delete(runId) || liveRuns.size) return;
  process.off('SIGINT', onSigint);
  process.off('SIGTERM', onSigterm);
  process.off('exit', onExit);
}

export function killLiveChildren() {
  for (const pid of live) killTree(pid);
}

export function markLiveRunsInterrupted() {
  for (const { record, save, onInterrupt } of liveRuns.values()) {
    Object.assign(record, { status: 'failed', interrupted: true, endedAt: Date.now() });
    try { onInterrupt?.(); } catch { /* best effort while exiting */ }
    try { save(); } catch { /* best effort while exiting */ }
  }
}

export const liveChildCount = () => live.size;

// True when `pid` is known to be gone (EPERM means it exists but belongs to someone else).
export function pidIsDead(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

// ---- write lock for writing runs outside git

function lockIsStale(lock) {
  let pid;
  try { pid = Number(fs.readFileSync(lock, 'utf8').trim()); } catch { return false; }
  if (!pid) {
    try { return Date.now() - fs.statSync(lock).mtimeMs > 60000; } catch { return false; }
  }
  return pidIsDead(pid);
}

// Stealing is serialised by a guard file and re-checked under it, so two waiters
// can never both remove a lock that one of them has just re-taken.
// A guard older than GUARD_STALE_MS was left by a crashed waiter and is removed.
function stealStale(lock) {
  const guard = `${lock}.steal`;
  try {
    fs.closeSync(fs.openSync(guard, 'wx'));
  } catch {
    try { if (Date.now() - fs.statSync(guard).mtimeMs > GUARD_STALE_MS) fs.unlinkSync(guard); } catch { /* stuck or gone */ }
    return;
  }
  try {
    if (lockIsStale(lock)) fs.unlinkSync(lock);
  } catch { /* lost the race */ } finally {
    try { fs.unlinkSync(guard); } catch { /* gone */ }
  }
}

export async function acquireWriteLock(projectDir, { timeoutMs, retryMs }) {
  const lock = path.join(stateDir(projectDir), 'write.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return () => { try { fs.unlinkSync(lock); } catch { /* gone */ } };
    } catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
    }
    if (lockIsStale(lock)) {
      stealStale(lock);
      if (!fs.existsSync(lock)) continue;
    }
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${lock}`);
    await new Promise((r) => setTimeout(r, retryMs));
  }
}
