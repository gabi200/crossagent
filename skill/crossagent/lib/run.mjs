import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadConfig } from './config.mjs';
import { stateDir } from './paths.mjs';
import { readJson, writeJsonAtomic } from './fsutil.mjs';
import { loadRouting } from './models.mjs';
import { route } from './route.mjs';
import { recordRun, markExhausted, providerStatus, allStatus } from './usage.mjs';
import { ADAPTERS } from './harnesses/index.mjs';
import { readHarnesses } from './detect.mjs';
import { spawnHarness } from './spawn.mjs';
import { composeRunHandoff, writeRunHandoff, appendLog } from './handoff.mjs';
import { isGitRepo, createWorktree, worktreeDiff } from './worktree.mjs';

const POLL_MS = 30000;
const LOCK_WAIT_MS = 30 * 60 * 1000;
const LOCK_RETRY_MS = 500;
const OUTPUT_TAIL_LINES = 60;

// ---- live children and signal cleanup (detached harness groups would otherwise outlive Ctrl-C)

const live = new Set();
const onSigint = () => { killLiveChildren(); process.exit(130); };
const onSigterm = () => { killLiveChildren(); process.exit(143); };
const onExit = () => killLiveChildren();

function killTree(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  }
}

function track(child) {
  if (!child.pid) return;
  if (live.size === 0) {
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    process.on('exit', onExit);
  }
  live.add(child.pid);
}

function untrack(child) {
  if (!live.delete(child.pid) || live.size) return;
  process.off('SIGINT', onSigint);
  process.off('SIGTERM', onSigterm);
  process.off('exit', onExit);
}

export function killLiveChildren() {
  for (const pid of live) killTree(pid);
}

export const liveChildCount = () => live.size;

// ---- write lock for writing runs outside git

function lockIsStale(lock) {
  let pid;
  try { pid = Number(fs.readFileSync(lock, 'utf8').trim()); } catch { return false; }
  if (!pid) {
    try { return Date.now() - fs.statSync(lock).mtimeMs > 60000; } catch { return false; }
  }
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

// Stealing is serialised by a guard file and re-checked under it, so two waiters
// can never both remove a lock that one of them has just re-taken.
function stealStale(lock) {
  const guard = `${lock}.steal`;
  try { fs.closeSync(fs.openSync(guard, 'wx')); } catch { return false; }
  try {
    if (lockIsStale(lock)) fs.unlinkSync(lock);
  } catch { /* lost the race */ } finally {
    try { fs.unlinkSync(guard); } catch { /* gone */ }
  }
}

async function acquireWriteLock(projectDir, { timeoutMs, retryMs }) {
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
    if (lockIsStale(lock)) { stealStale(lock); continue; }
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${lock}`);
    await new Promise((r) => setTimeout(r, retryMs));
  }
}

// ---- helpers

function makeRunId(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

function writeTask(file, text, progressFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text.replace(/\s*$/, '')}\n\n---\n\n## Progress file\n\n` +
    `Keep \`${progressFile}\` current while you work, as three Markdown lists under the headings ` +
    `Done, Doing and Next. Update it after every step: if you are cut off, another model resumes from it.\n`);
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const tail = (text) => String(text ?? '').replace(/\s+$/, '').split(/\r?\n/).slice(-OUTPUT_TAIL_LINES).join('\n');

function deepseekOverBudget(config, st) {
  const amount = config.deepseek_budget?.amount_usd;
  if (!(amount > 0)) return false;
  const spend = ((st?.percent ?? 0) / 100) * amount;
  return spend + (config.deepseek_run_cap_usd ?? 0) > amount;
}

function pickRoute({ pinned, type, tier, excludeProvider, excludeModels, routing, config, status, installed }) {
  const base = { excludeProvider, excludeModels, routing, config, status, installedHarnesses: installed };
  if (pinned && !excludeModels.includes(pinned) && routing.models[pinned]) {
    const r = route({ ...base, type: '__pinned', tier: 1, routing: { ...routing, types: { __pinned: [pinned] } } });
    if (r) return r;
  }
  return type ? route({ ...base, type, tier }) : null;
}

async function runAttempt({ pick, adapter, harnessPath, taskFile, cwd, config, env, now, spawnFn, pollMs, timeoutMs }) {
  const { args, stdin } = adapter.buildCommand({ modelId: pick.modelId, taskFile, cwd, permissions: config.permissions });
  const startedAt = now();
  let child = null;
  let stopped = false;
  const timer = setInterval(() => {
    const st = providerStatus(pick.provider, config, { env, now: now() });
    if (st.fidelity === 'exact' && st.percent >= config.handoff_at) {
      stopped = true;
      clearInterval(timer);
      if (child) killTree(child.pid);
    }
  }, pollMs);
  let res;
  try {
    res = await spawnFn({ path: harnessPath, args, cwd, stdin, timeoutMs, onSpawn: (c) => { child = c; track(c); } });
  } catch (e) {
    res = { stdout: '', stderr: String(e?.message ?? e), code: -1, killed: false };
  } finally {
    clearInterval(timer);
    if (child) untrack(child);
  }
  const parsed = adapter.parseResult(res);
  const outcome = parsed.ok ? 'ok' : stopped ? 'stopped' : parsed.failure;
  return {
    attempt: {
      modelKey: pick.modelKey, provider: pick.provider, harness: pick.harness, modelId: pick.modelId,
      degraded: pick.degraded, outcome, taskFile, startedAt, endedAt: now(), exitCode: res.code, usage: parsed.usage,
    },
    parsed,
    raw: `${res.stdout ?? ''}\n${res.stderr ?? ''}`,
  };
}

// ---- public API

export async function runTask({ projectDir, taskText, type, tier = 1, modelKey = null, excludeProvider = null, writes = false, deps = {} }) {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const spawnFn = deps.spawnHarness ?? spawnHarness;
  const adapters = deps.adapters ?? ADAPTERS;
  const routing = deps.routing ?? loadRouting();
  const config = loadConfig(projectDir, env);
  const harnesses = readHarnesses(projectDir);

  const runId = makeRunId(now());
  const runDir = path.join(stateDir(projectDir), 'runs', runId);
  const progressFile = path.join(runDir, 'progress.md');
  const record = {
    runId, status: 'running', modelKey: null, provider: null, harness: null, degraded: false,
    attempts: [], worktree: null, outputFile: path.join(runDir, 'output.md'), handoffFile: null,
    type: type ?? null, tier, writes, startedAt: now(), endedAt: null,
  };
  const save = () => writeJsonAtomic(path.join(runDir, 'meta.json'), record);
  const warn = (text) => appendLog(projectDir, { kind: 'warning', text: `Run ${runId}: ${text}` });
  let taskFile = path.join(runDir, 'task.md');
  writeTask(taskFile, taskText, progressFile);
  save();

  let release = null;
  try {
    let cwd = projectDir;
    if (writes) {
      if (isGitRepo(projectDir)) {
        cwd = record.worktree = createWorktree(projectDir, runId).path;
      } else {
        release = await acquireWriteLock(projectDir, { timeoutMs: deps.lockTimeoutMs ?? LOCK_WAIT_MS, retryMs: deps.lockRetryMs ?? LOCK_RETRY_MS });
      }
      save();
    }

    const excludeModels = [];
    const badHarnesses = new Set();
    let reroutes = 0;
    for (;;) {
      const status = allStatus(config, { env, now: now() });
      const installed = harnesses.map((h) => h.name).filter((n) => adapters[n] && !badHarnesses.has(n));
      const pick = pickRoute({ pinned: modelKey, type, tier, excludeProvider, excludeModels, routing, config, status, installed });
      if (!pick) {
        warn(record.attempts.length ? 'no further eligible model to reroute to.' : `no eligible model for type "${type}" tier ${tier}. Check allowed models, usage and installed CLIs.`);
        record.status = record.handoffFile ? 'handed-off' : 'failed';
        return record;
      }
      if (pick.provider === 'deepseek' && deepseekOverBudget(config, status.deepseek)) {
        for (const [k, m] of Object.entries(routing.models)) if (m.provider === 'deepseek') excludeModels.push(k);
        record.attempts.push({ modelKey: pick.modelKey, provider: pick.provider, harness: pick.harness, modelId: pick.modelId, degraded: pick.degraded, outcome: 'refused', taskFile, startedAt: now(), endedAt: now() });
        save();
        warn(`${pick.modelKey} refused: another run (cap $${config.deepseek_run_cap_usd}) could exceed the DeepSeek budget of $${config.deepseek_budget.amount_usd}.`);
        continue;
      }

      const harnessPath = harnesses.find((h) => h.name === pick.harness).path;
      const { attempt, parsed, raw } = await runAttempt({
        pick, adapter: adapters[pick.harness], harnessPath, taskFile, cwd, config, env, now, spawnFn,
        pollMs: deps.pollMs ?? POLL_MS, timeoutMs: deps.timeoutMs ?? 0,
      });
      Object.assign(record, { modelKey: pick.modelKey, provider: pick.provider, harness: pick.harness, degraded: pick.degraded });
      record.attempts.push(attempt);
      if (attempt.outcome !== 'auth') {
        const u = parsed.usage ?? {};
        recordRun(pick.provider, { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, costUsd: u.costUsd ?? 0, requests: 1 }, { env, now: now() });
      }
      fs.writeFileSync(record.outputFile, attempt.outcome === 'ok' ? `${parsed.text}\n` : `${tail(raw)}\n`);
      save();

      if (attempt.outcome === 'ok') { record.status = 'done'; return record; }
      if (attempt.outcome === 'auth') {
        badHarnesses.add(pick.harness);
        warn(`the ${pick.harness} CLI refused to authenticate for ${pick.modelKey}. Log in to ${pick.harness} (run it once interactively) or check its account, then retry. Rerouting without it.`);
        continue;
      }
      if (attempt.outcome !== 'limit' && attempt.outcome !== 'stopped') {
        warn(`${pick.modelKey} via ${pick.harness} failed (exit ${attempt.exitCode}). See ${record.outputFile}.`);
        record.status = 'failed';
        return record;
      }

      if (attempt.outcome === 'limit') {
        markExhausted(pick.provider, parsed.resetsAt ?? now() + config.cooldown_minutes * 60000, { env });
      }
      excludeModels.push(pick.modelKey);
      const md = composeRunHandoff({
        runId, task: taskText, progress: readText(progressFile),
        diff: record.worktree ? worktreeDiff(record.worktree) : '',
        outputTail: tail(parsed.text || raw), reason: attempt.outcome,
        from: { modelKey: pick.modelKey, harness: pick.harness },
      });
      record.handoffFile = writeRunHandoff(projectDir, runId, md);
      save();
      if (reroutes >= config.max_reroutes) {
        warn(`${pick.modelKey} ${attempt.outcome}; max_reroutes (${config.max_reroutes}) reached. Handoff: ${record.handoffFile}`);
        record.status = 'handed-off';
        return record;
      }
      reroutes += 1;
      appendLog(projectDir, { kind: 'reroute', text: `Run ${runId}: ${pick.modelKey} via ${pick.harness} ${attempt.outcome === 'limit' ? 'hit its limit' : 'was stopped at handoff_at'}; rerouting with handoff ${record.handoffFile} (reroute ${reroutes}/${config.max_reroutes}).` });
      taskFile = path.join(runDir, `task-${reroutes + 1}.md`);
      writeTask(taskFile, md, progressFile);
    }
  } catch (e) {
    warn(`run failed: ${e.message}`);
    record.status = 'failed';
    record.error = e.message;
    return record;
  } finally {
    if (release) release();
    record.endedAt = now();
    save();
  }
}

export function listRuns(projectDir) {
  const dir = path.join(stateDir(projectDir), 'runs');
  let ids;
  try { ids = fs.readdirSync(dir); } catch { return []; }
  return ids.sort().map((id) => readJson(path.join(dir, id, 'meta.json'), null)).filter(Boolean);
}
