import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnHarness } from '../skills/crossagent/lib/spawn.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ca spawn-'));

test('spawns a .cmd shim with spaces and quotes in args', { skip: process.platform !== 'win32' }, async () => {
  const dir = tmp();
  const shim = path.join(dir, 'echoargs.cmd');
  fs.writeFileSync(shim, '@echo off\r\nnode -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n');
  const args = ['a b', 'say "hi"', '100%', 'x&y|z', 'c:\\p q\\','^caret', '(p)'];
  const r = await spawnHarness({ path: shim, args, cwd: dir, stdin: null });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), args);
});

test('spawns a node script directly and passes stdin', async () => {
  const dir = tmp();
  const script = path.join(dir, 's.mjs');
  fs.writeFileSync(script, "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.stringify([process.argv[2],d,process.cwd()])));");
  let spawned = false;
  const r = await spawnHarness({ path: process.execPath, args: [script, 'arg one'], cwd: dir, stdin: 'hello', onSpawn: () => { spawned = true; } });
  assert.equal(r.code, 0);
  assert.equal(spawned, true);
  const [a, d, cwd] = JSON.parse(r.stdout);
  assert.equal(a, 'arg one');
  assert.equal(d, 'hello');
  assert.equal(fs.realpathSync(cwd), fs.realpathSync(dir));
});

test('null stdin closes the child stdin so a reader reaches EOF', async () => {
  const r = await spawnHarness({
    path: process.execPath,
    args: ['-e', "process.stdin.resume();process.stdin.on('end',()=>console.log('eof'))"],
    cwd: process.cwd(), stdin: null, timeoutMs: 10000,
  });
  assert.equal(r.killed, false);
  assert.equal(r.stdout.trim(), 'eof');
});

test('timeout kills the process and sets killed', async () => {
  const r = await spawnHarness({
    path: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'],
    cwd: process.cwd(), stdin: null, timeoutMs: 300,
  });
  assert.equal(r.killed, true);
});

test('timeout kills a grandchild holding the pipes', async () => {
  const code = "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});setInterval(()=>{},1000)";
  const t0 = Date.now();
  const r = await spawnHarness({ path: process.execPath, args: ['-e', code], cwd: process.cwd(), stdin: null, timeoutMs: 500 });
  assert.equal(r.killed, true);
  assert.ok(Date.now() - t0 < 8000);
});
