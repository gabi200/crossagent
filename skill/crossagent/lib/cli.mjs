import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, readScopeConfig, GLOBAL_ONLY } from './config.mjs';
import { stateDir } from './paths.mjs';
import { readJson, writeJsonAtomic } from './fsutil.mjs';
import { loadRouting } from './models.mjs';
import { route, pickBrainstormSeats } from './route.mjs';
import { allStatus } from './usage.mjs';
import { detectHarnesses, writeHarnesses, readHarnesses, HARNESS_NAMES } from './detect.mjs';
import { runTask, listRuns, makeRunId } from './run.mjs';
import { writeOrchestratorHandoff, readOrchestratorHandoff, appendLog } from './handoff.mjs';
import { syncCodex } from './sources/codex.mjs';
import { fetchDeepseekBalance } from './sources/deepseek.mjs';
import { installSkills, installStatusline } from './install.mjs';

export const SUBCOMMANDS = ['detect', 'config', 'route', 'brainstorm-seats', 'run', 'status', 'usage', 'handoff', 'log', 'install', 'install-statusline'];

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crossagent.mjs');
const BOOLEAN = new Set(['json', 'writes', 'background', 'wait', 'dry-run', 'global', 'help']);
const REPEAT = new Set(['harness', 'exclude-model']);
const BALANCE_TIMEOUT_MS = 5000;

export const USAGE = `usage: crossagent <command> [options]   (add --json for machine output)

  detect                                    find installed agent CLIs
  config get [key] | set <key> <json> [--global] | allow <model...> | deny <model...>
  route --type <t> [--tier n] [--exclude-provider p] [--exclude-model key...]
  brainstorm-seats [--n 4]
  run --task <file> --type <t> [--tier n] [--model key] [--exclude-provider p] [--exclude-model key...]
      [--writes] [--wait]          runs in the background and prints the runId; --wait blocks until it ends
  status [runId]                            poll a run: running, then done | failed | handed-off
  usage
  handoff write --from-json <file> | read
  log --kind <k> --text <t>
  install [--harness <name>...] [--dry-run]
  install-statusline
`;

class UsageError extends Error {}

export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a === '--') { positional.push(a); continue; }
    const name = a.slice(2);
    if (BOOLEAN.has(name)) { flags[name] = true; continue; }
    const v = argv[++i];
    if (v === undefined) throw new UsageError(`--${name} needs a value`);
    if (REPEAT.has(name)) (flags[name] ||= []).push(v); else flags[name] = v;
  }
  return { flags, positional };
}

const intFlag = (v, name, dflt) => {
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${name} must be a positive integer`);
  return n;
};

const table = (rows) => {
  const w = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  return rows.map((r) => r.map((cell, c) => String(cell).padEnd(w[c])).join('  ').trimEnd()).join('\n');
};

// The detached child's stderr goes to <run>/background.log; a child that cannot start or dies
// before writing its end state is marked failed in meta.json (status also checks the pid, I4).
function defaultSpawnBackground({ args, cwd, env, runDir }) {
  const metaFile = path.join(runDir, 'meta.json');
  const markFailed = (error) => {
    const meta = readJson(metaFile, {});
    if (meta.status === 'running') writeJsonAtomic(metaFile, { ...meta, status: 'failed', error, endedAt: Date.now() });
  };
  const log = fs.openSync(path.join(runDir, 'background.log'), 'a');
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env, detached: true, stdio: ['ignore', 'ignore', log], windowsHide: true });
  fs.closeSync(log);
  child.on('error', (e) => { try { markFailed(`could not start the background run: ${e.message}`); } catch { /* status reports it orphaned */ } });
  child.on('exit', (code) => { if (code) { try { markFailed(`background run exited with code ${code}`); } catch { /* ignore */ } } });
  child.unref();
  return { pid: child.pid ?? null };
}

const statusText = (r) => `${r.status}${r.orphaned ? ' (orphaned)' : ''}`;
const fmtReset = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '-');

export async function main(argv, { stdout = process.stdout, stderr = process.stderr, cwd = process.cwd(), env = process.env, deps = {} } = {}) {
  const d = {
    detectHarnesses, runTask, syncCodex, fetchDeepseekBalance, installSkills, installStatusline,
    spawnBackground: defaultSpawnBackground, loadRouting, home: os.homedir(), ...deps,
  };
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === '--help' || cmd === 'help') {
    (cmd === undefined ? stderr : stdout).write(USAGE);
    return cmd === undefined ? 1 : 0;
  }
  if (!SUBCOMMANDS.includes(cmd)) {
    stderr.write(`crossagent: unknown command "${cmd}"\n${USAGE}`);
    return 1;
  }
  let json = false;
  try {
    const { flags, positional } = parseArgs(rest);
    json = !!flags.json;
    const emit = (obj, text) => { stdout.write(json ? `${JSON.stringify(obj, null, 2)}\n` : `${text.replace(/\n*$/, '')}\n`); };
    const ctx = { flags, positional, cwd, env, d, emit, stdout };
    const code = await HANDLERS[cmd](ctx);
    return code ?? 0;
  } catch (e) {
    if (json) stdout.write(`${JSON.stringify({ error: e.message })}\n`);
    else stderr.write(`crossagent ${cmd}: ${e.message}\n${e instanceof UsageError ? USAGE : ''}`);
    return 1;
  }
}

const need = (v, msg) => { if (v === undefined || v === '') throw new UsageError(msg); return v; };

function getPath(obj, key) {
  return key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

function nest(key, value) {
  return key.split('.').reverse().reduce((acc, k) => ({ [k]: acc }), value);
}

const HANDLERS = {
  async detect({ cwd, d, emit }) {
    const harnesses = await d.detectHarnesses();
    writeHarnesses(cwd, harnesses);
    emit({ harnesses }, harnesses.length
      ? table([['harness', 'version', 'path'], ...harnesses.map((h) => [h.name, h.version ?? '?', h.path])])
      : 'no supported agent CLIs found');
  },

  async config({ positional: [sub, ...args], flags, cwd, env, emit, d }) {
    const scope = flags.global ? 'global' : 'project';
    const config = loadConfig(cwd, env);
    if (sub === 'get') {
      if (!args[0]) return emit({ config }, JSON.stringify(config, null, 2));
      const value = getPath(config, args[0]);
      return emit({ key: args[0], value }, JSON.stringify(value ?? null, null, 2));
    }
    if (sub === 'set') {
      const key = need(args[0], 'config set needs <key> <json-value>');
      need(args[1], 'config set needs <key> <json-value>');
      let value;
      try { value = JSON.parse(args[1]); } catch { value = args[1]; }
      if (scope === 'project' && GLOBAL_ONLY.includes(key.split('.')[0])) {
        throw new UsageError(`${key.split('.')[0]} is global-only: use config set --global`);
      }
      saveConfig(cwd, nest(key, value), scope, env);
      return emit({ key, value, scope }, `${key} = ${JSON.stringify(value)} (${scope})`);
    }
    if (sub === 'allow' || sub === 'deny') {
      if (!args.length) throw new UsageError(`config ${sub} needs at least one model key`);
      const known = d.loadRouting().models;
      const bad = args.filter((k) => !known[k]);
      if (bad.length) throw new Error(`not in the routing table: ${bad.join(', ')}`);
      // Edit the list stored in this scope, so a project allow/deny never copies the global list in.
      const cur = readScopeConfig(cwd, scope, env).allowed_models ?? config.allowed_models;
      const next = sub === 'allow' ? [...new Set([...cur, ...args])] : cur.filter((k) => !args.includes(k));
      saveConfig(cwd, { allowed_models: next }, scope, env);
      return emit({ allowed_models: next, scope }, `allowed_models: ${next.join(', ') || '(none)'}`);
    }
    throw new UsageError('config needs get, set, allow or deny');
  },

  async route({ flags, cwd, env, emit, d }) {
    const type = need(flags.type, 'route needs --type');
    const config = loadConfig(cwd, env);
    const r = route({
      type, tier: intFlag(flags.tier, 'tier', 1), excludeProvider: flags['exclude-provider'] ?? null,
      excludeModels: flags['exclude-model'] ?? [],
      routing: d.loadRouting(), config, status: allStatus(config, { env }),
      installedHarnesses: readHarnesses(cwd).map((h) => h.name),
    });
    emit({ route: r }, r ? `${r.modelKey} via ${r.harness}${r.degraded ? ' (degraded)' : ''}` : `no eligible model for type "${type}"`);
    return r ? 0 : 2;
  },

  async 'brainstorm-seats'({ flags, cwd, env, emit, d }) {
    const config = loadConfig(cwd, env);
    const seats = pickBrainstormSeats({
      n: intFlag(flags.n, 'n', 4), routing: d.loadRouting(), config, status: allStatus(config, { env }),
      installedHarnesses: readHarnesses(cwd).map((h) => h.name),
    });
    emit({ seats }, seats.length ? seats.map((s) => `${s.modelKey} via ${s.harness}${s.degraded ? ' (degraded)' : ''}`).join('\n') : 'no eligible seats');
    return seats.length ? 0 : 2;
  },

  async run({ flags, cwd, env, emit, d }) {
    const taskArg = need(flags.task, 'run needs --task <file>');
    if (!flags.type && !flags.model) throw new UsageError('run needs --type (or --model)');
    const taskFile = path.resolve(cwd, taskArg);
    let taskText;
    try { taskText = fs.readFileSync(taskFile, 'utf8'); } catch { throw new Error(`cannot read task file ${taskFile}`); }
    const tier = intFlag(flags.tier, 'tier', 1);
    // C1: every dispatch runs detached by default, so no host tool-call timeout can kill it.
    if (!flags.wait) {
      const runId = makeRunId(Date.now());
      const runDir = path.join(stateDir(cwd), 'runs', runId);
      const metaFile = path.join(runDir, 'meta.json');
      const placeholder = { runId, status: 'running', startedAt: Date.now(), attempts: [], pid: null, hostname: os.hostname() };
      writeJsonAtomic(metaFile, placeholder);
      const args = ['run', '--wait', '--task', taskFile, '--run-id', runId, '--tier', String(tier)];
      for (const k of ['type', 'model', 'exclude-provider']) if (flags[k]) args.push(`--${k}`, flags[k]);
      for (const k of flags['exclude-model'] ?? []) args.push('--exclude-model', k);
      if (flags.writes) args.push('--writes');
      const { pid = null } = (await d.spawnBackground({ args, cwd, env, runDir })) ?? {};
      // The child writes its own pid too; this covers a child that dies before its first save.
      const meta = readJson(metaFile, placeholder);
      if (pid && !meta.pid) writeJsonAtomic(metaFile, { ...meta, pid });
      return emit({ runId, background: true }, runId);
    }
    const rec = await d.runTask({
      projectDir: cwd, taskText, type: flags.type, tier, modelKey: flags.model ?? null,
      excludeProvider: flags['exclude-provider'] ?? null, excludeModels: flags['exclude-model'] ?? [], writes: !!flags.writes, runId: flags['run-id'] ?? null,
      deps: { env },
    });
    const lines = [rec.runId, `status: ${rec.status}`];
    if (rec.modelKey) lines.push(`model: ${rec.modelKey} via ${rec.harness}${rec.degraded ? ' (degraded)' : ''}`);
    if (rec.outputFile) lines.push(`output: ${rec.outputFile}`);
    if (rec.handoffFile) lines.push(`handoff: ${rec.handoffFile}`);
    emit({ run: rec }, lines.join('\n'));
    return rec.status === 'done' ? 0 : rec.status === 'handed-off' ? 3 : 1;
  },

  async status({ positional: [id], cwd, emit }) {
    const runs = listRuns(cwd);
    if (id) {
      const run = runs.find((r) => r.runId === id);
      if (!run) throw new Error(`no run "${id}"`);
      return emit({ run }, [`${run.runId}  ${statusText(run)}`, run.modelKey ? `model: ${run.modelKey} via ${run.harness}` : null,
        `attempts: ${(run.attempts || []).map((a) => `${a.modelKey}:${a.outcome}`).join(', ') || '-'}`,
        run.outputFile ? `output: ${run.outputFile}` : null, run.handoffFile ? `handoff: ${run.handoffFile}` : null,
      ].filter(Boolean).join('\n'));
    }
    emit({ runs }, runs.length ? table(runs.map((r) => [r.runId, statusText(r), r.modelKey ?? '-'])) : 'no runs');
  },

  async usage({ cwd, env, emit, d }) {
    const notes = [];
    try { d.syncCodex({ env }); } catch (e) { notes.push(`note: could not read Codex rate limits: ${e.message}`); }
    const config = loadConfig(cwd, env);
    const providers = allStatus(config, { env });
    let deepseekBalance = null;
    if (env.DEEPSEEK_API_KEY) {
      deepseekBalance = await Promise.resolve(d.fetchDeepseekBalance({ apiKey: env.DEEPSEEK_API_KEY, timeoutMs: BALANCE_TIMEOUT_MS })).catch(() => null);
    }
    const rows = Object.entries(providers).map(([name, s]) => {
      const marks = [];
      if (s.exhausted) marks.push('EXHAUSTED');
      if (s.percent != null && s.percent >= config.handoff_at) marks.push('HANDOFF');
      else if (s.warn) marks.push('WARN');
      return [name, s.percent == null ? '?' : `${s.percent}%`, s.fidelity, `resets ${fmtReset(s.resetsAt)}`, marks.join(' ')];
    });
    const lines = [table(rows), ...notes];
    if (deepseekBalance) lines.push(`deepseek balance: ${deepseekBalance.total} ${deepseekBalance.currency}`);
    emit({ providers, deepseekBalance, notes }, lines.join('\n'));
  },

  async handoff({ positional: [sub], flags, cwd, emit }) {
    if (sub === 'write') {
      const file = need(flags['from-json'], 'handoff write needs --from-json <file>');
      let data;
      try { data = JSON.parse(fs.readFileSync(path.resolve(cwd, file), 'utf8')); } catch (e) { throw new Error(`cannot read ${file}: ${e.message}`); }
      const arr = (v) => (Array.isArray(v) ? v : []);
      const written = writeOrchestratorHandoff(cwd, {
        goal: data.goal ?? '', done: arr(data.done), inProgress: arr(data.inProgress), next: arr(data.next),
        openDecisions: arr(data.openDecisions), runs: arr(data.runs),
      });
      return emit({ file: written }, `wrote ${written}`);
    }
    if (sub === 'read') {
      const content = readOrchestratorHandoff(cwd);
      if (content === null) { emit({ content: null }, 'no orchestrator handoff'); return 1; }
      return emit({ content }, content);
    }
    throw new UsageError('handoff needs write or read');
  },

  async log({ flags, cwd, emit }) {
    const kind = need(flags.kind, 'log needs --kind');
    const text = need(flags.text, 'log needs --text');
    appendLog(cwd, { kind, text });
    emit({ ok: true }, `logged ${kind}`);
  },

  async install({ flags, cwd, emit, d }) {
    const harnesses = flags.harness ?? (readHarnesses(cwd).map((h) => h.name).filter((n) => HARNESS_NAMES.includes(n)));
    const results = d.installSkills({ home: d.home, harnesses: harnesses.length ? harnesses : undefined, dryRun: !!flags['dry-run'] });
    emit({ results }, results.map((r) => `${r.harness}${r.harnesses?.length > 1 ? ` (+${r.harnesses.slice(1).join(', ')})` : ''}: ${r.status} ${r.target}${r.message ? `\n  ${r.message}` : ''}`).join('\n'));
    return results.some((r) => r.status === 'refused' || r.status === 'failed') ? 1 : 0;
  },

  async 'install-statusline'({ env, emit, d }) {
    const r = d.installStatusline({ home: d.home, env });
    emit(r, [`statusLine set in ${r.settings}`, r.backup ? `backup: ${r.backup}` : null, r.chained ? `chained: ${r.chained}` : null].filter(Boolean).join('\n'));
  },
};
