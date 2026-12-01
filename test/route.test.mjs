import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { route, pickBrainstormSeats } from '../skills/crossagent/lib/route.mjs';
import { loadRouting } from '../skills/crossagent/lib/models.mjs';

const m = (provider, tier, harness) => ({ provider, tier, harnesses: { [harness]: `${provider}-id` } });
const routing = {
  updated: '2026-11-29',
  models: {
    'deepseek-4.1-flash': m('deepseek', 1, 'opencode'),
    'claude-haiku-5.5': m('anthropic', 1, 'claude'),
    'claude-sonnet-5.5': m('anthropic', 2, 'claude'),
    'claude-opus-5.5': m('anthropic', 3, 'claude'),
    'gemini-4-neon': m('google', 3, 'gemini'),
    'gemini-4-carbon': m('google', 3, 'gemini'),
    'deepseek-v4-pro': m('deepseek', 2, 'opencode'),
    'gpt-codex': m('openai', 3, 'codex'),
  },
  types: {
    simple: ['deepseek-4.1-flash', 'claude-haiku-5.5'],
    coding: ['claude-sonnet-5.5', 'deepseek-v4-pro', 'gemini-4-neon'],
    review: ['claude-opus-5.5', 'gemini-4-neon', 'gpt-codex', 'deepseek-v4-pro', 'claude-sonnet-5.5', 'gemini-4-carbon'],
    brainstorm: ['claude-opus-5.5', 'gemini-4-neon', 'gpt-codex', 'deepseek-v4-pro'],
  },
};
const ALL = Object.keys(routing.models);
const cfg = (allowed = ALL, handoff_at = 95) => ({ allowed_models: allowed, handoff_at });
const installed = ['claude', 'gemini', 'opencode', 'codex'];
const base = { routing, config: cfg(), status: {}, installedHarnesses: installed };

test('picks first allowed eligible model', () => {
  const r = route({ ...base, type: 'coding' });
  assert.equal(r.modelKey, 'claude-sonnet-5.5');
  assert.equal(r.provider, 'anthropic');
  assert.equal(r.harness, 'claude');
  assert.equal(r.modelId, 'anthropic-id');
  assert.equal(r.degraded, false);
});

test('empty allowed_models allows nothing', () => {
  assert.equal(route({ ...base, type: 'coding', config: cfg([]) }), null);
});

test('tier is a minimum', () => {
  const r = route({ ...base, type: 'coding', tier: 3 });
  assert.equal(r.modelKey, 'gemini-4-neon');
});

test('excludeProvider picks other provider', () => {
  const r = route({ ...base, type: 'review', excludeProvider: 'anthropic' });
  assert.equal(r.modelKey, 'gemini-4-neon');
  assert.equal(r.degraded, false);
});

test('falls back to same provider labelled degraded', () => {
  const r = route({ ...base, type: 'review', excludeProvider: 'anthropic', config: cfg(['claude-opus-5.5', 'claude-sonnet-5.5']) });
  assert.equal(r.modelKey, 'claude-opus-5.5');
  assert.equal(r.degraded, true);
});

test('excludeModels skips keys', () => {
  const r = route({ ...base, type: 'coding', excludeModels: ['claude-sonnet-5.5'] });
  assert.equal(r.modelKey, 'deepseek-v4-pro');
});

test('skips provider at handoff_at', () => {
  const r = route({ ...base, type: 'review', excludeProvider: 'anthropic', status: { google: { percent: 95, exhausted: false } } });
  assert.equal(r.modelKey, 'gpt-codex');
  const ok = route({ ...base, type: 'coding', tier: 3, status: { google: { percent: 94, exhausted: false } } });
  assert.equal(ok.modelKey, 'gemini-4-neon');
});

test('skips exhausted provider', () => {
  const r = route({ ...base, type: 'coding', status: { anthropic: { percent: null, exhausted: true } } });
  assert.equal(r.modelKey, 'deepseek-v4-pro');
});

test('skips model whose harnesses are not installed', () => {
  const r = route({ ...base, type: 'coding', installedHarnesses: ['gemini'] });
  assert.equal(r.modelKey, 'gemini-4-neon');
});

test('first installed harness in model order wins', () => {
  const r2 = { ...routing, models: { x: { provider: 'google', tier: 1, harnesses: { agy: 'a', gemini: 'g' } } }, types: { simple: ['x'] } };
  const r = route({ ...base, routing: r2, config: cfg(['x']), type: 'simple', installedHarnesses: ['gemini', 'agy'] });
  assert.equal(r.harness, 'agy');
  assert.equal(r.modelId, 'a');
});

test('returns null when nothing eligible', () => {
  assert.equal(route({ ...base, type: 'coding', installedHarnesses: [] }), null);
  assert.equal(route({ ...base, type: 'nope' }), null);
});

test('brainstorm one seat per provider', () => {
  const seats = pickBrainstormSeats({ ...base, n: 4 });
  assert.equal(seats.length, 4);
  assert.equal(new Set(seats.map((s) => s.provider)).size, 4);
  assert.ok(seats.every((s) => !s.degraded));
});

test('brainstorm defaults to 2 seats from different providers', () => {
  const seats = pickBrainstormSeats({ ...base });
  assert.equal(seats.length, 2);
  assert.equal(new Set(seats.map((s) => s.provider)).size, 2);
  assert.ok(seats.every((s) => !s.degraded));
});

test('brainstorm fills degraded seats', () => {
  const seats = pickBrainstormSeats({ ...base, n: 4, config: cfg(['claude-opus-5.5', 'claude-sonnet-5.5', 'gemini-4-neon', 'gemini-4-carbon']) });
  assert.equal(seats.length, 4);
  assert.ok(seats.filter((s) => s.degraded).length >= 2);
  assert.equal(new Set(seats.map((s) => s.modelKey)).size, 4);
});

test('real routing.json loads and every type entry references a defined model', () => {
  const real = loadRouting();
  for (const t of ['simple', 'coding', 'reasoning', 'long_horizon', 'creative', 'review', 'brainstorm']) {
    assert.ok(Array.isArray(real.types[t]) && real.types[t].length, t);
    for (const k of real.types[t]) assert.ok(real.models[k], `${t}: ${k}`);
  }
  assert.deepEqual(real.types.review, ['claude-opus-5.5', 'gemini-4-neon', 'gpt-6.2-astra', 'gpt-6.2-sol', 'deepseek-4.1-flash', 'claude-sonnet-5.5', 'gemini-4-carbon', 'gpt-5.6-terra']);
  assert.deepEqual(real.types.brainstorm, ['claude-opus-5.5', 'gemini-4-neon', 'gpt-6.2-astra', 'gpt-6.2-sol', 'deepseek-4.1-flash', 'gpt-5.6-terra']);
  assert.equal(real.models['claude-opus-5.5'].harnesses.claude, 'claude-opus-5-5');
});

test('R24: excludeProvider prefers another provider below the tier over a degraded same-provider hit', () => {
  const allowed = ['claude-sonnet-5.5', 'claude-opus-5.5', 'deepseek-4.1-flash', 'deepseek-v4-pro'];
  const r = route({ ...base, type: 'review', tier: 3, excludeProvider: 'anthropic', config: cfg(allowed) });
  assert.equal(r.modelKey, 'deepseek-v4-pro');
  assert.equal(r.degraded, false);
});

test('R24: another provider at the tier still wins over one below it', () => {
  const r = route({ ...base, type: 'review', tier: 3, excludeProvider: 'anthropic', config: cfg(['claude-opus-5.5', 'deepseek-v4-pro', 'gemini-4-carbon']) });
  assert.equal(r.modelKey, 'gemini-4-carbon');
  assert.equal(r.degraded, false);
});

test('R24: degraded same-provider only when no other provider is usable at any tier', () => {
  const r = route({ ...base, type: 'review', tier: 3, excludeProvider: 'anthropic', config: cfg(['claude-sonnet-5.5', 'claude-opus-5.5']) });
  assert.equal(r.modelKey, 'claude-opus-5.5');
  assert.equal(r.degraded, true);
  const low = route({ ...base, type: 'review', tier: 3, excludeProvider: 'anthropic', config: cfg(['claude-sonnet-5.5']) });
  assert.equal(low.modelKey, 'claude-sonnet-5.5');
  assert.equal(low.degraded, true);
});

test('R24: without excludeProvider the tier stays a hard floor', () => {
  assert.equal(route({ ...base, type: 'review', tier: 3, config: cfg(['deepseek-v4-pro']) }), null);
});

test('R21: excludeModels keeps the author model out of a degraded review', () => {
  const r = route({ ...base, type: 'review', tier: 3, excludeProvider: 'anthropic', excludeModels: ['claude-opus-5.5'], config: cfg(['claude-sonnet-5.5', 'claude-opus-5.5']) });
  assert.equal(r.modelKey, 'claude-sonnet-5.5');
  assert.equal(r.degraded, true);
});
