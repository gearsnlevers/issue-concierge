import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCEPT_MARKER, LEGACY_ACCEPT_MARKER, STOP_LABELS, agentPullsOf, deletableBranch, effectiveNeed, isEmptyStart, main, mayUse, menuCandidates, menuKind, neutralizeMentions, optionsFor, parseCommand, planMenu, planPending,
  planReason, runCommand, situationOf, syncOptions,
} from './commands.mjs';
import { OPTIONS_MARKER, isOptionsComment } from './issue-concierge-state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-10-27T12:00:00Z');
const REPO = 'o/r';
const BOT = { login: 'github-actions[bot]', type: 'Bot' };
const iso = (ms) => new Date(NOW - ms).toISOString();
const H = 3600000;

const issue = (labels = [], extra = {}) => ({ number: 7, state: 'open', labels: labels.map((name) => ({ name })), user: { login: 'reporter', type: 'User' }, assignees: [], ...extra });
const comment = (id, body, user = { login: 'reporter', type: 'User' }, ageMs = (100 - id) * 1000) => ({ id, body, user, created_at: iso(ageMs) });
const plan = (id, extra = '') => comment(id, `## Plan\n\n**Size:** small\n${extra}\n\n<!-- gh-aw-workflow-call-id: ${REPO}/plan-worker -->`, BOT);
const SETTINGS = { commands: { on: true, need: 'triage' } };
const classifiedHold = ['plan-approval-required', 'complexity/low', 'risk/high'];
const labelled = (name, ageMs) => ({ event: 'labeled', label: { name }, created_at: iso(ageMs) });
const unlabelled = (name, ageMs) => ({ event: 'unlabeled', label: { name }, created_at: iso(ageMs) });

// ---------------------------------------------------------------- reading a command

test('parseCommand: the first non-empty line, the command and its reason, in any case', () => {
  assert.deepEqual(parseCommand('/accept'), { name: 'accept', argument: '' });
  assert.deepEqual(parseCommand('/DECLINE  not now, sorry '), { name: 'decline', argument: 'not now, sorry' });
  assert.deepEqual(parseCommand('\n\n/approve\nlooks good to me'), { name: 'approve', argument: '' });
  assert.deepEqual(parseCommand('/replan  use the library function\r\nthanks'), { name: 'replan', argument: 'use the library function' });
  assert.equal(parseCommand(`/decline ${'x'.repeat(500)}`).argument.length, 300);
  for (const name of ['accept', 'decline', 'approve', 'replan', 'retry', 'help']) assert.equal(parseCommand(`/${name}`).name, name);
});

test('parseCommand: a command in a quote, a code block, a sentence or a path does nothing', () => {
  for (const body of ['> /accept', 'please /accept this', '```\n/accept\n```', 'I think /approve is wrong', '//accept', ' x /accept', '/acceptable', '/accepted', '/unknown', '/', '', undefined, 'thanks!\n/accept']) {
    assert.equal(parseCommand(body), null, String(body));
  }
});

// ---------------------------------------------------------------- roles

test('effectiveNeed and mayUse: triage is enough in an organisation, write is the floor in a personal repository', () => {
  assert.equal(effectiveNeed('triage', true), 'triage');
  assert.equal(effectiveNeed('triage', false), 'write');
  assert.equal(effectiveNeed('admin', false), 'admin');
  assert.equal(effectiveNeed('maintain', false), 'maintain');
  const org = (role, need) => mayUse(role, need, { organisation: true });
  assert.deepEqual(['read', 'triage', 'write', 'maintain', 'admin'].map((r) => org(r, 'triage')), [false, true, true, true, true]);
  assert.deepEqual(['read', 'triage', 'write', 'maintain', 'admin'].map((r) => org(r, 'maintain')), [false, false, false, true, true]);
  assert.deepEqual(['triage', 'write'].map((r) => mayUse(r, 'triage', { organisation: false })), [false, true]);
  for (const role of ['none', '', null, undefined, 'owner-of-nothing']) assert.equal(mayUse(role, 'triage'), false, String(role));
  assert.equal(mayUse('ADMIN', 'write'), true, 'case does not matter');
});

test('neutralizeMentions turns a mention into code, so the bot\'s comment notifies nobody', () => {
  assert.equal(neutralizeMentions('thanks @octocat and @team-a/b'), 'thanks `@octocat` and `@team-a`/b');
  assert.equal(neutralizeMentions('see #12'), 'see #12');
  assert.equal(neutralizeMentions(undefined), '');
});

// ---------------------------------------------------------------- what waits for a maintainer

test('situationOf: what the issue waits for, from its labels', () => {
  assert.equal(situationOf(issue(['needs-decision', 'plan-approval-required', 'complexity/low', 'risk/low'])), 'decision');
  assert.equal(situationOf(issue(['scope-review'])), 'scope');
  assert.equal(situationOf(issue(['scope-review', 'needs-decision'])), 'decision', 'a decision comes before a doubt about the scope');
  assert.equal(situationOf(issue(['scope-review', ...classifiedHold])), 'scope');
  assert.equal(situationOf(issue(classifiedHold)), 'plan');
  assert.equal(situationOf(issue(['backlog', 'needs-info', 'dependency-required'])), null, 'parked and waiting for others needs no command');
  assert.equal(situationOf(issue([])), null);
});

test('situationOf: an agent that did not start waits for a maintainer, after a decision, a doubt and a plan, and before a stalled gate', () => {
  const failed = ['agent-start-failed', 'complexity/low', 'risk/high'];
  assert.equal(situationOf(issue(failed)), 'agent');
  assert.equal(situationOf(issue(['backlog', ...failed])), 'agent', 'a parking label does not hide it (frodo-lib#783)');
  assert.equal(situationOf(issue(['needs-decision', ...failed])), 'decision');
  assert.equal(situationOf(issue(['scope-review', ...failed])), 'scope');
  assert.equal(situationOf(issue(['plan-approval-required', ...failed])), 'plan');
  const stalled = [{ event: 'labeled', label: { name: 'plan-triage-handoff' }, created_at: iso(3 * H) }];
  assert.equal(situationOf(issue(['plan-triage-handoff', ...failed]), { events: stalled, now: NOW }), 'agent');
  assert.equal(situationOf(issue(failed, { state: 'closed' })), null);
  assert.equal(situationOf(issue(['no-auto-processing', ...failed])), null);
});

// frodo-lib#754, 2026-11-04: the plan worker found that its plan still stood and ended in `noop`, so `plan-worker-ready` never
// came. The classified hold kept the maintainer's commands away for a full hour. Now the commands are back after
// PLAN_OWED_MINUTES when a worker fails or never starts, and the worker answers every hand-off.
test('situationOf: a classified hold whose hand-off got no answer offers the commands again after the owed time, not before', () => {
  const asked = (ageMs) => [labelled('issue-triage-handoff', ageMs), unlabelled('issue-triage-handoff', ageMs - 5000)];
  assert.equal(situationOf(issue(classifiedHold), { events: asked(5 * 60000), now: NOW }), null, 'a plan is on its way');
  assert.equal(situationOf(issue(classifiedHold), { events: asked(25 * 60000), now: NOW }), 'plan', 'the worker did not answer in time');
  const answered = [...asked(5 * 60000), labelled('plan-worker-ready', 2 * 60000)];
  assert.equal(situationOf(issue(classifiedHold), { events: answered, now: NOW }), 'plan', 'the answer ends the wait at once');
});

test('situationOf: a hold nobody has classified yet has no plan to approve, so no menu', () => {
  assert.equal(situationOf(issue(['plan-approval-required'])), null);
  assert.equal(situationOf(issue(['plan-approval-required', 'complexity/low'])), null);
});

test('situationOf: a gate label is stalled after an hour, not before', () => {
  const ev = (ageMs) => [{ event: 'labeled', label: { name: 'plan-worker-ready' }, created_at: iso(ageMs) }];
  assert.equal(situationOf(issue(['plan-worker-ready']), { events: ev(2 * H), now: NOW }), 'stalled');
  assert.equal(situationOf(issue(['plan-worker-ready']), { events: ev(30 * 60000), now: NOW }), null);
  assert.equal(situationOf(issue(['plan-worker-ready']), { events: [], now: NOW }), null);
});

test('planPending: a plan was asked for and has not come, for PLAN_OWED_MINUTES at most', () => {
  const asked = labelled('issue-triage-handoff', 3 * 60000);
  assert.equal(planPending([], NOW), false);
  assert.equal(planPending([asked], NOW), true);
  assert.equal(planPending([asked, labelled('plan-worker-ready', 60000)], NOW), false, 'the plan came');
  assert.equal(planPending([labelled('plan-worker-ready', 30 * 60000), asked], NOW), true, 'the plan that came before was the old one');
  assert.equal(planPending([labelled('issue-triage-handoff', 2 * H)], NOW), false, 'a plan that does not come in time is taken as lost');
  assert.equal(planPending([labelled('issue-triage-handoff', 19 * 60000)], NOW), true, 'still owed just inside the limit');
  assert.equal(planPending([labelled('issue-triage-handoff', 21 * 60000)], NOW), false, 'taken as lost just outside it, not after an hour');
  assert.equal(planPending([asked, unlabelled('issue-triage-handoff', 20000)], NOW), true, 'the janitor taking the label away is not an answer');
});

test('situationOf: a plan that waits has no menu while a new plan is written, and has one when it is there or lost', () => {
  const asked = [labelled('issue-triage-handoff', 3 * 60000)];
  assert.equal(situationOf(issue(classifiedHold), { events: asked, now: NOW }), null);
  assert.equal(situationOf(issue([...classifiedHold, 'issue-triage-handoff']), { events: [], now: NOW }), null, 'the label alone shows it while the events lag');
  assert.equal(situationOf(issue(classifiedHold), { events: [...asked, labelled('plan-worker-ready', 60000)], now: NOW }), 'plan');
  assert.equal(situationOf(issue(classifiedHold), { events: [labelled('issue-triage-handoff', 2 * H)], now: NOW }), 'plan');
  assert.equal(situationOf(issue(['needs-decision', ...classifiedHold]), { events: asked, now: NOW }), 'decision', 'a decision is a decision whatever plan is written');
});

test('situationOf: nothing waits for a maintainer on a closed issue, a pull request, a bot\'s issue or an opted-out one', () => {
  for (const extra of [{ state: 'closed' }, { pull_request: {} }, { user: BOT }]) assert.equal(situationOf(issue(['needs-decision'], extra)), null);
  assert.equal(situationOf(issue(['needs-decision', 'no-auto-processing'])), null);
});

test('planReason reads the lines plan triage reads, from the latest plan only', () => {
  const reason = (extra) => planReason([plan(1, extra)], REPO);
  assert.equal(reason(''), 'plain');
  assert.equal(reason('Wrong layer: the fix belongs in o/lib, see src/a.js'), 'wrong-layer');
  assert.equal(reason('Work item: o/r | x | where: y | order: this\nWork item: o/lib | x | where: y | order: first'), 'work-item');
  assert.equal(reason('### Decisions that apply\n- Conflicts with https://x/0003.md: needs a decision'), 'conflict');
  assert.equal(reason('Breaking change: removes `listWidgets` (src/widgets.js)'), 'breaking');
  assert.equal(reason('Unverified: the name of the config entity | tried: the linked page was not readable'), 'unverified');
  assert.equal(reason('- **Unverified:** the entity name | tried: a fetch that was blocked'), 'unverified');
  assert.equal(reason('The cause is Unverified: but plausible'), 'plain', 'the line has to start with the marker');
  assert.equal(reason('Breaking change: removes x\nUnverified: the entity name | tried: nothing'), 'breaking', 'a harder reason comes first');
  assert.equal(planReason([plan(1, 'Wrong layer: x'), plan(2, '')], REPO), 'plain', 'the latest plan wins');
  assert.equal(planReason([comment(1, `Wrong layer: nope\n<!-- gh-aw-workflow-call-id: ${REPO}/plan-worker -->`, { login: 'a-person' })], REPO), 'plain', 'a person can type the text and the marker');
  assert.equal(planReason([], REPO), 'plain');
});

// ---------------------------------------------------------------- the options comment

test('optionsFor: nothing when nobody has to act', () => {
  assert.equal(optionsFor(issue([]), { settings: SETTINGS, repo: REPO }), null);
  assert.equal(optionsFor(issue(['backlog']), { settings: SETTINGS, repo: REPO }), null);
});

test('optionsFor: what is needed in plain words, then the commands for this situation, in a collapsed block', () => {
  const o = (labels, comments = []) => optionsFor(issue(labels), { comments, settings: SETTINGS, repo: REPO, now: NOW });
  const decision = o(['needs-decision']);
  assert.equal(decision.kind, 'decision');
  assert.equal(decision.body.split('\n')[0], '<!-- issue-concierge:options kind=decision -->');
  assert.match(decision.body, /\nThis request changes something that already exists, so a maintainer needs to decide on it before anything is planned\.\n/);
  assert.match(decision.body, /<details><summary>Maintainer options<\/summary>/);
  assert.match(decision.body, /\| `\/accept` \| Plan it: removes `needs-decision` and hands the issue to the plan worker\. \|/);
  assert.match(decision.body, /\| `\/decline \[reason\]` \| Close it as not planned: adds `declined` and tells the reporter, with your reason\. \|/);
  assert.doesNotMatch(decision.body, /\/approve|\/retry/);
  assert.match(o(['scope-review']).body, /removes `scope-review`/);
  const held = o(classifiedHold, [plan(1)]);
  assert.equal(held.kind, 'plan.plain');
  assert.deepEqual([...held.body.matchAll(/^\| `(\/[a-z]+)/gm)].map((m) => m[1]), ['/approve', '/replan', '/decline']);
});

test('optionsFor: the sentence a reporter reads has no label, no command and no workflow in it', () => {
  for (const labels of [['needs-decision'], ['scope-review'], classifiedHold]) {
    const visible = optionsFor(issue(labels), { comments: [plan(1)], settings: SETTINGS, repo: REPO, now: NOW }).body.split('<details>')[0];
    assert.doesNotMatch(visible.split('\n').slice(1).join('\n'), /`|label|\/|workflow|gate/i, visible);
  }
});

test('optionsFor: a plan held for another reason says so, and adds what the maintainer can do about it', () => {
  const o = (extra) => optionsFor(issue(classifiedHold), { comments: [plan(1, extra)], settings: SETTINGS, repo: REPO, now: NOW });
  assert.equal(o('Work item: o/lib | x | where: y | order: first').kind, 'plan.work-item');
  assert.match(o('Work item: o/lib | x | where: y | order: first').body, /run \*\*Spawn Work Items\*\* from the Actions tab/);
  assert.match(o('Wrong layer: o/lib').body, /The plan found that the fix belongs in another repository/);
  assert.match(o('- Conflicts with https://x/0003.md: y').body, /conflicts with a decision the project has taken/);
  assert.match(o('Breaking change: removes x').body, /The plan found a change to something that already exists/);
  assert.equal(o('Unverified: the entity name | tried: a blocked fetch').kind, 'plan.unverified');
  assert.match(o('Unverified: the entity name | tried: a blocked fetch').body, /The plan could not confirm a fact the change depends on/);
  assert.match(o('Unverified: the entity name | tried: a blocked fetch').body, /`\/replan` with the answer asks for a new plan/);
});

test('optionsFor: an agent that did not start says so in plain words and offers only a retry that takes the empty start back', () => {
  const o = optionsFor(issue(['agent-start-failed', 'complexity/low', 'risk/high', 'backlog']), { settings: SETTINGS, repo: REPO, now: NOW });
  assert.equal(o.kind, 'agent');
  const visible = o.body.split('<details>')[0];
  assert.match(visible, /GitHub's coding agent could not start work on this issue, so nothing has been built\. A maintainer can ask it to start again\./);
  assert.doesNotMatch(visible.split('\n').slice(1).join('\n'), /`|label|\/|workflow|gate/i, 'the visible sentence is for whoever reads the issue');
  assert.deepEqual([...o.body.matchAll(/^\| `(\/[a-z]+)/gm)].map((m) => m[1]), ['/retry']);
  assert.match(o.body, /unassigns the coding agent, closes its empty draft pull request and deletes that branch, and hands the issue to the PR worker once more\. A pull request with changes on it is never touched\./);
});

test('optionsFor: a stalled gate offers only a retry', () => {
  const events = [{ event: 'labeled', label: { name: 'issue-triage-handoff' }, created_at: iso(3 * H) }];
  const o = optionsFor(issue(['issue-triage-handoff']), { events, settings: SETTINGS, repo: REPO, now: NOW });
  assert.equal(o.kind, 'stalled');
  assert.deepEqual([...o.body.matchAll(/^\| `(\/[a-z]+)/gm)].map((m) => m[1]), ['/retry']);
});

test('optionsFor: it names the role the commands need, and says when a personal repository raised it', () => {
  const body = (need, organisation) => optionsFor(issue(['needs-decision']), { settings: { commands: { on: true, need } }, repo: REPO, organisation }).body;
  assert.match(body('triage', true), /needs the \*\*triage\*\* role or higher\. The same can be done by hand with the labels\./);
  assert.match(body('admin', true), /\*\*admin\*\* role/);
  assert.match(body('triage', false), /\*\*write\*\* role or higher \(this is a personal repository\)/);
  assert.match(body('write', false), /\*\*write\*\* role or higher\. The same/);
});

// ---------------------------------------------------------------- keeping it last

const menu = (id, kind = 'decision', body = `${OPTIONS_MARKER} kind=${kind} -->\nwords`, ageMs) => comment(id, body, BOT, ageMs);
const want = (kind = 'decision', body = `${OPTIONS_MARKER} kind=${kind} -->\nwords`) => ({ kind, body });

// The options comment carries the product's name; a menu written by an earlier version is still the bot's menu.
const LEGACY_BODY = (kind = 'decision') => `<!-- concierge:options kind=${kind} -->\nwords`;

test('menuKind reads the kind from the new line and from the older one', () => {
  assert.equal(menuKind({ body: '<!-- issue-concierge:options kind=plan.work-item -->\nx' }), 'plan.work-item');
  assert.equal(menuKind({ body: LEGACY_BODY('decision') }), 'decision');
  assert.equal(menuKind({ body: 'no marker kind=decision' }), null);
});

test('optionsFor writes the new line and never the older one', () => {
  const o = optionsFor(issue(['needs-decision']), { comments: [], settings: SETTINGS, repo: REPO, now: NOW });
  assert.ok(o.body.startsWith('<!-- issue-concierge:options kind=decision -->'));
  assert.ok(!o.body.includes('<!-- concierge:options'));
});

test('planMenu: a menu from an earlier version is found, replaced by the same kind with new words and so carries the new line from then on', () => {
  const legacy = comment(2, LEGACY_BODY(), BOT);
  assert.deepEqual(planMenu({ desired: null, comments: [comment(1, 'hi'), legacy] }), [{ op: 'delete', id: 2 }], 'it is deleted when nothing is wanted');
  assert.deepEqual(planMenu({ desired: want(), comments: [comment(1, 'hi'), legacy] }), [{ op: 'edit', id: 2, body: want().body }], 'it is edited in place, so there is still one');
  assert.deepEqual(planMenu({ desired: want('plan'), comments: [comment(1, 'hi'), legacy] }), [{ op: 'delete', id: 2 }, { op: 'post', body: want('plan').body }]);
  assert.deepEqual(planMenu({ desired: want(), comments: [legacy, comment(3, 'later'), menu(4)] }), [{ op: 'delete', id: 2 }], 'an old menu and a new one are not two menus');
});

test('planMenu: nothing is wanted, so every options comment goes', () => {
  assert.deepEqual(planMenu({ desired: null, comments: [comment(1, 'hi'), menu(2), menu(3)] }), [{ op: 'delete', id: 2 }, { op: 'delete', id: 3 }]);
  assert.deepEqual(planMenu({ desired: null, comments: [comment(1, 'hi')] }), []);
});

test('planMenu: there is none, so it is posted at the end', () => {
  assert.deepEqual(planMenu({ desired: want(), comments: [comment(1, 'hi')] }), [{ op: 'post', body: want().body }]);
  assert.deepEqual(planMenu({ desired: want(), comments: [] }), [{ op: 'post', body: want().body }]);
});

test('planMenu: it is the last comment and says the same, so nothing is done', () => {
  assert.deepEqual(planMenu({ desired: want(), comments: [comment(1, 'hi'), menu(2)] }), []);
});

test('planMenu: it is the last comment and the words differ, so it is edited in place, without a new notification', () => {
  const desired = want('decision', `${OPTIONS_MARKER} kind=decision -->\nnew words`);
  assert.deepEqual(planMenu({ desired, comments: [comment(1, 'hi'), menu(2)] }), [{ op: 'edit', id: 2, body: desired.body }]);
});

test('planMenu: someone commented after it, so it is deleted and posted again at the end', () => {
  assert.deepEqual(planMenu({ desired: want(), comments: [comment(1, 'hi'), menu(2), comment(3, 'a reply')] }), [{ op: 'delete', id: 2 }, { op: 'post', body: want().body }]);
});

test('planMenu: what is waited for changed, so it is posted again even though it is last', () => {
  assert.deepEqual(planMenu({ desired: want('plan.plain'), comments: [comment(1, 'hi'), menu(2, 'decision')] }), [{ op: 'delete', id: 2 }, { op: 'post', body: want('plan.plain').body }]);
});

test('planMenu: duplicates are removed, the last one kept if it is the last comment', () => {
  assert.deepEqual(planMenu({ desired: want(), comments: [menu(1), comment(2, 'x'), menu(3)] }), [{ op: 'delete', id: 1 }]);
});

test('planMenu: a menu that is last in the list but not in time is not last', () => {
  const comments = [comment(2, 'later', undefined, 500), menu(3, 'decision', undefined, 1000)];
  assert.deepEqual(planMenu({ desired: want(), comments }), [{ op: 'delete', id: 3 }, { op: 'post', body: want().body }]);
});

test('planMenu: the last comment is found by time, not by the order the list came in', () => {
  const comments = [menu(3, 'decision', undefined, 1000), comment(2, 'later', undefined, 500), comment(1, 'earlier', undefined, 9000)];
  assert.deepEqual(planMenu({ desired: want(), comments }), [{ op: 'delete', id: 3 }, { op: 'post', body: want().body }]);
});

test('an options comment is the bot\'s with the marker; a person quoting it is not', () => {
  assert.ok(isOptionsComment(menu(1)));
  assert.ok(!isOptionsComment(comment(1, `${OPTIONS_MARKER} kind=decision -->`, { login: 'a-person' })));
  assert.ok(!isOptionsComment(comment(1, 'hello', BOT)));
  assert.equal(menuKind(menu(1, 'plan.work-item')), 'plan.work-item');
  assert.equal(menuKind(comment(1, 'none')), null);
});

// ---------------------------------------------------------------- a fake GitHub

function fakeApi({ issues = {}, comments = {}, events = {}, roles = {}, open = [], recent = [], files = {}, listFails = false, pulls = {}, agentStays = false } = {}) {
  const calls = [];
  const reads = [];
  const rec = (...a) => calls.push(a);
  const api = {
    calls,
    reads,
    getIssue: (n) => { reads.push(['getIssue', n]); return issues[n] ?? null; },
    listComments: (n) => { reads.push(['listComments', n]); return comments[n] ?? []; },
    listEvents: (n) => events[n] ?? [],
    listOpenIssues: () => (listFails ? null : open),
    listRecentComments: () => recent,
    role: (login) => (login in roles ? roles[login] : 'none'),
    removeLabel: (n, l) => rec('removeLabel', n, l),
    addLabel: (n, l) => rec('addLabel', n, l),
    addLabelSignal: (n, l) => rec('addLabelSignal', n, l),
    closeSignal: (n) => rec('closeSignal', n),
    reopen: (n) => rec('reopen', n),
    reply: (n, body) => rec('reply', n, body),
    agentPulls: (n) => (n in pulls ? pulls[n] : []),
    unassign: (n, logins) => { rec('unassign', n, logins); return agentStays ? logins : []; },
    closePull: (number) => rec('closePull', number),
    branchesToDelete: [],
    deleteBranch(branch) { rec('deleteBranch', branch); this.branchesToDelete.push(branch); },
    react: (id, content) => rec('react', id, content),
    postComment: (n, body) => rec('postComment', n, body),
    editComment: (id, body) => rec('editComment', id, body),
    deleteComment: (id) => rec('deleteComment', id),
    read: (f) => files[f] ?? null,
  };
  return api;
}
const names = (api) => api.calls.map((c) => c[0]);

// ---------------------------------------------------------------- the commands

const run = (name, i, { argument = '', actor = 'maint' } = {}) => {
  const api = fakeApi();
  const result = runCommand({ name, argument }, { issue: i, actor, api });
  return { result, api };
};

test('every command is refused on an issue that is kept out of the Concierge', () => {
  for (const name of ['accept', 'decline', 'approve', 'replan', 'retry']) {
    const { result, api } = run(name, issue(['no-auto-processing', 'needs-decision', ...classifiedHold]));
    assert.equal(result.ok, false, name);
    assert.match(result.reason, /carries `no-auto-processing`, so the Concierge does not touch it/);
    assert.deepEqual(api.calls, [], name);
  }
});

test('while the Concierge is paused a command that would hand an issue on is refused and changes nothing, and declining and listing still work', () => {
  for (const [name, labels] of [['accept', ['needs-decision']], ['approve', classifiedHold], ['replan', classifiedHold], ['retry', ['plan-worker-ready']]]) {
    const api = fakeApi();
    const result = runCommand({ name, argument: '' }, { issue: issue(labels), actor: 'maint', api, paused: true });
    assert.equal(result.ok, false, name);
    assert.match(result.reason, /The Concierge is paused \(the repository variable `ISSUE_CONCIERGE_PAUSED` is `true`, or `CONCIERGE_PAUSED`, its older name\), so nothing would start\. Resume it first/, name);
    assert.deepEqual(api.calls, [], name);
  }
  for (const name of ['decline', 'help']) {
    const api = fakeApi();
    assert.equal(runCommand({ name, argument: 'no' }, { issue: issue(['needs-decision']), actor: 'maint', api, paused: true }).ok, true, name);
    assert.ok(api.calls.length > 0, name);
  }
});

test('main: either pause variable reaches the commands through the environment, in any case, and neither alone does when it is not true', () => {
  const { env } = eventEnv('issue_comment', commentEvent('/accept'));
  for (const vars of [{ ISSUE_CONCIERGE_PAUSED: 'true' }, { CONCIERGE_PAUSED: 'true' }, { ISSUE_CONCIERGE_PAUSED: 'true', CONCIERGE_PAUSED: 'true' }, { ISSUE_CONCIERGE_PAUSED: 'TRUE' }, { ISSUE_CONCIERGE_PAUSED: 'false', CONCIERGE_PAUSED: 'true' }]) {
    const api = fakeApi({ ...held, roles: { maint: 'admin' } });
    assert.equal(main({ ...env, ...vars }, api, () => {}), 0, JSON.stringify(vars));
    assert.ok(!api.calls.some((c) => c[0] === 'removeLabel' || c[0] === 'addLabelSignal'), JSON.stringify(vars));
    assert.match(api.calls.find((c) => c[0] === 'reply')[2], /The Concierge is paused/, JSON.stringify(vars));
  }
  for (const vars of [{}, { CONCIERGE_PAUSED: '' }, { ISSUE_CONCIERGE_PAUSED: '' }, { ISSUE_CONCIERGE_PAUSED: 'false', CONCIERGE_PAUSED: 'false' }]) {
    const running = fakeApi({ ...held, roles: { maint: 'admin' } });
    main({ ...env, ...vars }, running, () => {});
    assert.ok(running.calls.some((c) => c[0] === 'removeLabel'), JSON.stringify(vars));
  }
});

const ACCEPTED = (actor = 'maint') => ['reply', 7, `${ACCEPT_MARKER}\nAccepted by @${actor} with /accept. The request goes to planning now.`];

test('/accept removes what stops the issue with the workflow token, records the decision, and hands it on with the signal token', () => {
  const { result, api } = run('accept', issue(['needs-decision', 'enhancement', 'plan-approval-required']));
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls, [['removeLabel', 7, 'needs-decision'], ACCEPTED(), ['addLabelSignal', 7, 'issue-triage-handoff']]);
});

test('/accept records the decision in a comment of the bot, with a marker, naming the maintainer, before the label that hands the issue on', () => {
  const { api } = run('accept', issue(['needs-decision']), { actor: 'volker' });
  const order = api.calls.map((c) => c[0]);
  assert.ok(order.indexOf('reply') > -1 && order.indexOf('reply') < order.indexOf('addLabelSignal'), 'the record comes first, so nothing the hand-over starts can miss it');
  const body = api.calls.find((c) => c[0] === 'reply')[2];
  assert.equal(ACCEPT_MARKER, '<!-- issue-concierge:accepted -->');
  assert.equal(LEGACY_ACCEPT_MARKER, '<!-- concierge:accepted -->');
  assert.ok(!body.includes(LEGACY_ACCEPT_MARKER), 'the older line is never written');
  assert.ok(body.startsWith(`${ACCEPT_MARKER}\n`), 'the marker opens the comment');
  assert.match(body, /Accepted by @volker with \/accept\. The request goes to planning now\.$/);
  assert.doesNotMatch(body, /needs-decision|issue-triage-handoff|plan-approval-required/, 'the reporter reads it: no internal labels');
});

test('a command that is refused records nothing', () => {
  for (const i of [issue(['enhancement']), issue(classifiedHold), issue([], { state: 'closed' })]) {
    assert.equal(run('accept', i).api.calls.some((c) => c[0] === 'reply'), false);
  }
});

test('/accept takes every stop away, reopens a declined issue, records the decision and starts the plan once', () => {
  const { result, api } = run('accept', issue(['scope-review', 'backlog', 'declined'], { state: 'closed' }));
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls, [['removeLabel', 7, 'scope-review'], ['removeLabel', 7, 'backlog'], ['removeLabel', 7, 'declined'], ['reopen', 7], ACCEPTED(), ['addLabelSignal', 7, 'issue-triage-handoff']]);
  assert.deepEqual(STOP_LABELS, ['needs-decision', 'scope-review', 'backlog', 'out-of-scope', 'declined', 'needs-info']);
});

test('/accept says why it cannot: nothing stops the issue, a hold waits for /approve, a closed issue is not a held one', () => {
  assert.match(run('accept', issue(['enhancement'])).result.reason, /already been handed on/);
  assert.match(run('accept', issue(classifiedHold)).result.reason, /which is `\/approve`/);
  assert.match(run('accept', issue([], { state: 'closed' })).result.reason, /closed and nothing marks it/);
  assert.deepEqual(run('accept', issue(['enhancement'])).api.calls, []);
});

test('/decline labels, tells the reporter in plain words with the reason, and closes as not planned with the signal token', () => {
  const { result, api } = run('decline', issue(['needs-decision']), { argument: 'out of our hands, thanks @octocat' });
  assert.equal(result.ok, true);
  assert.deepEqual(names(api), ['addLabel', 'reply', 'closeSignal']);
  assert.deepEqual(api.calls[0], ['addLabel', 7, 'declined']);
  assert.equal(api.calls[1][2], 'Thanks for the report. A maintainer has decided not to take this on.\n\nout of our hands, thanks `@octocat`');
  assert.doesNotMatch(api.calls[1][2], /label|gate|workflow/i);
});

test('/decline without a reason, on a closed issue, and twice', () => {
  const plain = run('decline', issue(['scope-review']));
  assert.equal(plain.api.calls[1][2], 'Thanks for the report. A maintainer has decided not to take this on.');
  assert.deepEqual(names(run('decline', issue([], { state: 'closed' })).api), ['addLabel', 'reply'], 'a closed issue is not closed again');
  assert.match(run('decline', issue(['declined'], { state: 'closed' })).result.reason, /already declined/);
});

test('/approve takes the hold away with the workflow token and names the person who approved', () => {
  const { result, api } = run('approve', issue(classifiedHold), { actor: 'maint' });
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls[0], ['removeLabel', 7, 'plan-approval-required']);
  assert.deepEqual(api.calls[1], ['addLabelSignal', 7, 'plan-triage-handoff']);
  assert.equal(api.calls[2][0], 'reply');
  assert.match(api.calls[2][2], /^<!-- plan-approval-resume -->\nPlan approved by @maint with \/approve\. Handing the issue to implementation\.$/);
});

test('/approve is refused with the reason plan approval gives: not classified, waiting on a dependency, already handed off, no hold', () => {
  assert.match(run('approve', issue(['plan-approval-required'])).result.reason, /plan triage has not classified the issue yet/);
  assert.match(run('approve', issue([...classifiedHold, 'dependency-required'])).result.reason, /waiting on a dependency/);
  assert.match(run('approve', issue([...classifiedHold, 'plan-triage-handoff'])).result.reason, /already handed off/);
  assert.match(run('approve', issue(['complexity/low', 'risk/low'])).result.reason, /does not carry `plan-approval-required`/);
  assert.match(run('approve', issue(classifiedHold, { state: 'closed' })).result.reason, /issue is closed/);
  assert.deepEqual(run('approve', issue(['plan-approval-required'])).api.calls, []);
});

test('/approve is refused while a new plan is written, by the label or by the events, and goes through once the plan is there', () => {
  const asked = [labelled('issue-triage-handoff', 3 * 60000)];
  const give = (i, events) => {
    const api = fakeApi({ events: { 7: events } });
    return { result: runCommand({ name: 'approve', argument: '' }, { issue: i, actor: 'maint', api, now: NOW }), api };
  };
  for (const [i, events] of [[issue([...classifiedHold, 'issue-triage-handoff']), []], [issue(classifiedHold), asked]]) {
    const { result, api } = give(i, events);
    assert.equal(result.ok, false);
    assert.match(result.reason, /new plan is being written.*`\/replan` if it does not come/);
    assert.deepEqual(api.calls, [], 'nothing is changed');
  }
  assert.equal(give(issue(classifiedHold), [...asked, labelled('plan-worker-ready', 60000)]).result.ok, true);
  assert.equal(give(issue(classifiedHold), [labelled('issue-triage-handoff', 2 * H)]).result.ok, true, 'a plan that never came does not block the maintainer for ever');
});

test('/replan hands the issue to the plan worker again, and only for a plan that waits for approval', () => {
  const again = run('replan', issue([...classifiedHold, 'issue-triage-handoff']), { argument: 'use the library' });
  assert.deepEqual(again.api.calls, [['removeLabel', 7, 'issue-triage-handoff'], ['addLabelSignal', 7, 'issue-triage-handoff']]);
  assert.deepEqual(run('replan', issue(classifiedHold)).api.calls, [['addLabelSignal', 7, 'issue-triage-handoff']]);
  assert.match(run('replan', issue(['risk/low'])).result.reason, /waits for approval/);
  assert.match(run('replan', issue(classifiedHold, { state: 'closed' })).result.reason, /waits for approval/);
});

test('/retry gives the gate label that is there again, and refuses when no gate has the issue', () => {
  assert.deepEqual(run('retry', issue(['plan-worker-ready'])).api.calls, [['removeLabel', 7, 'plan-worker-ready'], ['addLabelSignal', 7, 'plan-worker-ready']]);
  assert.match(run('retry', issue(['enhancement'])).result.reason, /Nothing is in a gate/);
});

// ---------------------------------------------------------------- /retry on an agent that did not start (frodo-lib#783)

const failedLabels = ['agent-start-failed', 'complexity/low', 'risk/high', 'enhancement'];
const withAgent = (labels = failedLabels) => issue(labels, { assignees: [{ login: 'maint' }, { login: 'Copilot' }] });
const shell = (number, branch = `copilot/start-${number}`, extra = {}) => ({ number, isDraft: true, changedFiles: 0, branch, ...extra });
const retry = (i, options = {}, actor = 'maint') => {
  const api = fakeApi(options);
  return { result: runCommand({ name: 'retry', argument: '' }, { issue: i, actor, api, now: NOW }), api };
};

test('/retry on an agent that did not start unassigns it first, takes the empty draft pull request and its branch back, and hands the issue on again', () => {
  const { result, api } = retry(withAgent(), { pulls: { 7: [shell(884, 'copilot/allow-callbackhandler-to-return-promise')] } });
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls.slice(0, 1), [['unassign', 7, ['Copilot']]], 'the agent goes first, and only the agent: not the person assigned with it');
  assert.deepEqual(names(api), ['unassign', 'reply', 'closePull', 'deleteBranch', 'removeLabel', 'addLabelSignal', 'reply']);
  assert.match(api.calls[1][2], /^Closed by @maint with \/retry: the coding agent could not start, so this pull request holds no changes\. A new attempt follows on #7\.$/);
  assert.deepEqual([api.calls[1][1], api.calls[2], api.calls[3]], [884, ['closePull', 884], ['deleteBranch', 'copilot/allow-callbackhandler-to-return-promise']]);
  assert.deepEqual(api.calls[4], ['removeLabel', 7, 'agent-start-failed']);
  assert.deepEqual(api.calls[5], ['addLabelSignal', 7, 'plan-triage-handoff'], 'the hand-off a maintainer gave by hand, with the signal token so that the PR worker starts');
  assert.deepEqual(api.calls[6].slice(0, 2), ['reply', 7]);
  assert.match(api.calls[6][2], /^Started again by @maint with \/retry\. #884 held no changes and is closed\. The issue goes back to implementation\.$/);
  assert.match(result.note, /closed #884/);
});

test('/retry closes every empty start, deletes only the branches that are the agent\'s own, and says so', () => {
  const { result, api } = retry(withAgent(), { pulls: { 7: [shell(1), shell(2, null)] } });
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls.filter((c) => c[0] === 'closePull'), [['closePull', 1], ['closePull', 2]]);
  assert.deepEqual(api.calls.filter((c) => c[0] === 'deleteBranch'), [['deleteBranch', 'copilot/start-1']], 'a branch of a fork or with another name is left');
  assert.match(api.calls.at(-1)[2], /#1, #2 held no changes and are closed/);
});

test('/retry works when there is nothing to take back: the agent is no longer assigned and no pull request is open', () => {
  const { result, api } = retry(issue(failedLabels), { pulls: { 7: [] } });
  assert.equal(result.ok, true);
  assert.deepEqual(names(api), ['removeLabel', 'addLabelSignal', 'reply']);
  assert.equal(api.calls[2][2], 'Started again by @maint with /retry. The issue goes back to implementation.');
  assert.ok(!names(api).includes('unassign'));
});

test('/retry never discards work: a pull request of the agent with changes, or one that is ready for review, stops it before anything is touched', () => {
  for (const work of [shell(9, 'copilot/x', { changedFiles: 3 }), shell(9, 'copilot/x', { isDraft: false }), shell(9, 'copilot/x', { changedFiles: undefined })]) {
    const { result, api } = retry(withAgent(), { pulls: { 7: [shell(8), work] } });
    assert.equal(result.ok, false);
    assert.match(result.reason, /pull request #9 with changes on it.*not a start that failed.*would drop that work/);
    assert.deepEqual(api.calls, [], 'not even the empty one is closed, and the agent stays assigned');
  }
});

test('/retry changes nothing when GitHub cannot say which pull requests the agent has', () => {
  const { result, api } = retry(withAgent(), { pulls: { 7: null } });
  assert.equal(result.ok, false);
  assert.match(result.reason, /did not tell the Concierge which pull requests the coding agent has.*nothing was changed/);
  assert.deepEqual(api.calls, []);
});

test('/retry stops when GitHub keeps the agent assigned, before it closes anything, and a second /retry after a failure half-way finishes the job', () => {
  const stuck = retry(withAgent(), { pulls: { 7: [shell(884)] }, agentStays: true });
  assert.equal(stuck.result.ok, false);
  assert.match(stuck.result.reason, /kept the coding agent assigned.*Unassign it by hand/);
  assert.deepEqual(names(stuck.api), ['unassign'], 'nothing was closed, deleted or relabelled');
  // The label is still there after a failure half-way, so the command can be given again; with the pull request closed already it finds none open.
  const again = retry(issue(failedLabels), { pulls: { 7: [] } });
  assert.equal(again.result.ok, true);
});

test('/retry on an issue without the label is the gate retry it always was, and the label does not take over a closed issue', () => {
  assert.deepEqual(run('retry', issue(['plan-worker-ready'])).api.calls, [['removeLabel', 7, 'plan-worker-ready'], ['addLabelSignal', 7, 'plan-worker-ready']]);
  assert.match(run('retry', issue(failedLabels, { state: 'closed' })).result.reason, /Nothing is in a gate/);
});

test('/retry on an agent that did not start is refused while the Concierge is paused and on an opted-out issue, and changes nothing', () => {
  const paused = fakeApi({ pulls: { 7: [shell(884)] } });
  const result = runCommand({ name: 'retry', argument: '' }, { issue: withAgent(), actor: 'maint', api: paused, paused: true, now: NOW });
  assert.equal(result.ok, false);
  assert.match(result.reason, /paused/);
  assert.deepEqual(paused.calls, []);
  assert.match(run('retry', withAgent([...failedLabels, 'no-auto-processing'])).result.reason, /carries `no-auto-processing`/);
});

test('isEmptyStart: a draft with no changed file is a start that failed, and nothing else is', () => {
  assert.equal(isEmptyStart({ isDraft: true, changedFiles: 0 }), true);
  for (const pr of [{ isDraft: true, changedFiles: 1 }, { isDraft: false, changedFiles: 0 }, { isDraft: true }, { changedFiles: 0 }, {}]) assert.equal(isEmptyStart(pr), false, JSON.stringify(pr));
});

test('deletableBranch: only the agent\'s own copilot/ branch in this repository, never a fork\'s, a default branch or an odd name', () => {
  const pr = (headRefName, repo = REPO) => ({ headRefName, headRepository: { nameWithOwner: repo } });
  assert.equal(deletableBranch(pr('copilot/allow-callbackhandler-to-return-promise'), REPO), 'copilot/allow-callbackhandler-to-return-promise');
  assert.equal(deletableBranch(pr('copilot/fix_1.2-x/y'), REPO), 'copilot/fix_1.2-x/y');
  for (const bad of ['main', 'master', 'release/1', 'copilot', 'copilot/', 'copilot/a b', 'copilot/a;rm -rf', 'copilot/$(x)', 'copilot/a\nb', 'feature/copilot/x', '', undefined]) assert.equal(deletableBranch(pr(bad), REPO), null, String(bad));
  assert.equal(deletableBranch(pr('copilot/x', 'someone/fork'), REPO), null, 'a fork\'s branch is not ours to delete');
  assert.equal(deletableBranch({ headRefName: 'copilot/x' }, REPO), null);
});

// What GitHub answered for frodo-lib#783 on 2026-11-02 (the query in realApi.agentPulls, with closed pull requests included to show the filter):
// #785 closed, #884 closed (the empty start), #885 open (work).
const ANSWER = (nodes) => ({ data: { repository: { issue: { closedByPullRequestsReferences: { nodes } } } } });
const FROM_GITHUB = [
  { number: 785, state: 'CLOSED', isDraft: true, changedFiles: 2, headRefName: 'copilot/fix-connection-profile-mfa-error', headRepository: { nameWithOwner: 'rockcarver/frodo-lib' }, author: { login: 'copilot-swe-agent', __typename: 'Bot' } },
  { number: 884, state: 'CLOSED', isDraft: true, changedFiles: 0, headRefName: 'copilot/allow-callbackhandler-to-return-promise', headRepository: { nameWithOwner: 'rockcarver/frodo-lib' }, author: { login: 'copilot-swe-agent', __typename: 'Bot' } },
  { number: 885, state: 'OPEN', isDraft: true, changedFiles: 4, headRefName: 'copilot/allow-callbackhandler-return-promise', headRepository: { nameWithOwner: 'rockcarver/frodo-lib' }, author: { login: 'copilot-swe-agent', __typename: 'Bot' } },
];

test('agentPullsOf: GitHub\'s answer to the pull requests of the agent that are open, with the branch a retry may delete', () => {
  assert.deepEqual(agentPullsOf(ANSWER(FROM_GITHUB), 'rockcarver/frodo-lib'), [{ number: 885, isDraft: true, changedFiles: 4, branch: 'copilot/allow-callbackhandler-return-promise' }]);
  const empty = { ...FROM_GITHUB[1], state: 'OPEN' };
  assert.deepEqual(agentPullsOf(ANSWER([empty]), 'rockcarver/frodo-lib'), [{ number: 884, isDraft: true, changedFiles: 0, branch: 'copilot/allow-callbackhandler-to-return-promise' }]);
  assert.ok(isEmptyStart(agentPullsOf(ANSWER([empty]), 'rockcarver/frodo-lib')[0]), 'the first attempt was an empty start');
  assert.ok(!isEmptyStart(agentPullsOf(ANSWER([FROM_GITHUB[2]]), 'rockcarver/frodo-lib')[0]), 'the second was work');
  assert.deepEqual(agentPullsOf(ANSWER([{ ...empty, author: { login: 'a-person' } }, { ...empty, author: null }]), 'rockcarver/frodo-lib'), [], 'a person\'s pull request is not the agent\'s start');
  assert.equal(agentPullsOf(ANSWER([{ ...empty, headRepository: { nameWithOwner: 'x/fork' } }]), 'rockcarver/frodo-lib')[0].branch, null);
});

test('/approve takes backlog off too: an approved plan is no longer parked (frodo-lib#783 kept it into implementation)', () => {
  const { result, api } = run('approve', issue([...classifiedHold, 'backlog']), { actor: 'maint' });
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls.slice(0, 3), [['removeLabel', 7, 'plan-approval-required'], ['removeLabel', 7, 'backlog'], ['addLabelSignal', 7, 'plan-triage-handoff']], 'before the hand-off, with the workflow token');
  assert.deepEqual(run('approve', issue([...classifiedHold, 'backlog', 'dependency-required'])).api.calls, [], 'a refused approval keeps the parking label');
});

test('/help lists every command in one comment', () => {
  const { result, api } = run('help', issue([]));
  assert.equal(result.ok, true);
  assert.deepEqual(names(api), ['reply']);
  for (const c of ['/accept', '/decline [reason]', '/approve', '/replan [what to change]', '/retry']) assert.ok(api.calls[0][2].includes(`\`${c}\``), c);
});

// ---------------------------------------------------------------- syncing one issue

test('syncOptions posts the menu for an issue that waits, deletes it for one that does not', () => {
  const waiting = fakeApi({ comments: { 7: [comment(1, 'analysis', BOT)] } });
  const ops = syncOptions(waiting, issue(['needs-decision']), { repo: REPO, settings: SETTINGS, organisation: true, now: NOW });
  assert.deepEqual(ops.map((o) => o.op), ['post']);
  assert.equal(waiting.calls[0][0], 'postComment');
  assert.equal(waiting.calls[0][1], 7);

  const done = fakeApi({ comments: { 7: [comment(1, 'x'), menu(2)] } });
  syncOptions(done, issue(['enhancement']), { repo: REPO, settings: SETTINGS, organisation: true, now: NOW });
  assert.deepEqual(done.calls, [['deleteComment', 2]]);
});

test('syncOptions does nothing when commands are off, except to remove a menu that is left', () => {
  const api = fakeApi({ comments: { 7: [comment(1, 'x'), menu(2)] } });
  syncOptions(api, issue(['needs-decision']), { repo: REPO, settings: { commands: { on: false, need: 'triage' } }, organisation: true, now: NOW });
  assert.deepEqual(api.calls, [['deleteComment', 2]]);
});

test('syncOptions leaves the issue alone when its comments cannot be read', () => {
  const api = fakeApi();
  api.listComments = () => null;
  assert.deepEqual(syncOptions(api, issue(['needs-decision']), { repo: REPO, settings: SETTINGS, organisation: true, now: NOW }), []);
  assert.deepEqual(api.calls, []);
});

test('syncOptions reads the events only for an issue in a gate or with a plan that waits, so not for a decision', () => {
  let read = 0;
  const api = fakeApi({ comments: { 7: [] } });
  api.listEvents = () => { read += 1; return []; };
  syncOptions(api, issue(['needs-decision']), { repo: REPO, settings: SETTINGS, organisation: true, now: NOW });
  assert.equal(read, 0);
  syncOptions(api, issue(['issue-triage-handoff']), { repo: REPO, settings: SETTINGS, organisation: true, now: NOW });
  assert.equal(read, 1);
});

test('after a /replan the menu that offers /approve goes at once, and a menu is posted last when the new plan arrives (the case of frodo-lib#783)', () => {
  const at = (c, ageMs) => ({ ...c, created_at: iso(ageMs) });
  const maint = { login: 'maint', type: 'User' };
  const oldPlan = at(plan(1), 2 * H);
  const oldMenu = at(menu(2, 'plan.plain'), 2 * H - 1000);
  const replan = at(comment(3, '/replan use the library', maint), 190000);
  const newPlan = at(plan(4), 60000);
  const asked = [labelled('issue-triage-handoff', 180000), unlabelled('issue-triage-handoff', 165000)];
  const answered = [...asked, labelled('plan-worker-ready', 59000), unlabelled('plan-worker-ready', 40000)];
  const sync = (comments, events) => {
    const api = fakeApi({ comments: { 7: comments }, events: { 7: events } });
    return syncOptions(api, issue(classifiedHold), { repo: REPO, settings: SETTINGS, organisation: true, now: NOW });
  };
  // the janitor has taken the label away again: only the events show that a plan is owed
  assert.deepEqual(sync([oldPlan, oldMenu, replan], asked), [{ op: 'delete', id: 2 }], 'the old menu goes and none is posted');
  assert.deepEqual(sync([oldPlan, replan], asked), [], 'and none is posted by the next run either');
  assert.deepEqual(sync([oldPlan, replan, newPlan], answered).map((o) => o.op), ['post'], 'the plan is there: the menu comes back, last');
  assert.deepEqual(sync([oldPlan, oldMenu, replan, newPlan], answered).map((o) => o.op), ['delete', 'post'], 'an old menu is not left above the new plan');
});

test('syncOptions reads the events for a plan that waits, to see whether a new plan is owed, as it does for an issue in a gate', () => {
  let read = 0;
  const api = fakeApi({ comments: { 7: [] } });
  api.listEvents = () => { read += 1; return []; };
  syncOptions(api, issue(classifiedHold), { repo: REPO, settings: SETTINGS, organisation: true, now: NOW });
  assert.equal(read, 1);
});

test('menuCandidates: the issues that wait or are in a gate, and those that hold a recent menu', () => {
  const open = [issue(['needs-decision'], { number: 1 }), issue(['backlog'], { number: 2 }), issue(['issue-triage-handoff'], { number: 3 }), issue([], { number: 4, pull_request: {} }), issue([], { number: 5 })];
  const recent = [{ ...menu(9), issue_url: 'https://api.github.com/repos/o/r/issues/5' }, { ...comment(10, 'x'), issue_url: 'https://api.github.com/repos/o/r/issues/2' }];
  assert.deepEqual(menuCandidates(fakeApi({ open, recent }), NOW).numbers, [1, 3, 5]);
  assert.equal(menuCandidates(fakeApi({ listFails: true }), NOW), null);
  assert.deepEqual(menuCandidates(fakeApi({ open: [issue(['agent-start-failed'], { number: 6 })] }), NOW).numbers, [6], 'an agent that did not start waits for a maintainer');
});

// ---------------------------------------------------------------- the events

function eventEnv(event, payload, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));
  const file = path.join(dir, 'event.json');
  fs.writeFileSync(file, JSON.stringify(payload));
  return { env: { GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: file, SIGNAL_TOKEN: 's', GH_TOKEN: 'g' }, files };
}
const commentEvent = (body, { login = 'maint', type = 'User', assoc = 'OWNER', labels = ['needs-decision'], owner = 'Organization', pr = false } = {}) => ({
  issue: { number: 7, labels: labels.map((name) => ({ name })), ...(pr ? { pull_request: {} } : {}) },
  comment: { id: 500, body, user: { login, type }, author_association: assoc },
  repository: { owner: { type: owner } },
});
function go(event, payload, apiOptions = {}) {
  const { env } = eventEnv(event, payload);
  const api = fakeApi(apiOptions);
  const out = [];
  const code = main(env, api, (m) => out.push(m));
  return { code, api, out };
}
const held = { issues: { 7: issue(['needs-decision']) }, comments: { 7: [comment(1, 'analysis', BOT)] } };

test('main: a maintainer\'s /accept runs, gets a rocket, and the menu is brought up to date from the labels as they are then', () => {
  const api = { ...held, roles: { maint: 'admin' } };
  const first = fakeApi(api);
  const { env } = eventEnv('issue_comment', commentEvent('/accept'));
  const out = [];
  // the labels change when the command runs: the menu is then computed from the fresh issue
  const real = first.removeLabel;
  first.removeLabel = (n, l) => { real(n, l); first.getIssue = () => issue([]); };
  assert.equal(main(env, first, (m) => out.push(m)), 0);
  assert.deepEqual(names(first).slice(0, 4), ['removeLabel', 'reply', 'addLabelSignal', 'react']);
  assert.deepEqual(first.calls.find((c) => c[0] === 'react'), ['react', 500, 'rocket']);
  assert.ok(out.some((l) => l.includes('/accept by maint: removed needs-decision')));
});

test('main: a refused command gets a confused face and a reply that says why, and the menu is still last', () => {
  const { api } = go('issue_comment', commentEvent('/approve'), { ...held, roles: { maint: 'admin' } });
  assert.deepEqual(api.calls.find((c) => c[0] === 'react'), ['react', 500, 'confused']);
  const reply = api.calls.find((c) => c[0] === 'reply');
  assert.match(reply[2], /^Could not run `\/approve`: There is no plan waiting for approval/);
  assert.equal(names(api).at(-1), 'postComment', 'the menu is posted after the reply, so it is last');
});

test('main: after a maintainer\'s /replan the menu that offered /approve is deleted and none is posted', () => {
  const maint = { login: 'maint', type: 'User' };
  const api = fakeApi({
    issues: { 7: issue(classifiedHold) },
    comments: { 7: [plan(1), menu(2, 'plan.plain'), comment(3, '/replan', maint)] },
    events: { 7: [labelled('issue-triage-handoff', 1000)] },
    roles: { maint: 'admin' },
  });
  const given = api.addLabelSignal;
  api.addLabelSignal = (n, l) => { given(n, l); api.getIssue = () => issue([...classifiedHold, l]); };
  const { env } = eventEnv('issue_comment', commentEvent('/replan', { labels: classifiedHold }));
  assert.equal(main(env, api, () => {}), 0);
  assert.deepEqual(api.calls.filter((c) => c[0] === 'addLabelSignal'), [['addLabelSignal', 7, 'issue-triage-handoff']]);
  assert.deepEqual(api.calls.filter((c) => ['postComment', 'editComment', 'deleteComment'].includes(c[0])), [['deleteComment', 2]]);
});

test('main: a stranger\'s command is ignored without a word, a collaborator below the role is told', () => {
  const stranger = go('issue_comment', commentEvent('/accept', { login: 'passer-by', assoc: 'NONE' }), { ...held, roles: {} });
  assert.deepEqual(names(stranger.api).filter((n) => n !== 'postComment'), []);
  assert.ok(stranger.out.some((l) => l.includes('ignored (not a collaborator)')));

  const reader = go('issue_comment', commentEvent('/accept', { login: 'viewer', assoc: 'COLLABORATOR' }), { ...held, roles: { viewer: 'read' } });
  assert.deepEqual(reader.api.calls.find((c) => c[0] === 'react'), ['react', 500, 'confused']);
  assert.match(reader.api.calls.find((c) => c[0] === 'reply')[2], /commands need the \*\*triage\*\* role or higher, and yours is read/);
  assert.ok(!reader.api.calls.some((c) => c[0] === 'removeLabel'), 'nothing was changed');
});

test('main: when GitHub does not tell the role, a collaborator is told so, and nothing is changed', () => {
  const api = fakeApi({ ...held });
  api.role = () => null;
  const { env } = eventEnv('issue_comment', commentEvent('/accept'));
  assert.equal(main(env, api, () => {}), 0);
  assert.match(api.calls.find((c) => c[0] === 'reply')[2], /did not tell the Concierge your role/);
  assert.ok(!api.calls.some((c) => c[0] === 'removeLabel' || c[0] === 'addLabelSignal'));
});

test('main: the setting decides the role, and a personal repository needs write', () => {
  const need = (value) => ({ ...held, roles: { maint: 'triage' }, files: { '.github/issue-concierge/settings.yml': `commands-need: ${value}\n` } });
  assert.ok(go('issue_comment', commentEvent('/accept'), need('triage')).api.calls.some((c) => c[0] === 'removeLabel'));
  assert.ok(!go('issue_comment', commentEvent('/accept'), need('write')).api.calls.some((c) => c[0] === 'removeLabel'));
  assert.ok(!go('issue_comment', commentEvent('/accept', { owner: 'User' }), need('triage')).api.calls.some((c) => c[0] === 'removeLabel'), 'triage does not exist in a personal repository');
});

test('main: settings.yml is read from the old folder in a repository that has not been updated yet, and the new folder wins when both have it', () => {
  const OLD = '.github/agentic-workflows/settings.yml';
  const NEW = '.github/issue-concierge/settings.yml';
  const withFiles = (files) => ({ ...held, roles: { maint: 'admin' }, files });
  const old = go('issue_comment', commentEvent('/accept'), withFiles({ [OLD]: 'commands: false\n' }));
  assert.deepEqual(old.api.calls, [], 'the setting in the old folder switches the commands off');
  assert.ok(old.out.some((l) => l.startsWith('commands is false')));
  const both = go('issue_comment', commentEvent('/accept'), withFiles({ [OLD]: 'commands: false\n', [NEW]: 'commands: true\n' }));
  assert.ok(both.api.calls.some((c) => c[0] === 'removeLabel'), 'the new folder wins');
  const need = go('issue_comment', commentEvent('/accept'), { ...held, roles: { maint: 'triage' }, files: { [OLD]: 'commands-need: write\n' } });
  assert.ok(!need.api.calls.some((c) => c[0] === 'removeLabel'), 'commands-need in the old folder applies as well');
  const none = go('issue_comment', commentEvent('/accept'), withFiles({}));
  assert.ok(none.api.calls.some((c) => c[0] === 'removeLabel'), 'no file in either folder: the defaults apply');
});

test('main: a comment that is no command keeps the menu last on an issue that waits, and costs nothing on one that does not', () => {
  const waiting = go('issue_comment', commentEvent('thanks!', { login: 'reporter', assoc: 'NONE' }), { ...held, comments: { 7: [comment(1, 'analysis', BOT), menu(2), comment(3, 'thanks!')] } });
  assert.deepEqual(names(waiting.api), ['deleteComment', 'postComment']);
  const idle = go('issue_comment', commentEvent('thanks!', { labels: ['enhancement'] }), { issues: { 7: issue(['enhancement']) } });
  assert.deepEqual(idle.api.calls, []);
  assert.deepEqual(idle.api.reads, [], 'not even a read');
});

test('main: /retry on an agent that did not start passes the branches to delete to the job that may delete them, and nothing else does', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'out-'));
  const out = path.join(dir, 'output');
  fs.writeFileSync(out, '');
  const { env } = eventEnv('issue_comment', commentEvent('/retry', { labels: failedLabels }));
  const api = fakeApi({ issues: { 7: withAgent() }, comments: { 7: [] }, roles: { maint: 'admin' }, pulls: { 7: [shell(884, 'copilot/a'), shell(885, 'copilot/b'), shell(886, null)] } });
  assert.equal(main({ ...env, GITHUB_OUTPUT: out }, api, () => {}), 0);
  assert.equal(fs.readFileSync(out, 'utf8'), 'branches=copilot/a copilot/b\n');
  // a comment that deletes nothing writes nothing
  const quiet = path.join(dir, 'quiet');
  fs.writeFileSync(quiet, '');
  const { env: env2 } = eventEnv('issue_comment', commentEvent('/accept'));
  main({ ...env2, GITHUB_OUTPUT: quiet }, fakeApi({ ...held, roles: { maint: 'admin' } }), () => {});
  assert.equal(fs.readFileSync(quiet, 'utf8'), '');
});

test('main: a comment on an issue that carries the label keeps its menu last, like any issue that waits', () => {
  const waiting = go('issue_comment', commentEvent('thanks!', { login: 'reporter', assoc: 'NONE', labels: failedLabels }), { issues: { 7: issue(failedLabels) }, comments: { 7: [comment(1, 'analysis', BOT), menu(2), comment(3, 'thanks!')] } });
  assert.deepEqual(names(waiting.api), ['deleteComment', 'postComment']);
});

test('main: a pull request comment, a bot\'s comment and the setting off do nothing', () => {
  assert.deepEqual(go('issue_comment', commentEvent('/accept', { pr: true }), held).api.calls, []);
  const bot = go('issue_comment', commentEvent('/accept', { login: 'github-actions[bot]', type: 'Bot' }), { ...held, comments: { 7: [comment(1, 'x'), menu(2)] } });
  assert.ok(!bot.api.calls.some((c) => c[0] === 'removeLabel' || c[0] === 'react'));
  const off = go('issue_comment', commentEvent('/accept'), { ...held, roles: { maint: 'admin' }, files: { '.github/issue-concierge/settings.yml': 'commands: false\n' } });
  assert.deepEqual(off.api.calls, []);
  assert.ok(off.out.some((l) => l.startsWith('commands is false')));
});

test('main: a label event brings that issue\'s menu up to date, and a close takes it away', () => {
  const labelled = go('issues', { action: 'labeled', issue: { number: 7 }, repository: { owner: { type: 'Organization' } } }, held);
  assert.deepEqual(names(labelled.api), ['postComment']);
  const closed = go('issues', { action: 'closed', issue: { number: 7 }, repository: { owner: { type: 'Organization' } } }, { issues: { 7: issue(['needs-decision'], { state: 'closed' }) }, comments: { 7: [menu(2)] } });
  assert.deepEqual(closed.api.calls, [['deleteComment', 2]]);
});

test('main: the hourly run and a manual run go through every issue that waits or holds a menu', () => {
  const open = [issue(['needs-decision'], { number: 7 }), issue(['enhancement'], { number: 8 })];
  const recent = [{ ...menu(9), issue_url: 'https://api.github.com/repos/o/r/issues/8' }];
  const options = { open, recent, issues: { 7: open[0], 8: open[1] }, comments: { 7: [comment(1, 'a', BOT)], 8: [comment(1, 'a'), menu(9)] } };
  const { api, code } = go('schedule', { repository: { owner: { type: 'Organization' } } }, options);
  assert.equal(code, 0);
  assert.deepEqual(api.calls, [['postComment', 7, api.calls[0][2]], ['deleteComment', 9]], 'one gets its menu, the other loses the one it should not have');

  const { env } = eventEnv('workflow_dispatch', {});
  const one = fakeApi(options);
  assert.equal(main({ ...env, ISSUE_NUMBER: '7' }, one, () => {}), 0);
  assert.deepEqual(names(one), ['postComment']);
});

test('main: when the issues cannot be listed the hourly run fails and changes nothing', () => {
  const { code, api, out } = go('schedule', {}, { listFails: true });
  assert.equal(code, 1);
  assert.deepEqual(api.calls, []);
  assert.ok(out.some((l) => l.startsWith('::error::')));
});

// ---------------------------------------------------------------- the source

test('the comment is data: the module never starts a shell, and the commenter\'s login is the only thing asked about a role', () => {
  const source = fs.readFileSync(path.join(HERE, 'commands.mjs'), 'utf8');
  assert.deepEqual([...source.matchAll(/^import .* from 'node:child_process';$/gm)].map((m) => m[0]), ["import { execFileSync } from 'node:child_process';"], 'only execFileSync, with an argument list');
  assert.ok(!/shell:\s*true|execSync|\bspawn/.test(source));
  assert.match(source, /api\.role\(commenter\.login\)/);
  assert.ok(!/api\.role\([^)]*body/.test(source));
  assert.ok(!/payload\.comment\.body[^;]*(addLabel|closeSignal|removeLabel)/.test(source));
});

test('what starts the next gate uses the signal token and what must not uses the workflow token', () => {
  const source = fs.readFileSync(path.join(HERE, 'commands.mjs'), 'utf8');
  assert.match(source, /addLabelSignal: \(n, label\) => json\('POST', `repos\/\$\{repo\}\/issues\/\$\{n\}\/labels`, \{ labels: \[label\] \}, signal\)/);
  assert.match(source, /closeSignal: \(n\) => json\('PATCH'[^\n]*, signal\)/);
  assert.match(source, /removeLabel: \(n, label\) => ignore404\(\(\) => json\('DELETE'[^\n]*labels\/\$\{encodeURIComponent\(label\)\}`\)\),/, 'a removal uses the default, the workflow token');
  assert.match(source, /reopen: \(n\) => json\('PATCH', `repos\/\$\{repo\}\/issues\/\$\{n\}`, \{ state: 'open' \}\)/, 'a reopen starts nothing');
});

test('a retry closes the agent\'s pull request with the signal token (pull requests: write) and cannot delete a branch itself: it only names it', () => {
  const source = fs.readFileSync(path.join(HERE, 'commands.mjs'), 'utf8');
  assert.match(source, /closePull: \(number\) => json\('PATCH', `repos\/\$\{repo\}\/pulls\/\$\{number\}`, \{ state: 'closed' \}, signal\)/);
  assert.match(source, /deleteBranch\(branch\) \{\n      this\.branchesToDelete\.push\(branch\);\n    \}/);
  assert.ok(!/git\/refs/.test(source), 'the job that has contents: write deletes, in the job commands-delete-branches of workflows/issue-concierge.yml');
  assert.match(source, /includeClosedPrs:false/, 'the query asks for open pull requests only');
});
