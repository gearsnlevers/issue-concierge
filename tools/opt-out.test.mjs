import test from 'node:test';
import assert from 'node:assert/strict';
import { holds as holdsOf, frontmatterIf, stepIf, read } from './workflow-condition.mjs';
import { HANDLERS, entryJobs, handlerText, jobCondition, jobTerm, startContext } from './entry-workflow.mjs';
import { LABEL_OPT_OUT } from '../scripts/opt-out.mjs';
import fs from 'node:fs';

// An item that carries `no-auto-processing` is never touched by the Concierge. Why it exists: a maintainer's own
// comment on frodo-cli#518, an issue from before the Concierge, started the issue worker, then triage, then a plan
// with a hold label and three bot comments (2026-10-25), though the maintainer wanted to handle it by hand. The rule is
// https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0028-an-item-labelled-no-auto-processing-is-never-touched.md
// (the decision: the label is a hard stop for every workflow and script, removing it hands the issue over, a manual
// dispatch of the issue worker still works) and docs/multi-phase-design.md, "Opting an item out". Record 0043 supersedes it: the
// label stays a hard stop, and the Concierge also applies it to an issue assigned to a person (the section on that below).
//
// A guarantee belongs in the `if:` of the workflow, where no run starts and nothing is spent, so these tests EVALUATE
// each condition for an event with and without the label (tools/workflow-condition.mjs) instead of matching its text.
// Every case has its control: the same event without the label starts the workflow, so a condition that is merely
// false for another reason cannot pass. The scripts are pinned in scripts/*.test.mjs, the release closer's code step here.

const issueEvent = ({ event_name = 'issues', action, labels = [], state = 'open', author = 'User', label, pull_request = null, commenter, assignees } = {}) => ({
  github: {
    event_name,
    repository_id: 7,
    event: {
      action,
      issue: { state, user: { type: author }, labels: labels.map((name) => ({ name })), pull_request, assignees: assignees?.map((type) => ({ type })) },
      label: label ? { name: label } : undefined,
      comment: commenter ? { user: { type: commenter } } : undefined,
    },
  },
  needs: { pre_activation: { outputs: { existing_fix_result: 'success', closed_by_merge_result: 'success' } } },
});
const prEvent = ({ event_name = 'pull_request_target', action, labels = [], label, merged = false } = {}) => ({
  github: {
    event_name,
    repository_id: 7,
    event: { action, pull_request: { labels: labels.map((name) => ({ name })), head: { repo: { id: 7 } }, merged }, label: label ? { name: label } : undefined },
  },
});
const scheduled = { github: { event_name: 'schedule', event: {} } };
const dispatched = { github: { event_name: 'workflow_dispatch', event: { inputs: { issue_number: '5', pr_number: '5' } } } };

const withLabel = (base) => (base.github.event.issue ? { ...base, github: { ...base.github, event: { ...base.github.event, issue: { ...base.github.event.issue, labels: [...base.github.event.issue.labels, { name: LABEL_OPT_OUT }] } } } } : { ...base, github: { ...base.github, event: { ...base.github.event, pull_request: { ...base.github.event.pull_request, labels: [...base.github.event.pull_request.labels, { name: LABEL_OPT_OUT }] } } } });

/** The event starts the workflow without the label and does not with it. */
function guarded(condition, base, what) {
  assert.equal(holds(condition, base), true, `${what}: the control (no label) must start the workflow`);
  assert.equal(holds(condition, withLabel(base)), false, `${what}: with ${LABEL_OPT_OUT} nothing may start`);
}

const md = (name) => read(`workflows/${name}.md`);
/** A job of the entry workflow: its condition (the start term first), and the context completed with what the term reads. */
const entry = (id) => ({ condition: jobCondition(id), context: (ctx) => startContext(id, ctx) });
/** Evaluates a condition for an event; the condition of a job of the entry gets the input `handler` and the schedule string it needs. */
const holds = (cond, ctx) => (typeof cond === 'string' ? holdsOf(cond, ctx) : holdsOf(cond.condition, cond.context(ctx)));

test('the label is the same string in the script module, requirements.json, the docs and the record', () => {
  assert.equal(LABEL_OPT_OUT, 'no-auto-processing');
  const label = JSON.parse(read('requirements.json')).labels.find((l) => l.name === LABEL_OPT_OUT);
  assert.ok(label, 'requirements.json lists the label');
  assert.ok(label.description.length <= 100, 'GitHub caps a label description at 100 characters');
  assert.match(read('docs/deployment.md'), new RegExp(`\\| \`${LABEL_OPT_OUT}\` \\| \`${label.color}\` \\| ${label.description.replace(/[.*+?^${}()|[\]\\;]/g, '\\$&')} \\|`));
  assert.ok(fs.existsSync(new URL('../docs/decisions/0028-an-item-labelled-no-auto-processing-is-never-touched.md', import.meta.url)));
  assert.match(read('aw.yml'), /^ {2}- scripts\/opt-out\.mjs$/m, 'the module is installed with the scripts that import it');
});

// ------------------------------------------------------------------ the issue worker

test('issue worker: no event on a labelled issue starts it (new, edited, reopened, a comment)', () => {
  const cond = frontmatterIf(md('issue-worker'));
  guarded(cond, issueEvent({ action: 'opened' }), 'opened');
  guarded(cond, issueEvent({ action: 'edited' }), 'edited');
  guarded(cond, issueEvent({ action: 'reopened' }), 'reopened');
  guarded(cond, issueEvent({ event_name: 'issue_comment', action: 'created', commenter: 'User' }), 'a comment, as on frodo-cli#518');
});

test('issue worker: removing the label starts it, and removing any other label does not', () => {
  const cond = frontmatterIf(md('issue-worker'));
  // the payload of an `unlabeled` event already lacks the removed label
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: LABEL_OPT_OUT })), true, 'the hand-over');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: 'needs-info' })), false, 'another label');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: 'plan-approval-required' })), false, 'the hold label');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: LABEL_OPT_OUT, labels: [LABEL_OPT_OUT] })), false, 'a label that is still there');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: LABEL_OPT_OUT, state: 'closed' })), false, 'a closed issue stays closed to the gates');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: LABEL_OPT_OUT, author: 'Bot' })), false, 'a bot-written issue');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: LABEL_OPT_OUT, pull_request: {} })), false, 'a pull request');
  const on = md('issue-worker').match(/^on:\n([\s\S]*?)^\S/m)[1];
  assert.match(on, /^ {2}issues:\n {4}types: \[opened, reopened, edited, unlabeled\]$/m);
  assert.doesNotMatch(on, /names:/, 'the label filter is the `if:`, so that no other label removal reaches the worker');
});

test('issue worker: the conditions it had still hold (closed, bot, pull request), and a manual dispatch is always allowed', () => {
  const cond = frontmatterIf(md('issue-worker'));
  assert.equal(holds(cond, issueEvent({ action: 'opened', state: 'closed' })), false);
  assert.equal(holds(cond, issueEvent({ action: 'opened', author: 'Bot' })), false);
  assert.equal(holds(cond, issueEvent({ action: 'opened', pull_request: {} })), false);
  assert.equal(holds(cond, issueEvent({ event_name: 'issue_comment', action: 'created', commenter: 'Bot' })), false);
  assert.equal(holds(cond, dispatched), true, 'a dispatch is the explicit act of a person, and carries no issue payload');
});

// ------------------------------------------------------------------ the label-driven gates

test('issue triage, plan worker and plan triage: a labelled issue starts none of them', () => {
  for (const [name, label] of [['issue-triage', 'issue-worker-ready'], ['plan-worker', 'issue-triage-handoff'], ['plan-triage', 'plan-worker-ready']]) {
    const cond = frontmatterIf(md(name));
    guarded(cond, issueEvent({ action: 'labeled', label }), name);
    assert.equal(holds(cond, issueEvent({ action: 'labeled', label, state: 'closed' })), false, `${name}: closed still starts nothing`);
    assert.equal(holds(cond, issueEvent({ action: 'labeled', label, author: 'Bot' })), false, `${name}: a bot issue still starts nothing`);
  }
});

test('PR worker: the `if:` and the live existing_fix step both leave a labelled issue alone', () => {
  const worker = md('pr-worker');
  const base = issueEvent({ action: 'labeled', label: 'plan-triage-handoff' });
  guarded(frontmatterIf(worker), base, 'the activation');
  guarded(stepIf(worker, 'existing_fix'), base, 'the pre-activation step (it would otherwise void the label and comment)');
  // what it already blocked
  assert.equal(holds(frontmatterIf(worker), issueEvent({ action: 'labeled', label: 'plan-triage-handoff', labels: ['plan-approval-required'] })), false);
  assert.equal(holds(frontmatterIf(worker), issueEvent({ action: 'labeled', label: 'plan-triage-handoff', labels: ['dependency-required'] })), false);
});

test('PR triage: a labelled pull request starts nothing, one without the label starts only for pr-worker-ready', () => {
  const cond = frontmatterIf(md('pr-triage'));
  guarded(cond, prEvent({ action: 'labeled', label: 'pr-worker-ready' }), 'pr-triage');
  assert.equal(holds(cond, prEvent({ action: 'labeled', label: 'complexity/low' })), false);
});

test('Waiting for Release: a labelled issue that a pull request closed starts no job (it is a plain workflow now)', () => {
  const cond = entry('waiting-for-release');
  guarded(cond, issueEvent({ action: 'closed', state: 'closed' }), 'a close');
  assert.equal(holds(cond, issueEvent({ action: 'closed', state: 'closed', author: 'Bot' })), false, 'what it already skipped: a bot-written issue');
  assert.equal(holds(cond, dispatched), true, 'a manual run is the explicit act of a person');
  assert.equal(fs.existsSync(new URL('../workflows/waiting-for-release.md', import.meta.url)), false, 'no model gate is left to guard');
});

// ------------------------------------------------------------------ plain workflows

test('janitor: events for a labelled issue or pull request start no job; the sweep and a dispatch still do', () => {
  const cond = entry('janitor');
  guarded(cond, issueEvent({ action: 'closed', state: 'closed' }), 'an issue closes');
  guarded(cond, issueEvent({ action: 'assigned' }), 'an issue is assigned');
  guarded(cond, issueEvent({ action: 'labeled', label: 'plan-worker-ready' }), 'a gate label on an issue');
  guarded(cond, prEvent({ action: 'labeled', label: 'pr-worker-ready' }), 'a gate label on a pull request');
  guarded(cond, prEvent({ action: 'closed' }), 'a pull request closes');
  assert.equal(holds(cond, issueEvent({ action: 'labeled', label: 'bug' })), false, 'a label that cannot change the answer starts nothing, as before');
  assert.equal(holds(cond, issueEvent({ action: 'labeled', label: LABEL_OPT_OUT, labels: [LABEL_OPT_OUT] })), false, 'applying the opt-out label itself');
  assert.equal(holds(cond, scheduled), true, 'the hourly sweep (scripts/janitor.mjs skips the labelled items)');
  assert.equal(holds(cond, dispatched), true);
});

test('reporter notify: a labelled linked issue is not notified about', () => {
  const cond = entry('reporter-notify');
  const base = issueEvent({ action: 'opened' });
  base.github.event.issue.body = 'Reported from owner/repo#1';
  guarded(cond, base, 'opened');
  const labeled = issueEvent({ action: 'labeled', label: 'needs-info' });
  labeled.github.event.issue.body = 'Reported from owner/repo#1';
  guarded(cond, labeled, 'needs-info');
  assert.equal(holds(cond, dispatched), true);
});

test('plan approval resume: removing the hold from a labelled issue hands nothing on', () => {
  const cond = entry('plan-approval-resume');
  guarded(cond, issueEvent({ action: 'unlabeled', label: 'plan-approval-required' }), 'plan-approval-required removed');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: 'needs-info' })), false, 'another label, as before');
  assert.equal(holds(cond, dispatched), true);
});

test('related-repo closer: a labelled canonical issue closes nothing', () => {
  const cond = entry('related-repo-closer');
  guarded(cond, issueEvent({ action: 'closed', state: 'closed', labels: ['original-in-related-repo'] }), 'the canonical issue closes');
  assert.equal(holds(cond, issueEvent({ action: 'closed', state: 'closed' })), false, 'without the link label, as before');
  assert.equal(holds(cond, dispatched), true);
});

test('dependency watcher: the label event of a labelled issue starts nothing; a close, the schedule and a dispatch still evaluate the others', () => {
  const cond = entry('dependency-watch');
  guarded(cond, issueEvent({ action: 'labeled', label: 'dependency-required' }), 'dependency-required added');
  assert.equal(holds(cond, issueEvent({ action: 'labeled', label: 'bug' })), false);
  // a closed issue only starts the run that re-checks the issues that wait; the script skips the labelled ones
  assert.equal(holds(cond, withLabel(issueEvent({ action: 'closed', state: 'closed' }))), true, 'a closing issue is how its dependents are released');
  assert.equal(holds(cond, scheduled), true);
});

test('PR ready signal: a labelled pull request is not signalled; the sweep and a dispatch still run', () => {
  const cond = entry('pr-ready-signal');
  guarded(cond, prEvent({ action: 'ready_for_review' }), 'ready for review');
  assert.equal(holds(cond, scheduled), true);
  assert.equal(holds(cond, dispatched), true);
});

// ------------------------------------------------------------------ an issue a person handles (decision 0043)
//
// An issue assigned to a person is handled by that person, and the Concierge keeps out of it in two places: the issue worker does not
// start for an issue that is opened or reopened with such an assignee (the `if:` below), and a job of the janitor gives the issue the
// label when it is assigned (the next test). "Such an assignee" is a person (type User) with NO bot among the assignees: when the PR
// worker assigns the coding agent with a personal token, GitHub assigns the token's owner too, in the same second, and `/retry`
// unassigns only the agent, so a person among the assignees alone would make the Concierge stand down on its own work. The assignees
// are given by their `type`, as the event payload has them. scripts/assigned.test.mjs pins the live decision of the job.

const USER = 'User';
const BOT = 'Bot';

test('issue worker: opened or reopened with a person among the assignees and no bot starts nothing; every other combination starts as before', () => {
  const cond = frontmatterIf(md('issue-worker'));
  for (const action of ['opened', 'reopened']) {
    assert.equal(holds(cond, issueEvent({ action })), true, `${action}, no assignees (the control)`);
    assert.equal(holds(cond, issueEvent({ action, assignees: [] })), true, `${action}, an empty list of assignees`);
    assert.equal(holds(cond, issueEvent({ action, assignees: [USER] })), false, `${action}, a person`);
    assert.equal(holds(cond, issueEvent({ action, assignees: [USER, USER] })), false, `${action}, two people`);
    assert.equal(holds(cond, issueEvent({ action, assignees: [BOT] })), true, `${action}, only the coding agent`);
    assert.equal(holds(cond, issueEvent({ action, assignees: [USER, BOT] })), true, `${action}, a person and the agent (the co-assignee case)`);
    assert.equal(holds(cond, issueEvent({ action, assignees: [BOT, USER] })), true, `${action}, the agent and a person, the other way round`);
    assert.equal(holds(cond, issueEvent({ action, assignees: ['Organization'] })), true, `${action}, an assignee that is not a person`);
  }
});

test('issue worker: the guard is for opened and reopened only; an edit, a comment and the hand-over still start it for an issue assigned to a person', () => {
  const cond = frontmatterIf(md('issue-worker'));
  const person = { assignees: [USER] };
  assert.equal(holds(cond, issueEvent({ action: 'edited', ...person })), true, 'edited');
  assert.equal(holds(cond, issueEvent({ event_name: 'issue_comment', action: 'created', commenter: 'User', ...person })), true, 'a comment');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: LABEL_OPT_OUT, ...person })), true, 'the hand-over works while the person is still assigned');
  assert.equal(holds(cond, issueEvent({ action: 'unlabeled', label: 'needs-info', ...person })), false, 'another label, as before');
});

test('issue worker: a manual dispatch starts whoever is assigned, and the guard changes none of the conditions it had', () => {
  const cond = frontmatterIf(md('issue-worker'));
  assert.equal(holds(cond, dispatched), true);
  const withPerson = { ...dispatched, github: { ...dispatched.github, event: { ...dispatched.github.event, issue: { state: 'open', assignees: [{ type: USER }] } } } };
  assert.equal(holds(cond, withPerson), true, 'even if a payload carried an issue with a person');
  assert.equal(holds(cond, { ...withPerson, vars: { ISSUE_CONCIERGE_PAUSED: 'true' } }), true, 'and while paused, as before');
  const opened = { ...withPerson, github: { ...withPerson.github, event: { ...withPerson.github.event, action: 'opened' } } };
  assert.equal(holds(cond, opened), true, 'the dispatch term is explicit: not even a payload that names an action can stop a manual run');
  // the label test is what it was: a labelled issue starts nothing, with or without assignees
  guarded(cond, issueEvent({ action: 'opened' }), 'opened without assignees');
  guarded(cond, issueEvent({ action: 'edited', assignees: [USER] }), 'edited with a person');
  guarded(cond, issueEvent({ action: 'opened', assignees: [BOT] }), 'opened with only the agent');
  guarded(cond, issueEvent({ action: 'reopened', assignees: [USER, BOT] }), 'reopened with a person and the agent');
});

test('the compile smoke reads the guard in the compiled activation condition, and it is the one the source carries', () => {
  const term = "(github.event_name == 'workflow_dispatch' || (github.event.action != 'opened' && github.event.action != 'reopened') || !(contains(github.event.issue.assignees.*.type, 'User') && !contains(github.event.issue.assignees.*.type, 'Bot')))";
  assert.ok(frontmatterIf(md('issue-worker')).includes(term), 'the source has the term');
  assert.ok(read('tools/ci-compile-smoke.sh').includes(`grep -qF "${term}"`), 'the smoke looks for the same term');
});

test('janitor assigned job: starts when a person is assigned to an open issue, and for nothing else', () => {
  const cond = entry('janitor-assigned');
  guarded(cond, issueEvent({ action: 'assigned', assignees: [USER] }), 'a person is assigned');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [USER, USER] })), true, 'two people');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [USER, BOT] })), false, 'a person and the agent: the co-assignee case');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [BOT, USER] })), false, 'the agent and a person');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [BOT] })), false, 'only the agent');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [] })), false, 'nobody');
  assert.equal(holds(cond, issueEvent({ action: 'assigned' })), false, 'no list at all');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [USER], state: 'closed' })), false, 'a closed issue');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [USER], pull_request: {} })), false, 'a pull request');
  assert.equal(holds(cond, issueEvent({ action: 'assigned', assignees: [USER], labels: ['plan-triage-handoff'] })), true, 'the plan-gate outcome is read live by the script, not by this condition');
  for (const action of ['unassigned', 'labeled', 'unlabeled', 'closed', 'opened', 'reopened', 'edited']) {
    assert.equal(holds(cond, issueEvent({ action, assignees: [USER], label: 'issue-worker-ready' })), false, `${action}: unassigning does nothing, and the label is sticky`);
  }
  assert.equal(holds(cond, prEvent({ action: 'closed' })), false, 'a pull request event');
  assert.equal(holds(cond, scheduled), false, 'the hourly sweep');
  assert.equal(holds(cond, dispatched), false, 'a manual run of the janitor starts no assignment job');
});

// ------------------------------------------------------------------ nothing is left out

test('every workflow and every handler that acts on an issue or pull request checks the label', () => {
  // the two that do not act on an item: the deployment check and the updater
  const exempt = new Set(['check-deployment.yml', 'issue-concierge-updater.yml']);
  const files = fs.readdirSync(new URL('../workflows/', import.meta.url)).filter((f) => /\.(md|yml)$/.test(f));
  assert.ok(files.length >= 10, 'expected every workflow');
  for (const f of files) {
    if (exempt.has(f) || f === 'issue-concierge.yml') continue;
    assert.ok(read(`workflows/${f}`).includes(`'${LABEL_OPT_OUT}'`) || read(`workflows/${f}`).includes(`"${LABEL_OPT_OUT}"`), `${f} must check ${LABEL_OPT_OUT}: a new workflow cannot opt out of the rule`);
  }
  // a handler is judged by itself, not by the file it shares: each of the thirteen names the label in its jobs, as its workflow did
  assert.equal(HANDLERS.length, 13);
  for (const handler of HANDLERS) {
    assert.ok(handlerText(handler).includes(`'${LABEL_OPT_OUT}'`) || handlerText(handler).includes(`"${LABEL_OPT_OUT}"`), `the handler ${handler} must check ${LABEL_OPT_OUT}: a new handler cannot opt out of the rule`);
  }
});

test('only the issue worker and the plan approval resume start on a label being removed', () => {
  const files = fs.readdirSync(new URL('../workflows/', import.meta.url)).filter((f) => /\.(md|yml)$/.test(f) && f !== 'issue-concierge.yml');
  const listeners = files.filter((f) => /^\s+types:.*\bunlabeled\b/m.test(read(`workflows/${f}`))).sort();
  assert.deepEqual(listeners, ['issue-worker.md']);
  // in the entry the event is declared once for every job, so the jobs are judged by their start terms
  assert.deepEqual(entryJobs().map((j) => j.id).filter((id) => /unlabeled/.test(jobTerm(id))), ['plan-approval-resume']);
});

// ------------------------------------------------------------------ the release closer's code step

/** Run the `included_fixes` step of the release closer against fakes; returns what it wrote. */
async function runIncludedFixes(issues) {
  const text = md('release-closer');
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.trim() === 'id: included_fixes');
  const start = lines.findIndex((l, i) => i > at && l.trim() === 'script: |');
  const indent = lines[start + 1].search(/\S/);
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim() !== '' && lines[i].search(/\S/) < indent) break;
    body.push(lines[i].slice(indent));
  }
  const writes = [];
  const github = {
    paginate: async (fn, params) => fn(params),
    rest: {
      issues: {
        listForRepo: async () => issues,
        listComments: async () => [{ user: { login: 'github-actions[bot]' }, body: 'Fixed in #11. Waiting for a release that includes this.' }],
        addLabels: async (p) => writes.push(['addLabels', p.issue_number, p.labels.join()]),
        removeLabel: async (p) => writes.push(['removeLabel', p.issue_number, p.name]),
        createComment: async (p) => writes.push(['createComment', p.issue_number, p.body]),
      },
      pulls: { get: async () => ({ data: { merged: true, merge_commit_sha: 'abc123' } }) },
      repos: { compareCommitsWithBasehead: async () => ({ data: { status: 'ahead' } }) },
    },
  };
  const core = { warning: (m) => writes.push(['warning', m]), info: () => {} };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { release: { tag_name: 'v9.9.9' } } };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction('github', 'context', 'core', body.join('\n'))(github, context, core);
  return writes;
}
const waiting = (number, ...more) => ({ number, labels: [{ name: 'waiting-for-release' }, ...more.map((name) => ({ name }))] });

test('release closer: a labelled issue gets no label change and no "Included in" comment; its neighbour does', async () => {
  const writes = await runIncludedFixes([waiting(1), waiting(2, LABEL_OPT_OUT)]);
  assert.deepEqual(writes.filter((w) => w[1] === 1).map((w) => w[0]), ['addLabels', 'removeLabel', 'createComment'], 'the control: an ordinary issue is moved');
  assert.match(writes.find((w) => w[0] === 'createComment' && w[1] === 1)[2], /^Included in v9\.9\.9\.$/);
  assert.deepEqual(writes.filter((w) => w[1] === 2), [], 'nothing at all is written to the labelled issue');
  assert.deepEqual(writes.filter((w) => w[0] === 'warning'), [], 'and it is not even looked at as a failure');
});

test('release closer: the agent prompt repeats the rule, in both lists it reads', () => {
  const body = md('release-closer').split(/^---\n/m).slice(2).join('---\n');
  assert.match(body, /Skip every issue that also carries `no-auto-processing`/);
  assert.match(body, /do not mention it/i);
});

test('issue worker: the prompt tells the agent how to read the unlabeled event, and never to mention the label', () => {
  const body = md('issue-worker').split(/^---\n/m).slice(2).join('---\n');
  assert.match(body, /label being removed[\s\S]*treat it like a newly opened issue[\s\S]*never mention the label/);
});
