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

export function route({ type, tier = 1, excludeProvider = null, excludeModels = [], routing, config, status = {}, installedHarnesses = [] }) {
  const ctx = { routing, config, status, installedHarnesses, tier, excludeModels };
  const hits = (routing.types[type] || []).map((k) => eligible(k, ctx)).filter(Boolean);
  const first = excludeProvider ? hits.find((h) => h.provider !== excludeProvider) : hits[0];
  if (first) return first;
  if (excludeProvider && hits.length) return { ...hits[0], degraded: true };
  return null;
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
