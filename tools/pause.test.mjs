import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { holds as holdsOf, frontmatterIf, stepIf, read } from './workflow-condition.mjs';
import { ENTRY_FILE, entryJobs, handlerText, jobCondition, startContext } from './entry-workflow.mjs';
import { PAUSE_VARIABLES, pausedBy } from '../scripts/issue-concierge-state.mjs';

// The pause switch (docs/multi-phase-design.md, "The maintainer's view", decision 0037): while the repository variable
// ISSUE_CONCIERGE_PAUSED is 'true', no gate, sweep, closer or notifier touches an issue or a pull request. A gate has to be
// stopped before it starts, so each workflow reads the variable in its own `if:`; and a run started by hand still works.
// The variable was called CONCIERGE_PAUSED in v2.0.x. That name still pauses, because a pause that lifted by itself when the
// Concierge was updated would be worse than none: either variable set to 'true' pauses, and the readers read both.
// These tests evaluate the real conditions, with each variable on and off, instead of matching their text.

const NEW = 'ISSUE_CONCIERGE_PAUSED';
const OLD = 'CONCIERGE_PAUSED';
const PAUSE_TERM = "vars.ISSUE_CONCIERGE_PAUSED != 'true' && vars.CONCIERGE_PAUSED != 'true'";
const PAUSE = `(${PAUSE_TERM} || github.event_name == 'workflow_dispatch')`;
/** The ways of being paused, and the way of not being: each variable alone, and both. */
const PAUSED_BY = { 'the new name': [NEW], 'the old name': [OLD], 'both names': [NEW, OLD] };
const setVars = (names, value = 'true') => Object.fromEntries(names.map((n) => [n, value]));
const ctx = (event, { pausedBy: names = [], ...extra } = {}) => ({
  vars: setVars(names),
  github: { event_name: event.name, repository_id: 1, event: event.payload ?? {} },
  needs: extra.needs ?? {},
});
const issue = (labels = [], extra = {}) => ({ state: 'open', labels: labels.map((name) => ({ name })), user: { type: 'User' }, pull_request: null, body: 'Reported from o/other#1', ...extra });
const issuesEvent = (action, labels = [], label = 'x', extra = {}) => ({ name: 'issues', payload: { action, label: { name: label }, issue: issue(labels, extra) } });
const dispatch = { name: 'workflow_dispatch', payload: { inputs: {} } };

/** Every workflow with a condition, the jobs or the step that carry it, and an event for which it holds when nobody paused. */
const COVERED = [
  { file: 'issue-worker.md', where: 'frontmatter', event: { name: 'issue_comment', payload: { action: 'created', issue: issue(), comment: { user: { type: 'User' } } } }, manual: true },
  { file: 'issue-triage.md', where: 'frontmatter', event: issuesEvent('labeled', [], 'issue-worker-ready') },
  { file: 'plan-worker.md', where: 'frontmatter', event: issuesEvent('labeled', [], 'issue-triage-handoff') },
  { file: 'plan-triage.md', where: 'frontmatter', event: issuesEvent('labeled', [], 'plan-worker-ready') },
  { file: 'pr-worker.md', where: 'frontmatter', event: issuesEvent('labeled', [], 'plan-triage-handoff'), needs: { pre_activation: { outputs: { existing_fix_result: 'success' } } } },
  { file: 'pr-worker.md', where: 'step:existing_fix', event: issuesEvent('labeled', [], 'plan-triage-handoff') },
  { file: 'pr-triage.md', where: 'frontmatter', event: { name: 'pull_request', payload: { action: 'labeled', label: { name: 'pr-worker-ready' }, pull_request: { head: { repo: { id: 1 } }, labels: [] } } } },
  { file: 'release-closer.md', where: 'frontmatter', event: { name: 'release', payload: { action: 'published' } } },
  { file: 'release-closer.md', where: 'step:included_fixes', event: { name: 'release', payload: { action: 'published' } } },
  { file: ENTRY_FILE, where: 'job:dependency-watch', event: { name: 'schedule' }, manual: true },
  { file: ENTRY_FILE, where: 'job:janitor', event: issuesEvent('labeled', [], 'issue-worker-ready'), manual: true },
  // The `assigned` job starts for an assignment only, so a dispatch starts nothing in it: it has the term, and is not in the manual list.
  { file: ENTRY_FILE, where: 'job:janitor-assigned', event: issuesEvent('assigned', [], 'x', { assignees: [{ login: 'maint', type: 'User' }] }) },
  { file: ENTRY_FILE, where: 'job:janitor-held-runs', event: { name: 'schedule' }, needs: { janitor: { result: 'success' } }, manual: true },
  { file: ENTRY_FILE, where: 'job:plan-approval-resume', event: issuesEvent('unlabeled', [], 'plan-approval-required'), manual: true },
  { file: ENTRY_FILE, where: 'job:pr-ready-signal', event: { name: 'pull_request_target', payload: { action: 'ready_for_review', pull_request: { labels: [] } } }, manual: true },
  { file: ENTRY_FILE, where: 'job:agent-start-watch', event: { name: 'issue_comment', payload: { action: 'created', issue: issue(), comment: { user: { login: 'Copilot', type: 'Bot' }, body: 'The agent encountered an error and was unable to start working on this issue: x' } } }, manual: true },
  { file: ENTRY_FILE, where: 'job:related-repo-closer', event: issuesEvent('closed', ['original-in-related-repo']), manual: true },
  { file: ENTRY_FILE, where: 'job:reporter-notify', event: issuesEvent('labeled', [], 'issue-worker-ready'), manual: true },
  { file: ENTRY_FILE, where: 'job:waiting-for-release', event: issuesEvent('closed'), manual: true },
  { file: ENTRY_FILE, where: 'job:stalled-issue-sweep', event: { name: 'schedule' }, manual: true },
];

/** What is not paused, and why. */
const EXEMPT = {
  'issue-concierge-updater.yml': 'it changes the Concierge\'s own files, not an issue or a pull request',
  'check-deployment.yml': 'it reads the repository\'s configuration, not an issue or a pull request',
};
/** The jobs of the entry that are not paused, and why. The other jobs of the entry are in the table above. */
const EXEMPT_JOBS = {
  status: 'the maintainer\'s view: it shows that the Concierge is paused',
  commands: 'the maintainer\'s control: it refuses what would start a gate, and still declines and lists',
  'commands-delete-branches': 'it follows a command, and runs only when the command named a branch',
  'route-back': 'started by hand only',
  'spawn-work-items': 'started by hand only',
};

/** The triggers of a plain workflow: the indented lines under its `on:`, up to the next key at the left margin. */
function onBlock(file) {
  const lines = read(`workflows/${file}`).split('\n');
  const start = lines.findIndex((l) => l === 'on:');
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^\S/.test(l));
  return rest.slice(0, end < 0 ? rest.length : end).join('\n');
}

function conditionOf({ file, where }) {
  if (file === ENTRY_FILE) return jobCondition(where.split(':')[1]);
  const text = read(`workflows/${file}`);
  if (where === 'frontmatter') return frontmatterIf(text);
  const [kind, id] = where.split(':');
  return kind === 'job' ? assert.fail(`${file}: no plain workflow has a job to read any more`) : stepIf(text, id);
}

/** Evaluates the condition of a row for a context. A job of the entry gets the input `handler` and the schedule string its start term reads. */
function holds(row, context) {
  return holdsOf(conditionOf(row), row.file === ENTRY_FILE ? startContext(row.where.split(':')[1], context) : context);
}

test('every workflow and every job of the entry either carries the pause condition or is listed as not paused, and a new one must choose', () => {
  const files = fs.readdirSync(new URL('../workflows/', import.meta.url)).filter((f) => /\.(md|yml)$/.test(f)).sort();
  const covered = new Set(COVERED.map((c) => c.file));
  assert.deepEqual([...files].filter((f) => !covered.has(f) && !(f in EXEMPT)), [], 'a workflow that touches issues must read the pause variables, or say here why not');
  assert.deepEqual(Object.keys(EXEMPT).filter((f) => !files.includes(f)), []);
  assert.deepEqual([...covered].filter((f) => f in EXEMPT), []);
  const jobs = entryJobs().map((j) => j.id);
  const coveredJobs = COVERED.filter((c) => c.file === ENTRY_FILE).map((c) => c.where.split(':')[1]);
  assert.deepEqual(jobs.filter((id) => !coveredJobs.includes(id) && !(id in EXEMPT_JOBS)), [], 'a job that touches issues must read the pause variables, or say here why not');
  assert.deepEqual(Object.keys(EXEMPT_JOBS).filter((id) => !jobs.includes(id)), []);
  assert.deepEqual(coveredJobs.filter((id) => id in EXEMPT_JOBS), []);
});

test('each condition has the same pause term in its text, so that one search finds them all', () => {
  for (const c of COVERED) assert.ok(conditionOf(c).includes(PAUSE), `${c.file} (${c.where})`);
});

test('with nothing paused each condition holds for an event it is made for', () => {
  for (const c of COVERED) assert.equal(holds(c, ctx(c.event, { needs: c.needs })), true, `${c.file} (${c.where}) for ${c.event.name}`);
});

test('while paused, by either variable or by both, no condition holds for that event: the run is stopped before it starts', () => {
  for (const [how, names] of Object.entries(PAUSED_BY)) {
    for (const c of COVERED) assert.equal(holds(c, ctx(c.event, { pausedBy: names, needs: c.needs })), false, `${c.file} (${c.where}) for ${c.event.name}, paused by ${how}`);
  }
});

test('with the other variable set to anything but true, the one that says true still pauses, and neither pauses alone when it is not true', () => {
  for (const c of COVERED) {
    const text = `${c.file} (${c.where})`;
    assert.equal(holds(c, { ...ctx(c.event, { needs: c.needs }), vars: { [NEW]: 'true', [OLD]: 'false' } }), false, `${text}: new true, old false`);
    assert.equal(holds(c, { ...ctx(c.event, { needs: c.needs }), vars: { [NEW]: 'false', [OLD]: 'true' } }), false, `${text}: new false, old true`);
    assert.equal(holds(c, { ...ctx(c.event, { needs: c.needs }), vars: { [NEW]: 'false', [OLD]: 'false' } }), true, `${text}: both false`);
  }
});

test('each variable pauses when it says true, in any case: any other value, or none, pauses nothing', () => {
  const c = COVERED.find((x) => x.file === 'plan-worker.md');
  for (const name of [NEW, OLD]) {
    for (const value of ['true', 'TRUE', 'True', 'false', 'TRUE ', 'yes', '1', '']) {
      const context = ctx(c.event);
      context.vars = { [name]: value };
      assert.equal(holds(c, context), value.toLowerCase() !== 'true', `${name}=${JSON.stringify(value)}`);
    }
  }
});

test('a run started by hand still works while paused, by either variable, for every workflow that can be started by hand', () => {
  for (const [how, names] of Object.entries(PAUSED_BY)) {
    for (const c of COVERED.filter((x) => x.manual)) {
      const context = ctx(dispatch, { pausedBy: names, needs: c.needs });
      assert.equal(holds(c, context), true, `${c.file} (${c.where}), paused by ${how}`);
    }
  }
  const manual = COVERED.filter((x) => x.manual).map((x) => x.file);
  for (const c of COVERED.filter((x) => x.file !== ENTRY_FILE)) assert.equal(manual.includes(c.file), /^\s+workflow_dispatch:/m.test(read(`workflows/${c.file}`)), `${c.file}: "manual" in this table matches workflow_dispatch in the workflow`);
  // a job of the entry starts for a run by hand of its handler only when its old condition said so: the table says which
  for (const c of COVERED.filter((x) => x.file === ENTRY_FILE)) assert.equal(holds(c, ctx(dispatch)), Boolean(c.manual), `${c.where}: "manual" in this table is what a run by hand of its handler does`);
});

test('the workflows that are not paused are the ones that should keep running', () => {
  for (const id of ['route-back', 'spawn-work-items']) {
    const events = [...jobCondition(id).matchAll(/github\.event_name == '([a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(events)], ['workflow_dispatch'], `${id} is started by hand only`);
  }
  for (const file of ['issue-concierge-updater.yml', 'check-deployment.yml']) {
    assert.doesNotMatch(onBlock(file), /^  (issues|issue_comment|pull_request_target):/m, `${file} reacts to no issue`);
  }
});

test('the status page and the commands are told whether the Concierge is paused, by both variables and by nothing else', () => {
  for (const file of ['status', 'commands']) {
    const text = handlerText(file);
    const pass = (name) => new RegExp(`^\\s+${name}: \\$\\{\\{ vars\\.${name} \\}\\}$`, 'm');
    assert.match(text, pass(NEW), `${file} passes ${NEW}`);
    assert.match(text, pass(OLD), `${file} passes ${OLD}`);
    assert.deepEqual([...text.matchAll(/vars\.([A-Z_]*PAUSED)/g)].map((m) => m[1]).sort(), [OLD, NEW].sort(), `${file} uses the variables only to tell its script`);
  }
});

test('the workflows read exactly the two variables, spelt right: a typo in one condition would leave that gate running', () => {
  const names = new Set();
  for (const f of fs.readdirSync(new URL('../workflows/', import.meta.url)).filter((x) => /\.(md|yml)$/.test(x))) {
    for (const m of read(`workflows/${f}`).matchAll(/vars\.([A-Za-z_]*PAUSE[A-Za-z_]*)/g)) names.add(m[1]);
  }
  assert.deepEqual([...names].sort(), [OLD, NEW].sort());
  assert.deepEqual(PAUSE_VARIABLES, [NEW, OLD], 'the scripts read the same two, the product name first');
});

test('the scripts read both variables from the environment a workflow fills, in any case, and name which are set', () => {
  assert.deepEqual(pausedBy({}), []);
  assert.deepEqual(pausedBy({ [NEW]: 'true' }), [NEW]);
  assert.deepEqual(pausedBy({ [OLD]: 'true' }), [OLD]);
  assert.deepEqual(pausedBy({ [NEW]: 'true', [OLD]: 'true' }), [NEW, OLD]);
  assert.deepEqual(pausedBy({ [NEW]: 'TRUE', [OLD]: 'false' }), [NEW], 'a workflow condition compares without regard to case, so the scripts do');
  for (const value of ['false', '', 'yes', '1', ' true', undefined, null]) assert.deepEqual(pausedBy({ [NEW]: value, [OLD]: value }), [], JSON.stringify(value));
  assert.deepEqual(pausedBy(), []);
});

test('the compile smoke reads the term, with both variables, in every compiled gate and in the pre-activation job of the three steps that write', () => {
  const smoke = read('tools/ci-compile-smoke.sh');
  assert.ok(smoke.includes(`PAUSE_TERM="${PAUSE_TERM}"`), 'the term it looks for is the one the workflows carry');
  assert.match(smoke, /for name in issue-worker issue-triage plan-worker plan-triage pr-worker pr-triage release-closer; do\n  if ! activation_if "\$tmp\/\.github\/workflows\/\$name\.lock\.yml" \| tr '\\n' ' ' \| tr -s ' ' \| grep -qF "\$PAUSE_TERM"; then/);
  assert.match(smoke, /for name in pr-worker issue-triage release-closer; do\n  if ! pre_activation_job "\$tmp\/\.github\/workflows\/\$name\.lock\.yml" \| tr '\\n' ' ' \| tr -s ' ' \| grep -qF "\$PAUSE_TERM"; then/);
  assert.match(smoke, /pre_activation_job\(\) \{ awk '\/\^  pre_activation:\/\{f=1;print;next\} f&&\/\^  \[a-z_\]\+:\/\{exit\} f\{print\}' "\$1"; \}/);
});

test('the docs, the record and the checklist say the same', () => {
  const design = read('docs/multi-phase-design.md');
  assert.match(design, /^### Pausing the Concierge$/m);
  assert.match(read('docs/deployment.md'), /^### Pause$/m);
  assert.match(read('docs/deployment.md'), /- \[ \] Pause tried: with the repository variable `ISSUE_CONCIERGE_PAUSED` set to `true`/);
  assert.match(read('README.md'), /To stop the Concierge in a repository, create the repository variable `ISSUE_CONCIERGE_PAUSED`/);
  for (const file of ['README.md', 'docs/deployment.md', 'docs/multi-phase-design.md']) assert.match(read(file), /`CONCIERGE_PAUSED`/, `${file} says that the older name still works`);
  assert.match(read('shared/settings.yml'), /NOT HERE: the pause switch/);
  const index = read('docs/decisions/README.md');
  assert.match(index, /\| 0037 \| \[The Concierge is paused by a repository variable\]\(0037-the-concierge-is-paused-by-a-repository-variable\.md\) \| (accepted|superseded by 0054) \|/);
  assert.match(index, /\| 0054 \| \[The Concierge is paused by a repository variable\]\(0054-the-concierge-is-paused-by-a-repository-variable\.md\) \| (proposed|accepted) \|/);
  assert.match(read('docs/decisions/0037-the-concierge-is-paused-by-a-repository-variable.md'), /^status: (accepted|superseded by 0054)$/m);
  assert.match(read('docs/decisions/0054-the-concierge-is-paused-by-a-repository-variable.md'), /^supersedes:\n {2}- 0037$/m);
});
