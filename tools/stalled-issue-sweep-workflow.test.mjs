import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { entryJob, entryText, fieldOf, scalarOf, groupOf, mapOf, handlerText, jobCondition } from './entry-workflow.mjs';

// Stalled issue sweep (docs/multi-phase-design.md, "Stalled issues", decision 0030): the plain workflow, the script
// that does the one thing it may do, and where it is installed and documented. The behaviour is in
// scripts/stalled-issue-sweep.test.mjs; this file pins what must not drift around it.
//
// Why it exists: frodo-lib#803 (2026-10-24), the canonical issue of frodo-cli#919, was analysed by the issue worker
// but never reached issue triage (the first run ended on the turn limit, the second asked for the gate label with
// confidence MEDIUM and gh-aw held it back as a suggestion), and a maintainer's removal of the hold did nothing
// because no plan had been classified.

const REPO = new URL('..', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, REPO), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const yml = handlerText('stalled-issue-sweep');
const code = yml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const script = read('scripts/stalled-issue-sweep.mjs');
const design = flat(read('docs/multi-phase-design.md'));
const deployment = flat(read('docs/deployment.md'));

test('workflow: starts hourly and by hand, and by nothing that happens to an issue', () => {
  const job = entryJob('stalled-issue-sweep');
  assert.equal(scalarOf(fieldOf(job, 'name')), '"Stalled Issue Sweep"');
  const term = jobCondition('stalled-issue-sweep').split(') && ')[0];
  assert.match(term, /github\.event_name == 'schedule' && github\.event\.schedule == '47 \* \* \* \*'/);
  assert.match(term, /github\.event_name == 'workflow_dispatch' && inputs\.handler == 'stalled-issue-sweep'/);
  assert.doesNotMatch(term, /inputs\.issue_number/, 'one issue or all of them: the number is optional');
  const on = entryText().match(/^on:\n((?: {2,}.*\n|\n)+)/m)[1];
  assert.match(on, /^ {6}dry_run:\n(?: {8}.*\n)*? {8}type: boolean/m);
  assert.deepEqual([...term.matchAll(/github\.event_name == '([a-z_]+)'/g)].map((m) => m[1]), ['workflow_dispatch', 'schedule'], 'a sweep is not started by events');
});

test('workflow: no LLM, reads with the workflow token, writes the one label with the signal token', () => {
  assert.equal(fieldOf(entryJob('stalled-issue-sweep'), 'permissions').lines.join('\n'), '    permissions:\n      contents: read\n      issues: read\n      pull-requests: read', 'no write permission: the writes use the signal token');
  assert.match(code, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(code, /SIGNAL_TOKEN: \$\{\{ secrets\.SIGNAL_TOKEN \}\}/);
  assert.match(code, /run: node \.github\/scripts\/stalled-issue-sweep\.mjs/);
  const job = entryJob('stalled-issue-sweep');
  assert.match(groupOf(job), /&& 'stalled-issue-sweep'\s*\|\| format\('stalled-issue-sweep-skipped-\{0\}', github\.run_id\)/);
  assert.equal(mapOf(fieldOf(job, 'concurrency'))['cancel-in-progress'], 'false');
  assert.doesNotMatch(code, /copilot|gh-aw|engine:/i);
});

test('script: its only writes remove and add a label, there is no comment, no hold and no start of another gate', () => {
  const writes = script.match(/ghWrite\(`[^`]*`/g) || [];
  assert.equal(writes.length, 2, 'one removal, one addition');
  for (const w of writes) assert.match(w, /\/labels/, w);
  assert.doesNotMatch(script, /ghWrite\(`[^`]*comments/);
  assert.doesNotMatch(script, /--method', '(PATCH|PUT)'/);
  assert.match(script, /export const LABEL_GATE = 'issue-worker-ready';/);
  const labelsWritten = script.match(/(?:addLabel|removeLabel)\(LABEL_GATE\)/g) || [];
  assert.equal(labelsWritten.length, 2, 'the gate label is the only label the sweep writes');
  assert.doesNotMatch(script, /plan-approval-required['"]\s*\)/, 'the hold is only ever read');
});

test('script: skips an opted-out item and never starts the issue worker', () => {
  assert.match(script, /isOptedOut\(issue\)/);
  assert.doesNotMatch(script, /workflow_dispatch|dispatches|issue-worker\.lock/);
});

test('installed by the updater and documented where an operator looks', () => {
  const aw = read('aw.yml');
  assert.match(aw, /^ {2}- workflows\/issue-concierge\.yml$/m);
  assert.doesNotMatch(aw, /^ {2}- workflows\/stalled-issue-sweep\.yml$/m, 'the handler is a job, not a file');
  assert.match(aw, /^ {2}- scripts\/stalled-issue-sweep\.mjs$/m);
  assert.match(read('README.md'), /stalled-issue-sweep\.mjs/);
  assert.match(deployment, /### Stalled issue sweep/);
  assert.match(deployment, /\| `workflows\/issue-concierge\.yml` \| `\.github\/workflows\/issue-concierge\.yml` \(the job `stalled-issue-sweep`; the file is installed once for every handler\) \|/);
  assert.match(deployment, /\| `scripts\/stalled-issue-sweep\.mjs` \| `\.github\/scripts\/stalled-issue-sweep\.mjs` \|/);
  assert.match(deployment, /\[ \] Stalled issue sweep installed/);
  assert.match(design, /\| `stalled-issue-sweep` \| hourly, and on demand for one issue or all of them \|/);
  assert.match(design, /## Stalled issues/);
});

test('decision 0050 records it, in place of 0030, and the index lists both', () => {
  const record = read('docs/decisions/0050-a-stalled-issue-is-given-the-gate-label-again-by-code.md');
  assert.match(record, /^ {2}- workflows\/issue-concierge\.yml$/m);
  assert.match(record, /^supersedes:\n {2}- 0030$/m);
  assert.match(record, /The hold `plan-approval-required` is not evidence/);
  assert.match(record, /never touches a hold, never posts a comment, never starts the issue worker/);
  assert.match(read('docs/decisions/0030-a-stalled-issue-is-given-the-gate-label-again-by-code.md'), /^status: (accepted|superseded by 0050)$/m);
  const index = read('docs/decisions/README.md');
  assert.match(index, /\| 0030 \| \[A stalled issue is given the gate label again by code\]\(0030-a-stalled-issue-is-given-the-gate-label-again-by-code\.md\) \| (accepted|superseded by 0050) \|/);
  assert.match(index, /\| 0050 \| \[A stalled issue is given the gate label again by code\]\(0050-a-stalled-issue-is-given-the-gate-label-again-by-code\.md\) \| (proposed|accepted) \|/);
});
