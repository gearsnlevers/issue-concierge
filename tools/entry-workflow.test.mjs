import test from 'node:test';
import assert from 'node:assert/strict';
import { read, evaluate } from './workflow-condition.mjs';
import { triggersOf, jobName } from './workflow-starts.mjs';
import {
  ENTRY_FILE, BEFORE_DIR, HANDLERS, JOB_ID_OF, tableNameOfJob, handlerOfJob, RENAMED_NEEDS, termAlternatives, termOf, groupParts, hedgedGroup,
  splitJobs, jobFields, fieldOf, scalarOf, mapOf, groupOf, workflowPermissions, workflowGroup, inputsOf, beforeTexts, entryText, entryJobs, entryJob, jobsOfHandler, handlerText, jobCondition, jobTerm, startContext,
} from './entry-workflow.mjs';
import fs from 'node:fs';
import { PAUSE_VARIABLES } from '../scripts/issue-concierge-state.mjs';

// What this pins. The entry workflow (workflows/issue-concierge.yml) holds the 13 plain handlers of v2.6.0 as jobs. tools/fixtures/handlers-before-the-entry/
// has those 13 files byte for byte, and this file compares every job of the entry with the job it was: what may differ is the start condition (one term in
// front of the old `if:`), the concurrency group (kept by job, with a key of its own for a job that does not start), the job's display name, the id of
// the job the janitor's second job waits for, and the permissions, which a job now lists itself where it had the workflow's. Everything else is equal
// to the line: the runner, the timeout, the outputs, and above all the steps, with their environment, their secrets and their token handling.
// What starts for an event is pinned by tools/workflow-starts.test.mjs and its table; this file pins the construction that makes the table hold for
// borders the table does not list. If a job of a handler changes on purpose later, change its copy in the fixtures folder in the same pull request
// and say why: the copy then no longer is the file of v2.6.0, and this test is the place the change is explained.

const before = beforeTexts();
const entry = entryText();
const jobs = entryJobs();
const split = (text) => splitJobs(text).jobs;
const oneLine = (lines) => lines.join('\n');

/** The former jobs of a handler with the id each has in the entry. The first job keeps the stem, another is `stem-job`. */
const formerJobs = HANDLERS.flatMap((handler) => split(before[handler]).map((job, index) => ({ handler, job, id: index === 0 ? handler : `${handler}-${job.id}`, first: index === 0 })));
const requires = (handler) => Boolean(inputsOf(before[handler]).issue_number?.required);
const hasDryRun = (handler) => 'dry_run' in inputsOf(before[handler]);
const termFor = (handler) => termOf(handler, triggersOf(before[handler]), { requiresIssueNumber: requires(handler), hasDryRun: hasDryRun(handler) });
/** An expression as one line: the `${{ }}` of a whole expression dropped, the white space of a folded block joined. */
const normal = (text) => text.replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1').replace(/\s+/g, ' ').trim();

test('the entry is one workflow named Issue Concierge, with no permission of its own and no concurrency group of its own', () => {
  assert.equal(entry.match(/^name: (.*)$/m)[1], '"Issue Concierge"');
  assert.match(entry, /^permissions: \{\}$/m, 'the workflow grants nothing: every job lists what it needs');
  assert.doesNotMatch(entry.split(/^jobs:/m)[0].replace(/^\s*#.*$/gm, ''), /^concurrency:/m, 'a group is a job\'s own: a handler never waits for another');
});

test('the 13 handlers and the 16 jobs: every job of the former files has one job in the entry, and the map of the names of the table is the one place that knows the ids', () => {
  assert.equal(HANDLERS.length, 13);
  assert.deepEqual([...HANDLERS].sort(), fs.readdirSync(new URL(`../${BEFORE_DIR}/`, import.meta.url)).map((f) => f.replace(/\.yml$/, '')).sort());
  assert.deepEqual(jobs.map((j) => j.id), formerJobs.map((j) => j.id), 'the jobs of the entry are the former jobs, in the order of the pipeline, a handler\'s jobs together');
  // the names of the table are what the files of v2.6.0 called their jobs
  assert.deepEqual(formerJobs.map(({ handler, job, first }) => (first ? handler : `${handler}/${job.id}`)), Object.keys(JOB_ID_OF));
  assert.deepEqual(formerJobs.map((j) => JOB_ID_OF[j.first ? j.handler : `${j.handler}/${j.job.id}`]), jobs.map((j) => j.id));
  for (const id of Object.values(JOB_ID_OF)) assert.match(id, /^[a-z][a-z0-9-]*$/, `${id} is an id GitHub accepts`);
  assert.equal(new Set(Object.values(JOB_ID_OF)).size, 16);
  assert.equal(tableNameOfJob('janitor-held-runs'), 'janitor/held-runs');
  assert.equal(handlerOfJob('janitor-assigned'), 'janitor');
  assert.equal(handlerOfJob('commands-delete-branches'), 'commands');
  assert.equal(tableNameOfJob('nope'), undefined);
  assert.equal(jobName(ENTRY_FILE, jobs, { id: 'janitor-held-runs' }), 'janitor/held-runs');
});

test('the on: of the entry is the union of the on: of the 13 files, and the run by hand lists every handler and every input they had', () => {
  const union = {};
  for (const handler of HANDLERS) {
    for (const [event, t] of Object.entries(triggersOf(before[handler]))) {
      const u = (union[event] ??= {});
      for (const key of ['types', 'cron', 'branches', 'paths']) if (t[key]) u[key] = [...new Set([...(u[key] ?? []), ...t[key]])];
    }
  }
  const have = triggersOf(entry);
  assert.deepEqual(Object.keys(have).sort(), Object.keys(union).sort());
  for (const [event, u] of Object.entries(union)) {
    for (const key of ['types', 'cron', 'branches', 'paths']) assert.deepEqual([...(have[event][key] ?? [])].sort(), [...(u[key] ?? [])].sort(), `${event}.${key}`);
  }
  // the inputs: every name a handler had, each of the same type and default, none required but the handler
  const inputs = inputsOf(entry);
  const former = {};
  for (const handler of HANDLERS) for (const [name, input] of Object.entries(inputsOf(before[handler]))) {
    former[name] ??= input;
    assert.equal(input.type, former[name].type, `${name} has one type`);
    assert.equal(input.default, former[name].default, `${name} has one default`);
  }
  assert.deepEqual(Object.keys(inputs).sort(), ['dry_run', 'handler', ...Object.keys(former)].sort().filter((n, i, a) => a.indexOf(n) === i));
  for (const name of Object.keys(former)) {
    assert.equal(inputs[name].type, former[name].type, name);
    assert.equal(inputs[name].default, former[name].default, name);
    assert.equal(inputs[name].required, false, `${name} is not required by the run by hand: a handler that needed it checks it in its own term`);
  }
  assert.equal(inputs.handler.required, true);
  assert.equal(inputs.handler.type, 'choice');
  const options = entry.match(/^ {6}handler:[\s\S]*?\n {8}options:\n((?: {10}- .*\n)+)/m)[1].trim().split('\n').map((l) => l.replace(/^\s*- /, ''));
  assert.deepEqual(options, HANDLERS, 'the choices are the handlers, in the order of the pipeline');
});

test('every job has the start term of its handler in front of its former `if:`, and the former `if:` is otherwise the same', () => {
  const problems = [];
  for (const { handler, job, id } of formerJobs) {
    const now = entryJob(id);
    const term = termFor(handler);
    const old = fieldOf(job, 'if') ? normal(scalarOf(fieldOf(job, 'if'))) : null;
    const renamed = old === null ? null : Object.entries(RENAMED_NEEDS).reduce((text, [from, to]) => text.replaceAll(`needs.${from}.`, `needs.${to}.`), old);
    const expected = renamed === null ? `(${term})` : `(${term}) && ${renamed}`;
    const got = normal(jobCondition(id) ?? '');
    if (got !== expected) problems.push(`${id}:\n  expected ${expected}\n  got      ${got}`);
    if (!now.lines.some((l) => /^ {4}if:/.test(l))) problems.push(`${id} has no if:`);
  }
  assert.deepEqual(problems, []);
});

test('the start term names the run by hand of its own handler and no other, and the events of its former on: and no others; there is no router', () => {
  for (const { handler, job, id } of formerJobs) {
    const condition = jobCondition(id);
    const named = [...condition.matchAll(/inputs\.handler == '([a-z-]+)'/g)].map((m) => m[1]);
    assert.deepEqual(named, [handler], `${id} is selected by its own handler only`);
    const t = triggersOf(before[handler]);
    const alternatives = termAlternatives(handler, t, { requiresIssueNumber: requires(handler), hasDryRun: hasDryRun(handler) });
    assert.equal(alternatives.length, 1 + Object.entries(t).filter(([e]) => e !== 'workflow_dispatch').reduce((n, [e, x]) => n + (e === 'schedule' ? x.cron.length : 1), 0), `${id}: one alternative for each event and each schedule string`);
    const needs = fieldOf(entryJob(id), 'needs');
    if (needs) assert.deepEqual([needs.keyLine.split(':')[1].trim()].map((n) => handlerOfJob(n)), [handler], `${id} waits only for a job of its own handler`);
    assert.equal(needs ? needs.keyLine.split(':')[1].trim() : null, fieldOf(job, 'needs') ? (RENAMED_NEEDS[fieldOf(job, 'needs').keyLine.split(':')[1].trim()] ?? fieldOf(job, 'needs').keyLine.split(':')[1].trim()) : null);
  }
  // a handler whose workflow required issue_number does not start without it, one that had no dry_run does not start with it
  assert.deepEqual(HANDLERS.filter(requires), ['reporter-notify', 'plan-approval-resume', 'spawn-work-items', 'agent-start-watch', 'related-repo-closer', 'waiting-for-release', 'route-back']);
  assert.deepEqual(HANDLERS.filter((h) => !hasDryRun(h)), ['dependency-watch', 'reporter-notify', 'plan-approval-resume', 'agent-start-watch', 'commands']);
  assert.match(jobCondition('route-back'), /inputs\.handler == 'route-back' && inputs\.issue_number != ''\)$/, 'the handler that can be started only by hand has the term and nothing else');
  assert.match(jobCondition('commands'), /inputs\.handler == 'commands' && !inputs\.dry_run\b/);
});

test('every job keeps its runner, timeout, outputs and steps to the line, and the permissions it had (its own, or those of its workflow)', () => {
  const problems = [];
  for (const { handler, job, id } of formerJobs) {
    const now = entryJob(id);
    for (const key of ['runs-on', 'timeout-minutes', 'outputs', 'steps']) {
      const a = fieldOf(job, key);
      const b = fieldOf(now, key);
      if (JSON.stringify(a?.lines ?? null) !== JSON.stringify(b?.lines ?? null)) problems.push(`${id}: ${key} differs`);
    }
    const own = fieldOf(job, 'permissions');
    const expected = own ? own.lines.filter((l) => !/^ {4}#/.test(l)) : workflowPermissions(before[handler]).lines.map((l) => `    ${l}`);
    const got = fieldOf(now, 'permissions')?.lines.filter((l) => !/^ {4}#/.test(l));
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`${id}: permissions are ${JSON.stringify(got)}, they were ${JSON.stringify(expected)}`);
    const keys = jobFields(now).map((f) => f.key);
    assert.deepEqual(keys.filter((k) => !['name', 'needs', 'if', 'concurrency', 'runs-on', 'timeout-minutes', 'outputs', 'permissions', 'steps'].includes(k)), [], `${id} has a key that no former job had`);
  }
  assert.deepEqual(problems, []);
});

test('the secrets and the token a job uses are the ones it used: no job reads another secret, and the write token of a handler is still one only where it was', () => {
  const secrets = (text) => [...new Set([...text.matchAll(/secrets\.([A-Za-z_]+)/g)].map((m) => m[1]))].sort();
  for (const { handler, job, id } of formerJobs) assert.deepEqual(secrets(oneLine(entryJob(id).lines)), secrets(oneLine(job.lines)), id);
  assert.deepEqual(secrets(entry.replace(/^\s*#.*$/gm, '')), ['SIGNAL_TOKEN'], 'the entry reads one secret itself; the related repository secret is written into the jobs by the updater');
  // the three jobs that write to a related repository carry the marker the updater fills in, and nothing else does
  const marked = jobs.filter((j) => /# concierge:cross-repo-env\n?$/m.test(oneLine(j.lines) + '\n') || oneLine(j.lines).includes('# concierge:cross-repo-env')).map((j) => j.id);
  assert.deepEqual(marked, ['spawn-work-items', 'related-repo-closer', 'route-back']);
  assert.equal((entry.match(/# concierge:cross-repo-env/g) ?? []).length, 3);
  assert.equal((entry.match(/^ {10}# concierge:cross-repo-env$/gm) ?? []).length, 3, 'the marker is a line of its own with the indent of the env of a step, as the updater needs');
});

// ------------------------------------------------------------------ concurrency

/** The group a former workflow had, evaluated for a context: the `${{ }}` parts of the template filled in. */
const oldGroup = (template, context) => template.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_m, expression) => String(evaluate(expression, context) ?? ''));
const FORMER = Object.fromEntries(HANDLERS.map((h) => [h, workflowGroup(before[h])]));
/** The template a job had: its workflow's, with the janitor's second and third job having a group each (see the entry). */
const templateFor = (handler, id) => (id === 'janitor-held-runs' ? FORMER[handler].replace(/^janitor-/, 'janitor-held-runs-') : id === 'janitor-assigned' ? FORMER[handler].replace(/^janitor-/, 'janitor-assigned-') : FORMER[handler]);

test('every job has the concurrency group its workflow had, per job; the second job of the commands handler needs none, and nothing waits on another handler', () => {
  const problems = [];
  const groups = [];
  for (const { handler, id } of formerJobs) {
    const now = entryJob(id);
    const field = fieldOf(now, 'concurrency');
    if (id === 'commands-delete-branches') {
      if (field) problems.push(`${id} has a group`);
      continue;
    }
    const expected = hedgedGroup(termFor(handler), id, templateFor(handler, id));
    const got = normal(groupOf(now));
    if (got !== expected) problems.push(`${id}:\n  expected ${expected}\n  got      ${got}`);
    assert.deepEqual(mapOf(field), { group: '>-', 'cancel-in-progress': 'false' }, `${id} never cancels a run in progress`);
    groups.push(templateFor(handler, id));
  }
  assert.deepEqual(problems, []);
  assert.equal(new Set(groups).size, groups.length, 'no two jobs share a group, so a job never takes the place of another');
});

test('a job that starts for an event has the group its workflow had; a job that does not has a key of its own for the run, which no other job and no other run shares', () => {
  const issueEvent = { github: { run_id: 4711, event_name: 'issues', event: { action: 'closed', issue: { number: 12 }, label: { name: 'x' } } }, inputs: {} };
  const comment = { github: { run_id: 4711, event_name: 'issue_comment', event: { action: 'created', issue: { number: 12 } } }, inputs: {} };
  const dispatch = (handler, inputs = {}) => ({ github: { run_id: 4711, event_name: 'workflow_dispatch', event: {} }, inputs: { handler, ...inputs } });
  const group = (id, context) => String(evaluate(normal(groupOf(entryJob(id))), context));
  // a closed issue starts these handlers: the key is the one the file had
  assert.equal(group('waiting-for-release', issueEvent), oldGroup(FORMER['waiting-for-release'], issueEvent));
  assert.equal(group('waiting-for-release', issueEvent), 'waiting-for-release-12');
  assert.equal(group('janitor', issueEvent), 'janitor-12-x');
  assert.equal(group('janitor-held-runs', issueEvent), 'janitor-held-runs-12-x');
  assert.equal(group('janitor-assigned', issueEvent), 'janitor-assigned-12-x');
  assert.equal(group('commands', comment), 'concierge-commands');
  assert.equal(group('status', comment), 'concierge-status');
  assert.equal(group('dependency-watch', issueEvent), 'dependency-watch');
  assert.equal(group('stalled-issue-sweep', { ...dispatch('stalled-issue-sweep') }), 'stalled-issue-sweep');
  assert.equal(group('route-back', dispatch('route-back', { issue_number: '77' })), 'route-back-77');
  assert.equal(group('pr-ready-signal', dispatch('pr-ready-signal')), 'pr-ready-signal-sweep');
  // a comment does not start these: each has a key of its own, with its id and the run
  for (const id of ['dependency-watch', 'janitor', 'janitor-held-runs', 'janitor-assigned', 'related-repo-closer', 'stalled-issue-sweep', 'waiting-for-release', 'pr-ready-signal']) {
    assert.equal(group(id, comment), `${id}-skipped-4711`, id);
  }
  // so a run for an event that is not the job's never takes the place of a waiting job of the same handler, whatever GitHub does with a skipped job
  const keys = jobs.filter((j) => j.id !== 'commands-delete-branches').map((j) => group(j.id, dispatch('nothing')));
  assert.equal(new Set(keys).size, keys.length, 'a run that starts nothing gives every job a different key');
  assert.ok(keys.every((k) => k.endsWith('-skipped-4711')));
  assert.deepEqual(groupParts('a-${{ x }}-${{ y.z }}-{b}'), { format: 'a-{0}-{1}-{{b}}', args: ['x', 'y.z'] });
  assert.deepEqual(groupParts('plain'), { constant: 'plain' });
});

// ------------------------------------------------------------------ names and comments

test('every job has a display name without a code, in the order of the pipeline, and every handler has its banner', () => {
  const names = jobs.map((j) => scalarOf(fieldOf(j, 'name')).replace(/^"(.*)"$/, '$1'));
  assert.equal(new Set(names).size, names.length, 'the names of the jobs differ');
  for (const name of names) assert.match(name, /^[A-Z][A-Za-z ]+(: [a-z ]+)?$/, `${name} is a title without a phase code and without the marker`);
  for (const handler of HANDLERS) assert.match(entry, new RegExp(`^  # .*\\(handler \`${handler}\`\\)$`, 'm'), `a banner for ${handler}`);
  for (const handler of HANDLERS) assert.ok(jobsOfHandler(handler).length >= 1);
  assert.equal(handlerText('janitor').split('\n').filter((l) => /^ {2}[a-z-]+:$/.test(l)).length, 3, 'the janitor keeps its three jobs');
  assert.match(handlerText('commands'), /Deletes the empty `copilot\/` branches/, 'the comment above a job is part of the handler');
  assert.throws(() => entryJob('nope'), /no job nope/);
});

test('the reader of the entry reads a job, its fields, a folded value and a nested map', () => {
  const text = ['name: x', 'jobs:', '  # a banner', '  # of a', '  a:', '    name: "A"', '    if: >-', '      x == 1', '      && y == 2', '    # note on the group', '    concurrency:', '      group: >-', '        ${{ g', '        || h }}', '      cancel-in-progress: false', '    steps:', '      - run: z', '    # a comment inside the steps', '      - run: w', '', '  b:', '    needs: a', '    if: ${{ v }}', '    steps: []', ''].join('\n');
  const [a, b] = split(text);
  assert.deepEqual(a.comment, ['  # a banner', '  # of a']);
  assert.equal(scalarOf(fieldOf(a, 'if')), 'x == 1 && y == 2');
  assert.equal(scalarOf(fieldOf(b, 'if')), 'v', 'the wrapper of a whole expression is dropped');
  assert.equal(groupOf(a), '${{ g || h }}');
  assert.deepEqual(mapOf(fieldOf(a, 'concurrency')), { group: '>-', 'cancel-in-progress': 'false' });
  assert.deepEqual(jobFields(a).map((f) => f.key), ['name', 'if', 'concurrency', 'steps']);
  assert.ok(fieldOf(a, 'concurrency').lines[0].includes('note on the group'), 'a comment above a key belongs to the key');
  assert.ok(fieldOf(a, 'steps').lines.some((l) => l.includes('a comment inside the steps')), 'steps run to the end of the job');
  assert.equal(fieldOf(a, 'nope'), null);
  assert.equal(groupOf(b), null);
  assert.throws(() => splitJobs('name: x\n'), /no jobs/);
  assert.deepEqual(inputsOf('on:\n  workflow_dispatch:\n    inputs:\n      n:\n        required: true\n        type: string\n      m:\n        default: false\n        type: boolean\npermissions: {}\n'), { n: { required: true, type: 'string' }, m: { required: false, default: 'false', type: 'boolean' } });
  assert.deepEqual(termAlternatives('h', { schedule: { cron: ['1 * * * *', '2 * * * *'] }, issues: { types: ['closed'] }, push: { branches: ['main'] }, workflow_dispatch: {} }, { requiresIssueNumber: true, hasDryRun: false }), [
    "github.event_name == 'workflow_dispatch' && inputs.handler == 'h' && inputs.issue_number != '' && !inputs.dry_run",
    "github.event_name == 'schedule' && github.event.schedule == '1 * * * *'",
    "github.event_name == 'schedule' && github.event.schedule == '2 * * * *'",
    "github.event_name == 'issues' && github.event.action == 'closed'",
    "github.event_name == 'push'",
  ]);
  assert.match(workflowPermissions('a\n# why\npermissions:\n  contents: read\n\nb\n').comment[0], /why/);
  assert.equal(workflowGroup('concurrency:\n  group: g-${{ x }}\n  cancel-in-progress: false\n'), 'g-${{ x }}');
});

test('the pause term of every handler that had one is still in its job, and a run by hand still overrides it', () => {
  for (const { handler, job, id } of formerJobs) {
    const had = scalarOf(fieldOf(job, 'if')) ?? '';
    const has = jobCondition(id);
    for (const name of PAUSE_VARIABLES) assert.equal(has.includes(`vars.${name}`), had.includes(`vars.${name}`), `${id}: ${name}`);
  }
  assert.ok(PAUSE_VARIABLES.length >= 2);
  assert.match(jobCondition('status'), /^\(github\.event_name == 'workflow_dispatch' && inputs\.handler == 'status'/, 'the status page has no pause term, as before: its script reads the variable');
});

test('jobTerm is the group at the front of the condition, and startContext completes a hand-built context with what the term reads', () => {
  for (const job of jobs) {
    const term = jobTerm(job.id);
    assert.ok(jobCondition(job.id).startsWith(`(${term})`), job.id);
    assert.doesNotMatch(term, /vars\./, `${job.id}: the pause is part of the former condition, not of the term`);
    assert.equal(term.split(' || ').length, termOf(handlerOfJob(job.id), triggersOf(before[handlerOfJob(job.id)]), { requiresIssueNumber: requires(handlerOfJob(job.id)), hasDryRun: hasDryRun(handlerOfJob(job.id)) }).split(' || ').length, `${job.id}: the alternatives of its handler`);
  }
  const dispatched = startContext('janitor-assigned', { github: { event_name: 'workflow_dispatch', event: { inputs: { issue_number: '9' } } } });
  assert.deepEqual(dispatched.inputs, { handler: 'janitor', issue_number: '9', pr_number: '5' });
  assert.equal(startContext('status', { github: { event_name: 'schedule', event: {} } }).github.event.schedule, '17 * * * *');
  assert.equal(startContext('pr-ready-signal', { github: { event_name: 'schedule', event: {} } }).github.event.schedule, '*/15 * * * *');
  assert.equal(startContext('status', { github: { event_name: 'issues', event: { action: 'closed' } } }).github.event.schedule, undefined, 'only a schedule gets a string');
  assert.throws(() => jobTerm('nope'), /no job nope/);
});
