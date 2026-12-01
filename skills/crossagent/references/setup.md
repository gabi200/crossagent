# Setup (first run only)

Run this only when there is no orchestrator handoff and `allowed_models` is empty. Ask the user once. Never ask these questions again in a later session; the answers are saved.

`<skill dir>` is the folder that contains SKILL.md.

## 1. Detect

```
node <skill dir>/bin/crossagent.mjs detect
```

It prints the installed agent CLIs (`claude`, `codex`, `opencode`, `gemini`, `agy`) and saves them to `.crossagent/harnesses.json`. If it prints `no supported agent CLIs found`, tell the user crossagent needs at least one of these CLIs installed and logged in, and do the work yourself.

## 2. Work out which models are usable

Read `<skill dir>/routing.json`. Its `models` map gives each model key a `provider`, a `tier` (1 cheap/fast, 2 solid, 3 strongest) and the `harnesses` that can run it. A model is usable if at least one of its harnesses was detected.

| Provider | Runs through |
|---|---|
| anthropic (Claude) | `claude` |
| google (Gemini) | `agy`, else `gemini` |
| openai (GPT) | `codex` |
| deepseek | `opencode` (needs a DeepSeek API key configured in opencode) |

Gemini CLI in headless mode refuses some Google plan tiers. If so, `agy` runs the Gemini models instead; the routing table already prefers `agy`.

## 3. Ask the user, in ONE message

Ask everything below in a single message. Only ask the plan questions for providers whose models the user might allow.

1. Use subagents for this project? (yes / no)
2. Which models to allow. List each usable model as `key — provider, tier N`, for example `claude-sonnet-5.5 — anthropic, tier 2`. Suggest allowing all of them.
3. If any Claude model is listed: Claude plan — `pro`, `max5x` or `max20x`.
4. If any Gemini model is listed: Google daily request cap (default `1500` for AI Pro; `2000` for Ultra).
5. If any DeepSeek model is listed: DeepSeek budget in USD and its period (`day` or `month`). DeepSeek is pay-per-token, so without a budget its spend is not limited.
6. If you run inside Claude Code and Claude models are allowed: may crossagent install a Claude Code status line that records exact Claude usage? It keeps any existing status line by chaining it.

Show the defaults: warn at 80% of a limit, hand off at 95%. Say they can be changed later.

## 4. Save the answers

Models and plans are per account, so save them globally. The subagent choice is per project.

```
node <skill dir>/bin/crossagent.mjs config set use_subagents true
node <skill dir>/bin/crossagent.mjs config allow <model key> <model key> ... --global
node <skill dir>/bin/crossagent.mjs config set claude_plan max5x --global
node <skill dir>/bin/crossagent.mjs config set google_daily_cap 1500 --global
node <skill dir>/bin/crossagent.mjs config set deepseek_budget.amount_usd 20 --global
node <skill dir>/bin/crossagent.mjs config set deepseek_budget.period month --global
```

Skip the lines for providers the user did not allow. If the user said no to subagents, save `config set use_subagents false` and stop.

If the user agreed to the status line:

```
node <skill dir>/bin/crossagent.mjs install-statusline
```

Never run it without the user's consent.

Check the result with `node <skill dir>/bin/crossagent.mjs config get`.

## Config keys

| Key | Default | Meaning |
|---|---|---|
| `use_subagents` | unset (treated as yes) | `false` turns the skill off for the project |
| `allowed_models` | `[]` | model keys the router may use |
| `claude_plan` | `null` | `pro`, `max5x` or `max20x` |
| `google_daily_cap` | `1500` | Gemini requests per day |
| `deepseek_budget` | `{ amount_usd: null, period: "month" }` | DeepSeek spend limit |
| `deepseek_run_cap_usd` | `0.5` | a DeepSeek run is refused if this much more spend would pass the budget |
| `warn_at` | `80` | percent at which `usage` shows WARN |
| `handoff_at` | `95` | percent at which a provider is skipped and running work hands off |
| `max_reroutes` | `2` | reroutes per run before it ends `handed-off` |
| `cooldown_minutes` | `60` | how long a provider stays exhausted when its reset time is unknown |
| `run_timeout_minutes` | `60` | a run longer than this is stopped and handed off |
| `permissions` | `edit` | permission mode passed to subagent CLIs |

Values are parsed as JSON when possible, else kept as text. Without `--global` a value goes to the project's `.crossagent/config.json`, which overrides the global one.

Later changes: `config allow <key> --global` and `config deny <key> --global` add or remove models. Use `deny` when the log says a model "is not available via" a CLI: the user's plan does not offer it.
