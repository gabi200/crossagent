import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isGitRepo, createWorktree, worktreeDiff, removeWorktree } from '../skill/crossagent/lib/worktree.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function makeRepo() {
  const dir = tmp('ca-wt-');
  git(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  return dir;
}

test('isGitRepo distinguishes repos from plain dirs', () => {
  assert.equal(isGitRepo(makeRepo()), true);
  assert.equal(isGitRepo(tmp('ca-nogit-')), false);
});

test('createWorktree makes a branch checkout under .crossagent/worktrees and keeps the main tree clean', () => {
  const dir = makeRepo();
  const wt = createWorktree(dir, 'r1');
  assert.equal(wt.branch, 'crossagent/r1');
  assert.equal(path.resolve(wt.path), path.resolve(dir, '.crossagent', 'worktrees', 'r1'));
  assert.ok(fs.existsSync(path.join(wt.path, 'README.md')));
  assert.equal(git(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'crossagent/r1');
  assert.equal(git(dir, 'status', '--porcelain'), '');
  createWorktree(dir, 'r2');
  const exclude = fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split(/\r?\n/).filter((l) => l === '.crossagent/').length, 1);
});

test('worktreeDiff shows tracked changes and lists untracked files', () => {
  const dir = makeRepo();
  const wt = createWorktree(dir, 'r1');
  fs.writeFileSync(path.join(wt.path, 'README.md'), 'changed\n');
  fs.writeFileSync(path.join(wt.path, 'new.txt'), 'x\n');
  const d = worktreeDiff(wt.path);
  assert.match(d, /\+changed/);
  assert.match(d, /new\.txt/);
  assert.equal(worktreeDiff(createWorktree(dir, 'r2').path), '');
});

test('removeWorktree removes the checkout, keeps the branch unless asked', () => {
  const dir = makeRepo();
  const wt = createWorktree(dir, 'r1');
  removeWorktree(dir, 'r1');
  assert.equal(fs.existsSync(wt.path), false);
  assert.match(git(dir, 'branch', '--list', 'crossagent/r1'), /crossagent\/r1/);
  createWorktree(dir, 'r2');
  removeWorktree(dir, 'r2', { deleteBranch: true });
  assert.equal(git(dir, 'branch', '--list', 'crossagent/r2').trim(), '');
});
