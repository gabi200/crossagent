# Cross-check at checkpoints

`<skill dir>` is the folder that contains SKILL.md.

A cross-check is mandatory at every checkpoint:

- the end of a plan phase,
- a finished feature,
- a finished document section,
- the moment before anything irreversible (deleting data, publishing, pushing, migrating, sending).

Your own plans are authored work. Cross-check them with your own provider as the author.

## 1. Pick the reviewer

The author is the model that produced the work: `modelKey` and `provider` in `node <skill dir>/bin/crossagent.mjs status <runId> --json`, or your own model and provider for your own plans. Call route once:

```
node <skill dir>/bin/crossagent.mjs route --type review --tier 3 --exclude-provider <author provider> --exclude-model <author key>
```

The router prefers any other provider, at tier 3 first and then below it, over the author's provider. `(degraded)` at the end of the output means no other provider is usable at all: the reviewer is a different model from the author's provider. See "Degraded review" below. Exit 2 means there is no reviewer; tell the user the checkpoint could not be cross-checked.

## 2. Write the review task

Write `.crossagent/tasks/review-<name>.md` containing:

1. The original task, unchanged.
2. The output to review: the output file contents, the document section, or the diff. For a writing run get the diff with `git -C <worktree> diff <worktreeBase>` (both from `status <runId> --json`) and list untracked files from `git -C <worktree> status --short`.
3. The instruction and verdict format below.

Do not say who wrote it, what you think of it, or what verdict you expect. Do not write "check that this is correct" or "confirm this works". Ask for a review, nothing more.

Verdict instructions to paste into the task:

```
Review the work above against the task. Check correctness, missing requirements,
bugs, unsafe or irreversible actions, and anything that would surprise the user.
Do not edit any files.

Reply with exactly one of:

PASS

or

FAIL
1. <issue: what is wrong, where, and why it matters>
2. <issue>
...

Minor style preferences are not issues. Every issue must be concrete.
```

## 3. Run the review

```
node <skill dir>/bin/crossagent.mjs run --task .crossagent/tasks/review-<name>.md --type review --tier 3 --model <reviewer key> --exclude-provider <author provider> --exclude-model <author key>
```

Reviews are read-only: never add `--writes`. The run starts in the background and prints its run id; independent reviews can be out at once. Poll `node <skill dir>/bin/crossagent.mjs status <runId>` every 30-60 s until it is `done`, `failed` or `handed-off`.

Read the verdict from the output file. Log it:

```
node <skill dir>/bin/crossagent.mjs log --kind review --text "<checkpoint>: <reviewer key> reviewed <author key>: PASS"
```

## 4. On PASS

Merge the writing run if there is one ([routing.md](routing.md#merging-a-writing-run)). Write your handoff ([handoff.md](handoff.md)). Continue.

## 5. On FAIL: one rebuttal, then you rule

1. Give the author ONE rebuttal run. Write a task with the original task, the work, and the numbered issues. Ask the author to either fix each issue or argue why it is not one, issue by issue. Dispatch it to the author's model with `--model <author key>`. If the author's run had `--writes`, first commit its worktree (`git -C <worktree> add -A`, then `git -C <worktree> commit -m "<summary>"`). Give the rebuttal `--writes` too and tell it to start with `git merge crossagent/<old runId>` so it builds on its earlier changes. From then on, the rebuttal run's branch is the one to merge.
2. Read the rebuttal. Do not send it back to the reviewer and do not start a second round.
3. Rule. For each issue decide: fixed, not an issue, or still open. Your ruling is final. Do not escalate to the user.
4. Log the ruling, naming the provider you run on:

```
node <skill dir>/bin/crossagent.mjs log --kind ruling --text "<checkpoint>. Orchestrator: <your model> (<your provider>). Reviewer: <key> (<provider>). Author: <key> (<provider>). Issue 1: <decision and reason>. Issue 2: ... Ruling: author|reviewer."
```

5. If the ruling favours the author (all issues fixed or not issues), merge. If it favours the reviewer, do not merge: dispatch a fix task with the open issues, then cross-check the fix as a new checkpoint.

Your own plans follow the same rule. You are the author: your rebuttal is a revised plan or your written answer to each issue, and you still log the ruling with your provider named. Be strict with yourself: when in doubt, the reviewer wins.

## Degraded review

If `route` or `run` reports `(degraded)`, the reviewer is a different model from the author's own provider. `--exclude-model <author key>` guarantees it is never the author's own model. Still run the review. Then:

```
node <skill dir>/bin/crossagent.mjs log --kind degraded-review --text "<checkpoint>: <reviewer key> reviewed <author key>, both <provider>; no other provider available."
```

Tell the user once per session: "Reviews are degraded: no second provider is available, so <provider> models are reviewing each other." Do not repeat it for later degraded reviews in the same session.

Never let a model review its own work: always pass `--exclude-model <author key>`. If route then exits 2, no reviewer is left: tell the user the checkpoint could not be cross-checked and log `degraded-review` saying so.
