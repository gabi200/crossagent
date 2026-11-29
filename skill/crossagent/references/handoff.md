# Handoffs

`<skill dir>` is the folder that contains SKILL.md.

There are two kinds of handoff file, both in `.crossagent/handoff/`:

- `orchestrator.md`: your own state. You write it.
- `<runId>.md`: a subagent's state when its run was cut off. The CLI writes it.

## Your handoff: when

Write it after EVERY dispatch and after EVERY checkpoint (review verdict, ruling, merge, brainstorm shortlist). Also write it before any long wait. If you are cut off, the next session, possibly on another model, starts from this file and nothing else.

## Your handoff: how

Write a JSON file, for example `.crossagent/handoff/orchestrator.json`:

```json
{
  "goal": "Add CSV export to the reports page. Orchestrator: claude-opus-5.5 (anthropic).",
  "done": [
    "Plan reviewed by gemini-4-neon: PASS (log 2026-11-30)",
    "Export endpoint: run 20261130-101500-ab12, reviewed PASS, merged"
  ],
  "inProgress": [
    "UI button: run 20261130-110200-cd34 (--writes, worktree .crossagent/worktrees/20261130-110200-cd34), awaiting review"
  ],
  "next": [
    "Cross-check the UI run with --exclude-provider anthropic",
    "Checkpoint before release: review full diff, then ask the user before pushing"
  ],
  "openDecisions": [
    "Reviewer FAILed issue 2 on the UI run; rebuttal not yet dispatched"
  ],
  "runs": [
    "20261130-101500-ab12 coding tier 2 claude-sonnet-5.5 done, merged",
    "20261130-110200-cd34 coding tier 2 writes, running"
  ]
}
```

Then:

```
node <skill dir>/bin/crossagent.mjs handoff write --from-json .crossagent/handoff/orchestrator.json
```

It renders `.crossagent/handoff/orchestrator.md`. Include every field. Use an empty list when there is nothing.

What each field must hold:

- `goal`: the user's goal in one or two sentences, plus your model and provider.
- `done`: finished tasks with their run ids and review verdicts.
- `inProgress`: dispatched runs not yet settled, with run id, `--writes` or not, and worktree path.
- `next`: the remaining tasks and checkpoints, in order, with their type and tier.
- `openDecisions`: FAILs awaiting rebuttal or ruling, questions you are waiting on the user for, choices not yet made.
- `runs`: every run id with type, tier, model and status.

Write it so a model that has never seen this conversation can continue. Name files and run ids, not "the thing we discussed".

## Resuming from your handoff

1. `node <skill dir>/bin/crossagent.mjs handoff read`.
2. `node <skill dir>/bin/crossagent.mjs status` to see what happened to the runs it lists while you were away.
3. Settle finished runs (read output, cross-check), resume handed-off runs (below), then carry on with `next`.
4. Do not ask the user setup questions again.

## Resuming a `handed-off` run

A run ends `handed-off` when every eligible model hit a limit or `max_reroutes` ran out. `status <runId>` shows `handoff: .crossagent/handoff/<runId>.md`. That file holds the original task, the progress so far, the changes made, the last output and the next step.

Re-dispatch with the handoff file as the task, same type and tier:

```
node <skill dir>/bin/crossagent.mjs run --task .crossagent/handoff/<runId>.md --type <type> --tier <tier>
```

It prints a new run id; poll `status <new runId>` every 30-60 s as for any run.

For a writing run, its changes are still in its worktree. Commit them there (`git -C <worktree> add -A`, then `git -C <worktree> commit -m "partial: <runId>"`). Copy the handoff file to a new task file, add the line "First run `git merge crossagent/<runId>` in your working directory; it holds the previous model's changes.", and dispatch that file with `--writes`. The new run's branch replaces the old one for review and merge.

If `usage` shows every allowed provider at HANDOFF or EXHAUSTED, the re-dispatch will fail too. Record it in `openDecisions`, write your handoff, and tell the user when the earliest provider resets (from `usage`).

Write your handoff after the re-dispatch.
