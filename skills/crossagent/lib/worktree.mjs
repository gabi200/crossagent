import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stateDir } from './paths.mjs';

// Run state and the per-cwd progress and task files must never show up in a diff or in `git status`.
const EXCLUDES = ['.crossagent/', '.crossagent-progress-*.md', '.crossagent-task-*.md'];

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

export function isGitRepo(dir) {
  try {
    return git(dir, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch {
    return false;
  }
}

const worktreePath = (projectDir, runId) => path.join(stateDir(projectDir), 'worktrees', runId);

// Uses the repo-local info/exclude (shared by all worktrees) instead of editing the user's .gitignore.
export function excludeStateFiles(dir) {
  const common = path.resolve(dir, git(dir, ['rev-parse', '--git-common-dir']).trim());
  const file = path.join(common, 'info', 'exclude');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const missing = EXCLUDES.filter((e) => !have.has(e));
  if (!missing.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}

// `cwd` is the worktree counterpart of projectDir (which may be a subfolder of the repo);
// `base` is the commit the worktree started from, so diffs include the run's own commits.
export function createWorktree(projectDir, runId) {
  const p = worktreePath(projectDir, runId);
  const branch = `crossagent/${runId}`;
  excludeStateFiles(projectDir);
  const base = git(projectDir, ['rev-parse', 'HEAD']).trim();
  const prefix = git(projectDir, ['rev-parse', '--show-prefix']).trim();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  git(projectDir, ['worktree', 'add', '-q', '-b', branch, p, base]);
  return { path: p, branch, base, cwd: prefix ? path.join(p, ...prefix.split('/').filter(Boolean)) : p };
}

export function worktreeDiff(p, base = 'HEAD') {
  const diff = git(p, ['diff', base]);
  const untracked = git(p, ['ls-files', '--others', '--exclude-standard']).split(/\r?\n/).filter(Boolean);
  if (!untracked.length) return diff;
  return `${diff}${diff && !diff.endsWith('\n') ? '\n' : ''}Untracked files:\n${untracked.map((f) => `  ${f}`).join('\n')}\n`;
}

export function removeWorktree(projectDir, runId, { deleteBranch = false } = {}) {
  const p = worktreePath(projectDir, runId);
  try {
    git(projectDir, ['worktree', 'remove', '--force', p]);
  } catch (e) {
    if (fs.existsSync(p)) throw e;
    git(projectDir, ['worktree', 'prune']);
  }
  if (deleteBranch) git(projectDir, ['branch', '-D', `crossagent/${runId}`]);
}
