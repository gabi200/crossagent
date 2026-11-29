#!/usr/bin/env node
// Scriptable fake harness. Prints Claude-style `--output-format json` results so the
// real claude adapter can parse them.
// Options (argv overrides env): --mode|FAKE_MODE ok|limit|auth|model|slow, --progress|FAKE_PROGRESS=1,
// --log <file> (JSON lines: mode, model, cwd, taskFile, task, start, end), --sleep <ms>, --write <file in cwd>.
// The task file is read from the fixed prompt after -p ("Read the task in <file> and do it.");
// the progress file path is read from the task footer ("Keep `<file>` current").
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const mode = opt('--mode') ?? process.env.FAKE_MODE ?? 'ok';
const progress = argv.includes('--progress') || process.env.FAKE_PROGRESS === '1';
const logFile = opt('--log');
const sleepMs = Number(opt('--sleep') ?? (mode === 'slow' ? 30000 : 0));
const writeName = opt('--write');
const model = opt('--model') ?? null;
const prompt = opt('-p') ?? '';
const m = /Read the task in (.+?) and do it\./.exec(prompt);
const taskFile = m ? m[1] : null;
const task = taskFile ? fs.readFileSync(taskFile, 'utf8') : '';

const entry = { mode, model, cwd: process.cwd(), taskFile, task, start: Date.now(), end: null, pid: process.pid };
const log = () => { if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + '\n'); };

const pm = /Keep `(.+?)` current/.exec(task);
if (progress && pm) {
  fs.writeFileSync(pm[1], `## Done\n- step one (${task.split(/\r?\n/)[0]})\n\n## Doing\n- step two\n\n## Next\n- step three\n`);
}

function finish() {
  entry.end = Date.now();
  log();
  if (mode === 'limit') {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    console.log(JSON.stringify({ type: 'result', is_error: true, result: `Claude AI usage limit reached|${reset}`, usage: { input_tokens: 3, output_tokens: 0 } }));
    process.exit(1);
  }
  if (mode === 'auth') {
    console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in · Please run /login', usage: {} }));
    process.exit(1);
  }
  if (mode === 'model') {
    console.log(JSON.stringify({ type: 'result', is_error: true, api_error_status: 404, api_error_type: 'not_found_error', result: `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run --model to pick a different model.`, usage: {} }));
    process.exit(1);
  }
  if (writeName) fs.writeFileSync(path.join(process.cwd(), writeName), 'written by fake\n');
  console.log(JSON.stringify({ type: 'result', is_error: false, result: `fake done: ${model}`, usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01 }));
  process.exit(0);
}

if (sleepMs > 0) setTimeout(finish, sleepMs);
else finish();
