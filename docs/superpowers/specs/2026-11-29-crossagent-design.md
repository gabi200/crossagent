# crossagent — design

Date: 2026-11-29
Status: draft, awaiting approval (builder check done)

## 1. Intent

A portable agent skill that lets whichever coding agent the user is in (Claude Code, Antigravity `agy`, Codex, OpenCode) act as an **orchestrator** over subagents running on *other* harnesses and models. Three jobs:

1. **Route** each piece of work to the model best suited to it (by task type and capability tier), among the models the user allowed and that still have quota.
2. **Cross-check** every significant checkpoint with a model from a *different provider*, so mistakes and single-model blind spots get caught.
3. **Brainstorm** with several models from different providers to get genuinely diverse ideas.

Underneath all three: **track usage limits** per provider, warn early, and hand work off to another provider before a limit stops it, so no work is lost.

The user wants this for their own projects first, but it must work for other users with different subscriptions and installed tools.

## 2. Goals, non-goals, anti-goals

**Goals**
- One skill folder that installs into all four harnesses and behaves the same in each.
- Any installed harness can be used as a subagent runner.
- Supported subagent models (initial set): Claude Haiku / Sonnet / Opus 5.5; Gemini 4 Hydrogen / Neon / Carbon; DeepSeek V4 Pro; DeepSeek 4.1 Flash; **OpenAI GPT models available through Codex** (exact models chosen in the research step, §8.6). Four providers: Anthropic, Google, OpenAI, DeepSeek.
- Deterministic bookkeeping (detection, routing table lookup, quota, thresholds, handoff files) done in code; judgment (task decomposition, brainstorm synthesis, ruling on disagreements) done by the orchestrator model.
- Work is always resumable from files on disk.

**Non-goals**
- No GUI or dashboard. Terminal + files.
- Not a general-purpose agent framework or a replacement for each harness's native subagents.
- No billing or account management; no scraping of provider web dashboards.

**Anti-goals (a failure even if it technically works)**
- Losing work because a limit was hit without a handoff file.
- Cross-checks that are rubber stamps (same provider reviewing itself, or reviewer told the "expected" answer).
- Brainstorm results that collapse into one model's idea because models saw each other's output too early.
- Silent overspend on the pay-per-token provider (DeepSeek).
- Asking the user the same setup questions every session.

## 3. Constraints

- Must run on Windows, macOS and Linux. The user's machine is Windows 11 with Git Bash and PowerShell.
- Node.js is the runtime for the helper (Gemini CLI and OpenCode are installed via npm, so Node is present wherever those are; the helper must still check and fail with a clear message if Node is missing).
- Subscription harnesses expose usage very unevenly (see §6). The design must degrade gracefully: exact where possible, estimated otherwise, with a reactive backstop everywhere.
- Subagent runs can take many minutes; nothing may depend on short tool-call timeouts.
- Installed versions on the reference machine: Claude Code 2.1.332, codex-cli 0.164.0, opencode 2.4.1, agy 1.5.20, gemini-cli 0.42.0.

## 4. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | Instructions only (`SKILL.md` tells the model to shell out and do the arithmetic) | Zero install; but quota and thresholds depend on the model remembering, and shell syntax differs per OS | Rejected: too unreliable for the parts that must not fail |
| **B** | **`SKILL.md` + bundled Node CLI `crossagent`** | Bookkeeping in code, judgment in the model; one small runtime dependency | **Chosen by the user** |
| C | MCP server exposing the same logic as tools | Clean typed calls; but per-harness setup for every user and long runs hit tool-call timeouts | Rejected |

## 5. Decisions made with the user

- **Packaging:** approach B.
- **Disagreements** (between brainstormers, or reviewer vs author at a checkpoint): the author gets **one rebuttal round**, then the **orchestrator rules** and records its reasoning in the log. No escalation to the user.
- **Brainstorming shape:** (1) 3–4 models from different providers generate ideas **independently**, without seeing each other's output; (2) each critiques the others' ideas; (3) the orchestrator merges into a **ranked shortlist** with the disagreements noted.
- **Usage tracking:** kept, with per-provider fidelity (§6). If subscriptions can't be tracked exactly, estimate plus reactive backstop rather than drop the feature.
- **Thresholds:** warn the user at **80%**; at a configurable threshold (**95% default**) the subagent writes a handoff file and work moves to a provider with headroom.
- **Orchestrator handoff:** the orchestrator keeps its own handoff file current at all times, so work can resume even if the orchestrator itself is cut off.
- **On trigger:** detect installed harnesses, ask whether to use subagents, and let the user choose which models are allowed.
- **Cross-check is mandatory** at each significant checkpoint and must use a different provider than the author.
- **GPT models are in the set**, run through Codex, making OpenAI a fourth provider for routing, cross-checks and brainstorms.
- **When no other provider is available** (only one provider allowed, or all others exhausted): **downgrade and label**. The review is done by a different model from the same provider (e.g. Opus reviewing Sonnet), the log marks it `degraded-review`, and the user is told once per session. Same rule for brainstorms with fewer than 3 providers: fill seats with different models, labelled.

## 6. Usage tracking (research findings → design)

| Provider (via) | Source of truth | Fidelity |
|---|---|---|
| Claude (Pro/Max, `claude`) | Claude Code passes `rate_limits.five_hour.used_percentage` and `rate_limits.seven_day.used_percentage` (+ `resets_at`) to the status-line script, subscribers only, after the first response ([docs](https://code.claude.com/docs/en/statusline)). One report of it missing on some versions ([#45133](https://github.com/anthropics/claude-code/issues/45133)). | **Exact** when the orchestrator runs inside Claude Code and the optional status-line add-on is installed (it writes the JSON to the usage store). Headless `claude -p` subagent runs likely don't expose it → fall back to estimate + backstop. |
| OpenAI (ChatGPT, `codex`) | Codex writes `token_count` events with `rate_limits` (primary 5h, secondary 7d) into session JSONL under `~/.codex/sessions` (third-party tools rely on this, e.g. [codex-ratelimit](https://github.com/xiangz19/codex-ratelimit)). Not officially documented. | **Exact after each run**, if verified on the installed version; otherwise estimate + backstop. |
| Google (AI Pro/Ultra, `gemini`, `agy`) | Daily request cap per plan (e.g. 1,500/day AI Pro, 2,000 Ultra) ([quota docs](https://geminicli.com/docs/resources/quota-and-pricing)). `/stats` is interactive-only. | **Estimated**: the helper counts requests it sent per day against the user's configured plan cap. Known caveat: users report caps lower than advertised and silent model downgrades. |
| DeepSeek (API key, via `opencode`) | Account balance endpoint + per-run token usage from `opencode run --format json`. | **Exact spend** against a user-set budget (e.g. $/day or $/month); percent = spend / budget. |

**Claude estimate between exact readings (builder's call, settled in design):** the user states their plan once (Pro / Max 5x / Max 20x). The helper sums tokens from headless `claude -p` runs on top of the last exact reading, and recalibrates its tokens-per-percent ratio whenever a new exact reading arrives. Same method applies to Codex if its logs prove unreliable.

**Reactive backstop (all providers):** the runner recognises rate-limit / quota-exhausted errors in each CLI's output and exit codes, marks that provider as exhausted until its reset time (or a configurable cooldown), writes the handoff file, and reroutes.

**Thresholds:** per provider, the helper reports `used %` and fidelity (`exact` / `estimated` / `spend`). `crossagent usage` prints warnings at `warn_at` (80) and the runner refuses to start new work on a provider at or above `handoff_at` (95); a running subagent that crosses `handoff_at` (detectable only where fidelity is exact or spend) is told to wrap up and write a handoff.

## 7. Model routing

Two dimensions: **task type** and **tier**. *(Design call.)* Each model carries a strength rating 1–3 (1 cheap/fast, 3 strongest). The orchestrator labels each task with a type and a **minimum** tier; `route` walks that type's preference list, skips models rated below the tier, models not allowed, and providers at or above `handoff_at`, and returns the first match. `--exclude-provider` enforces cross-provider review; if nothing matches, the degraded-review rule applies.

Initial table (to be refined by the builder's research task, §8.6). Evidence so far: Gemini 4 Neon is the best-scoring all-rounder, Carbon is strongest on long-horizon multi-step work but very slow, Hydrogen is the fastest/cheapest ([bito comparison](https://bito.ai/blog/gemini-4-neon-vs-carbon-hydrogen/), Artificial Analysis index Neon 61 / Carbon 60 / Hydrogen 54 per secondary sources). DeepSeek V4 Pro reports strong agentic/coding numbers (self-reported) at very low cost; no trustworthy benchmarks found for 4.1 Flash.

| Task type | Preference order (first allowed with headroom wins) |
|---|---|
| Simple / mechanical (renames, boilerplate, summaries, file sweeps) | DeepSeek 4.1 Flash → Claude Haiku 5.5 → Gemini 4 Hydrogen |
| Coding (normal) | Claude Sonnet 5.5 → DeepSeek V4 Pro → Gemini 4 Neon |
| Hard reasoning / architecture | Claude Opus 5.5 → Gemini 4 Neon → DeepSeek V4 Pro |
| Long-horizon multi-step | Gemini 4 Carbon → Claude Opus 5.5 → Gemini 4 Neon |
| Creative prose / naming / copy | Gemini 4 Neon → Claude Opus 5.5 → Gemini 4 Hydrogen |
| Review / cross-check | strongest allowed model from a **different provider** than the author: Opus 5.5 ↔ Gemini 4 Neon ↔ strongest GPT, with DeepSeek V4 Pro as fourth option |
| Brainstorm participant | one strong model per provider, 3–4 providers where available |

The table ships as an editable `routing.json`; each entry records its evidence and date so it can be refreshed.

**Model → harness mapping (verified flags on the reference machine):**
- Claude models → `claude -p --model <id> --output-format json`
- Gemini models → `gemini -p … -m <id> -o json` or `agy --print … --model <id> --output-format json` (prefer whichever is installed; `agy` supports `--json-schema` for structured output)
- DeepSeek models → `opencode run -m deepseek/<id> --format json`
- GPT models → `codex exec -m <id> --json` (Codex can also run other providers' models if the user configured it)

Exact model IDs per CLI are discovered/verified by `crossagent detect`, not hardcoded blindly.

## 8. Components

### 8.1 `SKILL.md` (the judgment layer)
Frontmatter name `crossagent` with a description that triggers on: brainstorming with multiple models, multi-agent work on a complex project, cross-checking / second opinions from other LLMs. Body instructs the orchestrator to:
1. Run `crossagent detect`; if no saved config, ask the user whether to use subagents and which detected models to allow; save via `crossagent config`.
2. Decompose work into tasks, label each with type + tier, and dispatch with `crossagent run`.
3. Define checkpoints up front (end of a plan phase, a finished feature, a finished document section, before anything irreversible) and run the mandatory cross-provider review at each.
4. Apply the disagreement rule (one rebuttal, then rule and log).
5. Run brainstorms using the three-step shape.
6. Check `crossagent usage` before each dispatch and relay 80% warnings to the user.
7. Update the orchestrator handoff after every checkpoint and every dispatch.
8. Treat its own plans as authored work needing cross-provider review; when ruling on a disagreement, log which provider the orchestrator runs on. *(Design call.)*

Kept short; detailed procedures live in `references/` files loaded on demand (brainstorm.md, crosscheck.md, handoff.md, routing.md).

### 8.2 `crossagent` helper (Node, no heavy deps)
Subcommands:
- `detect`: find installed harnesses, versions, auth state where checkable, and available model IDs. Writes `.crossagent/harnesses.json`.
- `config`: read/write the project config (allowed models, plan caps, DeepSeek budget, thresholds).
- `route --type <t> --tier <n> [--exclude-provider <p>]`: return the chosen model + harness. Pure, testable.
- `run --task <file> [--model <m> | --type … --tier …] [--background] [--writes]`: build the harness command, run it, capture output to `.crossagent/runs/<id>/`, record usage, detect limit errors, and on exhaustion write a handoff and re-dispatch to the next route (bounded retries).
  - *(Design call)* **Concurrency:** read-only runs (research, brainstorm, review) run in parallel in the project directory. Runs flagged `--writes` each get their own git worktree on a per-run branch; their changes are merged by the orchestrator only after the checkpoint cross-check passes. In a non-git project, writing runs are serialised.
  - *(Design call)* **Cut-off handoffs:** every subagent prompt requires it to keep `.crossagent/runs/<id>/progress.md` current (done / doing / next). When a run dies on a limit or is stopped, the helper composes `handoff/<run-id>.md` from progress.md + the worktree diff + captured output + the task file; the next model resumes from that. Where usage is exact, the helper stops a run that crosses `handoff_at` rather than waiting for a hard failure.
  - *(Design call)* **DeepSeek spend:** before each DeepSeek run the helper checks remaining budget against a per-run cost cap estimate and refuses if it would exceed the budget.
- `usage`: print per-provider %, fidelity, reset times, warnings.
- `handoff write|read`: write/read handoff files from a structured input.
- `status`: list runs (running/done/failed/handed-off).

### 8.3 Project state (`.crossagent/` in the project)
- `config.json`: allowed models, thresholds (`warn_at` 80, `handoff_at` 95), Google plan cap, DeepSeek budget.
- `runs/<id>/`: task.md, output, meta.json (model, harness, tokens, duration, outcome).
- `handoff/orchestrator.md`: current state of the overall project (goal, done, in progress, next, open decisions, run IDs).
- `handoff/<run-id>.md`: per-subagent handoff when a run is cut off or rerouted.
- `log.md`: decisions, cross-check verdicts and rulings, brainstorm outcomes.

Global user defaults (allowed models, plan caps) live in `~/.crossagent/config.json`, overridden per project.

Usage is per account, not per project, so `~/.crossagent/usage.json` (global) holds per-provider counters, last exact readings and exhausted-until timestamps. *(Design call, made while planning.)*

### 8.4 Optional Claude Code add-on
A status-line script that forwards `rate_limits` JSON into the usage store (and still prints a normal status line). Installed by `crossagent install-statusline`, only with the user's consent, preserving any existing status-line command by chaining it.

### 8.5 Installation
`crossagent install` copies/links the skill folder into each detected harness's skills directory (Claude Code `~/.claude/skills/`, Codex, OpenCode and Antigravity equivalents, verified per tool). README documents manual install.

### 8.6 Research deliverable
`references/models.md`: per-model benchmark summary (sources, dates), strengths/weaknesses, cost, speed, and the reasoning behind each `routing.json` cell. Prefer primary sources (provider model cards, Artificial Analysis, LMArena, SWE-bench, Terminal-Bench); flag self-reported numbers.

## 9. Left to the builder

- Exact skill install paths for Codex, OpenCode and Antigravity; exact model IDs per CLI, including which GPT models Codex offers on the user's plan.
- Error-string / exit-code signatures for limit exhaustion per CLI (collect real samples).
- Whether Codex session logs carry `rate_limits` on the installed version.
- Safe default permission flags for subagent runs per harness (prefer each tool's workspace-write / auto-edit mode over full bypass; make it configurable).
- Retry limits, cooldown defaults, background-run mechanics on Windows vs POSIX.
- Test strategy: unit tests for routing, thresholds and handoff formatting; harness runners tested with stubbed CLIs.
