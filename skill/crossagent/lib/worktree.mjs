import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stateDir } from './paths.mjs';

const EXCLUDE = '.crossagent/';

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

// The worktrees live inside the project's own tree, so the state dir is excluded via the
// repo-local info/exclude (shared by all worktrees) instead of editing the user's .gitignore.
function excludeStateDir(projectDir) {
  const common = path.resolve(projectDir, git(projectDir, ['rev-parse', '--git-common-dir']).trim());
  const file = path.join(common, 'info', 'exclude');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (text.split(/\r?\n/).some((l) => l.trim() === EXCLUDE)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${EXCLUDE}\n`);
}

export function createWorktree(projectDir, runId) {
  const p = worktreePath(projectDir, runId);
  const branch = `crossagent/${runId}`;
  excludeStateDir(projectDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  git(projectDir, ['worktree', 'add', '-q', '-b', branch, p, 'HEAD']);
  return { path: p, branch };
}

export function worktreeDiff(p) {
  const diff = git(p, ['diff', 'HEAD']);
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
