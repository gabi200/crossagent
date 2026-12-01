import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installSkills, installStatusline, installTargets } from '../skills/crossagent/lib/install.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function fixture() {
  const src = tmp('ca-src-');
  fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: crossagent\n---\nbody\n');
  fs.mkdirSync(path.join(src, 'lib'));
  fs.writeFileSync(path.join(src, 'lib', 'a.mjs'), 'x');
  return { src, home: tmp('ca-ihome-') };
}

test('targets map each harness to its skills dir', () => {
  const t = installTargets('/h');
  assert.equal(t.claude, path.join('/h', '.claude', 'skills', 'crossagent'));
  assert.equal(t.codex, path.join('/h', '.codex', 'skills', 'crossagent'));
  assert.equal(t.opencode, path.join('/h', '.config', 'opencode', 'skills', 'crossagent'));
  assert.equal(t.gemini, path.join('/h', '.gemini', 'skills', 'crossagent'));
  assert.equal(t.agy, path.join('/h', '.agents', 'skills', 'crossagent'));
});

test('install dry-run lists targets and writes nothing', () => {
  const { src, home } = fixture();
  const r = installSkills({ home, srcDir: src, dryRun: true });
  assert.equal(r.length, 5);
  assert.ok(r.every((x) => x.status === 'dry-run'));
  assert.ok(r.some((x) => x.harness === 'claude' && x.target.endsWith(path.join('.claude', 'skills', 'crossagent'))));
  assert.equal(fs.readdirSync(home).length, 0);
});

test('install copies the whole folder, and overwrites an existing crossagent install', () => {
  const { src, home } = fixture();
  const r = installSkills({ home, srcDir: src, harnesses: ['claude', 'codex'] });
  assert.deepEqual(r.map((x) => x.status), ['installed', 'installed']);
  const t = installTargets(home).claude;
  assert.equal(fs.readFileSync(path.join(t, 'lib', 'a.mjs'), 'utf8'), 'x');
  fs.writeFileSync(path.join(t, 'stale.txt'), 's');
  fs.writeFileSync(path.join(src, 'lib', 'a.mjs'), 'y');
  const again = installSkills({ home, srcDir: src, harnesses: ['claude'] });
  assert.equal(again[0].status, 'updated');
  assert.equal(fs.readFileSync(path.join(t, 'lib', 'a.mjs'), 'utf8'), 'y');
  assert.ok(!fs.existsSync(path.join(t, 'stale.txt')));
});

test('install refuses a foreign folder', () => {
  const { src, home } = fixture();
  const t = installTargets(home).claude;
  fs.mkdirSync(t, { recursive: true });
  fs.writeFileSync(path.join(t, 'SKILL.md'), '---\nname: other\n---\n');
  const r = installSkills({ home, srcDir: src, harnesses: ['claude'] });
  assert.equal(r[0].status, 'refused');
  assert.match(r[0].message, /name: crossagent/);
  assert.match(fs.readFileSync(path.join(t, 'SKILL.md'), 'utf8'), /other/);
  fs.rmSync(path.join(t, 'SKILL.md'));
  assert.equal(installSkills({ home, srcDir: src, harnesses: ['claude'] })[0].status, 'refused');
});

test('harnesses sharing a target install once', () => {
  const { src, home } = fixture();
  const r = installSkills({ home, srcDir: src, harnesses: ['agy', 'agy'] });
  assert.equal(r.length, 1);
});

test('unknown harness name is rejected', () => {
  const { src, home } = fixture();
  assert.throws(() => installSkills({ home, srcDir: src, harnesses: ['vim'] }), /vim/);
});

test('install-statusline chains existing command and backs up settings', () => {
  const home = tmp('ca-sl-');
  const env = { CROSSAGENT_HOME: path.join(home, '.crossagent') };
  const settings = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const original = JSON.stringify({ theme: 'dark', statusLine: { type: 'command', command: 'echo old' } });
  fs.writeFileSync(settings, original);
  const r = installStatusline({ home, env, forwardPath: '/x/forward.mjs' });
  assert.equal(fs.readFileSync(`${settings}.crossagent-bak`, 'utf8'), original);
  const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(s.theme, 'dark');
  assert.deepEqual(s.statusLine, { type: 'command', command: 'node "/x/forward.mjs"' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.CROSSAGENT_HOME, 'config.json'), 'utf8')).chain_command, 'echo old');
  assert.equal(r.chained, 'echo old');
  // second run must not chain ourselves to ourselves, and keeps the first backup
  installStatusline({ home, env, forwardPath: '/x/forward.mjs' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.CROSSAGENT_HOME, 'config.json'), 'utf8')).chain_command, 'echo old');
  assert.equal(fs.readFileSync(`${settings}.crossagent-bak`, 'utf8'), original);
});

test('install-statusline works without settings.json or an existing statusLine', () => {
  const home = tmp('ca-sl2-');
  const env = { CROSSAGENT_HOME: path.join(home, '.crossagent') };
  const r = installStatusline({ home, env, forwardPath: '/x/forward.mjs' });
  assert.equal(r.chained, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).statusLine.type, 'command');
  assert.equal(fs.existsSync(path.join(env.CROSSAGENT_HOME, 'config.json')), false);
});

test('install-statusline refuses unparseable settings', () => {
  const home = tmp('ca-sl3-');
  const settings = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, '{not json');
  assert.throws(() => installStatusline({ home, env: {}, forwardPath: '/x/f.mjs' }), /settings\.json/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{not json');
});

test('source equal to target is skipped and survives', () => {
  const home = tmp('ca-self-');
  const t = installTargets(home).claude;
  fs.mkdirSync(t, { recursive: true });
  fs.writeFileSync(path.join(t, 'SKILL.md'), '---\nname: crossagent\n---\n');
  const r = installSkills({ home, srcDir: t, harnesses: ['claude'] });
  assert.equal(r[0].status, 'current');
  assert.ok(fs.existsSync(path.join(t, 'SKILL.md')));
});

test('a failed copy leaves the previous install intact and no temp folder', () => {
  const { src, home } = fixture();
  installSkills({ home, srcDir: src, harnesses: ['claude'] });
  const t = installTargets(home).claude;
  const r = installSkills({ home, srcDir: src, harnesses: ['claude'], copy: (from, to) => { fs.mkdirSync(to); fs.writeFileSync(path.join(to, 'partial'), '1'); throw new Error('disk full'); } });
  assert.equal(r[0].status, 'failed');
  assert.match(r[0].message, /disk full/);
  assert.ok(fs.existsSync(path.join(t, 'SKILL.md')));
  assert.deepEqual(fs.readdirSync(path.dirname(t)), ['crossagent']);
});
