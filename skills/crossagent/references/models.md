# Models and routing evidence

Researched 2026-11-30. Scores move weekly, so re-check before trusting a close call.

Notes on the evidence:
- **AA** = Artificial Analysis Intelligence Index v5 (launched 2026-10-27; harder, mostly private tests). Scores are given per reasoning effort and only compare within v5.
- **Self-reported** = the vendor's own numbers, not independently reproduced.
- **Verified id** = seen in the CLI's own model listing on the reference machine (read-only `agy models`, `opencode models`, `codex debug models`) or used in a real Task 4 run.
- `tier`: 1 = cheap/fast, 2 = solid mid-price, 3 = strongest. It blends strength and price class. `route` treats it as a minimum.

## Claude Opus 5.5 (anthropic, tier 3)
- Id `claude-opus-5-5` via `claude` (verified, Task 4). Released 2026-09-22.
- AA: max 59, xhigh 58, high 52, medium 48, low 35. $4/$20 per 1M tokens, about 110 tok/s. $10.04 per AA task at max, the priciest of the top models.
- Coding: #1 on Terminal-Bench 4.0 (64.8%, Claude Code, Snorkel leaderboard, late Sep 2026) and on Terminal-Bench 2.1 (87.6%, vals.ai, 2026-10-01). AA Coding Agent Index 58.
- Weakness: cost. Effort matters a lot (23 points between low and max).
- Sources: artificialanalysis.ai/models/claude-opus-5-5; AA v5 article (2026-10-27); snorkel.ai/leaderboard/terminal-bench-4-0; vals.ai/benchmarks/terminal-bench-2-1.

## Claude Sonnet 5.5 (anthropic, tier 2)
- Id `claude-sonnet-5-5` via `claude` (verified). Released 2026-09-28.
- AA: max 55, xhigh 50, high 41, medium 31, low 26. $2/$10, about 140-154 tok/s.
- Coding: #2 on Terminal-Bench 4.0 (61.8%), just behind Opus, at half the token price.
- Weakness: drops steeply at low effort (29 points between low and max).
- Sources: artificialanalysis.ai/models/claude-sonnet-5-5; snorkel.ai Terminal-Bench 4.0.

## Claude Haiku 5.5 (anthropic, tier 1)
- Id `claude-haiku-5-5` via `claude` (verified). Released 2026-10-07.
- AA: max 37, xhigh 35, high 30. $0.10/$0.50, about 220-247 tok/s. The fastest and cheapest model in scope.
- Fits mechanical work. Not for design or hard debugging.
- Source: artificialanalysis.ai/models/claude-haiku-5-5.

## Gemini 4 Neon (google, tier 3)
- `agy` id `gemini-4-neon-high` (verified, `agy models`: low/medium/high/xhigh). The `gemini` CLI id `gemini-4-neon` is unverified because headless mode refuses this account's tier. Released 2026-11-18.
- AA: xhigh 61, high 60, medium 55, low 44. Google's top model, 1 point above Carbon at about 17% lower cost per task.
- AA Coding Agent Index in Antigravity: 59, ahead of Carbon (55) and Opus 5.5 max in Claude Code (58), at $6.86 per task against Opus's $12.61. It leads AA-Briefcase presentation quality (1771 Elo).
- Speed: about 110 tok/s, but about 21 min per AA task at xhigh. We use `-high`, which scores nearly the same as xhigh and costs less.
- Sources: artificialanalysis.ai/articles/gemini-4-neon-intelligence-gain (2026-11-18); artificialanalysis.ai/models/gemini-4-neon.

## Gemini 4 Carbon (google, tier 3)
- `agy` id `gemini-4-carbon-high` (verified; low/medium/high is the top effort). Released 2026-10-28.
- AA: high 60, medium 58, low 54. $4/$20. Very slow: about 54 tok/s and about 36 min per AA task.
- Strength: deep multi-step work. It led AA v5 for a day at launch and leads Terminal-Bench-Science (65% against Opus's 59%). Neon now matches or beats it on most AA measures (including the MKA long-horizon climb, +2 points) for less money.
- Caveat: early reports said access was limited to selected partners. It does appear in `agy models` on the reference account.
- Sources: artificialanalysis.ai/models/gemini-4-carbon; AA Neon article (2026-11-18).

## Gemini 4 Hydrogen (google, tier 2, was 1)
- `agy` id `gemini-4-hydrogen-high` (verified; low/medium/high, no xhigh in agy). Released 2026-11-12. It replaces Gemini 3.8 Flash.
- AA: xhigh 54, high 51 (Google's default), medium 41, low 27. $1.50/$7.50, about 175 tok/s, 1M context.
- We moved it to tier 2 because at high effort it scores above Sonnet 5.5 at high (41). It still costs about 15x Haiku per token.
- Google says it is 2x to 2.8x faster than its predecessor (self-reported) and weaker than Sonnet 5.5 and GPT-6.1 Terra on maths, computer use and Terminal-Bench.
- Sources: artificialanalysis.ai/models/gemini-4-hydrogen; 9to5google.com (2026-11-12).
- Not in scope: Gemini 4 Argon (AA high 50) is also listed by `agy`.

## DeepSeek V4.1 Flash (deepseek, tier 2, was 1)
- Id `deepseek/deepseek-flash` via `opencode` (verified: in `opencode models` and run in Task 4). DeepSeek's API docs name `deepseek-flash` as the V4.1-Flash id. `opencode/deepseek-v4.1-flash-free` is the same model on OpenCode's free tier. Released 2026-09-10.
- Self-reported: Terminal-Bench 2.1 90.6 and DeepSWE v1.1 74.2, matching Opus 5 on coding but behind on hard reasoning. DeepSeek also says it beats V4 Pro.
- Independent: AA puts the 1017 snapshot (max) at 32. AA calls it very verbose.
- Very cheap: about $0.30/$1.20 per 1M with off-peak at half price, 256 tok/s. 552B MoE (8B/16B active), open weights under MIT.
- We put it in tier 2 for its self-reported coding numbers and its price. It comes after the stronger models in every list.
- Sources: api-docs.deepseek.com/news/news260910 (2026-09-10); artificialanalysis.ai/models/deepseek-v4-1-flash; SCMP and TNW launch coverage (self-reported numbers).

## DeepSeek V4 Pro (deepseek, tier 2): retired, kept only for pinning
- Id `deepseek/deepseek-v4-pro` via `opencode` (verified). Since 2026-09-14 04:00 UTC, DeepSeek's API **serves every `deepseek-v4-pro` request with V4.1-Flash** at Flash prices, until V4.1-Pro ships.
- AA for the real V4 Pro (0813): max 23, $1.32/$3.96. That is below V4.1 Flash.
- We removed it from every `types` list, where V4.1 Flash takes its place. Calling it only reaches Flash under another name.
- Sources: api-docs.deepseek.com/news/news260910; artificialanalysis.ai/models/deepseek-v4-pro.

## GPT-6.2 Astra (openai, tier 3, strongest GPT)
- Codex id `gpt-6.2-astra`. OpenAI's Codex models docs list it for the Codex app and CLI under "supported plans and clients" and do not name plans. It is **not** in this account's Codex catalog, so it is marked `id_unverified`. Released 2026-11-17.
- AA: max 62, xhigh 62, high 60, medium 57 (Codex default effort), low 46. That puts it at the top of AA v5, level with or above Neon and Opus.
- Cost: $8/$40 per 1M, about 40 tok/s, about $4.00 per AA task. That is about 4x Sol per task, so it goes only in lists where strength matters most (reasoning, review, brainstorm).
- Sources: artificialanalysis.ai/models/gpt-6-2-astra; learn.chatgpt.com/docs/models.

## GPT-6.2 Sol (openai, tier 3, best GPT on cost)
- Codex id `gpt-6.2-sol`. The same docs page lists it with the same unnamed "supported plans and clients" wording. The Plus, Pro, Business, Enterprise and Edu note on that page is about `gpt-6.1-sol`. Sol is **not** in this account's catalog, so it is marked `id_unverified`. Released 2026-11-17. It supersedes GPT-6.1 Sol (AA max 55, now deprecated), which this account rejects.
- AA: max 57, xhigh 56, high 55, medium 52, low 41. $2/$10, about 60 tok/s, $1.01 per AA task at max. That is close to Opus for about a tenth of the cost.
- Because of the price, Sol is the first GPT in coding, and second after Astra in reasoning, review and brainstorm.
- Users who lack Astra or Sol should leave them out of `allowed_models`. Every list that has them ends with `gpt-5.6-terra` as the runnable GPT fallback.
- Sources: learn.chatgpt.com/docs/models; artificialanalysis.ai/models/gpt-6-2-sol and /gpt-6-1-sol.

## GPT-5.6 Terra (openai, tier 2): legacy
- Codex id `gpt-5.6-terra` (verified: listed by `codex debug models` on this account, and accepted in Task 4). OpenAI describes it as a "legacy balanced model for agentic coding". Released 2026-07-09. AA marks it deprecated and points to GPT-6.1 Terra, which this account's catalog does not offer.
- AA: max 32. $2/$12, about 90-100 tok/s.
- It is the strongest GPT this account can use, so it is the GPT fallback at the end of the coding, reasoning, review and brainstorm lists.
- Source: artificialanalysis.ai/models/gpt-5-6-terra.

## GPT-6 Luna (openai, tier 1)
- Codex id `gpt-6-luna` (verified: in this account's catalog, accepted in Task 4). OpenAI names Luna as the Codex model for Free and Go plans. Released 2026-09-22.
- AA: max 28, high 21, medium 18. $0.10/$0.50, about 120 tok/s.
- A cheap OpenAI fallback for simple work. `gpt-5.6-luna` (legacy, AA max 24) is also accepted, and we leave it out.
- Sources: artificialanalysis.ai/models/gpt-6-luna; learn.chatgpt.com/docs/models.

## Which GPT ids work on which plan
| Id | Plans (OpenAI docs) | Reference account |
|---|---|---|
| `gpt-6.2-astra`, `gpt-6.2-sol` | "supported plans and clients" (plans not named) | not in catalog |
| `gpt-6.1-sol` | Plus, Pro, Business, Enterprise, Edu (as the GPT-5.5 replacement) | rejected |
| `gpt-6.1-terra` | not stated (needs Codex CLI 0.159+) | not in catalog |
| `gpt-6-luna` | Free, Go (Enterprise/Edu once an admin enables it) | works |
| `gpt-5.6-terra`, `gpt-5.6-luna` | legacy | work |

## Why each routing cell
| Type | Order | Why |
|---|---|---|
| simple | DS 4.1 Flash, Haiku 5.5, Hydrogen, GPT-6 Luna | Spec order kept: cheapest and fastest first (DeepSeek and Haiku are the cheapest per token). Luna added as the cheap OpenAI option. |
| coding | Sonnet 5.5, DS 4.1 Flash, Neon, GPT-6.2 Sol, GPT-5.6 Terra | Sonnet is #2 on Terminal-Bench 4.0 at half Opus's price. DeepSeek stays second as cheap capacity, based on its self-reported coding numbers. It replaces V4 Pro, which is now served by Flash. Neon has the top AA Coding Agent Index (59). Sol is the GPT option: Astra is left out because it costs about 4x Sol per task. Terra is the GPT fallback this account can run. |
| reasoning | Opus 5.5, Neon, GPT-6.2 Astra, GPT-6.2 Sol, DS 4.1 Flash, GPT-5.6 Terra | **Changed:** Astra added because it has the top AA score (62). DeepSeek moved behind both 6.2 models. Even DeepSeek's own launch says Flash trails on hard reasoning, and AA scores it 32. Terra goes last as the runnable GPT fallback. |
| long_horizon | Neon, Carbon, Opus 5.5 | **Changed:** Neon moved first. AA (2026-11-18) has Neon at or above Carbon on the index, the coding-agent index and the MKA long-horizon climb, at about 17% lower cost and about 40% less time. Carbon stays second for very deep multi-step work. |
| creative | Neon, Opus 5.5, Hydrogen | Spec order kept. Neon leads AA-Briefcase presentation quality. |
| review | Opus 5.5, Neon, GPT-6.2 Astra, GPT-6.2 Sol, DS 4.1 Flash, Sonnet 5.5, Carbon, GPT-5.6 Terra | Spec order: the top model from each of three providers, then DeepSeek. Astra is the strongest GPT. Sol is the cheaper GPT option, and Terra is the fallback for plans without 6.2 models. |
| brainstorm | Opus 5.5, Neon, GPT-6.2 Astra, GPT-6.2 Sol, DS 4.1 Flash, GPT-5.6 Terra | One strong seat per provider. Sol, then Terra, fill the OpenAI seat when Astra is not allowed. |

Harness order for Gemini is `agy` before `gemini` (ruling R19: `gemini` headless refuses this account's tier). The agy effort suffix is `-high` for all three Gemini models. That is the top level for Carbon and Hydrogen in agy. For Neon, xhigh adds 1 AA point for much more time.
