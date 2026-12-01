import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isGitRepo, createWorktree, worktreeDiff, removeWorktree } from '../skills/crossagent/lib/worktree.mjs';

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

test('worktreeDiff against the recorded base includes commits made in the worktree', () => {
  const dir = makeRepo();
  const wt = createWorktree(dir, 'r1');
  assert.match(wt.base, /^[0-9a-f]{40}$/);
  fs.writeFileSync(path.join(wt.path, 'committed.txt'), 'c\n');
  git(wt.path, 'add', 'committed.txt');
  git(wt.path, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'sub');
  fs.writeFileSync(path.join(wt.path, 'loose.txt'), 'l\n');
  const d = worktreeDiff(wt.path, wt.base);
  assert.match(d, /committed\.txt/);
  assert.match(d, /loose\.txt/);
  assert.doesNotMatch(worktreeDiff(wt.path), /committed\.txt/);
});

test('createWorktree from a repo subfolder returns the matching cwd inside the worktree', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, 'pkg'));
  fs.writeFileSync(path.join(dir, 'pkg', 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'pkg');
  const proj = path.join(dir, 'pkg');
  const wt = createWorktree(proj, 'r1');
  assert.equal(path.resolve(wt.path), path.resolve(proj, '.crossagent', 'worktrees', 'r1'));
  assert.equal(path.resolve(wt.cwd), path.resolve(wt.path, 'pkg'));
  assert.ok(fs.existsSync(path.join(wt.cwd, 'a.txt')));
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(path.resolve(createWorktree(dir, 'r2').cwd), path.resolve(dir, '.crossagent', 'worktrees', 'r2'));
});

test('the cwd progress file is git-excluded in the worktree', () => {
  const dir = makeRepo();
  const wt = createWorktree(dir, 'r1');
  fs.writeFileSync(path.join(wt.cwd, '.crossagent-progress-r1.md'), 'p\n');
  assert.equal(worktreeDiff(wt.path, wt.base), '');
});
