# Brainstorm

`<skill dir>` is the folder that contains SKILL.md.

The point is diverse ideas. Models must not see each other's ideas until round 2, or the result collapses into one model's idea.

## 1. Pick the seats

```
node <skill dir>/bin/crossagent.mjs brainstorm-seats --n 4
```

It prints one `<model key> via <cli>` line per seat, one strong model per provider. Use 3 or 4 seats. You are not a seat: you are the judge.

If any line ends with `(degraded)`, there are fewer than 3 providers and some seats are extra models from a provider already seated. Run the brainstorm anyway, then:

```
node <skill dir>/bin/crossagent.mjs log --kind degraded-review --text "Brainstorm <topic>: seats from only <n> providers: <keys>."
```

Tell the user once per session that brainstorms are degraded and why.

## 2. Round 1: independent ideas

Write ONE brief to `.crossagent/tasks/brainstorm-<topic>-r1.md`. It holds the problem, the constraints, what a good idea must achieve, and the format:

```
Give 3 to 5 distinct ideas. For each: a one-line name, how it works,
why it could win, and its biggest risk. Do not edit any files.
```

Every seat gets the identical brief. Do not add your own ideas, preferences or other seats' output to it. Dispatch all seats in parallel:

```
node <skill dir>/bin/crossagent.mjs run --task .crossagent/tasks/brainstorm-<topic>-r1.md --type brainstorm --tier 2 --model <seat key> --background
```

Each prints a run id. Write your handoff with those run ids ([handoff.md](handoff.md)). Poll `node <skill dir>/bin/crossagent.mjs status <runId>` until each is `done`, then read `.crossagent/runs/<runId>/output.md`. If a seat fails, carry on with the others as long as at least 2 are done.

## 3. Round 2: anonymised critique

Label each seat's ideas with a letter: A, B, C, D. Shuffle the order so a letter does not reveal the model. Strip model names, self-references and anything else that identifies the author.

For each seat write `.crossagent/tasks/brainstorm-<topic>-r2-<seat>.md` with the original brief and every OTHER seat's ideas under their letters. Leave out the seat's own ideas. Ask:

```
Critique each idea set above. For each idea: its strongest point, its weakest
point, and whether it would work under the constraints. Then name the 3 best
ideas overall, by letter and idea name, and say why. Do not edit any files.
```

Dispatch these in parallel with `--background`, as in round 1, each to its own seat with `--model <seat key>`. Update your handoff. Wait for all to finish.

## 4. Shortlist

Write the result yourself:

1. Merge duplicate ideas.
2. Rank the ideas. Weigh the critiques, but judge on the merits: a popular idea can still lose.
3. For each shortlisted idea: what it is, why it ranks there, its main risk, which letters proposed it.
4. Note the disagreements: where critiques conflict, say who argued what (by letter) and how you ruled.

Show the shortlist to the user. Then log it:

```
node <skill dir>/bin/crossagent.mjs log --kind brainstorm --text "<topic>. Seats: A=<key>, B=<key>, C=<key>. Shortlist: 1. <idea> 2. <idea> 3. <idea>. Disagreements: <summary>."
```

Write your handoff. If the user picks an idea to build, the plan for it is authored work and goes through [crosscheck.md](crosscheck.md).
