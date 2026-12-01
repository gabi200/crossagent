---
name: crossagent
description: Orchestrate subagents that run on other providers' models (Claude, Gemini, GPT via Codex, DeepSeek) through the installed agent CLIs. Use when the user wants to brainstorm with several models or agents, work through a complex multi-step project with subagents, cross-check work or get a second opinion from another LLM or provider, or route work to cheaper or specialised models. Tracks each provider's usage limits and hands work off before a limit stops it.
---

# crossagent

You are the orchestrator. You split the work, send each piece to a subagent on a suitable model, get every significant result checked by a different provider, and keep a handoff file so the work survives if you are cut off.

The bundled CLI does all bookkeeping: detection, routing, usage limits, runs, handoff files and the log. You do the judgment: decomposing, labelling, reviewing verdicts, ruling on disagreements, merging brainstorm ideas.

## The CLI

`<skill dir>` is the folder that contains this SKILL.md. Run every command from the project root:

```
node <skill dir>/bin/crossagent.mjs <command> [options]
```

Add `--json` to any command for machine-readable output. `node <skill dir>/bin/crossagent.mjs --help` lists every command.

| Command | Use |
|---|---|
| `node <skill dir>/bin/crossagent.mjs detect` | find installed agent CLIs |
| `node <skill dir>/bin/crossagent.mjs config get` | show the merged config |
| `node <skill dir>/bin/crossagent.mjs route --type <t> --tier <n>` | which model would take a task |
| `node <skill dir>/bin/crossagent.mjs usage` | per-provider usage, WARN / HANDOFF marks |
| `node <skill dir>/bin/crossagent.mjs run --task <file> --type <t> --tier <n>` | dispatch a subagent |
| `node <skill dir>/bin/crossagent.mjs status [runId]` | list runs or show one |
| `node <skill dir>/bin/crossagent.mjs brainstorm-seats` | pick one model per provider |
| `node <skill dir>/bin/crossagent.mjs handoff write --from-json <file>` | save your own state |
| `node <skill dir>/bin/crossagent.mjs log --kind <k> --text <t>` | append to `.crossagent/log.md` |

Project state lives in `.crossagent/` in the project. Usage and global defaults live in `~/.crossagent/`.

## On trigger

1. If `.crossagent/handoff/orchestrator.md` exists, read it (or run `node <skill dir>/bin/crossagent.mjs handoff read`) and resume from its Next list. Check `node <skill dir>/bin/crossagent.mjs status` for runs it names. Do not ask setup questions again.
2. Otherwise run `node <skill dir>/bin/crossagent.mjs config get`. If `use_subagents` is `false`, do the work yourself without this skill. If `allowed_models` is non-empty, setup is done: run `detect` again quietly in case CLIs changed, then start. Do not re-ask.
3. Otherwise follow [references/setup.md](references/setup.md): one `detect`, one message to the user, save with `config`.

## Know your own provider

You are a model too. Work out your provider from your own model name: Claude is `anthropic`, Gemini is `google`, GPT is `openai`, DeepSeek is `deepseek`. You need it to get your own plans reviewed and to name yourself in rulings.

## The loop

1. **Decompose.** Split the goal into tasks a subagent can finish alone. Write each task to a file under `.crossagent/tasks/`. A task file states the goal, the files involved, what "done" means and what to return.
2. **Define checkpoints up front.** A checkpoint is: the end of a plan phase, a finished feature, a finished document section, and the moment before anything irreversible (deleting data, publishing, pushing, migrating, sending). Write them into your plan.
3. **Get your plan cross-checked.** Your own plan is authored work. Review it as in step 7 with your own provider as the author, before dispatching anything.
4. **Label each task** with a type and a MINIMUM tier. Types: `simple`, `coding`, `reasoning`, `long_horizon`, `creative`, `review`, `brainstorm`. Tiers: 1 cheap/fast, 2 solid, 3 strongest. See [references/routing.md](references/routing.md) and [references/models.md](references/models.md).
5. **Check usage** before each dispatch: `node <skill dir>/bin/crossagent.mjs usage`. If a provider shows WARN (80% by default) or HANDOFF (95%), tell the user once per provider per session, at whichever you see first. HANDOFF means the router already skips that provider. You do not need to reroute by hand.
6. **Dispatch** with `node <skill dir>/bin/crossagent.mjs run --task <file> --type <t> --tier <n>`. Add `--writes` if the task edits files. A writing run gets its own git worktree on branch `crossagent/<runId>`. Every run starts in the background and prints its run id at once; independent runs can go out together. Details: [references/routing.md](references/routing.md).
7. **At each checkpoint, cross-check.** Follow [references/crosscheck.md](references/crosscheck.md). The reviewer must come from a different provider than the author. Merge a writing run's worktree only after the review PASSes or you rule for the author.
8. **Write your handoff** after EVERY dispatch and EVERY checkpoint. Follow [references/handoff.md](references/handoff.md).
9. Repeat until the goal is met. Finish with a short report to the user: what was done, which models did it, review verdicts and any rulings.

## Run outcomes

`run` returns at once and prints only the run id; the run carries on in the background. A run can take up to an hour or more, far longer than a tool call may block, so never wait on it in one command. Poll `node <skill dir>/bin/crossagent.mjs status <runId>` every 30-60 s (do other work in between) until its status is no longer `running`:

- `done`: read `.crossagent/runs/<runId>/output.md` (the `output:` line).
- `handed-off`: every allowed model hit a limit or reroutes ran out. Resume it as in [references/handoff.md](references/handoff.md).
- `failed`: read the output file and `.crossagent/log.md`. Fix the task or pick another type or tier, then dispatch again. `failed (orphaned)` means the background process died; dispatch again.

Limit errors, reroutes and refused DeepSeek spend are handled inside `run` and logged. You only see the final status.

If the log says a model "is not available via" a CLI, the user's plan does not offer it. The CLI already skipped it. Suggest `node <skill dir>/bin/crossagent.mjs config deny <model key> --global` to the user so it stops being tried.

## Disagreements

When a reviewer FAILs work, the author gets ONE rebuttal run. Then you rule. You do not escalate to the user. Log the ruling with `--kind ruling` and name your own provider in it. Details in [references/crosscheck.md](references/crosscheck.md).

## Brainstorms

When the user wants ideas from several models, follow [references/brainstorm.md](references/brainstorm.md). Use 2 seats from different providers unless the user asks for more. Independent ideas first, then anonymised critique, then your ranked shortlist.

## Degraded mode

If no other provider is available, a review uses a different model from the same provider, and a brainstorm fills seats with different models. The CLI labels these `(degraded)`. Log `degraded-review` and tell the user once per session.

## Rules

- Never pass a whole task on the command line. Write it to a file and use `--task`.
- Never tell a reviewer what verdict you expect.
- Never let a model review its own provider's work unless the review is logged as degraded.
- Never merge a writing run before its checkpoint review is settled.
- Never skip the handoff write. If you are cut off, the next session starts from it.

## References

- [references/setup.md](references/setup.md): first-run questions and config keys.
- [references/routing.md](references/routing.md): labelling, tiers, usage, dispatch, worktrees.
- [references/crosscheck.md](references/crosscheck.md): checkpoint review, verdict format, rebuttal and ruling.
- [references/brainstorm.md](references/brainstorm.md): the three-round brainstorm.
- [references/handoff.md](references/handoff.md): your handoff and resuming handed-off runs.
- [references/models.md](references/models.md): model evidence behind the routing table.
