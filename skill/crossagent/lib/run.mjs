import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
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
import { syncCodex } from './sources/codex.mjs';
import { isGitRepo, createWorktree, worktreeDiff, excludeStateFiles } from './worktree.mjs';
import { live, killTree, trackRun, untrackRun, killLiveChildren, liveChildCount, markLiveRunsInterrupted, pidIsDead, acquireWriteLock } from './runlock.mjs';

const POLL_MS = 30000;
const LOCK_WAIT_MS = 30 * 60 * 1000;
const LOCK_RETRY_MS = 500;
const progressName = (runId) => `.crossagent-progress-${runId}.md`;
// The CLI gets its task from inside its own cwd: sandboxed CLIs cannot read the run folder (C2).
const cwdTaskName = (runId) => `.crossagent-task-${runId}.md`;
const OUTPUT_TAIL_LINES = 60;

export { killLiveChildren, liveChildCount, markLiveRunsInterrupted };

// ---- helpers

export function makeRunId(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

// Writes the canonical copy into the run folder and the copy the CLI reads into its cwd.
function writeTask(files, text, progressFile) {
  const body = `${text.replace(/\s*$/, '')}\n\n---\n\n## Progress file\n\n` +
    `Keep \`${progressFile}\` current while you work, as three Markdown lists under the headings ` +
    `Done, Doing and Next. Update it after every step: if you are cut off, another model resumes from it.\n`;
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const tail = (text) => String(text ?? '').replace(/\s+$/, '').split(/\r?\n/).slice(-OUTPUT_TAIL_LINES).join('\n');

function deepseekOverBudget(config, st) {
  const amount = config.deepseek_budget?.amount_usd;
  if (!(amount > 0)) return false;
  const spend = ((st?.percent ?? 0) / 100) * amount;
  return spend + (config.deepseek_run_cap_usd ?? 0) > amount;
}

function pinnedIneligible(key, { routing, config, status, installed }) {
  const m = routing.models[key];
  if (!m) return 'is not in the routing table';
  if (!config.allowed_models.includes(key)) return 'is not in allowed_models';
  const s = status[m.provider] || {};
  if (s.exhausted) return `belongs to ${m.provider}, which is exhausted`;
  if ((s.percent ?? 0) >= config.handoff_at) return `belongs to ${m.provider}, which is at ${s.percent}% (handoff_at ${config.handoff_at})`;
  if (!Object.keys(m.harnesses).some((h) => installed.includes(h))) return `has no usable harness (needs one of ${Object.keys(m.harnesses).join(', ')})`;
  return 'is not eligible';
}

// Returns { pick, pinnedReason }: pinnedReason is set when the pinned model was skipped untried.
function pickRoute({ pinned, type, tier, excludeProvider, excludeModels, routing, config, status, installed }) {
  const base = { excludeProvider, excludeModels, routing, config, status, installedHarnesses: installed };
  let pinnedReason = null;
  if (pinned && !excludeModels.includes(pinned)) {
    const r = routing.models[pinned] && route({ ...base, type: '__pinned', tier: 1, routing: { ...routing, types: { __pinned: [pinned] } } });
    if (r) return { pick: r, pinnedReason };
    pinnedReason = pinnedIneligible(pinned, { routing, config, status, installed });
  }
  return { pick: type ? route({ ...base, type, tier }) : null, pinnedReason };
}

async function runAttempt({ pick, adapter, harnessPath, taskFile, cliTaskFile, cwd, config, env, now, spawnFn, pollMs, timeoutMs }) {
  const { args, stdin } = adapter.buildCommand({ modelId: pick.modelId, taskFile: cliTaskFile, cwd, permissions: config.permissions });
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
    res = await spawnFn({ path: harnessPath, args, cwd, stdin, timeoutMs, onSpawn: (c) => { child = c; if (c.pid) live.add(c.pid); } });
  } catch (e) {
    res = { stdout: '', stderr: String(e?.message ?? e), code: -1, killed: false };
  } finally {
    clearInterval(timer);
    if (child) live.delete(child.pid);
  }
  const parsed = adapter.parseResult(res);
  // A run_timeout kill (spawnHarness sets `killed`) is handled like a handoff_at stop.
  const timedOut = !parsed.ok && !stopped && res.killed;
  const outcome = parsed.ok ? 'ok' : stopped || timedOut ? 'stopped' : parsed.failure;
  return {
    attempt: {
      modelKey: pick.modelKey, provider: pick.provider, harness: pick.harness, modelId: pick.modelId,
      degraded: pick.degraded, outcome, timedOut, taskFile, startedAt, endedAt: now(), exitCode: res.code, usage: parsed.usage, detail: parsed.detail ?? null,
    },
    parsed,
    raw: `${res.stdout ?? ''}\n${res.stderr ?? ''}`,
  };
}

// ---- public API

export async function runTask({ projectDir, taskText, type, tier = 1, modelKey = null, excludeProvider = null, excludeModels: givenExcludes = [], writes = false, runId: givenRunId = null, deps = {} }) {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const spawnFn = deps.spawnHarness ?? spawnHarness;
  const adapters = deps.adapters ?? ADAPTERS;
  const routing = deps.routing ?? loadRouting();
  const config = loadConfig(projectDir, env);
  const harnesses = readHarnesses(projectDir);

  const runId = givenRunId ?? makeRunId(now());
  const runDir = path.join(stateDir(projectDir), 'runs', runId);
  const record = {
    runId, status: 'running', modelKey: null, provider: null, harness: null, degraded: false,
    attempts: [], worktree: null, worktreeBase: null, cwd: projectDir, outputFile: path.join(runDir, 'output.md'),
    handoffFile: null, reroutes: 0, type: type ?? null, tier, writes, startedAt: now(), endedAt: null,
    pid: process.pid, hostname: os.hostname(),
  };
  const save = () => writeJsonAtomic(path.join(runDir, 'meta.json'), record);
  const warn = (text) => appendLog(projectDir, { kind: 'warning', text: `Run ${runId}: ${text}` });
  let taskFile = path.join(runDir, 'task.md');
  let cliTaskFile = null;
  let progressFile = null;
  fs.mkdirSync(runDir, { recursive: true });
  save();
  trackRun(runId, { record, save });

  let release = null;
  try {
    let cwd = projectDir;
    const inGit = isGitRepo(projectDir);
    if (writes && inGit) {
      const wt = createWorktree(projectDir, runId);
      Object.assign(record, { worktree: wt.path, worktreeBase: wt.base, cwd: wt.cwd });
      cwd = wt.cwd;
    } else if (writes) {
      release = await acquireWriteLock(projectDir, { timeoutMs: deps.lockTimeoutMs ?? LOCK_WAIT_MS, retryMs: deps.lockRetryMs ?? LOCK_RETRY_MS });
    } else if (inGit) {
      try { excludeStateFiles(projectDir); } catch { /* best effort: only hides the progress file from git status */ }
    }
    // R10: the progress file lives in the run's cwd (harness sandboxes may refuse writes outside it)
    // and is copied into the run folder after every attempt.
    progressFile = path.join(cwd, progressName(runId));
    cliTaskFile = path.join(cwd, cwdTaskName(runId));
    writeTask([taskFile, cliTaskFile], taskText, progressFile);
    save();

    const excludeModels = [...givenExcludes];
    const badHarnesses = new Set();
    let reroutes = 0;
    let pinnedWarned = false;
    for (;;) {
      const status = allStatus(config, { env, now: now() });
      const installed = harnesses.map((h) => h.name).filter((n) => adapters[n] && !badHarnesses.has(n));
      const { pick, pinnedReason } = pickRoute({ pinned: modelKey, type, tier, excludeProvider, excludeModels, routing, config, status, installed });
      if (pinnedReason && !pinnedWarned) {
        pinnedWarned = true;
        warn(`requested model ${modelKey} ${pinnedReason}; using normal routing for type "${type}".`);
      }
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
        pick, adapter: adapters[pick.harness], harnessPath, taskFile, cliTaskFile, cwd, config, env, now, spawnFn,
        pollMs: deps.pollMs ?? POLL_MS, timeoutMs: deps.timeoutMs ?? config.run_timeout_minutes * 60000,
      });
      if (fs.existsSync(progressFile)) fs.copyFileSync(progressFile, path.join(runDir, 'progress.md'));
      if (record.interrupted) { record.attempts.push(attempt); return record; }
      Object.assign(record, { modelKey: pick.modelKey, provider: pick.provider, harness: pick.harness, degraded: pick.degraded });
      record.attempts.push(attempt);
      // auth and model rejections happen before any inference, so they use no quota.
      if (attempt.outcome !== 'auth' && attempt.outcome !== 'model') {
        const u = parsed.usage ?? {};
        recordRun(pick.provider, { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, costUsd: u.costUsd ?? 0, requests: 1 }, { env, now: now() });
      }
      if (pick.harness === 'codex') {
        try { (deps.syncCodex ?? syncCodex)({ env }); } catch (e) { warn(`could not read Codex rate limits: ${e.message}`); }
      }
      fs.writeFileSync(record.outputFile, attempt.outcome === 'ok' ? `${parsed.text}\n` : `${tail(raw)}\n`);
      save();

      if (attempt.outcome === 'ok') { record.status = 'done'; return record; }
      if (attempt.outcome === 'auth') {
        badHarnesses.add(pick.harness);
        warn(`the ${pick.harness} CLI refused to authenticate for ${pick.modelKey}. Log in to ${pick.harness} (run it once interactively) or check its account, then retry. Rerouting without it.`);
        continue;
      }
      if (attempt.outcome === 'model') {
        // R20: excluded for this run only; no handoff, no exhaustion, not counted against max_reroutes.
        excludeModels.push(pick.modelKey);
        warn(`${pick.modelKey} is not available via ${pick.harness}: ${parsed.detail || 'model rejected'}; consider \`crossagent config deny ${pick.modelKey}\`.`);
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
        diff: record.worktree ? worktreeDiff(record.worktree, record.worktreeBase) : '',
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
      record.reroutes = reroutes;
      appendLog(projectDir, { kind: 'reroute', text: `Run ${runId}: ${pick.modelKey} via ${pick.harness} ${attempt.outcome === 'limit' ? 'hit its limit' : attempt.timedOut ? `timed out after ${config.run_timeout_minutes} min` : 'was stopped at handoff_at'}; rerouting with handoff ${record.handoffFile} (reroute ${reroutes}/${config.max_reroutes}).` });
      taskFile = path.join(runDir, `task-${reroutes + 1}.md`);
      writeTask([taskFile, cliTaskFile], md, progressFile);
    }
  } catch (e) {
    warn(`run failed: ${e.message}`);
    record.status = 'failed';
    record.error = e.message;
    return record;
  } finally {
    if (release) release();
    // A worktree keeps its (git-excluded) progress and task files; the shared project dir does not.
    if (!record.worktree) {
      for (const f of [progressFile, cliTaskFile]) if (f) { try { fs.unlinkSync(f); } catch { /* none written */ } }
    }
    untrackRun(runId);
    record.endedAt = now();
    save();
  }
}

export function listRuns(projectDir) {
  const dir = path.join(stateDir(projectDir), 'runs');
  let ids;
  try { ids = fs.readdirSync(dir); } catch { return []; }
  return ids.sort().map((id) => {
    const file = path.join(dir, id, 'meta.json');
    const meta = readJson(file, null);
    // A detached run that died without writing its end state (I4).
    if (meta?.status === 'running' && meta.hostname === os.hostname() && pidIsDead(meta.pid)) {
      Object.assign(meta, { status: 'failed', orphaned: true });
      try { writeJsonAtomic(file, meta); } catch { /* reported anyway */ }
    }
    return meta;
  }).filter(Boolean);
}
