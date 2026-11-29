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

Model-rejection fixtures (Task 10b, captured 2026-11-30 on the reference machine, same prompt, read-only/plan modes; ids/paths scrubbed):
- REAL claude/model.json + claude/model.stderr.txt: `claude -p … --model claude-nonexistent-9 --output-format json` (exit 1; result "There's an issue with the selected model …", api_error_type not_found_error, 404; stderr `[claude-code:unrecognized_model]`).
- REAL codex/model.jsonl: `codex exec --json -m gpt-6.1-sol …` on this ChatGPT account (exit 1; 400 invalid_request_error "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.", code model_not_found). Note the non-fatal item error "Model metadata for `gpt-6.1-sol` not found" is an item, not an error event.
- REAL opencode/model.jsonl: `opencode run -m deepseek/deepseek-nonexistent-9 …` (exit 1; error type provider.no-route, "Model unavailable: …").
- REAL agy/model.json: `agy --print … --model gemini-nonexistent-9` (exit 1; "invalid model selection … is not recognized as a known model").
- SYNTHETIC gemini/model.json: gemini headless cannot run on this account (IneligibleTierError). Envelope from the gemini-cli JsonFormatter error shape (as gemini/auth.txt); message is the Gemini API 404 text for an unknown model ("models/<id> is not found for API version v1beta, or is not supported for generateContent").
