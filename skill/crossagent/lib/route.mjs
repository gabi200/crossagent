function eligible(key, { routing, config, status, installedHarnesses, tier, excludeModels }) {
  const model = routing.models[key];
  if (!model) return null;
  if (!config.allowed_models.includes(key)) return null;
  if (model.tier < tier || excludeModels.includes(key)) return null;
  const s = status[model.provider] || { percent: null, exhausted: false };
  if (s.exhausted || (s.percent ?? 0) >= config.handoff_at) return null;
  const harness = Object.keys(model.harnesses).find((h) => installedHarnesses.includes(h));
  if (!harness) return null;
  return { modelKey: key, provider: model.provider, harness, modelId: model.harnesses[harness], degraded: false };
}

// With excludeProvider (R24), a review from another provider beats a same-provider one at any tier:
// (a) other provider at the tier, (b) other provider below it, (c) same provider, labelled degraded,
// at the tier first and then below it.
export function route({ type, tier = 1, excludeProvider = null, excludeModels = [], routing, config, status = {}, installedHarnesses = [] }) {
  const ctx = { routing, config, status, installedHarnesses, tier, excludeModels };
  const list = routing.types[type] || [];
  const hits = (t) => list.map((k) => eligible(k, { ...ctx, tier: t })).filter(Boolean);
  if (!excludeProvider) return hits(tier)[0] ?? null;
  const atTier = hits(tier);
  const any = hits(1);
  const other = atTier.find((h) => h.provider !== excludeProvider) ?? any.find((h) => h.provider !== excludeProvider);
  if (other) return other;
  const same = atTier[0] ?? any[0];
  return same ? { ...same, degraded: true } : null;
}

export function pickBrainstormSeats({ n = 4, routing, config, status = {}, installedHarnesses = [] }) {
  const ctx = { routing, config, status, installedHarnesses, tier: 1, excludeModels: [] };
  const seats = [];
  const providers = new Set();
  for (const k of routing.types.brainstorm || []) {
    if (seats.length >= n) break;
    const r = eligible(k, ctx);
    if (r && !providers.has(r.provider)) {
      seats.push(r);
      providers.add(r.provider);
    }
  }
  if (seats.length < n && providers.size < 3) {
    const taken = new Set(seats.map((s) => s.modelKey));
    const pool = [...new Set(Object.values(routing.types).flat())];
    for (const k of pool) {
      if (seats.length >= n) break;
      if (taken.has(k) || (routing.models[k]?.tier ?? 0) < 2) continue;
      const r = eligible(k, ctx);
      if (r) {
        seats.push({ ...r, degraded: true });
        taken.add(k);
      }
    }
  }
  return seats;
}
