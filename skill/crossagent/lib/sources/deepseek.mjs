export async function fetchDeepseekBalance({ apiKey = process.env.DEEPSEEK_API_KEY, fetch: fetchFn = globalThis.fetch, timeoutMs = 5000, signal = AbortSignal.timeout(timeoutMs) } = {}) {
  if (!apiKey) return null;
  try {
    const res = await fetchFn('https://api.deepseek.com/user/balance', {
      signal,
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const info = (await res.json())?.balance_infos?.[0];
    const total = Number(info?.total_balance);
    return info && Number.isFinite(total) ? { currency: info.currency, total } : null;
  } catch {
    return null;
  }
}
