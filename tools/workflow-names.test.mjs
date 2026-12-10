import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENTRY_FILE, entryJobs, fieldOf, scalarOf } from './entry-workflow.mjs';

// The display names of the workflows are a convention, and the Actions sidebar sorts by them (record 0044). The plain handlers are
// jobs of one entry workflow, named "Issue Concierge" with no code and no marker. A workflow that stays a file of its own is named
//   Issue Concierge <phase digit><step letter> [▸ ]<Name>
// The code decides the order (pipeline order; the codes need not be without gaps), the marker says "can be run by hand" and must
// not lie. A job of the entry carries no code. See docs/multi-phase-design.md, "Workflow names".

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'workflows');
const MARKER = '▸';
const MAX_LENGTH = 40; // the sidebar truncates long names, so a new name has to be short

/** Parse a workflow definition: its display name and whether it has a manual trigger. */
export function inspect(file) {
  const text = fs.readFileSync(path.join(DIR, file), 'utf8');
  // gh-aw definitions keep their configuration in the frontmatter; plain workflows are all YAML.
  const yaml = file.endsWith('.md') ? text.split('---')[1] || '' : text;
  const code = yaml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const m = code.match(/^name:\s*(.+?)\s*$/m);
  const name = m ? m[1].replace(/^(["'])(.*)\1$/, '$2') : null;
  return { file, name, dispatchable: /^\s*workflow_dispatch:/m.test(code) };
}

const files = fs.readdirSync(DIR).filter((f) => /\.(yml|md)$/.test(f)).sort();
const all = files.map(inspect);
const ENTRY_NAME = 'Issue Concierge';
const entry = all.find((f) => f.file === ENTRY_FILE);
/** The workflows that stay files of their own: they have a code. */
const flows = all.filter((f) => f.file !== ENTRY_FILE);
const PATTERN = /^Issue Concierge ([1-9])([a-z]) (▸ )?(\S.*)$/;

test('every workflow definition has a display name', () => {
  assert.ok(all.length >= 10, `expected the harness workflows, found ${all.length}`);
  for (const f of all) assert.ok(f.name, `${f.file} has no name`);
});

test('the entry workflow is named "Issue Concierge", with no code and no marker, though it can be run by hand', () => {
  assert.ok(entry, `${ENTRY_FILE} is in workflows/`);
  assert.equal(entry.name, ENTRY_NAME);
  assert.equal(entry.dispatchable, true, 'a handler is run by hand with the input `handler` of the entry');
  assert.doesNotMatch(entry.name, new RegExp(MARKER));
  assert.doesNotMatch(entry.name, /\d/);
});

test('the jobs of the entry carry a title of their handler and no code, within the length of the sidebar, and no two have the same name', () => {
  const names = entryJobs().map((job) => scalarOf(fieldOf(job, 'name')).replace(/^(["'])(.*)\1$/, '$2'));
  assert.equal(names.length, entryJobs().length, 'every job has a name');
  for (const name of names) {
    assert.ok(name.length <= MAX_LENGTH, `"${name}" is ${name.length} characters (maximum ${MAX_LENGTH})`);
    assert.doesNotMatch(name, /^(Issue )?Concierge|^\d[a-z] |▸/, `"${name}": a job has no code, no marker and no product prefix`);
  }
  assert.equal(new Set(names).size, names.length, `duplicate job names: ${names.join(', ')}`);
});

test('every name of a workflow that is a file of its own follows "Issue Concierge <code> [▸ ]<Name>" and stays short enough for the sidebar', () => {
  for (const f of flows) {
    assert.match(f.name, PATTERN, `${f.file}: "${f.name}"`);
    assert.ok(f.name.length <= MAX_LENGTH, `${f.file}: "${f.name}" is ${f.name.length} characters (maximum ${MAX_LENGTH})`);
  }
});

test('the marker is on exactly the coded workflows that can be run by hand', () => {
  for (const f of flows) {
    const marked = Boolean(f.name.match(PATTERN)?.[3]);
    assert.equal(marked, f.dispatchable, `${f.file}: "${f.name}" ${f.dispatchable ? 'can' : 'cannot'} be dispatched but is ${marked ? '' : 'not '}marked`);
  }
});

test('codes are unique, and sorting the names sorts the pipeline, with the entry first', () => {
  const codes = flows.map((f) => f.name.match(PATTERN)[1] + f.name.match(PATTERN)[2]);
  assert.equal(new Set(codes).size, codes.length, `duplicate codes: ${codes.join(', ')}`);
  const byName = [...all].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())).map((f) => f.file);
  assert.equal(byName[0], ENTRY_FILE, 'the name of the entry sorts before every coded name');
  const byCode = [ENTRY_FILE, ...[...flows].sort((a, b) => a.name.match(PATTERN)[1].localeCompare(b.name.match(PATTERN)[1]) || a.name.match(PATTERN)[2].localeCompare(b.name.match(PATTERN)[2])).map((f) => f.file)];
  assert.deepEqual(byName, byCode);
});

test('the ordering holds whether the sidebar counts punctuation or ignores it', () => {
  const alnum = (s) => s.toLowerCase().replace(/[^0-9a-z]/g, '');
  const plain = [...all].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())).map((f) => f.file);
  const ignoring = [...all].sort((a, b) => alnum(a.name).localeCompare(alnum(b.name))).map((f) => f.file);
  assert.deepEqual(plain, ignoring);
});

test('step letters in a phase are unique and in order, and the codes need not be without gaps', () => {
  const phases = new Map();
  for (const f of flows) {
    const [, phase, step] = f.name.match(PATTERN);
    phases.set(phase, [...(phases.get(phase) || []), step]);
  }
  for (const [phase, steps] of phases) {
    assert.deepEqual([...steps].sort(), [...new Set(steps)].sort(), `phase ${phase} repeats a step: ${steps.join(',')}`);
  }
});

test('inspect reads quoted and unquoted names and ignores a commented-out trigger', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'names-'));
  const write = (n, c) => fs.writeFileSync(path.join(dir, n), c);
  write('a.yml', '# workflow_dispatch: mentioned only in a comment\nname: "Issue Concierge 1a ▸ X"\non:\n  workflow_dispatch:\n');
  write('b.yml', "# workflow_dispatch:\nname: 'Issue Concierge 1b Y'\non:\n  issues:\n");
  const real = DIR;
  // inspect() reads from DIR; point the check at the temp files through a relative path
  const rel = (n) => path.relative(real, path.join(dir, n));
  assert.deepEqual(inspect(rel('a.yml')), { file: rel('a.yml'), name: 'Issue Concierge 1a ▸ X', dispatchable: true });
  assert.deepEqual(inspect(rel('b.yml')), { file: rel('b.yml'), name: 'Issue Concierge 1b Y', dispatchable: false });
});
