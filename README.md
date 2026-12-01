# crossagent

An agent skill that turns the coding agent you are in into an orchestrator over subagents on other providers' models. It works in Claude Code, Codex, OpenCode, Antigravity (`agy`) and Gemini CLI.

It does three things:

1. **Routes** each task to a suitable model by task type and minimum tier, among the models you allowed that still have quota.
2. **Cross-checks** every significant checkpoint with a model from a different provider.
3. **Brainstorms** with models from several providers that cannot see each other's ideas until the critique round.

Underneath, it tracks usage per provider, warns you at 80%, and hands work to another provider at 95% (both configurable) so a limit never loses work. Everything is resumable from files in `.crossagent/`.

The skill is `skills/crossagent/`: `SKILL.md` and `references/` hold the instructions for the orchestrating model; `bin/crossagent.mjs` is a Node CLI that does the bookkeeping (detection, routing, usage, runs, handoffs, log).

## Requirements

- Node.js 20 or newer. No npm dependencies.
- At least one of these CLIs, installed and logged in: `claude`, `codex`, `opencode`, `agy`, `gemini`. Each one you add makes its provider's models available as subagents.

| Provider | Models | Runs through |
|---|---|---|
| Anthropic | Claude Haiku, Sonnet, Opus 5.5 | `claude` |
| Google | Gemini 4 Hydrogen, Neon, Carbon | `agy`, else `gemini` |
| OpenAI | GPT models your ChatGPT plan offers | `codex` |
| DeepSeek | DeepSeek 4.1 Flash, V4 Pro | `opencode` with a DeepSeek API key |

Gemini CLI in headless mode refuses some Google plan tiers. In that case `agy` runs the Gemini models; the routing table prefers `agy` already. Models your plan does not offer are skipped automatically and logged; remove them with `config deny <key> --global`.

Model choices and the evidence behind them: [skills/crossagent/references/models.md](skills/crossagent/references/models.md). The routing table is `skills/crossagent/routing.json`, editable.

## Install

### With `npx skills` (recommended)

Using the [skills CLI](https://github.com/vercel-labs/skills), no clone needed:

```
npx skills add gabi200/crossagent -g
```

`-g` installs for your user instead of the current project. The CLI asks which agents to install for; name them up front with `-a` (for example `-a claude-code -a codex`) and skip prompts with `-y`. It installs the whole skill folder, including the bundled CLI in `bin/` and `lib/`. Update later with `npx skills update crossagent`.

### With the bundled installer

From a clone of this repository:

```
node skills/crossagent/bin/crossagent.mjs install --dry-run
node skills/crossagent/bin/crossagent.mjs install
```

`--dry-run` prints where it would install without copying. `install` copies the skill folder into each harness's user skills directory. It installs for the harnesses `detect` found in the current directory, or for all of them if `detect` has not run. Pick harnesses with `--harness <name>` (repeatable). It never overwrites a folder whose `SKILL.md` is not crossagent's.

| Harness | Skills directory |
|---|---|
| Claude Code (`claude`) | `~/.claude/skills/crossagent` |
| Codex (`codex`) | `~/.codex/skills/crossagent` |
| OpenCode (`opencode`) | `~/.config/opencode/skills/crossagent` |
| Gemini CLI (`gemini`) | `~/.gemini/skills/crossagent` |
| Antigravity (`agy`) | `~/.agents/skills/crossagent` |

`~` is your home directory (`%USERPROFILE%` on Windows).

### Manual install

Copy the whole `skills/crossagent` folder to the directory in the table above for each harness you use. Keep the folder name `crossagent`. Re-run `install` (or copy again) to update.

## Use

Ask your agent for multi-model work: "brainstorm this with several models", "use subagents for this project", "get a second opinion from another provider", "route the simple parts to cheaper models". The skill loads and, on first run:

1. runs `detect` to find installed CLIs,
2. asks you once whether to use subagents, which models to allow, your Claude plan, your Google daily cap (default 1500) and a DeepSeek budget, only for providers you allow,
3. saves the answers. Later sessions do not ask again.

Then it decomposes the work, dispatches subagents (each `run` starts in the background and is polled with `status <runId>`, so no tool-call timeout can cut it off), cross-checks each checkpoint with a different provider, and keeps `.crossagent/handoff/orchestrator.md` current. Decisions, verdicts and rulings go to `.crossagent/log.md`.

You can run the CLI yourself:

```
node skills/crossagent/bin/crossagent.mjs --help
node skills/crossagent/bin/crossagent.mjs usage
node skills/crossagent/bin/crossagent.mjs status
```

## Usage tracking

Each provider exposes usage differently, so fidelity varies.

| Provider | Source | Fidelity |
|---|---|---|
| Claude (Pro / Max) | `rate_limits` that Claude Code passes to its status line, recorded by the optional crossagent status line. Between readings, tokens from headless runs are added on top of the last reading at the measured tokens-per-percent rate. | Exact with the status line; without it, unknown (backstop only) |
| OpenAI (Codex) | `rate_limits` in Codex session logs under `~/.codex/sessions`, read after each run and on `usage` | Exact |
| Google (Gemini) | requests crossagent sent today vs your configured daily cap | Estimated |
| DeepSeek | spend per run vs your budget (`day` or `month`); account balance shown when `DEEPSEEK_API_KEY` is set | Spend (unknown without a budget) |

**Backstop for all providers:** when a CLI reports a rate-limit or quota error, crossagent marks that provider exhausted until its reset time (or `cooldown_minutes`), writes a handoff file for the run, and reroutes it to another model.

`usage` marks a provider `WARN` at `warn_at` (80) and `HANDOFF` at `handoff_at` (95). At `HANDOFF` the router skips that provider; a running subagent on an exact-fidelity provider is stopped and handed off.

### Optional Claude Code status line

For exact Claude usage, install the status line add-on. Run it from the installed copy so the path stays valid:

```
node ~/.claude/skills/crossagent/bin/crossagent.mjs install-statusline
```

It sets `statusLine` in `~/.claude/settings.json`, saves the old file as `settings.json.crossagent-bak`, and chains any existing status-line command so your current status line still shows. To undo, restore the backup.

## Project files

| Path | Holds |
|---|---|
| `.crossagent/config.json` | project config (overrides `~/.crossagent/config.json`) |
| `.crossagent/harnesses.json` | detected CLIs |
| `.crossagent/runs/<runId>/` | task, output, progress, meta for each run |
| `.crossagent/worktrees/<runId>/` | git worktree of a writing run, on branch `crossagent/<runId>` |
| `.crossagent/handoff/` | `orchestrator.md` and per-run handoffs |
| `.crossagent/log.md` | reviews, rulings, reroutes, brainstorm results |
| `~/.crossagent/usage.json` | per-provider usage (per account, not per project) |

Set `CROSSAGENT_HOME` to move `~/.crossagent`.

## Tests

```
npm test
```
