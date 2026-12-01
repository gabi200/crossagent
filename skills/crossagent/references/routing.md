# Routing and dispatch

`<skill dir>` is the folder that contains SKILL.md. The evidence behind every routing choice is in [models.md](models.md). The table itself is `<skill dir>/routing.json`.

## Label each task

Give every task one type and a MINIMUM tier.

| Type | Use for |
|---|---|
| `simple` | renames, boilerplate, summaries, file sweeps, mechanical edits |
| `coding` | normal feature work, bug fixes, tests |
| `reasoning` | architecture, hard debugging, plans, tricky trade-offs |
| `long_horizon` | many dependent steps in one run |
| `creative` | prose, naming, copy |
| `review` | cross-checks (see [crosscheck.md](crosscheck.md)) |
| `brainstorm` | brainstorm seats (see [brainstorm.md](brainstorm.md)) |

| Tier | Meaning |
|---|---|
| 1 | cheap and fast; anything will do |
| 2 | solid mid-price model |
| 3 | strongest models only |

The tier is a floor. The router walks the type's preference list and takes the first model that is allowed, rated at or above the tier, on a provider below `handoff_at`, and runnable by an installed CLI. Pick the lowest tier that can do the task well. Use tier 3 for plans, architecture and reviews of risky work.

Preview a choice without running anything:

```
node <skill dir>/bin/crossagent.mjs route --type coding --tier 2
```

It prints `<model key> via <cli>`, or `no eligible model for type "<t>"` (exit 2). On exit 2, lower the tier, try another type, or tell the user which models or CLIs are missing.

## Check usage before every dispatch

```
node <skill dir>/bin/crossagent.mjs usage
```

Each row is a provider: used percent, fidelity, reset time and marks.

- `WARN`: at or above `warn_at` (80%). Tell the user once per provider per session, for example "Anthropic is at 84% of its 5-hour limit, resets 14:00". Then carry on.
- `HANDOFF`: at or above `handoff_at` (95%). The router skips this provider and a running subagent on it is stopped and handed off. Reroute nothing by hand. If you have not yet told the user about this provider this session, tell them now.

WARN and HANDOFF share one notice per provider per session: give it at whichever you see first.
- `EXHAUSTED`: the provider hit a limit error. Skipped until its reset time.
- `?` percent: no reading yet (fidelity `unknown`). The provider is still usable; only the limit-error backstop protects it.

Fidelity: `exact` (Claude via the optional status line, Codex from its session logs), `estimated` (Google request counts vs the daily cap), `spend` (DeepSeek spend vs budget), `unknown` (no reading). Whatever the fidelity, a limit error from a CLI marks the provider exhausted and the run is rerouted.

## Dispatch

Write the task to a file first. Never pass task text on the command line.

```
node <skill dir>/bin/crossagent.mjs run --task .crossagent/tasks/<name>.md --type coding --tier 2
```

Options:

- `--writes`: the task edits files. In a git repo the run gets its own worktree at `.crossagent/worktrees/<runId>` on branch `crossagent/<runId>`. Outside git, writing runs wait for each other.
- `--wait`: block until the run ends and print its final status (exit 0 done, 3 handed-off, 1 failed). For scripts only: a run can outlast any tool-call timeout, so you never use it.
- `--model <key>`: pin a model. If it is not eligible, the run logs a warning and routes by `--type` instead.
- `--exclude-provider <p>`: use any other provider first, even below `--tier`; fall back to this provider only when no other is usable (then the run is marked degraded).
- `--exclude-model <key>`: never use this model. Repeatable. Also works on `route`.

`run` always dispatches in the background and prints only the run id. Several runs can be out at once; give concurrent writing runs separate areas of code so their worktrees do not conflict when merged.

Poll every 30-60 s, doing other work in between:

```
node <skill dir>/bin/crossagent.mjs status <runId>
```

```
<runId>  done
model: claude-sonnet-5.5 via claude
attempts: claude-sonnet-5.5:ok
output: <project>/.crossagent/runs/<runId>/output.md
```

`running` means keep polling. The run has ended at `done`, `handed-off` or `failed`; `failed (orphaned)` means its background process died without finishing. Read the output file. `node <skill dir>/bin/crossagent.mjs status <runId> --json` gives the full record, including `worktree` and `worktreeBase` for a writing run.

Right after every dispatch, update your handoff ([handoff.md](handoff.md)).

## What `run` already handles

- Limit errors: the provider is marked exhausted, a handoff file is written, and the task is rerouted with it (up to `max_reroutes`).
- Crossing `handoff_at` mid-run (exact fidelity only) or passing `run_timeout_minutes`: the run is stopped, a handoff file is written, and the task is rerouted with it.
- DeepSeek budget: a run that could pass the budget is refused and rerouted.
- A model the user's plan does not offer: skipped for this run and logged as "is not available via". Suggest `node <skill dir>/bin/crossagent.mjs config deny <key> --global` to the user.
- A CLI that is not logged in: skipped and logged. Tell the user to log in to that CLI.

## Merging a writing run

Merge only after the checkpoint review PASSes or you ruled for the author ([crosscheck.md](crosscheck.md)).

1. Get `worktree` from `status <runId> --json`.
2. Commit inside the worktree: `git -C <worktree> add -A` then `git -C <worktree> commit -m "<summary>"`.
3. From the project: `git merge crossagent/<runId>`. Resolve conflicts yourself, or dispatch a `coding` task to resolve them.
4. Clean up: `git worktree remove <worktree>` then `git branch -d crossagent/<runId>`.

If the work is rejected, remove the worktree and delete the branch with `git branch -D`.
