import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// A pull request of the coding agent is not trusted by the integrity policy, so PR triage often cannot read its file
// list or its diff. Five triage comments of 2026-11-07 to 2026-11-11 said so in a sentence and still ended with
// "Resolution: ok" and "no violations found" (issue #90): the verdict read like a check of the change and was a check
// of the description. The prompt now has a section for that case, with no value to hide behind: the three advisory
// lines say "not assessed". On the same pull requests the triage ran twice (the label comes back when the draft is
// marked ready) and left two comments, the first one stale; the comment is now replaced. What the prompt says and the
// frontmatter option are pinned here, the option in the compiled lock by tools/ci-compile-smoke.sh. The access itself
// (reading an agent's diff) is not changed here: that is a separate decision for a maintainer.

const md = fs.readFileSync(new URL('../workflows/pr-triage.md', import.meta.url), 'utf8');
const m = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
assert.ok(m, 'pr-triage: frontmatter not found');
const [, frontmatter, body] = m;
const flat = (s) => s.replace(/\s+/g, ' ');
const section = (heading) => {
  const found = body.match(new RegExp(`^## ${heading.replace(/[()]/g, '\\$&')}\\n([\\s\\S]*?)(?=^## |^# |(?![\\s\\S]))`, 'm'));
  assert.ok(found, `section "${heading}" not found`);
  return found[1];
};
/** The line of the "Report." bullet of an advisory section. */
const report = (heading) => {
  const line = section(heading).split('\n').find((l) => l.startsWith('- **Report.**'));
  assert.ok(line, `"${heading}" has no Report bullet`);
  return flat(line);
};

const UNREADABLE = 'When the diff cannot be read';

test('PR triage has a section for a diff it cannot read, before the advisory sections that need it', () => {
  const s = flat(section(UNREADABLE));
  assert.match(s, /the list of changed files, the diff or the contents of a file can come back filtered, empty or not at all/);
  assert.match(s, /A verdict on a change you did not read is a verdict on its description, and the description is text anyone can write/);
  assert.match(s, /or when fewer files came back than the pull request says it changes/);
  assert.match(s, /The title, the description and the size figures are not the diff/);
  const at = body.indexOf(`## ${UNREADABLE}`);
  assert.ok(at > body.indexOf('# PR Triage'), 'the section is part of the prompt');
  for (const later of ['## Repository rules (advisory)', '## Decision records (advisory)', '## Resolution (advisory)', 'Emit `pr-triage-handoff`']) {
    assert.ok(at < body.indexOf(later), `the section comes before "${later}"`);
  }
  // the instruction the model reads first points at it
  assert.match(flat(body), /Examine the pull request diff\. If you cannot read it, follow "When the diff cannot be read" below/);
});

test('an unreadable diff is said first, in one fixed line', () => {
  const s = flat(section(UNREADABLE));
  assert.match(s, /Start the comment with the line "Diff: not readable \(integrity filter\)"/);
  assert.match(s, /If something other than the filter stopped you, name that in the brackets instead of "integrity filter"/);
  assert.match(flat(body), /When the diff could not be read, the comment starts with the "Diff:" line\./);
});

test('an unreadable diff gets no verdict: the three advisory lines say "not assessed"', () => {
  const s = flat(section(UNREADABLE));
  assert.match(s, /The "Repository rules:", "Decisions:" and "Resolution:" lines each say exactly "not assessed" and nothing else/);
  assert.match(s, /Never write "no violations found", "no conflicts found" or "ok" for a change you did not read, and a caveat in a sentence elsewhere does not make up for it/);
});

for (const [heading, lead] of [
  ['Repository rules (advisory)', 'Repository rules:'],
  ['Decision records (advisory)', 'Decisions:'],
  ['Resolution (advisory)', 'Resolution:'],
]) {
  test(`the "${lead}" line has "not assessed" as a value of its own`, () => {
    const s = report(heading);
    assert.match(s, new RegExp(`starts with "${lead}"`));
    assert.match(s, /When the diff could not be read, the line says exactly "not assessed" \(see "When the diff cannot be read"\)/);
  });
}

test('the labels stay and are called provisional, the next action is a maintainer reading the diff, the hand-off is unchanged', () => {
  const s = flat(section(UNREADABLE));
  assert.match(s, /Still apply the complexity and risk labels, and say in the comment that they are provisional because they come from the description, the size figures and whatever you could read, not from the change/);
  assert.match(s, /A maintainer reads the diff\.\*\* Make that the recommended next action, whatever the checks say/);
  assert.match(s, /so still emit `pr-triage-handoff`, as when a check is failing/);
});

test('PR triage replaces its comment instead of adding a second one, and still writes at most one', () => {
  const block = frontmatter.match(/^  add-comment:\n((?:    .*\n?)+)/m)?.[1] ?? '';
  assert.ok(block, 'add-comment block not found in the PR triage frontmatter');
  assert.match(block, /^    max: 1$/m);
  assert.match(block, /^    replace-older-comments: true$/m);
  // gh-aw refuses the two options together; hiding the old comment would leave it in the thread
  assert.doesNotMatch(block, /hide-older-comments/);
});
