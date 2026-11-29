# Fixture provenance

Captured on the reference machine (2026-11-29) with one tiny prompt ("Reply with the single word OK."), tokens/paths/emails scrubbed.

REAL captures:
- claude/ok.json, claude/auth.txt (bogus ANTHROPIC_API_KEY + temp CLAUDE_CONFIG_DIR, real 401 result JSON)
- codex/ok.jsonl (model gpt-5.6-luna, read-only sandbox), codex/auth.txt (empty temp CODEX_HOME)
- opencode/ok.jsonl (deepseek/deepseek-flash), opencode/auth.txt (--standalone, temp XDG dirs, bogus DEEPSEEK_API_KEY)
- agy/ok.json (--mode accept-edits)
- gemini/auth.txt (temp HOME, no auth configured). On the real account gemini 0.42 additionally fails with
  "IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals" on stderr (exit 1); the adapter treats that as auth.

SYNTHETIC (could not be obtained safely; shape from each CLI's source/docs/issues):
- gemini/ok.json: shape from gemini-cli JsonFormatter (session_id, response, stats.models.<m>.tokens.candidates). The real account cannot run gemini headless.
- gemini/limit.txt: text from gemini-cli issue reports ("You have exhausted your capacity on this model. Your quota will reset after 3h12m5s.", 429 RESOURCE_EXHAUSTED).
- claude/limit.txt: claude -p legacy "Claude AI usage limit reached|<epoch seconds>" in the 2.x result JSON envelope.
- codex/limit.txt: codex `usage_limit_reached` error body with resets_at (epoch s) / resets_in_seconds.
- opencode/limit.txt: provider rate-limit error in the observed opencode error-event envelope.
- agy/limit.txt, agy/auth.txt: observed agy JSON error envelope ({"status":"ERROR","error":...}) with invented message text.
