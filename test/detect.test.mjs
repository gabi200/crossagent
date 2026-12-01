import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectHarnesses, defaultWhich, writeHarnesses, readHarnesses } from '../skills/crossagent/lib/detect.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ca-detect-'));

test('detect finds harnesses via injected which', async () => {
  const which = (n) => (n === 'claude' || n === 'codex' ? `/bin/${n}` : null);
  const exec = async (p) => `${path.basename(p)} 1.2.3\nextra`;
  const found = await detectHarnesses({ which, exec });
  assert.deepEqual(found, [
    { name: 'claude', path: '/bin/claude', version: 'claude 1.2.3' },
    { name: 'codex', path: '/bin/codex', version: 'codex 1.2.3' },
  ]);
});

test('records null version on failure', async () => {
  const found = await detectHarnesses({
    which: (n) => (n === 'gemini' ? '/x/gemini' : null),
    exec: async () => { throw new Error('boom'); },
  });
  assert.deepEqual(found, [{ name: 'gemini', path: '/x/gemini', version: null }]);
});

test('defaultWhich honours PATHEXT', { skip: process.platform !== 'win32' }, () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'fake.cmd'), '@echo hi\r\n');
  const env = { PATH: dir, PATHEXT: '.EXE;.CMD' };
  const found = defaultWhich('fake', env);
  assert.equal(found.toLowerCase(), path.join(dir, 'fake.cmd').toLowerCase());
  assert.equal(defaultWhich('nothere', env), null);
});

test('defaultWhich finds plain executable on posix', { skip: process.platform === 'win32' }, () => {
  const dir = tmp();
  const f = path.join(dir, 'fake');
  fs.writeFileSync(f, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(defaultWhich('fake', { PATH: dir }), f);
});

test('writeHarnesses/readHarnesses round-trip', () => {
  const dir = tmp();
  assert.deepEqual(readHarnesses(dir), []);
  const h = [{ name: 'claude', path: '/c', version: null }];
  writeHarnesses(dir, h);
  assert.deepEqual(readHarnesses(dir), h);
  assert.ok(fs.existsSync(path.join(dir, '.crossagent', 'harnesses.json')));
});

test('defaultExec runs a .cmd shim in a path with spaces', { skip: process.platform !== 'win32' }, async () => {
  const { defaultExec } = await import('../skills/crossagent/lib/detect.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca sp ace-'));
  const shim = path.join(dir, 'v.cmd');
  fs.writeFileSync(shim, '@echo off\r\necho v9.9.9\r\n');
  assert.equal((await defaultExec(shim)).trim(), 'v9.9.9');
});
