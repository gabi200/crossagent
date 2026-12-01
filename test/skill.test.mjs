import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUBCOMMANDS, USAGE } from '../skills/crossagent/lib/cli.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'crossagent');
const SKILL = path.join(SKILL_DIR, 'SKILL.md');
const REFS = path.join(SKILL_DIR, 'references');
const REQUIRED_REFS = ['setup.md', 'routing.md', 'crosscheck.md', 'brainstorm.md', 'handoff.md', 'models.md'];

const read = (f) => fs.readFileSync(f, 'utf8');

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  assert.ok(m, 'SKILL.md has no frontmatter');
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(\w+):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return fields;
}

function skillDocs() {
  const docs = [SKILL, ...fs.readdirSync(REFS).filter((f) => f.endsWith('.md')).map((f) => path.join(REFS, f))];
  const readme = path.join(ROOT, 'README.md');
  if (fs.existsSync(readme)) docs.push(readme);
  return docs;
}

test('SKILL.md has name crossagent and description under 1024 chars', () => {
  const fm = frontmatter(read(SKILL));
  assert.equal(fm.name, 'crossagent');
  assert.ok(fm.description && fm.description.length > 0, 'description missing');
  assert.ok(fm.description.length < 1024, `description is ${fm.description.length} chars`);
});

test('SKILL.md under 150 lines', () => {
  const lines = read(SKILL).replace(/\n$/, '').split(/\r?\n/).length;
  assert.ok(lines <= 150, `SKILL.md has ${lines} lines`);
});

test('every references/*.md linked from SKILL.md exists', () => {
  const text = read(SKILL);
  const links = [...text.matchAll(/\]\((references\/[^)#\s]+\.md)\)/g)].map((m) => m[1]);
  for (const ref of REQUIRED_REFS) assert.ok(links.includes(`references/${ref}`), `SKILL.md does not link references/${ref}`);
  for (const link of links) assert.ok(fs.existsSync(path.join(SKILL_DIR, ...link.split('/'))), `${link} is linked but missing`);
});

test('reference docs link only to files that exist', () => {
  for (const file of fs.readdirSync(REFS).filter((f) => f.endsWith('.md'))) {
    for (const [, link] of read(path.join(REFS, file)).matchAll(/\]\(([^)#\s]+\.md)\)/g)) {
      if (/^[a-z]+:/i.test(link)) continue;
      assert.ok(fs.existsSync(path.join(REFS, ...link.split('/'))), `${file} links ${link}, which is missing`);
    }
  }
});

test('every crossagent subcommand mentioned in skill docs exists in cli.mjs', () => {
  let seen = 0;
  for (const file of skillDocs()) {
    for (const [, cmd] of read(file).matchAll(/crossagent\.mjs (\w[\w-]*)/g)) {
      seen += 1;
      assert.ok(SUBCOMMANDS.includes(cmd), `${path.basename(file)} mentions unknown subcommand "${cmd}"`);
    }
  }
  assert.ok(seen > 0, 'no subcommands mentioned at all');
});

test('every --flag used with a crossagent command in the docs is in the CLI usage', () => {
  for (const file of skillDocs()) {
    for (const line of read(file).split(/\r?\n/)) {
      if (!/crossagent\.mjs \w/.test(line)) continue;
      for (const [flag] of line.matchAll(/--[a-z][\w-]*/g)) {
        assert.ok(flag === '--json' || flag === '--help' || USAGE.includes(flag), `${path.basename(file)} uses ${flag}, which the CLI does not document: ${line}`);
      }
    }
  }
});

test('C1: docs dispatch in the background and poll status', () => {
  for (const file of skillDocs()) assert.doesNotMatch(read(file), /--background/, `${path.basename(file)} still mentions --background`);
  const skill = read(SKILL);
  assert.match(skill, /status <runId>/);
  assert.match(skill, /every 30.{1,3}60 s/);
  for (const s of ['done', 'failed', 'handed-off']) assert.match(skill, new RegExp(`\`${s}\``));
  assert.match(read(path.join(REFS, 'routing.md')), /--wait/);
});
