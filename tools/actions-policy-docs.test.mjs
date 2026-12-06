import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from './build-release-manifest.mjs';
import { buildDesired, pullRequestTargetFiles } from '../scripts/issue-concierge-updater.mjs';
import { POLICY_HEADING, anchorOf, declaredEvents, policyDocsUrl } from '../scripts/issue-concierge-triggers.mjs';

// GitHub blocks `pull_request_target` in a public repository that has no Actions event policy that allows it, and a run it blocks ends
// `startup_failure`. docs/deployment.md has the section that tells a maintainer what to do; the updater's pull request, the status issue
// and the deployment check all point to it. This pins the section to the files the release delivers, so that it cannot go on naming a file
// that no longer declares the event, miss one that now does, or list too few events (a policy blocks every event it does not list).

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const docs = read('docs/deployment.md');

/** The 36 events of GitHub's REST reference for Actions policies (API version 2026-03-10), read on 2026-12-03. */
const EVENTS = [
  'branch_protection_rule', 'check_run', 'check_suite', 'create', 'delete', 'deployment', 'deployment_status', 'discussion', 'discussion_comment',
  'fork', 'gollum', 'image_version', 'issue_comment', 'issues', 'label', 'merge_group', 'milestone', 'page_build', 'project', 'project_card',
  'project_column', 'public', 'pull_request', 'pull_request_review', 'pull_request_review_comment', 'pull_request_target', 'push', 'registry_package',
  'release', 'repository_dispatch', 'schedule', 'status', 'watch', 'workflow_call', 'workflow_dispatch', 'workflow_run',
];

const heading = `### ${POLICY_HEADING}`;
const section = docs.slice(docs.indexOf(heading), docs.indexOf('\n## 6. Enable auto-merge'));
const policy = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(section)[1]);

/** What the release delivers, as the updater sees it: the desired files of a deployment that has no related repository. */
function delivered() {
  const manifest = buildManifest({ root: ROOT, version: '0.0.0-test' });
  const contents = new Map(manifest.files.filter((f) => f.dest).map((f) => [f.path, fs.readFileSync(path.join(ROOT, f.path))]));
  return buildDesired({ manifest, contents, related: null });
}

test('the section is in the docs once, at the end of step 5, and the anchor every link uses is the anchor of its heading', () => {
  assert.equal(docs.split(`\n${heading}\n`).length, 2, 'once');
  assert.ok(docs.indexOf('\n## 5. Branch protection / rulesets') < docs.indexOf(`\n${heading}\n`), 'after the rules of step 5');
  assert.ok(docs.indexOf(`\n${heading}\n`) < docs.indexOf('\n## 6. Enable auto-merge'), 'and before step 6');
  const anchor = anchorOf(POLICY_HEADING);
  assert.equal(anchor, 'actions-event-policy-for-public-repositories');
  assert.ok(policyDocsUrl().endsWith(`/docs/deployment.md#${anchor}`));
  // every link to it inside the docs: the deployment check, the status issue, the checklist and the verification step
  const links = [...docs.matchAll(/\]\(#actions-event-policy[^)]*\)/g)].map((m) => m[0]);
  assert.ok(links.length >= 4, 'the status issue, the check, the verification and the checklist');
  for (const link of links) assert.equal(link, `](#${anchor})`);
});

test('the policy names exactly the files of this release that declare pull_request_target, as GitHub knows them', () => {
  const { files, unreadable } = pullRequestTargetFiles(delivered());
  assert.deepEqual(unreadable, [], 'every delivered workflow can be read');
  assert.deepEqual(policy.conditions.workflow_path.include, files);
  assert.deepEqual(files, [
    '.github/workflows/dependency-watch.yml',
    '.github/workflows/issue-concierge.yml',
    '.github/workflows/janitor.yml',
    '.github/workflows/pr-ready-signal.yml',
    '.github/workflows/pr-triage.lock.yml',
  ], 'a definition is named by its compiled lock file, which is the file that runs');
  assert.deepEqual(policy.conditions.workflow_path.exclude, [], 'the REST reference requires both keys');
  assert.equal(policy.enforcement, 'active');
});

test('the policy lists every event, which is every event these files use and the whole list of GitHub\'s reference', () => {
  assert.equal(EVENTS.length, 36);
  const rules = policy.rules;
  assert.equal(rules.length, 1);
  assert.equal(rules[0].type, 'restrict_action_events');
  assert.deepEqual(rules[0].parameters.allowed_events, EVENTS);
  assert.deepEqual(Object.keys(policy), ['name', 'enforcement', 'conditions', 'rules']);
  // the reason the whole list matters: a policy blocks the events it does not list, so it must hold what the named files use
  const desired = delivered();
  const used = new Set();
  for (const dest of policy.conditions.workflow_path.include) {
    const source = desired.has(dest) ? dest : dest.replace(/\.lock\.yml$/, '.md');
    for (const event of declaredEvents(desired.get(source).content.toString('utf8'), source)) if (EVENTS.includes(event)) used.add(event);
  }
  assert.deepEqual([...used].sort(), ['issue_comment', 'issues', 'pull_request_target', 'push', 'release', 'schedule', 'workflow_dispatch']);
  for (const event of used) assert.ok(rules[0].parameters.allowed_events.includes(event), event);
});

test('the section says what the brief of a maintainer needs: the symptom, who, the commands, the pitfall, the check, what is measured', () => {
  for (const phrase of [
    'enforces the default from 2 December 2026',
    '`startup_failure`',
    'GitHub restricts `pull_request_target` on public repositories by default. To allow the event trigger, configure an Actions policy.',
    'cannot be re-run',
    '**Who fixes it.** A repository admin',
    'Settings › Actions › Policies',
    'X-GitHub-Api-Version: 2026-03-10',
    'repos/OWNER/REPO/actions/policies --input policy.json',
    'repos/OWNER/REPO/actions/policies?has_parents=true',
    '**The pitfall: list every event.** A policy that lists events blocks every event it does not list, for the workflows it targets.',
    'gh run list -R OWNER/REPO --event pull_request_target -L 10 --json workflowName,conclusion,createdAt',
    '`success`, `skipped` and `action_required` all mean the workflow started',
    'A run you start by hand (`workflow_dispatch`) proves nothing',
    '**Private and internal repositories.** They need no policy, according to GitHub\'s page; we have not measured it.',
    '**Record Keeper.**',
    '- Observed in one repository, not confirmed:',
    '- Not confirmed:',
  ]) assert.ok(section.includes(phrase), phrase);
  assert.ok(section.includes('36 events'), 'the whole list is named as such');
  assert.equal(section.split('\n').filter((l) => l.startsWith('- Measured on 2026-12-02')).length, 1);
  // Record Keeper's page is not merged yet, so the sentence about it has no link
  assert.doesNotMatch(/\*\*Record Keeper\.\*\*[^\n]*/.exec(section)[0], /\]\(|https?:/);
});

test('the section is public text of the Concierge: only GitHub\'s documentation is linked, nothing private, no token, no session link', () => {
  const hosts = new Set([...section.matchAll(/https?:\/\/[^\s)]+/g)].map((m) => new URL(m[0]).host));
  assert.deepEqual([...hosts], ['docs.github.com'], 'a link to the page of GitHub and no other');
  assert.doesNotMatch(section, /ghp_|github_pat_|\/Users\/|\.local\b|session_/);
  assert.match(section, /OWNER\/REPO/, 'the commands are for a repository the reader names');
});

test('the three places that point to the section use its anchor, and the updater\'s link is to the docs of the release it installs', () => {
  const anchor = anchorOf(POLICY_HEADING);
  assert.equal(policyDocsUrl('v2.6.0', 'o/c'), `https://github.com/o/c/blob/v2.6.0/docs/deployment.md#${anchor}`);
  for (const file of ['scripts/issue-concierge-updater.mjs', 'scripts/check-deployment.mjs', 'scripts/status-issue.mjs']) {
    const source = read(file);
    assert.match(source, /from '\.\/issue-concierge-triggers\.mjs'/, file);
    assert.match(source, /policyDocsUrl\(/, file);
    assert.doesNotMatch(source, /actions-event-policy/, `${file} builds its link in one place`);
  }
  assert.match(read('scripts/issue-concierge-updater.mjs'), /policyDocsUrl\(target\.tag, source\)/);
});

test('the new script is delivered, and so is everything the scripts that import it import', () => {
  const aw = read('aw.yml');
  assert.match(aw, /^  - scripts\/issue-concierge-triggers\.mjs$/m);
  const entry = buildManifest({ root: ROOT, version: '0.0.0-test' }).files.find((f) => f.path === 'scripts/issue-concierge-triggers.mjs');
  assert.deepEqual([entry.kind, entry.dest], ['script', '.github/scripts/issue-concierge-triggers.mjs']);
  assert.deepEqual([...read('scripts/issue-concierge-triggers.mjs').matchAll(/^import .* from '\.\/([\w-]+\.mjs)';$/gm)], [], 'it imports nothing');
  for (const file of ['issue-concierge-updater', 'check-deployment', 'status-issue']) {
    for (const [, dep] of read(`scripts/${file}.mjs`).matchAll(/^import .* from '\.\/([\w-]+\.mjs)';$/gm)) {
      assert.match(aw, new RegExp(`^  - scripts/${dep.replace('.', '\\.')}$`, 'm'), `${file} imports ${dep}`);
    }
  }
});

test('the other docs say the same: the status line and its limit, the update pull request, and the notice on every run of the check', () => {
  assert.match(docs, /The Health section has one more line when runs of the event `pull_request_target` ended `startup_failure` in the last seven days, in any workflow/);
  assert.match(docs, /It reads the same list of runs as the failed-runs line, the newest 300 at most, so in a repository with many runs it sees fewer than seven days\./);
  assert.match(docs, /for the workflow files in `\.github\/workflows\/` that declare `pull_request_target`[\s\S]*It appears on every run of the check: every pull request that touches the paths the workflow lists \(an update pull request always does\) and every run by hand, in a private repository too\./);
  assert.match(docs, /- \[ \] A public repository has an Actions event policy that allows `pull_request_target` for the Concierge's workflow files/);
  assert.match(docs, /- In a public repository, confirm that the runs of the event `pull_request_target` start:/);
  assert.match(read('docs/updater.md'), /the files of the release that declare `pull_request_target` with a link to what a public repository must do/);
  const design = read('docs/multi-phase-design.md');
  assert.match(design, /A line appears only when runs of the event `pull_request_target` ended `startup_failure` in those seven days, in any workflow/);
  assert.match(design, /the newest 300 at most, three pages of 100/);
});
