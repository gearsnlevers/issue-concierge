import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from './build-release-manifest.mjs';
import { handlerText, jobCondition, entryJob, fieldOf, scalarOf, groupOf, mapOf, entryText } from './entry-workflow.mjs';

// The comment commands (docs/multi-phase-design.md, "Commands and the options comment", decision 0036) run on a comment
// anyone can write, with a token that can hand an issue on and close it. This pins what the handler (two jobs of the entry workflow) may do, that the text
// of a comment never reaches a shell, and that everything it needs is delivered with it.
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const workflow = handlerText('commands');
const job = entryJob('commands');
const code = workflow.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const aw = read('aw.yml');
const requirements = JSON.parse(read('requirements.json'));

test('it is a job of the entry workflow, named Commands, and can be started by hand for one issue or for every issue that waits', () => {
  assert.equal(scalarOf(fieldOf(job, 'name')), '"Commands"');
  assert.match(entryText(), /^ {10}- commands$/m, 'the handler is one of the choices of the run by hand');
  assert.match(jobCondition('commands'), /inputs\.handler == 'commands'/, 'no issue number is needed: without one it brings every options comment up to date');
  assert.doesNotMatch(jobCondition('commands'), /inputs\.issue_number/);
});

test('it runs on a comment, on the label events that change what waits, on close and reopen, and every hour, and on no other event', () => {
  const term = jobCondition('commands').split(') && ')[0];
  assert.match(term, /github\.event_name == 'issue_comment' && github\.event\.action == 'created'/);
  assert.match(term, /github\.event_name == 'issues' && contains\(fromJSON\('\["labeled","closed","reopened"\]'\), github\.event\.action\)/);
  assert.match(term, /github\.event_name == 'schedule' && github\.event\.schedule == '41 \* \* \* \*'/);
  assert.doesNotMatch(term, /unlabeled|edited|pull_request|workflow_run|push/, 'a removal starts nothing, and no pull request code runs here');
});

test('its permissions are the two it needs, and the only secret is the signal token', () => {
  assert.equal(fieldOf(job, 'permissions').lines.join('\n'), '    permissions:\n      contents: read\n      issues: write');
  assert.deepEqual([...code.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]), ['SIGNAL_TOKEN']);
  assert.match(code, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test('one run at a time, and a run that is writing is not cancelled', () => {
  assert.match(groupOf(job), /&& 'concierge-commands' \|\| format\('commands-skipped-\{0\}', github\.run_id\)/);
  assert.equal(mapOf(fieldOf(job, 'concurrency'))['cancel-in-progress'], 'false');
});

test('the text of a comment, a title or a login never reaches a shell: no run line has an expression, and the event file is the only input', () => {
  assert.doesNotMatch(code, /github\.event\.(comment\.body|comment\.user\.login|issue\.title|issue\.body|issue\.user\.login)/);
  for (const [, line] of code.matchAll(/^\s+run: (.+)$/gm)) assert.doesNotMatch(line, /\$\{\{/, line);
  assert.deepEqual([...code.matchAll(/^\s+run: (.+)$/gm)].map((m) => m[1]), ['sleep 30', 'node .github/scripts/commands.mjs', '|'], 'the last is the block of the job that deletes branches, checked below');
  assert.doesNotMatch(code, /GITHUB_EVENT_PATH|toJSON\(github\.event/, 'the script reads the file GitHub provides itself');
  assert.match(read('scripts/commands.mjs'), /env\.GITHUB_EVENT_PATH/);
});

test('a label event starts it only for the labels that change what waits for a maintainer, an opted-out issue and a pull request never do, and a bot\'s comment is not read', () => {
  const list = [...code.matchAll(/fromJSON\('(\[[^']*\])'\)/g)].map((m) => JSON.parse(m[1])).find((l) => l.includes('needs-decision'));
  assert.deepEqual(list, ['needs-decision', 'scope-review', 'plan-approval-required', 'complexity/low', 'complexity/medium', 'complexity/high', 'risk/low', 'risk/medium', 'risk/high', 'issue-triage-handoff', 'plan-worker-ready', 'plan-triage-handoff', 'declined', 'agent-start-failed']);
  const known = new Set(requirements.labels.map((l) => l.name));
  for (const label of list) assert.ok(known.has(label), `${label} is not in requirements.json`);
  assert.match(code, /\(github\.event\.action != 'labeled'\n\s+\|\| contains\(fromJSON/);
  assert.match(code, /&& !contains\(github\.event\.issue\.labels\.\*\.name, 'no-auto-processing'\)/);
  assert.match(code, /&& github\.event\.issue\.pull_request == null/);
  assert.match(code, /&& github\.event\.comment\.user\.type != 'Bot'/);
});

// A retry of an agent that did not start (decision 0041) closes the agent's empty draft pull request with the signal token and
// names its branch; deleting a branch needs contents: write, which the job that reads every comment must not have.
test('the only job with contents: write deletes branches, runs only when the command named some, and gets nothing from a comment but a validated name', () => {
  const commandsJob = entryJob('commands').lines.filter((l) => !/^\s*#/.test(l)).join('\n');
  const deleteJob = entryJob('commands-delete-branches').lines.filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.equal(fieldOf(entryJob('commands'), 'permissions').lines.join('\n'), '    permissions:\n      contents: read\n      issues: write', 'the job that reads comments keeps the two it needs');
  assert.doesNotMatch(commandsJob, /contents: write/, 'the command job asks for nothing beyond contents: read and issues: write');
  assert.equal([...code.matchAll(/contents: write/g)].length, 1, 'once, in the delete job');
  assert.match(deleteJob, /\n    needs: commands\n    if: >-\n/);
  assert.match(jobCondition('commands-delete-branches'), /\) && needs\.commands\.outputs\.branches != ''$/, 'it starts for the events of the commands handler, and only when the command named a branch');
  assert.doesNotMatch(deleteJob, /concurrency:/, 'deleting a branch twice is harmless, and it must never take the place of a waiting command run');
  assert.match(deleteJob, /\n    permissions:\n      contents: write\n/);
  assert.doesNotMatch(deleteJob, /secrets\.|SIGNAL_TOKEN|checkout/, 'no secret and no code is checked out');
  assert.match(deleteJob, /BRANCHES: \$\{\{ needs\.commands\.outputs\.branches \}\}/);
  const script = deleteJob.split('run: |\n')[1];
  assert.doesNotMatch(script, /\$\{\{/, 'the names reach the shell as an environment variable only');
  assert.match(script, /\[\[ "\$branch" =~ \^copilot\/\[A-Za-z0-9\._\/-\]\+\$ \]\]/, 'and only a name of the shape of the agent\'s branches is deleted');
  assert.match(script, /gh api --method DELETE "repos\/\$\{GITHUB_REPOSITORY\}\/git\/refs\/heads\/\$\{branch\}"/);
  assert.match(commandsJob, /outputs:\n      branches: \$\{\{ steps\.commands\.outputs\.branches \}\}/);
  assert.match(commandsJob, /- name: Run the command and keep the options comment\n        id: commands\n/);
});

test('the script names the branches to the job through the step output, and the output carries only names the script validated', () => {
  const source = read('scripts/commands.mjs');
  assert.match(source, /fs\.appendFileSync\(env\.GITHUB_OUTPUT, `branches=\$\{\[\.\.\.new Set\(api\.branchesToDelete\)\]\.join\(' '\)\}\\n`\)/);
  assert.match(source, /\/\^copilot\\\/\[\\w\.\/-\]\+\$\//, 'the shape is checked where the name is chosen as well');
});

test('after a label event it waits half a minute, so that the comment a gate posts with its labels is there first', () => {
  assert.match(code, /- name: Let the gate finish its comment\n        if: github\.event_name == 'issues' && github\.event\.action == 'labeled'\n        run: sleep 30/);
});

test('it checks out the default branch and runs one script', () => {
  assert.match(code, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\.0\.1/);
  assert.doesNotMatch(code, /ref:|refs\/pull|github\.event\.pull_request\.head/);
  assert.match(code, /run: node \.github\/scripts\/commands\.mjs/);
});

test('everything it needs is delivered with it, and every script it imports is delivered too', () => {
  for (const file of ['workflows/issue-concierge.yml', 'scripts/commands.mjs']) assert.match(aw, new RegExp(`^  - ${file.replace('.', '\\.')}$`, 'm'), `${file} is in aw.yml`);
  const m = buildManifest({ root: ROOT, version: '0.0.0-test' }).files;
  assert.deepEqual(m.filter((f) => /commands\.mjs$/.test(f.path)).map((f) => [f.kind, f.dest]), [['script', '.github/scripts/commands.mjs']]);
  assert.deepEqual(m.filter((f) => /issue-concierge\.yml$/.test(f.path)).map((f) => [f.kind, f.dest]), [['workflow', '.github/workflows/issue-concierge.yml']], 'the jobs are delivered with the entry workflow');
  for (const [, dep] of read('scripts/commands.mjs').matchAll(/^import .* from '\.\/([\w-]+\.mjs)';$/gm)) {
    assert.match(aw, new RegExp(`^  - scripts/${dep.replace('.', '\\.')}$`, 'm'), `commands.mjs imports ${dep}`);
  }
});

test('the label /decline adds is a required label with a description GitHub accepts', () => {
  const label = requirements.labels.find((l) => l.name === 'declined');
  assert.ok(label);
  assert.match(label.color, /^[0-9a-f]{6}$/);
  assert.ok(label.description.length <= 100);
  assert.equal(requirements.labels.filter((l) => l.color === label.color).length, 1, 'a colour of its own');
  assert.match(read('docs/deployment.md'), /\| `declined` \| `f9d0c4` \| Closed by a maintainer's decision \(\/decline\); not planned \|/);
  assert.match(read('README.md'), /\| `declined` \| Quality \| Closed by a maintainer's decision \(`\/decline`\); not planned \|/);
});

test('issue triage leaves a declined issue alone, as it leaves a held one', () => {
  const triage = read('workflows/issue-triage.md');
  assert.match(triage, /If the issue already has `out-of-scope`, `needs-decision` or `declined`, do nothing/);
  assert.match(triage, /removing `out-of-scope`, `scope-review`, `needs-decision` or `declined`, and adding `issue-triage-handoff`/);
});

test('the docs, the record and the checklist say the same', () => {
  const design = read('docs/multi-phase-design.md');
  assert.match(design, /^### Commands and the options comment$/m);
  assert.match(design, /\| `commands` \| a comment, a label that changes what waits for a maintainer, an issue closing or reopening, hourly, and on demand for one issue \|/);
  assert.match(design, /\| the request changes what exists \(`needs-decision`\) \| `\/accept`, `\/decline \[reason\]` \|/);
  assert.match(design, /\| a classified plan waits for approval \(`plan-approval-required` with a complexity and a risk label\) \| `\/approve`, `\/replan \[what to change\]`, `\/decline \[reason\]` \|/);
  assert.match(read('docs/deployment.md'), /^### Commands$/m);
  assert.match(read('docs/deployment.md'), /- \[ \] Commands installed \(the jobs `commands` and `commands-delete-branches`, and `commands\.mjs`; needs `SIGNAL_TOKEN`; the updater does it\)/);
  assert.match(read('README.md'), /An issue that waits for a maintainer carries the command they need next\./);
  const index = read('docs/decisions/README.md');
  assert.match(index, /\| 0036 \| \[A maintainer decides by command, from the issue\]\(0036-a-maintainer-decides-by-command-from-the-issue\.md\) \| (accepted|superseded by 0053) \|/);
  assert.match(index, /\| 0053 \| \[A maintainer decides by command, from the issue\]\(0053-a-maintainer-decides-by-command-from-the-issue\.md\) \| (proposed|accepted) \|/);
  assert.match(read('docs/decisions/0036-a-maintainer-decides-by-command-from-the-issue.md'), /^status: (accepted|superseded by 0053)$/m);
  assert.match(read('docs/decisions/0053-a-maintainer-decides-by-command-from-the-issue.md'), /^supersedes:\n {2}- 0036$/m);
  assert.match(design, /\| the coding agent could not start \(`agent-start-failed`\) \| `\/retry` \|/);
  assert.match(design, /^### When the coding agent does not start$/m);
});
