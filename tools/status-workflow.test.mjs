import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRIGGER_LABELS } from '../scripts/janitor.mjs';
import { buildManifest } from './build-release-manifest.mjs';
import { holds, jobIf } from './workflow-condition.mjs';

// The status issue (docs/multi-phase-design.md, "The maintainer's view", decision 0040) is written by a plain
// workflow that runs on the events of a busy repository, with a token that can pin. This pins what that workflow may
// do and when, and that everything it needs is delivered with it.
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const workflow = read('workflows/status.yml');
const code = workflow.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const aw = read('aw.yml');

test('it is the maintainer\'s view, named in the sidebar order, and can be started by hand', () => {
  assert.match(code, /^name: "Issue Concierge 5a ▸ Status"$/m);
  assert.match(code, /^  workflow_dispatch:\n    inputs:\n      dry_run:\n        description: 'Only print the page and write nothing'/m);
});

test('it runs on the events that change a number on the page, on a schedule and by hand, and on no other', () => {
  const on = code.split('\npermissions:')[0];
  assert.match(on, /schedule:\n    - cron: '17 \* \* \* \*'/);
  assert.match(on, /issues:\n    types: \[opened, closed, reopened, labeled, assigned, unassigned\]/);
  assert.match(on, /issue_comment:\n    types: \[created\]/);
  assert.doesNotMatch(on, /pull_request|push:|edited|unlabeled|workflow_run/, 'a removal starts nothing: only the issue worker and the plan approval resume may listen to it');
});

test('its permissions are the four it needs and no more, and the token that pins is used for nothing else', () => {
  assert.match(code, /^permissions:\n  contents: read\n  issues: write\n  pull-requests: read\n  actions: read\n\nconcurrency:/m);
  const secrets = [...code.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
  assert.deepEqual(secrets, ['SIGNAL_TOKEN']);
  assert.match(code, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test('events queue one behind the other instead of cancelling a run that is writing', () => {
  assert.match(code, /concurrency:\n  group: concierge-status\n  cancel-in-progress: false/);
});

test('a label event starts it only for the labels the janitor watches, and nothing starts for an opted-out issue, a pull request or a bot', () => {
  const list = JSON.parse(/fromJSON\('(\[[^']*\])'\)/.exec(code)[1]);
  assert.deepEqual(list, TRIGGER_LABELS);
  assert.match(code, /\(github\.event\.action != 'labeled'\n\s+\|\| contains\(fromJSON/);
  assert.match(code, /&& !contains\(github\.event\.issue\.labels\.\*\.name, 'no-auto-processing'\)/);
  assert.match(code, /&& github\.event\.issue\.pull_request == null/);
  assert.match(code, /&& github\.event\.comment\.user\.type != 'Bot'/);
});

// frodo-lib#783: the page did not change when the coding agent was assigned, unassigned or said it could not start, and the
// hourly schedule that was meant to catch what the events missed started every 3.5 to 10 hours.
test('an assignment starts it only when it is the coding agent\'s, and the label of a failed start is one of the labels that start it', () => {
  const condition = jobIf(workflow, 'status');
  const event = (action, extra = {}) => ({ vars: {}, github: { event_name: 'issues', event: { action, issue: { labels: [], pull_request: null }, ...extra } } });
  for (const login of ['Copilot', 'copilot-swe-agent', 'copilot-swe-agent[bot]']) {
    for (const action of ['assigned', 'unassigned']) assert.equal(holds(condition, event(action, { assignee: { login } })), true, `${action} ${login}`);
  }
  for (const action of ['assigned', 'unassigned']) assert.equal(holds(condition, event(action, { assignee: { login: 'a-person' } })), false, `${action} a person: no run for what the page does not show`);
  assert.equal(holds(condition, event('assigned', { assignee: { login: 'Copilot' }, issue: { labels: [{ name: 'no-auto-processing' }], pull_request: null } })), false, 'an opted-out issue starts nothing');
  assert.equal(holds(condition, event('assigned', { assignee: { login: 'Copilot' }, issue: { labels: [], pull_request: {} } })), false, 'a pull request starts nothing');
  assert.equal(holds(condition, event('labeled', { label: { name: 'agent-start-failed' } })), true);
  assert.equal(holds(condition, event('labeled', { label: { name: 'enhancement' } })), false);
  assert.equal(holds(condition, { vars: {}, github: { event_name: 'schedule', event: {} } }), true, 'the schedule and a run by hand carry no action');
  assert.ok(TRIGGER_LABELS.includes('agent-start-failed'));
});

test('it checks out the default branch and runs one script, so the settings are read from there', () => {
  assert.match(code, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\.0\.1/);
  assert.equal([...code.matchAll(/^        run: (.+)$/gm)].length, 1);
  assert.match(code, /run: node \.github\/scripts\/status-issue\.mjs/);
  assert.doesNotMatch(code, /ref:|refs\/pull|github\.event\.pull_request\.head/);
});

test('everything it needs is delivered with it: the workflow, its three scripts and the settings template', () => {
  for (const file of ['workflows/status.yml', 'scripts/status-issue.mjs', 'scripts/issue-concierge-settings.mjs', 'scripts/issue-concierge-state.mjs', 'shared/settings.yml']) {
    assert.match(aw, new RegExp(`^  - ${file.replace('.', '\\.')}$`, 'm'), `${file} is in aw.yml`);
  }
  const entry = (file) => buildManifest({ root: ROOT, version: '0.0.0-test' }).files.find((f) => f.path === file);
  assert.deepEqual([entry('workflows/status.yml').kind, entry('workflows/status.yml').dest], ['workflow', '.github/workflows/status.yml']);
  for (const script of ['status-issue', 'issue-concierge-settings', 'issue-concierge-state']) assert.equal(entry(`scripts/${script}.mjs`).dest, `.github/scripts/${script}.mjs`);
  assert.deepEqual([entry('shared/settings.yml').kind, entry('shared/settings.yml').dest], ['reference', null], 'the template is read, not installed');
});

test('every script it imports is delivered too, so that an install runs', () => {
  for (const file of ['status-issue', 'issue-concierge-state', 'issue-concierge-settings']) {
    for (const [, dep] of read(`scripts/${file}.mjs`).matchAll(/^import .* from '\.\/([\w-]+\.mjs)';$/gm)) {
      assert.match(aw, new RegExp(`^  - scripts/${dep.replace('.', '\\.')}$`, 'm'), `${file} imports ${dep}`);
    }
  }
  assert.match(workflow, /scripts\/issue-concierge-settings\.mjs and scripts\/issue-concierge-state\.mjs to \.github\/scripts\/ \(they import janitor\.mjs,\n# opt-out\.mjs, related-repo-closer\.mjs and reporter-notify\.mjs, and those import more, so install every script of the release\)/);
});

test('the status issue is invisible to the gates: opened by the bot and marked with the opt-out label', () => {
  const source = read('scripts/status-issue.mjs');
  assert.match(source, /labels: \[LABEL_OPT_OUT\]/);
  assert.match(source, /export const MARKER = '<!-- issue-concierge:status -->'/);
  assert.match(source, /export const LEGACY_MARKER = '<!-- concierge:status -->'/, 'the page an earlier version opened is still found');
  // the workflow token authors the issue, and a bot-authored issue starts no gate
  for (const gate of ['issue-worker', 'issue-triage', 'plan-worker']) {
    assert.match(read(`workflows/${gate}.md`), /github\.event\.issue\.user\.type != 'Bot'/, `${gate} skips bot-authored issues`);
  }
});

test('the docs, the record and the checklist say the same', () => {
  const design = read('docs/multi-phase-design.md');
  assert.match(design, /^## The maintainer's view$/m);
  assert.match(design, /\| `Issue Concierge 5a ▸ Status` \| when a label that matters changes, when the coding agent is assigned or unassigned, on a comment, on a schedule \(in practice every few hours\), and on demand; a plain workflow, no model \|/);
  assert.match(read('docs/deployment.md'), /^### Status issue$/m);
  assert.match(read('docs/deployment.md'), /- \[ \] Status issue installed \(`status\.yml`, `status-issue\.mjs`, `issue-concierge-settings\.mjs` and `issue-concierge-state\.mjs`; the updater does it\)/);
  assert.match(read('docs/deployment.md'), /\| `settings\.yml` \| No \|/);
  assert.match(read('README.md'), /Every repository that runs the Concierge gets a pinned issue, "Issue Concierge status"/);
  assert.match(read('README.md'), /- `settings\.yml`: what the Concierge does in this repository/);
  assert.match(design, /\*\*The nudge\.\*\* With `mention-after-days` above 0 \(off by default\), the same workflow mentions the people who have the maintain or admin role/);
  assert.match(design, /`mention-after-days` \(0, never\) is the nudge above\./);
  assert.match(read('docs/deployment.md'), /`mention-after-days`, off by default; it lists the collaborators with the workflow token and then with `SIGNAL_TOKEN`/);
  assert.match(read('README.md'), /mention the maintainers about what has waited for them too long \(`mention-after-days`\)/);
  assert.match(read('docs/decisions/0040-each-repository-has-a-status-view-of-its-own-and-it-names-the-reporter-by-role.md'), /With `mention-after-days` above 0 \(off by default\) it also mentions the people who have the maintain or admin role/);
  assert.match(read('docs/decisions/README.md'), /\| 0040 \| \[Each repository has a status view of its own, and it tells a reporter from a maintainer by role\]\(0040-each-repository-has-a-status-view-of-its-own-and-it-names-the-reporter-by-role\.md\) \| (accepted|superseded by 0055) \|/);
  assert.match(read('docs/decisions/README.md'), /\| 0035 \| \[Each repository has a status view of its own\]\(0035-each-repository-has-a-status-view-of-its-own\.md\) \| superseded by 0040 \|/);
  assert.match(read('docs/decisions/0040-each-repository-has-a-status-view-of-its-own-and-it-names-the-reporter-by-role.md'), /^status: (accepted|superseded by 0055)$/m);
  assert.match(read('docs/decisions/0035-each-repository-has-a-status-view-of-its-own.md'), /^status: superseded by 0040$/m);
});

test('no heading in the docs is written twice in a row (an insertion once repeated the one it was placed before)', () => {
  for (const file of ['README.md', 'docs/deployment.md', 'docs/multi-phase-design.md', 'docs/e2e.md']) {
    const lines = read(file).split('\n').filter((l) => l.trim() !== '');
    lines.forEach((line, i) => {
      if (/^#{1,6} /.test(line)) assert.notEqual(line, lines[i + 1], `${file}: "${line}" twice in a row`);
    });
  }
});
