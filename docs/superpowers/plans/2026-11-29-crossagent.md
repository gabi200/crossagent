# crossagent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A portable `crossagent` agent skill plus a bundled zero-dependency Node CLI that routes work to Claude / Gemini / GPT / DeepSeek subagents across the claude, gemini, agy, codex and opencode CLIs, enforces cross-provider review, runs multi-model brainstorms, tracks usage limits and hands work off before limits stop it.

**Architecture:** `skill/crossagent/` is the installable skill folder: `SKILL.md` + `references/*.md` hold the judgment procedures for the orchestrator model; `lib/*.mjs` + `bin/crossagent.mjs` hold the deterministic bookkeeping (config, routing, usage, harness adapters, run engine, handoffs). Each harness is an adapter with `buildCommand` / `parseResult`, so the run engine never knows CLI specifics. All side effects (spawn, fs, clock, fetch) are injected so units are testable with stubs.

**Tech Stack:** Node.js ≥ 20, ES modules (`.mjs`), `node:test` + `node:assert/strict`, no npm runtime dependencies. git for worktrees.

**Spec:** `docs/superpowers/specs/2026-11-29-crossagent-design.md`

## Global Constraints

- No runtime dependencies; only Node built-ins. Node floor 20 (`node:test`, global `fetch`). `bin/crossagent.mjs` checks `process.versions.node` and exits 1 with `crossagent needs Node.js 20 or newer` below that.
- Must run on Windows, macOS, Linux. Always build paths with `node:path`; never hardcode `/`.
- Thresholds default `warn_at: 80`, `handoff_at: 95`, both configurable.
- Providers: `anthropic`, `google`, `openai`, `deepseek`. Models in scope: Claude Haiku/Sonnet/Opus 5.5, Gemini 4 Hydrogen/Neon/Carbon, DeepSeek V4 Pro, DeepSeek 4.1 Flash, GPT models via Codex.
- Cross-check reviewer must be a different provider than the author; when impossible, same-provider different model, logged `degraded-review`, user told once per session.
- Disagreement rule: one rebuttal round, then the orchestrator rules and logs its reasoning. No user escalation.
- Project state lives in `<project>/.crossagent/`; global config and **usage** in `~/.crossagent/` (override with env `CROSSAGENT_HOME`, used by all tests).
- All JSON state writes are atomic (write `<file>.tmp-<pid>` then rename).
- Subagent prompts are never passed whole on argv: the argv prompt is a fixed one-liner pointing at the task file (see Task 4).
- Never enable a harness's full-bypass permission flag by default; default permission mode is `edit` (Task 4 mapping).

## Review Focus

1. **Windows npm shims**: `gemini`, `opencode` are `.cmd` shims on Windows; spawning `gemini` without a shell fails with ENOENT. Expect the resolved executable path from `detect` to be spawned correctly. → test in Task 5.
2. **Prompts with quotes, newlines, or >32k chars**: Windows argv limits and quoting would corrupt them. Expect the task to arrive intact via the task file. → test in Task 4.
3. **Corrupt or concurrently-written `usage.json`** (parallel runs): expect no crash and no lost increment from a torn file; a corrupt file is moved aside to `usage.json.corrupt-<ts>` and counters restart. → test in Task 3.
4. **Exhaustion expiry**: a provider marked exhausted must become routable again after `exhausted_until` / `resets_at` passes. → test in Task 3.
5. **Not-logged-in CLI**: an auth error must be reported as `auth` (provider unavailable, user told to log in), not as a limit hit that triggers handoff churn. → test in Task 4.

---

### Task 1: Repo scaffold, paths and config

**Files:**
- Create: `package.json`, `.gitignore`, `skill/crossagent/lib/paths.mjs`, `skill/crossagent/lib/fsutil.mjs`, `skill/crossagent/lib/config.mjs`
- Test: `test/config.test.mjs`

**Interfaces:**
- Produces:
  - `paths.mjs`: `homeDir(env = process.env): string` (`env.CROSSAGENT_HOME` or `~/.crossagent`), `stateDir(projectDir: string): string` (`<projectDir>/.crossagent`).
  - `fsutil.mjs`: `readJson(file: string, fallback: any): any` (missing → fallback; unparsable → rename to `<file>.corrupt-<Date.now()>`, return fallback), `writeJsonAtomic(file: string, data: any): void` (mkdir -p parent).
  - `config.mjs`: `DEFAULTS` object; `loadConfig(projectDir: string, env?): Config` = deep merge DEFAULTS < `homeDir/config.json` < `stateDir/config.json`; `saveConfig(projectDir: string, patch: object, scope: 'project'|'global'): void`.
  - `Config` shape: `{ warn_at: 80, handoff_at: 95, allowed_models: string[] /* model keys */, claude_plan: null|'pro'|'max5x'|'max20x', google_daily_cap: 1500, deepseek_budget: { amount_usd: null|number, period: 'day'|'month' }, deepseek_run_cap_usd: 0.5, max_reroutes: 2, cooldown_minutes: 60, permissions: 'edit'|'read'|'full' /* default 'edit' */ }`.

- [ ] **Step 1:** `git init` in repo root; `package.json` with `"type": "module"`, `"engines": {"node": ">=20"}`, `"scripts": {"test": "node --test test/"}`; `.gitignore` with `node_modules/`, `.crossagent/`.
- [ ] **Step 2: Write failing tests** in `test/config.test.mjs` (each test sets `CROSSAGENT_HOME` to a fresh `fs.mkdtempSync` dir):
  - `defaults apply when no files`: `loadConfig(tmp).warn_at === 80 && .handoff_at === 95 && .permissions === 'edit'`.
  - `project overrides global overrides defaults`: global `{handoff_at: 90, warn_at: 70}`, project `{handoff_at: 92}` → `{handoff_at: 92, warn_at: 70}`.
  - `nested merge keeps sibling keys`: project `{deepseek_budget:{amount_usd:5}}` → `.deepseek_budget.period === 'month'`.
  - `corrupt json is moved aside`: write `{"x":` to project config → `loadConfig` returns defaults and a `config.json.corrupt-*` file exists.
  - `saveConfig project writes only the patch merged into existing project file`.
- [ ] **Step 3:** Run `npm test` → FAIL (modules missing).
- [ ] **Step 4:** Implement the three modules.
- [ ] **Step 5:** Run `npm test` → PASS.
- [ ] **Step 6:** Commit `feat: scaffold, paths and layered config`.

### Task 2: Model registry, routing table and `route()`

**Files:**
- Create: `skill/crossagent/routing.json`, `skill/crossagent/lib/models.mjs`, `skill/crossagent/lib/route.mjs`
- Test: `test/route.test.mjs`

**Interfaces:**
- Consumes: `Config` (Task 1); `providerStatus` shape from Task 3 (passed in, not imported, to keep `route` pure).
- Produces:
  - `routing.json` schema: `{ "updated": "YYYY-MM-DD", "models": { "<key>": { "provider": "anthropic"|"google"|"openai"|"deepseek", "tier": 1|2|3, "harnesses": { "<harness>": "<model id for that CLI>" }, "evidence": "short note + source" } }, "types": { "<type>": ["<key>", ...] } }`.
  - Initial model keys: `claude-haiku-5.5` (t1), `claude-sonnet-5.5` (t2), `claude-opus-5.5` (t3), `gemini-4-hydrogen` (t1), `gemini-4-neon` (t3), `gemini-4-carbon` (t3), `deepseek-4.1-flash` (t1), `deepseek-v4-pro` (t2), `gpt-codex` (t3; placeholder key, real GPT keys set in Task 10). Claude ids: `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`. Other ids filled from `detect` output in Task 10; until then mark `"id_unverified": true`.
  - Types and preference lists exactly as spec §7: `simple`, `coding`, `reasoning`, `long_horizon`, `creative`, `review`, `brainstorm`. `review` list: `claude-opus-5.5, gemini-4-neon, gpt-codex, deepseek-v4-pro, claude-sonnet-5.5, gemini-4-carbon`. `brainstorm` list: `claude-opus-5.5, gemini-4-neon, gpt-codex, deepseek-v4-pro`.
  - `models.mjs`: `loadRouting(file?: string): Routing`.
  - `route.mjs`: `route({ type, tier = 1, excludeProvider = null, excludeModels = [], routing, config, status, installedHarnesses }): RouteResult | null` where `status: { [provider]: { percent: number|null, exhausted: boolean } }`, `installedHarnesses: string[]`, `RouteResult = { modelKey, provider, harness, modelId, degraded: boolean }`.
  - `pickBrainstormSeats({ n = 4, routing, config, status, installedHarnesses }): RouteResult[]`.

Routing algorithm (not determined by the signature):
```
candidates = routing.types[type] filtered by: key in config.allowed_models,
  models[key].tier >= tier, key not in excludeModels,
  status[provider].exhausted false and (percent ?? 0) < config.handoff_at,
  some harness of the model is in installedHarnesses (first match in the model's harnesses order wins)
pass 1: also require provider !== excludeProvider → first hit, degraded=false
pass 2 (only if excludeProvider set and pass 1 empty): allow same provider → first hit, degraded=true
else null
```
`pickBrainstormSeats`: walk the `brainstorm` list taking at most one model per provider; if fewer than `n` and fewer than 3 providers, fill from remaining eligible models of any provider (all types' lists, tier ≥ 2), marking filled seats `degraded: true`.

- [ ] **Step 1: Write failing tests** (fixture routing object inline, not the real file):
  - `picks first allowed eligible model`.
  - `tier is a minimum`: `type:'coding', tier:3` skips a tier-2 first entry.
  - `excludeProvider picks other provider`: author anthropic → reviewer `gemini-4-neon`, `degraded === false`.
  - `falls back to same provider labelled degraded`: only anthropic models allowed, `excludeProvider:'anthropic'` → `claude-opus-5.5`, `degraded === true`.
  - `skips provider at handoff_at`: `status.google.percent = 95` → not google.
  - `skips exhausted provider`.
  - `skips model whose harnesses are not installed`.
  - `returns null when nothing eligible`.
  - `brainstorm one seat per provider`: 4 providers allowed → 4 distinct providers.
  - `brainstorm fills degraded seats`: only anthropic + google allowed → 4 seats, at least 2 with `degraded === true`, no duplicate model keys.
  - `real routing.json loads and every type entry references a defined model`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Write `routing.json`, implement `models.mjs`, `route.mjs`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: routing table and route()`.

### Task 3: Usage store and thresholds

**Files:**
- Create: `skill/crossagent/lib/usage.mjs`
- Test: `test/usage.test.mjs`

**Interfaces:**
- Consumes: `homeDir`, `readJson`, `writeJsonAtomic` (Task 1), `Config`.
- Produces (all take `{ env, now = Date.now() }` options last; file is `homeDir/usage.json`):
  - `recordRun(provider: string, { inputTokens = 0, outputTokens = 0, costUsd = 0, requests = 1 }, opts): void`. Uses a lock file `usage.json.lock` (`fs.openSync(path,'wx')`, retry every 50 ms up to 5 s, stale after 30 s) around read-modify-write.
  - `setExact(provider, { percent5h?: number, percent7d?: number, resetsAt5h?: number /* epoch s */, resetsAt7d?: number }, opts): void`. Records `tokens_at_exact` = current token total for calibration.
  - `markExhausted(provider, untilEpochMs: number, opts): void`.
  - `providerStatus(provider, config, opts): { percent: number|null, fidelity: 'exact'|'estimated'|'spend'|'unknown', exhausted: boolean, resetsAt: number|null, warn: boolean }`.
  - `allStatus(config, opts): { [provider]: ProviderStatus }`.
- Percent rules:
  - `exact` (anthropic, openai) when a reading exists whose window has not reset: `percent = max(percent5h, percent7d)` + estimated drift `(tokens_now - tokens_at_exact) / tokens_per_percent`, where `tokens_per_percent` is calibrated from the last two exact readings (`Δtokens / Δpercent`, only when Δpercent > 0); with no calibration yet, no drift. Window past its `resetsAt` is dropped.
  - `estimated` (google): requests counted per local calendar day / `config.google_daily_cap` × 100.
  - `spend` (deepseek): spend in current `config.deepseek_budget.period` / `amount_usd` × 100; `unknown` if no budget set.
  - `unknown` otherwise; `percent: null`.
  - `exhausted` true iff `exhausted_until > now`. `warn` iff `percent >= config.warn_at`.

- [ ] **Step 1: Write failing tests** (temp `CROSSAGENT_HOME`, injected `now`):
  - `google estimate from requests`: cap 1500, 1200 recorded → `percent 80, fidelity 'estimated', warn true`.
  - `google counter resets next day`.
  - `deepseek spend against monthly budget`: budget 10, cost 9.5 → `95`.
  - `deepseek unknown without budget`.
  - `anthropic exact takes max of windows`: `{percent5h: 40, percent7d: 70}` → 70.
  - `exact window past reset is dropped`.
  - `calibrated drift adds tokens since last reading`: readings 10% @ 0 tokens, 20% @ 100k tokens, then +50k → 25.
  - `exhaustion expires` (Review Focus 4): `markExhausted(t+1000)`; at `now=t+500` exhausted, at `now=t+1500` not.
  - `parallel recordRun loses nothing` (Review Focus 3): 20 `recordRun` calls from 4 `child_process.fork` workers → total requests 20.
  - `corrupt usage.json recovers` (Review Focus 3): write garbage → `recordRun` succeeds, `.corrupt-*` exists.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement `usage.mjs`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: usage store with exact, estimated and spend tracking`.

### Task 4: Harness adapters

**Files:**
- Create: `skill/crossagent/lib/harnesses/index.mjs`, `claude.mjs`, `gemini.mjs`, `agy.mjs`, `codex.mjs`, `opencode.mjs`
- Create: `test/fixtures/harnesses/<harness>/{ok.json|ok.jsonl, limit.txt, auth.txt}` (real captures, Step 1)
- Test: `test/harnesses.test.mjs`

**Interfaces:**
- Produces: each adapter exports `name: string` and (provider comes from routing, not the adapter):
  - `buildCommand({ modelId: string, taskFile: string, cwd: string, permissions: 'read'|'edit'|'full' }): { args: string[], stdin: string|null }` — the executable comes from `detect` (Task 5), not the adapter.
  - `parseResult({ stdout: string, stderr: string, code: number }): { ok: boolean, text: string, usage: { inputTokens, outputTokens, costUsd: number|null }, failure: null|'limit'|'auth'|'error', resetsAt: number|null /* epoch ms */ }`.
  - `index.mjs`: `ADAPTERS: { claude, gemini, agy, codex, opencode }`, `TASK_PROMPT(taskFile) = "Read the task in " + taskFile + " and do it. Keep the progress file named there up to date."`
- Fixed flags (verified with `--help` on the reference machine):
  - claude: `-p <TASK_PROMPT> --model <id> --output-format json` + permissions `read`→`--permission-mode plan`, `edit`→`--permission-mode acceptEdits`, `full`→`--dangerously-skip-permissions`.
  - gemini: `-p <TASK_PROMPT> -m <id> -o json --approval-mode <plan|auto_edit|yolo>`.
  - agy: `--print <TASK_PROMPT> --model <id> --output-format json`; `full` adds `--dangerously-skip-permissions`; verify in Step 1 how agy expresses read/edit and record it in the adapter.
  - codex: `exec --json -m <id> -s <read-only|workspace-write|danger-full-access> <TASK_PROMPT>`.
  - opencode: `run -m <provider/id> --format json <TASK_PROMPT>`; verify permission handling in Step 1.

- [ ] **Step 1: Capture real fixtures.** For each installed CLI, run one tiny prompt with JSON output and save stdout to `ok.*`. For `limit.txt` and `auth.txt`, use real messages where obtainable (e.g. run with a logged-out `HOME` for auth); otherwise copy the error text from the CLI's source/issue tracker and note the source in a `SOURCE.md` next to the fixture.
- [ ] **Step 2: Write failing tests:**
  - per adapter `builds expected args` for each permissions value (assert exact arrays).
  - `prompt is a fixed one-liner` (Review Focus 2): a task file containing quotes, newlines and 40k chars → no arg longer than 300 chars and no newline in any arg.
  - per adapter `parses ok fixture`: `ok === true`, non-empty `text`, `usage.outputTokens > 0` where the CLI reports it.
  - per adapter `limit fixture → failure 'limit'` (and `resetsAt` parsed when present).
  - per adapter `auth fixture → failure 'auth'`, not `'limit'` (Review Focus 5).
  - `nonzero exit with unknown text → failure 'error'`.
- [ ] **Step 3:** `npm test` → FAIL.
- [ ] **Step 4:** Implement adapters. Classification: auth patterns checked before limit patterns.
- [ ] **Step 5:** `npm test` → PASS.
- [ ] **Step 6:** Commit `feat: harness adapters for claude, gemini, agy, codex, opencode`.

### Task 5: Harness detection and process spawning

**Files:**
- Create: `skill/crossagent/lib/detect.mjs`, `skill/crossagent/lib/spawn.mjs`
- Test: `test/detect.test.mjs`, `test/spawn.test.mjs`

**Interfaces:**
- Consumes: `stateDir`, `writeJsonAtomic`.
- Produces:
  - `detectHarnesses({ which = defaultWhich, exec = defaultExec }): Promise<Harness[]>`, `Harness = { name, path, version: string|null }`. `defaultWhich(name)` searches `PATH` with `PATHEXT` on Windows (`.exe`, `.cmd`, `.bat`, `.ps1` order per PATHEXT). Version via `<path> --version`, first line, 15 s timeout, failures → `version: null`.
  - `writeHarnesses(projectDir, harnesses)` → `.crossagent/harnesses.json`; `readHarnesses(projectDir): Harness[]`.
  - `spawnHarness({ path, args, cwd, stdin, timeoutMs = 0, onSpawn }): Promise<{ stdout, stderr, code, killed }>`. On Windows, if `path` ends `.cmd`/`.bat`, spawn via `cmd.exe /d /s /c` with each arg quoted for cmd (escape `"` and `%`, `^`); otherwise spawn directly with `shell: false`. `onSpawn(child)` lets the run engine kill it.

- [ ] **Step 1: Write failing tests:**
  - `detect finds harnesses via injected which` and `records null version on failure`.
  - `defaultWhich honours PATHEXT` (create temp dir with `fake.cmd`, set PATH/PATHEXT; skip on non-Windows).
  - `spawns a .cmd shim with spaces and quotes in args` (Review Focus 1): temp dir with a space in its name, `echoargs.cmd` running `node -e "console.log(JSON.stringify(process.argv.slice(1)))" %*`; args `['a b', 'say "hi"', '100%']` round-trip exactly. Windows only.
  - `spawns a node script directly and passes stdin` (all platforms).
  - `timeout kills the process and sets killed`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: harness detection and cross-platform spawning`.

### Task 6: Handoffs and decision log

**Files:**
- Create: `skill/crossagent/lib/handoff.mjs`
- Test: `test/handoff.test.mjs`

**Interfaces:**
- Consumes: `stateDir`.
- Produces:
  - `composeRunHandoff({ runId, task: string, progress: string|null, diff: string|null, outputTail: string, reason: 'limit'|'stopped'|'error', from: { modelKey, harness } }): string` — markdown with headings in this order: `# Handoff: <runId>`, `## Why`, `## Original task`, `## Progress so far` (or `_No progress file was written._`), `## Changes made` (diff in a fenced block, truncated to 2,000 lines with a `… N more lines` note), `## Last output`, `## Next step` (`Continue the original task from where the progress section stops. Do not redo finished items.`).
  - `writeRunHandoff(projectDir, runId, markdown): string` (path `.crossagent/handoff/<runId>.md`).
  - `writeOrchestratorHandoff(projectDir, { goal, done: string[], inProgress: string[], next: string[], openDecisions: string[], runs: string[] }): string` (path `.crossagent/handoff/orchestrator.md`, overwritten, includes ISO timestamp).
  - `readOrchestratorHandoff(projectDir): string|null`.
  - `appendLog(projectDir, { kind: 'decision'|'crosscheck'|'ruling'|'brainstorm'|'degraded-review'|'reroute'|'warning', text: string }): void` → `.crossagent/log.md`, one `### <ISO> <kind>` entry per call.

- [ ] **Step 1: Write failing tests:** `run handoff has sections in order`, `missing progress says so`, `long diff truncated with count`, `orchestrator handoff overwrites and round-trips`, `appendLog appends, never truncates`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: handoff files and decision log`.

### Task 7: Run engine with worktrees and rerouting

**Files:**
- Create: `skill/crossagent/lib/worktree.mjs`, `skill/crossagent/lib/run.mjs`
- Create: `test/fixtures/fakecli.mjs` (scriptable fake harness: behaviour chosen by env `FAKE_MODE=ok|limit|auth|slow`, writes progress file when `FAKE_PROGRESS=1`)
- Test: `test/worktree.test.mjs`, `test/run.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–6 (`loadConfig`, `loadRouting`, `route`, `allStatus`, `recordRun`, `markExhausted`, `ADAPTERS`, `TASK_PROMPT`, `readHarnesses`, `spawnHarness`, `composeRunHandoff`, `writeRunHandoff`, `appendLog`).
- Produces:
  - `worktree.mjs`: `isGitRepo(dir): boolean`, `createWorktree(projectDir, runId): { path, branch }` (branch `crossagent/<runId>`, path `.crossagent/worktrees/<runId>`), `worktreeDiff(path): string` (`git diff HEAD` + untracked files listed), `removeWorktree(projectDir, runId)`.
  - `run.mjs`: `runTask({ projectDir, taskText, type, tier, modelKey?, excludeProvider?, writes = false, deps? }): Promise<RunRecord>`; `RunRecord = { runId, status: 'done'|'handed-off'|'failed', modelKey, provider, harness, degraded, attempts: Attempt[], worktree: string|null, outputFile, handoffFile: string|null }`. `deps` overrides `spawnHarness`, `now`, adapters (tests pass the fake CLI).
  - `listRuns(projectDir): RunRecord[]` (reads `.crossagent/runs/*/meta.json`).
- Behaviour:
  1. `runId` = `YYYYMMDD-HHMMSS-<4 hex>`. Write `.crossagent/runs/<runId>/task.md` = task text + a footer naming `progress.md` in the same folder and instructing: keep it current as `Done / Doing / Next` lists.
  2. Route (or use `modelKey`). Null route → status `failed`, log `warning`.
  3. If provider is `deepseek` and a budget is set: refuse when `spend + config.deepseek_run_cap_usd > amount_usd` → try next route excluding deepseek.
  4. If `writes`: in a git repo create a worktree and use it as `cwd`; otherwise acquire `.crossagent/write.lock` (serialise, wait up to 30 min).
  5. Spawn; for exact-fidelity providers, poll `providerStatus` every 30 s and kill the child when `percent >= handoff_at` (treated as `stopped`).
  6. `parseResult`, `recordRun`. On `limit`: `markExhausted(resetsAt ?? now + cooldown_minutes)`. On `limit`/`stopped`: compose + write handoff, append `reroute` log, and re-dispatch with `taskText` = handoff markdown, same worktree, `excludeModels` += failed model, up to `max_reroutes`. On `auth`: log a `warning` telling the user to log in to that CLI, reroute without handoff.
  7. Write `meta.json` after every attempt.

- [ ] **Step 1: Write failing tests** (temp git repo via `git init` + one commit; fake CLI registered as a harness):
  - `ok run writes output and meta, status done`.
  - `limit reroutes to next model with handoff`: first adapter returns limit → second attempt's task text contains `# Handoff:`; status `done`; provider marked exhausted.
  - `stops after max_reroutes` → status `handed-off`, handoff file exists.
  - `auth failure reroutes without exhausting provider and logs warning`.
  - `writes in git repo uses a worktree; main tree untouched`.
  - `writes outside git serialises`: two concurrent `writes` runs on a non-git dir never overlap (fake CLI records start/end timestamps).
  - `deepseek refused when budget would be exceeded`.
  - `exact provider over handoff_at is stopped` (inject `now`/status to cross threshold mid-run with `FAKE_MODE=slow`).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement `worktree.mjs` then `run.mjs`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: run engine with worktrees, handoffs and rerouting`.

### Task 8: Exact usage sources (Claude status line, Codex logs, DeepSeek balance)

**Files:**
- Create: `skill/crossagent/lib/sources/codex.mjs`, `skill/crossagent/lib/sources/deepseek.mjs`, `skill/crossagent/statusline/forward.mjs`
- Test: `test/sources.test.mjs`, fixtures `test/fixtures/codex-session.jsonl`, `test/fixtures/statusline.json`

**Interfaces:**
- Consumes: `setExact`, `recordRun` (Task 3).
- Produces:
  - `readCodexRateLimits(sessionsDir = ~/.codex/sessions): { percent5h, percent7d, resetsAt5h, resetsAt7d } | null` — newest `*.jsonl` by mtime, last `event_msg` with `payload.type === 'token_count'` and `payload.rate_limits`; maps `primary`/`secondary` `used_percent` and reset fields. If the real field names differ (check a real session file first; capture it as the fixture), adapt and note in a comment.
  - `syncCodex(opts)`: reads and calls `setExact('openai', …)`; called by the run engine after every codex attempt and by `crossagent usage`.
  - `fetchDeepseekBalance({ apiKey = env.DEEPSEEK_API_KEY, fetch }): Promise<{ currency, total } | null>` via `GET https://api.deepseek.com/user/balance`; shown by `crossagent usage` only (budget % still comes from recorded spend).
  - `forward.mjs` (executable): reads status-line JSON from stdin; if `rate_limits` present, calls `setExact('anthropic', { percent5h: five_hour.used_percentage, percent7d: seven_day.used_percentage, resetsAt5h, resetsAt7d })` (seconds → stored as given, Task 3 compares in seconds for these fields); then if env/config `chain_command` is set, runs it with the same stdin and prints its stdout, else prints `Claude 5h <n>% · 7d <n>%`. Must never throw: any error → print empty line, exit 0.

- [ ] **Step 1: Write failing tests:** `codex reader picks newest file and last rate_limits entry`, `codex reader returns null with no sessions`, `statusline forward records exact anthropic usage`, `statusline forward tolerates missing rate_limits and garbage stdin (exit 0)`, `statusline chains previous command output`, `deepseek balance parses response` (stub fetch).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: exact usage sources for claude, codex and deepseek`.

### Task 9: CLI entry point and installer

**Files:**
- Create: `skill/crossagent/bin/crossagent.mjs`, `skill/crossagent/lib/cli.mjs`, `skill/crossagent/lib/install.mjs`
- Test: `test/cli.test.mjs`, `test/install.test.mjs`

**Interfaces:**
- Consumes: everything above.
- Produces: `main(argv: string[], { stdout, stderr, cwd, env }): Promise<number>` (exit code) in `cli.mjs`; `bin/crossagent.mjs` = Node version guard + `process.exit(await main(...))`. Subcommands and output (human text by default, `--json` for machine output on every subcommand):
  - `detect` → table of harness / version / path; writes harnesses.json.
  - `config get` | `config set <key> <json-value> [--global]` | `config allow <modelKey...>` | `config deny <modelKey...>`.
  - `route --type <t> [--tier <n>] [--exclude-provider <p>]` → `<modelKey> via <harness>` (+ ` (degraded)`), exit 2 if none.
  - `brainstorm-seats [--n 4]` → one line per seat.
  - `run --task <file> --type <t> [--tier n] [--model <key>] [--exclude-provider p] [--writes] [--background]` → prints runId then final status; `--background` detaches (`spawn(process.execPath, [bin, 'run', ...rest], { detached: true, stdio: 'ignore' }).unref()`) and prints runId immediately.
  - `status [runId]`.
  - `usage` → per provider `percent / fidelity / resets / WARN|HANDOFF` markers; syncs codex first.
  - `handoff write --from-json <file>` | `handoff read`.
  - `log --kind <k> --text <t>`.
  - `install [--harness <name>...] [--dry-run]`, `install-statusline`.
- Install targets (verify each against the CLI's docs/`--help` before finalising; if a target differs, update this mapping in `install.mjs` and README): claude → `~/.claude/skills/crossagent`; codex → `~/.codex/skills/crossagent`; opencode → `~/.config/opencode/skills/crossagent`; agy → `~/.gemini/antigravity/skills/crossagent`; gemini → `~/.gemini/skills/crossagent`. Copy (not symlink: Windows symlinks need admin) the whole `skill/crossagent` folder, excluding nothing; overwrite only a folder whose `SKILL.md` has `name: crossagent`, otherwise refuse with a message.
  - `install-statusline`: read `~/.claude/settings.json`; save the existing `statusLine.command` as `chain_command` in global config; set `statusLine` to `{ "type": "command", "command": "node \"<abs path to forward.mjs>\"" }`. Back up settings to `settings.json.crossagent-bak` first.

- [ ] **Step 1: Write failing tests:** one test per subcommand through `main()` with temp project/home and fake harness (assert exit codes and key output lines), plus `route exits 2 when nothing eligible`, `install dry-run lists targets`, `install refuses foreign folder`, `install-statusline chains existing command and backs up settings`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: crossagent CLI and installer`.

### Task 10: Model research and final routing table

**Files:**
- Create: `skill/crossagent/references/models.md`
- Modify: `skill/crossagent/routing.json`
- Test: existing `real routing.json loads…` test (Task 2) must still pass.

- [ ] **Step 1:** Run `node skill/crossagent/bin/crossagent.mjs detect` and each CLI's model listing (e.g. `opencode models`, Codex model picker/config, gemini/agy `--model` help) to get exact model IDs, including which GPT models Codex offers on the user's plan. Fill `harnesses` ids; drop `id_unverified`.
- [ ] **Step 2:** Research each model from primary sources first (provider model cards, Artificial Analysis, LMArena, SWE-bench, Terminal-Bench, Agents' Last Exam). For each: tier, strengths, weaknesses, cost, speed, sources with dates; flag self-reported numbers. Write `models.md` with one section per model and a closing "why each routing cell" table.
- [ ] **Step 3:** Replace `gpt-codex` with real GPT keys (e.g. one strong tier-3 and one cheaper tier); update `types` preference lists where evidence warrants, keeping spec §7 order unless the research contradicts it (note any change and its source in `evidence`). Set `updated`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `docs: model research and evidence-based routing table`.

### Task 11: SKILL.md and procedure references

**Files:**
- Create: `skill/crossagent/SKILL.md`, `skill/crossagent/references/{setup,routing,crosscheck,brainstorm,handoff}.md`, `README.md`
- Test: `test/skill.test.mjs`

**Interfaces:**
- Consumes: CLI subcommands exactly as named in Task 9 (invoke as `node <skill dir>/bin/crossagent.mjs …`; SKILL.md tells the model to resolve `<skill dir>` as the folder containing SKILL.md).

Content decisions:
- Frontmatter: `name: crossagent`; `description:` triggers on brainstorming with multiple models/agents, working on a complex project with subagents, cross-checking or second opinions from other LLMs/providers, routing work to cheaper or specialised models. Under 1,024 chars.
- `SKILL.md` body ≤ 150 lines: on trigger, read `orchestrator.md` handoff if present and resume; else `setup.md`. Then the loop: decompose → label type + minimum tier → check `usage` (relay any WARN to the user once per provider per session) → `run` → at each checkpoint `crosscheck.md` → update orchestrator handoff after every checkpoint and every dispatch. Checkpoint definition from spec §8.1 step 3. Orchestrator's own plans go through cross-check. Links to each reference.
- `setup.md`: run `detect`; ask the user (one message) whether to use subagents and which detected models to allow, showing provider and tier; ask Claude plan, Google daily cap (default 1500), DeepSeek budget only for providers they allowed; save with `config`.
- `crosscheck.md`: reviewer via `route --type review --exclude-provider <author provider>`; reviewer gets the task, the output/diff, and no hint of the expected verdict; verdict format `PASS` / `FAIL` with numbered issues. On FAIL: author gets one rebuttal run with the issues; orchestrator rules, logs `ruling` with its own provider named. Degraded: log `degraded-review`, tell the user once per session. Merge a writes-worktree only after PASS or a ruling in favour.
- `brainstorm.md`: `brainstorm-seats`; round 1 independent prompts (identical brief, no other seats' output); round 2 each seat critiques all other ideas anonymised as A/B/C; orchestrator writes ranked shortlist with disagreements, logged `brainstorm`.
- `handoff.md`: orchestrator handoff fields and when to write; how to resume a `handed-off` run.
- `README.md`: what it is, install (`node skill/crossagent/bin/crossagent.mjs install`), manual install paths, usage-tracking fidelity table from spec §6, optional status line.

- [ ] **Step 1: Write failing tests:** `SKILL.md has name crossagent and description under 1024 chars`, `SKILL.md under 150 lines`, `every references/*.md linked from SKILL.md exists`, `every crossagent subcommand mentioned in skill docs exists in cli.mjs` (regex `crossagent\.mjs (\w[\w-]*)` against the subcommand list exported from `cli.mjs` as `SUBCOMMANDS`).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Write the docs; export `SUBCOMMANDS` from `cli.mjs`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: crossagent skill instructions and references`.

### Task 12: Real-harness smoke test

**Files:**
- Create: `docs/smoke-test.md` (results)

- [ ] **Step 1:** `node skill/crossagent/bin/crossagent.mjs install --dry-run`, then `install`; confirm the skill appears in each harness (start each and ask it to list skills, or check its skills directory).
- [ ] **Step 2:** In a throwaway git repo, for each allowed model run `crossagent run --type simple --task <file>` with a task "create hello.txt containing the model name"; expect status `done`, `usage` reflects the run with the right fidelity.
- [ ] **Step 3:** Cross-check path: run a coding task on a Claude model, then `route --type review --exclude-provider anthropic` and a review run; expect a non-Anthropic reviewer.
- [ ] **Step 4:** Reroute path: `config set google_daily_cap 1`, run two `creative` tasks; expect the second to route away from Google, and a `WARN`/`HANDOFF` marker in `usage`.
- [ ] **Step 5:** Record outcomes per harness (pass/fail + notes) in `docs/smoke-test.md`; fix any adapter bugs found (each fix gets a fixture + test in Task 4's test file).
- [ ] **Step 6:** Commit `test: real-harness smoke results`.
