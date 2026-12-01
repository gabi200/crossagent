import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from './paths.mjs';

const MAX_DIFF_LINES = 2000;

function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function fenced(content, lang = '') {
  const longest = Math.max(0, ...(content.match(/`+/g) || []).map((s) => s.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${content}\n${fence}`;
}

const REASONS = {
  limit: 'The previous model hit its usage limit before finishing.',
  stopped: 'The previous run was stopped before finishing.',
  error: 'The previous run ended with an error before finishing.',
};

export function composeRunHandoff({ runId, task, progress, diff, outputTail, reason, from }) {
  const why = `${REASONS[reason] || reason} Previous model: ${from.modelKey} (${from.harness}).`;
  let changes = '_No changes were detected._';
  if (diff && diff.trim()) {
    const lines = diff.replace(/\n$/, '').split('\n');
    let body = lines.slice(0, MAX_DIFF_LINES).join('\n');
    changes = fenced(body, 'diff');
    if (lines.length > MAX_DIFF_LINES) changes += `\n… ${lines.length - MAX_DIFF_LINES} more lines`;
  }
  const hasProgress = progress && progress.trim();
  return [
    `# Handoff: ${runId}`,
    '## Why',
    why,
    '## Original task',
    task,
    '## Progress so far',
    hasProgress ? progress : '_No progress file was written._',
    '## Changes made',
    changes,
    '## Last output',
    outputTail && outputTail.trim() ? fenced(outputTail.replace(/\n$/, '')) : '_No output captured._',
    '## Next step',
    'Continue the original task from where the progress section stops. Do not redo finished items.',
  ].join('\n\n') + '\n';
}

export function writeRunHandoff(projectDir, runId, markdown) {
  const file = path.join(stateDir(projectDir), 'handoff', `${runId}.md`);
  writeTextAtomic(file, markdown);
  return file;
}

const list = (items) => (items.length ? items.map((i) => `- ${i}`).join('\n') : '_None._');

export function writeOrchestratorHandoff(projectDir, { goal, done, inProgress, next, openDecisions, runs }) {
  const file = path.join(stateDir(projectDir), 'handoff', 'orchestrator.md');
  const md = [
    '# Orchestrator handoff',
    `Written: ${new Date().toISOString()}`,
    '## Goal',
    goal,
    '## Done',
    list(done),
    '## In progress',
    list(inProgress),
    '## Next',
    list(next),
    '## Open decisions',
    list(openDecisions),
    '## Runs',
    list(runs),
  ].join('\n\n') + '\n';
  writeTextAtomic(file, md);
  return file;
}

export function readOrchestratorHandoff(projectDir) {
  try {
    return fs.readFileSync(path.join(stateDir(projectDir), 'handoff', 'orchestrator.md'), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export function appendLog(projectDir, { kind, text }) {
  const file = path.join(stateDir(projectDir), 'log.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `### ${new Date().toISOString()} ${kind}\n\n${text}\n\n`);
}
