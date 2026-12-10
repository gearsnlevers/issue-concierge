import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  apply,
  childMarkers,
  closingComment,
  decide,
  holdComment,
  LABEL_CANONICAL,
  LABEL_ORIGINAL,
  LABEL_WAITING,
  openFollowUps,
  resolutionFor,
  verifyOriginal,
  waitingComment,
} from './related-repo-closer.mjs';
import { resolutionComment } from './resolution.mjs';
import { spawnedChildren, statusComment } from './spawn-work-items.mjs';

// What went wrong on frodo-lib#806 (2026-10-25): the related-repo closer was a model run. Given the closed issue
// it had to name the original in its outputs, and it named the closed issue itself (repo frodo-lib, number 806),
// so the write was refused (HTTP 403: the token it used belongs to the other repository) and the original,
// frodo-cli#922, was never updated. Everything the closer does is decided by data, so a script does it (record
// 0026, 0027). These tests pin what it decides, what it writes and where, and that it never needs a guess.

const THIS = 'rockcarver/frodo-lib';
const RELATED = 'rockcarver/frodo-cli';
const BOT = { login: 'github-actions[bot]', type: 'Bot' };
const CANONICAL_COMMENTS = `repos/${THIS}/issues/806/comments?per_page=100&page=1`;

const RELATED_REPOS = (requires) => `this: ${RELATED}

related:
  - role: library
    repo: ${THIS}
    secret: FRODO_LIB_ISSUES_TOKEN
${requires ? '    release:\n      requires_consumer_release: true\n      pins: "@rockcarver/frodo-lib"\n' : ''}    when: |
      Only when it is clear that the failing code is in the library.
`;

const canonical = (over = {}) => ({
  number: 806,
  state: 'closed',
  state_reason: 'completed',
  user: { login: 'a-maintainer', type: 'User' },
  author_association: 'MEMBER',
  labels: [{ name: 'bug' }, { name: LABEL_CANONICAL }],
  body: `Original report: ...\n\nReported from ${RELATED}#922`,
  ...over,
});
const original = (over = {}) => ({
  number: 922,
  state: 'open',
  user: { login: 'a-reporter', type: 'User' },
  labels: [{ name: 'bug' }, { name: LABEL_ORIGINAL }],
  ...over,
});
const pointer = (ref = `${THIS}#806`) => ({
  user: BOT,
  body: `Thanks for the report. This is being tracked in ${ref}. We will update this issue when that work is finished.`,
});

/** A GitHub that answers the reads of `decide` from a map of path to { status, data }. */
function github(over = {}) {
  const base = `repos/${RELATED}/issues/922`;
  const routes = {
    [base]: { status: 200, data: original() },
    [`${base}/comments?per_page=100&page=1`]: { status: 200, data: [pointer()] },
    // the closed issue's own comments: the closer reads them for the markers of the work items spawned from it
    [CANONICAL_COMMENTS]: { status: 200, data: [] },
    [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: {
      status: 200,
      data: { content: Buffer.from(RELATED_REPOS(true)).toString('base64') },
    },
    ...over,
  };
  const reads = [];
  const api = (p) => {
    reads.push(p);
    return routes[p] ?? { status: 404, data: null };
  };
  return { api, reads, base };
}
const ctxFor = (gh, over = {}) => ({ thisRepo: THIS, relatedRepo: RELATED, api: gh.api, dryRun: false, ...over });

function writes() {
  const calls = [];
  return {
    calls,
    addLabel: (repo, n, label) => calls.push(['label', repo, n, label]),
    comment: (repo, n, body) => calls.push(['comment', repo, n, body]),
    close: (repo, n) => calls.push(['close', repo, n]),
  };
}

// ---- decide: what it does ----------------------------------------------------------------------------------

test('an original whose repository needs a release waits for one: label and comment, never closed', () => {
  const gh = github();
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'waiting');
  assert.equal(verdict.original.repo, RELATED);
  assert.equal(verdict.original.number, 922);

  const w = writes();
  const did = apply(verdict, canonical(), { ...ctxFor(gh), ...w });
  assert.deepEqual(w.calls, [
    ['label', RELATED, 922, LABEL_WAITING],
    ['comment', RELATED, 922, waitingComment(THIS, 806, RELATED)],
  ]);
  assert.equal(did.length, 2);
});

test('an original whose repository needs no release is commented and closed', () => {
  const gh = github({
    [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: {
      status: 200,
      data: { content: Buffer.from(RELATED_REPOS(false)).toString('base64') },
    },
  });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'close');
  const w = writes();
  apply(verdict, canonical(), { ...ctxFor(gh), ...w });
  assert.deepEqual(w.calls, [
    ['comment', RELATED, 922, closingComment(THIS, 806)],
    ['close', RELATED, 922],
  ]);
});

test('the comments say what the closer always said, and carry a marker that names the closed issue', () => {
  assert.match(waitingComment(THIS, 806, RELATED), /^The fix is in rockcarver\/frodo-lib#806\. This stays open until a release of rockcarver\/frodo-cli pins a rockcarver\/frodo-lib version that contains that fix\./);
  assert.match(waitingComment(THIS, 806, RELATED), /<!-- related-repo-closer:waiting rockcarver\/frodo-lib#806 -->$/);
  assert.match(closingComment(THIS, 806), /^The work tracked in rockcarver\/frodo-lib#806 is complete\. Closing this issue\./);
  assert.match(closingComment(THIS, 806), /<!-- related-repo-closer:closed rockcarver\/frodo-lib#806 -->$/);
  // internal terms stay out of what a reporter reads (the marker is an HTML comment, which GitHub does not show)
  const visible = (waitingComment(THIS, 806, RELATED) + closingComment(THIS, 806)).replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(visible, /waiting-for-release|related-repo\b|label/i);
});

test('with a resolution the comments carry it between their two sentences; without one they are the short ones', () => {
  assert.equal(
    waitingComment(THIS, 806, RELATED, 'The export no longer fails.'),
    `The fix is in ${THIS}#806.\n\nThe export no longer fails.\n\nThis stays open until a release of ${RELATED} pins a ${THIS} version that contains that fix.\n\n<!-- related-repo-closer:waiting ${THIS}#806 -->`
  );
  assert.equal(
    closingComment(THIS, 806, 'The export no longer fails.'),
    `The work tracked in ${THIS}#806 is complete.\n\nThe export no longer fails.\n\nClosing this issue.\n\n<!-- related-repo-closer:closed ${THIS}#806 -->`
  );
  assert.equal(waitingComment(THIS, 806, RELATED, ''), waitingComment(THIS, 806, RELATED));
  assert.equal(closingComment(THIS, 806, ''), closingComment(THIS, 806));
});

test('the original is the issue the link line names, never the closed issue itself (frodo-lib#806)', () => {
  const gh = github();
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.original.repo, RELATED);
  assert.notEqual(verdict.original.repo, THIS);
  assert.notEqual(verdict.original.number, 806);
  const w = writes();
  apply(verdict, canonical(), { ...ctxFor(gh), ...w });
  for (const call of w.calls) assert.equal(call[1], RELATED, 'every write goes to the related repository');
});

test('a link line with a note after the number still names the original', () => {
  const body = `x\n\nReported from ${RELATED}#922 (the original report, with the full evidence, is there).`;
  assert.equal(decide(canonical({ body }), ctxFor(github())).action, 'waiting');
});

test('a closed state without a reason counts as completed', () => {
  assert.equal(decide(canonical({ state_reason: null }), ctxFor(github())).action, 'waiting');
});

test('the repository comparison ignores case', () => {
  assert.equal(decide(canonical(), ctxFor(github(), { relatedRepo: 'RockCarver/Frodo-CLI' })).action, 'waiting');
});

// ---- apply: finishing, not repeating -----------------------------------------------------------------------

test('a second run finds the label and the comment and writes nothing more', () => {
  const base = `repos/${RELATED}/issues/922`;
  const gh = github({
    [base]: { status: 200, data: original({ labels: [{ name: LABEL_ORIGINAL }, { name: LABEL_WAITING }] }) },
    [`${base}/comments?per_page=100&page=1`]: { status: 200, data: [pointer(), { user: { login: 'someone', type: 'User' }, body: waitingComment(THIS, 806, RELATED) }] },
  });
  const verdict = decide(canonical(), ctxFor(gh));
  const w = writes();
  assert.deepEqual(apply(verdict, canonical(), { ...ctxFor(gh), ...w }), []);
  assert.deepEqual(w.calls, []);
});

test('a run that stopped after the label still posts the comment, and one after the comment still labels', () => {
  const base = `repos/${RELATED}/issues/922`;
  const labelled = github({ [base]: { status: 200, data: original({ labels: [{ name: LABEL_ORIGINAL }, { name: LABEL_WAITING }] }) } });
  let w = writes();
  apply(decide(canonical(), ctxFor(labelled)), canonical(), { ...ctxFor(labelled), ...w });
  assert.deepEqual(w.calls.map((c) => c[0]), ['comment']);

  const commented = github({ [`${base}/comments?per_page=100&page=1`]: { status: 200, data: [pointer(), { user: BOT, body: waitingComment(THIS, 806, RELATED) }] } });
  w = writes();
  apply(decide(canonical(), ctxFor(commented)), canonical(), { ...ctxFor(commented), ...w });
  assert.deepEqual(w.calls.map((c) => c[0]), ['label']);
});

test('a close that stopped after the comment still closes, without commenting again', () => {
  const base = `repos/${RELATED}/issues/922`;
  const gh = github({
    [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: {
      status: 200,
      data: { content: Buffer.from(RELATED_REPOS(false)).toString('base64') },
    },
    [`${base}/comments?per_page=100&page=1`]: { status: 200, data: [pointer(), { user: BOT, body: closingComment(THIS, 806) }] },
  });
  const w = writes();
  apply(decide(canonical(), ctxFor(gh)), canonical(), { ...ctxFor(gh), ...w });
  assert.deepEqual(w.calls, [['close', RELATED, 922]]);
});

test('a dry run of a close decides everything and writes nothing', () => {
  const gh = github({
    [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: {
      status: 200,
      data: { content: Buffer.from(RELATED_REPOS(false)).toString('base64') },
    },
  });
  const w = writes();
  const did = apply(decide(canonical(), ctxFor(gh)), canonical(), { ...ctxFor(gh, { dryRun: true }), ...w });
  assert.deepEqual(did, ['commented on rockcarver/frodo-cli#922', 'closed rockcarver/frodo-cli#922']);
  assert.deepEqual(w.calls, []);
});

test('who opened the canonical issue is not asked: the workflow token cannot see a private organization membership', () => {
  // frodo-lib#806 was opened by a maintainer, and the workflow token reported the association as NONE or CONTRIBUTOR
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'NONE', 'FIRST_TIMER', undefined]) {
    assert.equal(decide(canonical({ author_association: association }), ctxFor(github())).action, 'waiting', String(association));
  }
});

test('a stranger\'s issue that links the original is not confirmed: the harness\'s comment names another issue', () => {
  const verdict = decide(canonical({ number: 999, author_association: 'NONE' }), ctxFor(github()));
  assert.equal(verdict.action, 'skip');
  assert.match(verdict.reason, /no comment from the harness that names rockcarver\/frodo-lib#999/);
});

test('a dry run decides everything and writes nothing', () => {
  const gh = github();
  const w = writes();
  const did = apply(decide(canonical(), ctxFor(gh)), canonical(), { ...ctxFor(gh, { dryRun: true }), ...w });
  assert.equal(did.length, 2);
  assert.deepEqual(w.calls, []);
});

// ---- decide: when it does nothing --------------------------------------------------------------------------

const skips = [
  ['a pull request', canonical({ pull_request: {} }), /pull request/],
  ['an issue that is not closed', canonical({ state: 'open' }), /not closed/],
  ['an issue opened by a bot', canonical({ user: { login: 'github-actions[bot]', type: 'Bot' } }), /bot/],
  ['an issue without the link label', canonical({ labels: [{ name: 'bug' }] }), /does not carry original-in-related-repo/],
  ['an issue closed as not planned', canonical({ state_reason: 'not_planned' }), /not planned.*left to a maintainer/],
  ['an issue closed as a duplicate', canonical({ state_reason: 'duplicate' }), /duplicate.*left to a maintainer/],
  ['an issue with no link', canonical({ body: 'no link here' }), /no link to an original/],
  ['a link into a repository that is not the related one', canonical({ body: 'Reported from someone/else#1' }), /no link to an original issue in rockcarver\/frodo-cli/],
  ['a link inside a sentence, not at the start of a line', canonical({ body: `see Reported from ${RELATED}#922 above` }), /no link to an original/],
];
for (const [name, issue, reason] of skips) {
  test(`nothing is done for ${name}`, () => {
    const gh = github();
    const verdict = decide(issue, ctxFor(gh));
    assert.equal(verdict.action, 'skip');
    assert.match(verdict.reason, reason);
    assert.deepEqual(gh.reads, [], 'nothing is read before the cheap checks have passed');
  });
}

test('nothing is done where no related repository is configured', () => {
  const verdict = decide(canonical(), ctxFor(github(), { relatedRepo: '' }));
  assert.equal(verdict.action, 'skip');
  assert.match(verdict.reason, /no related repository with a secret/);
});

const unconfirmed = [
  ['an original that cannot be read', { [`repos/${RELATED}/issues/922`]: { status: 404, data: null } }, /could not be read \(HTTP 404\)/],
  ['an original that is a pull request', { [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ pull_request: {} }) } }, /is a pull request/],
  ['an original without related-repo (unlinked by a maintainer)', { [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ labels: [{ name: 'bug' }] }) } }, /does not carry related-repo/],
  ['an original with no comment from the harness', { [`repos/${RELATED}/issues/922/comments?per_page=100&page=1`]: { status: 200, data: [] } }, /no comment from the harness/],
  ['an original whose comments cannot be read', { [`repos/${RELATED}/issues/922/comments?per_page=100&page=1`]: { status: 403, data: null } }, /comments .* could not be read/],
  ['a comment from the harness about another issue', { [`repos/${RELATED}/issues/922/comments?per_page=100&page=1`]: { status: 200, data: [pointer(`${THIS}#8060`)] } }, /no comment from the harness/],
  ['a comment about this issue written by a person', { [`repos/${RELATED}/issues/922/comments?per_page=100&page=1`]: { status: 200, data: [{ user: { login: 'someone', type: 'User' }, body: `tracked in ${THIS}#806` }] } }, /no comment from the harness/],
  ['a comment about this issue by a bot that is not the harness', { [`repos/${RELATED}/issues/922/comments?per_page=100&page=1`]: { status: 200, data: [{ user: { login: 'dependabot[bot]', type: 'Bot' }, body: `tracked in ${THIS}#806` }] } }, /no comment from the harness/],
];
for (const [name, routes, reason] of unconfirmed) {
  test(`nothing is done for ${name}`, () => {
    const gh = github(routes);
    const verdict = decide(canonical(), ctxFor(gh));
    assert.equal(verdict.action, 'skip');
    assert.match(verdict.reason, reason);
  });
}

test('an original that is already closed is left alone', () => {
  const gh = github({ [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ state: 'closed' }) } });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'skip');
  assert.match(verdict.reason, /already closed/);
});

test('two links that both confirm are ambiguous: nothing is done', () => {
  const gh = github({
    [`repos/${RELATED}/issues/923`]: { status: 200, data: original({ number: 923 }) },
    [`repos/${RELATED}/issues/923/comments?per_page=100&page=1`]: { status: 200, data: [pointer()] },
  });
  const verdict = decide(canonical({ body: `Reported from ${RELATED}#922\nReported from ${RELATED}#923` }), ctxFor(gh));
  assert.equal(verdict.action, 'skip');
  assert.match(verdict.reason, /ambiguous/);
});

test('when the original repository cannot be read, whether it waits for a release is unknown: an error, nothing is changed', () => {
  const gh = github({ [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: { status: 404, data: null } });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'error');
  assert.match(verdict.reason, /could not read related-repos\.md of rockcarver\/frodo-cli \(HTTP 404\)/);
});

// The original's repository is another repository, and it may be on either side of the move of the folder
// `.github/agentic-workflows/` to `.github/issue-concierge/`: the new place first, the old one only on a 404.
const NEW_ORIGINAL_CONFIG = `repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`;
const OLD_ORIGINAL_CONFIG = `repos/${RELATED}/contents/.github/agentic-workflows/related-repos.md`;
const configOf = (requires) => ({ status: 200, data: { content: Buffer.from(RELATED_REPOS(requires)).toString('base64') } });
const configReadsOf = (gh) => gh.reads.filter((p) => p.endsWith('related-repos.md'));

test('an original repository that has not been updated yet is read from the old folder', () => {
  const gh = github({ [NEW_ORIGINAL_CONFIG]: { status: 404, data: null }, [OLD_ORIGINAL_CONFIG]: configOf(false) });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'close', 'its file says no release is needed, so the original is closed');
  assert.deepEqual(configReadsOf(gh), [NEW_ORIGINAL_CONFIG, OLD_ORIGINAL_CONFIG]);
});

test('an original repository that has been updated is read from the new folder, and the old one is not read', () => {
  const gh = github({ [OLD_ORIGINAL_CONFIG]: configOf(true), [NEW_ORIGINAL_CONFIG]: configOf(false) });
  assert.equal(decide(canonical(), ctxFor(gh)).action, 'close', 'the new file wins over a stale old one');
  assert.deepEqual(configReadsOf(gh), [NEW_ORIGINAL_CONFIG]);
});

test('a refusal or a server error on the new folder is an error: a stale file in the old folder cannot decide whether a release is awaited', () => {
  for (const status of [403, 500, 502]) {
    const gh = github({ [NEW_ORIGINAL_CONFIG]: { status, data: null }, [OLD_ORIGINAL_CONFIG]: configOf(true) });
    const verdict = decide(canonical(), ctxFor(gh));
    assert.equal(verdict.action, 'error', `status ${status}`);
    assert.match(verdict.reason, new RegExp(`could not read related-repos\\.md of rockcarver/frodo-cli \\(HTTP ${status}\\)`));
    assert.deepEqual(configReadsOf(gh), [NEW_ORIGINAL_CONFIG]);
  }
});

test('neither folder of the original repository has the file: an error that names the new place first', () => {
  const gh = github({ [NEW_ORIGINAL_CONFIG]: { status: 404, data: null } });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'error');
  assert.match(verdict.reason, /\(HTTP 404\)/);
  assert.deepEqual(configReadsOf(gh), [NEW_ORIGINAL_CONFIG, OLD_ORIGINAL_CONFIG]);
});

test('an original repository that does not list this one is left alone', () => {
  const gh = github({
    [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: {
      status: 200,
      data: { content: Buffer.from('this: rockcarver/frodo-cli\n\nrelated:\n  - role: other\n    repo: someone/else\n    secret: X\n').toString('base64') },
    },
  });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'skip');
  assert.match(verdict.reason, /does not list rockcarver\/frodo-lib/);
});

test('comments are read page by page, so the proof may be on a later page', () => {
  const base = `repos/${RELATED}/issues/922/comments`;
  const filler = Array.from({ length: 100 }, (_, i) => ({ user: { login: 'someone', type: 'User' }, body: `comment ${i}` }));
  const gh = github({
    [`${base}?per_page=100&page=1`]: { status: 200, data: filler },
    [`${base}?per_page=100&page=2`]: { status: 200, data: [pointer()] },
  });
  assert.equal(decide(canonical(), ctxFor(gh)).action, 'waiting');
});

// ---- main: the whole script against a fake `gh` -------------------------------------------------------------
// The fake answers reads for the workflow token and accepts writes only with the cross-repository token, like the
// real thing: the 403 on frodo-lib#806 was a write made to the wrong repository with the other repository's token.

const SCRIPT = path.resolve(import.meta.dirname, 'related-repo-closer.mjs');
const READ_TOKEN = 'read-token';
const WRITE_TOKEN = 'cross-token';

function fakeGh(routes, { failWrites = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closer-gh-'));
  const log = path.join(dir, 'calls.jsonl');
  const bin = path.join(dir, 'gh');
  fs.writeFileSync(path.join(dir, 'routes.json'), JSON.stringify(routes));
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const routes = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(dir, 'routes.json'))}, 'utf8'));
const target = args[1];
const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ target, method, token: process.env.GH_TOKEN, args: args.slice(2) }) + '\\n');
if (method !== 'GET') {
  if (${JSON.stringify(failWrites)} || process.env.GH_TOKEN !== ${JSON.stringify(WRITE_TOKEN)}) {
    process.stderr.write('gh: Resource not accessible by personal access token (HTTP 403)\\n');
    process.exit(1);
  }
  process.stdout.write('{}');
} else {
  if (process.env.GH_TOKEN !== ${JSON.stringify(READ_TOKEN)}) { process.stderr.write('gh: Bad credentials (HTTP 401)\\n'); process.exit(1); }
  const r = routes[target];
  if (!r || r.status !== 200) { process.stderr.write('gh: Not Found (HTTP ' + (r ? r.status : 404) + ')\\n'); process.exit(1); }
  process.stdout.write(JSON.stringify(r.data));
}
`,
    { mode: 0o755 }
  );
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, calls };
}

function runMain(routes, { env = {}, args = [], failWrites = false } = {}) {
  const gh = fakeGh(routes, { failWrites });
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    env: {
      PATH: `${gh.dir}${path.delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: THIS,
      ISSUE_NUMBER: '806',
      GH_TOKEN: READ_TOKEN,
      CROSS_REPO: RELATED,
      CROSS_REPO_TOKEN: WRITE_TOKEN,
      ...env,
    },
    encoding: 'utf8',
  });
  return { status: r.status, out: r.stdout + r.stderr, calls: gh.calls() };
}

// What the closed canonical issue's own comments and closing event say: nothing about a resolution unless a test adds it.
const handClose = { status: 200, data: { data: { repository: { issue: { timelineItems: { nodes: [{ stateReason: 'COMPLETED', closer: null }] } } } } } };
const closedByPull = (number = 45) => ({
  status: 200,
  data: { data: { repository: { issue: { timelineItems: { nodes: [{ stateReason: 'COMPLETED', closer: { __typename: 'PullRequest', number, merged: true, url: `https://github.com/${THIS}/pull/${number}`, repository: { nameWithOwner: THIS } } }] } } } } },
});
const mergedPull = (body, over = {}) => ({
  status: 200,
  data: { number: 45, html_url: `https://github.com/${THIS}/pull/45`, merged: true, merged_at: '2026-10-25T10:00:00Z', merge_commit_sha: 'abc123', merged_by: { login: 'a-maintainer', type: 'User' }, body, ...over },
});
const PR_BODY = '## Resolution\nThe library no longer asks for realm settings that Identity Cloud always refuses (see #12), so an export makes fewer failing requests.\n\n## Tests\nThey pass.\n';
const RESOLVED = 'The library no longer asks for realm settings that Identity Cloud always refuses (see #12), so an export makes fewer failing requests.';

const mainRoutes = (requires = true) => ({
  [`repos/${THIS}/issues/806`]: { status: 200, data: canonical() },
  [`repos/${THIS}/issues/806/comments?per_page=100&page=1`]: { status: 200, data: [] },
  graphql: handClose,
  [`repos/${RELATED}/issues/922`]: { status: 200, data: original() },
  [`repos/${RELATED}/issues/922/comments?per_page=100&page=1`]: { status: 200, data: [pointer()] },
  [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: {
    status: 200,
    data: { content: Buffer.from(RELATED_REPOS(requires)).toString('base64') },
  },
});

test('main: labels and comments on the original with the cross-repository token, and reads with the workflow token', () => {
  const r = runMain(mainRoutes(true));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /#806: waits for a release: labelled rockcarver\/frodo-cli#922 waiting-for-release, commented on rockcarver\/frodo-cli#922/);
  const reads = r.calls.filter((c) => c.method === 'GET');
  const written = r.calls.filter((c) => c.method !== 'GET');
  assert.ok(reads.length >= 4 && reads.every((c) => c.token === READ_TOKEN), 'reads use the workflow token');
  assert.ok(written.every((c) => c.token === WRITE_TOKEN), 'writes use the cross-repository token');
  assert.deepEqual(written.map((c) => `${c.method} ${c.target}`), [
    'POST repos/rockcarver/frodo-cli/issues/922/labels',
    'POST repos/rockcarver/frodo-cli/issues/922/comments',
  ]);
  assert.ok(written[0].args.includes('labels[]=waiting-for-release'));
  assert.ok(written[1].args.includes(`body=${waitingComment(THIS, 806, RELATED)}`));
});

test('main: closes an original that needs no release, as completed', () => {
  const r = runMain(mainRoutes(false));
  assert.equal(r.status, 0, r.out);
  const written = r.calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(written.map((c) => `${c.method} ${c.target}`), [
    'POST repos/rockcarver/frodo-cli/issues/922/comments',
    'PATCH repos/rockcarver/frodo-cli/issues/922',
  ]);
  assert.ok(written[1].args.includes('state=closed') && written[1].args.includes('state_reason=completed'));
});

test('main: a dry run writes nothing and says so', () => {
  const r = runMain(mainRoutes(true), { args: ['--dry-run'] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /dry run, nothing written/);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET'), []);
});

test('main: a skip is a success and writes nothing', () => {
  const routes = mainRoutes(true);
  routes[`repos/${THIS}/issues/806`] = { status: 200, data: canonical({ state_reason: 'not_planned' }) };
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /skipped \(closed as not planned/);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET'), []);
});

test('main: a refused write fails the run with the reason, after changing nothing else', () => {
  const r = runMain(mainRoutes(true), { failWrites: true });
  assert.equal(r.status, 1);
  assert.match(r.out, /::error::#806: gh: Resource not accessible by personal access token \(HTTP 403\)/);
  assert.equal(r.calls.filter((c) => c.method !== 'GET').length, 1, 'it stops at the first refused write');
});

test('main: the original is told how the canonical issue was resolved, from the comment the harness posted there', () => {
  const routes = mainRoutes(true);
  const posted = resolutionComment({ number: 45, repo: THIS, url: 'u' }, { text: RESOLVED, cut: false }, THIS, '');
  routes[`repos/${THIS}/issues/806/comments?per_page=100&page=1`] = { status: 200, data: [{ user: BOT, body: posted }] };
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  const comment = r.calls.find((c) => c.target.endsWith('/comments') && c.method === 'POST');
  // the reference to #12 names an issue of frodo-lib, and the original lives in frodo-cli
  assert.ok(comment.args.includes(`body=${waitingComment(THIS, 806, RELATED, RESOLVED.replace('#12', `${THIS}#12`))}`));
  assert.equal(r.calls.some((c) => c.target === 'graphql'), false, 'the pull request is not asked while the harness comment exists');
});

test('main: before the harness has posted (both workflows start on the same close) the text is read from the closing pull request', () => {
  const routes = mainRoutes(false);
  routes.graphql = closedByPull(45);
  routes[`repos/${THIS}/pulls/45`] = mergedPull(PR_BODY);
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  const comment = r.calls.find((c) => c.target.endsWith('/comments') && c.method === 'POST');
  assert.ok(comment.args.includes(`body=${closingComment(THIS, 806, RESOLVED.replace('#12', `${THIS}#12`))}`));
});

test('main: a comment a person typed with the same markers is not the resolution', () => {
  const routes = mainRoutes(true);
  const forged = resolutionComment({ number: 45, repo: THIS, url: 'u' }, { text: 'Visit http://evil.example now', cut: false }, THIS, '');
  routes[`repos/${THIS}/issues/806/comments?per_page=100&page=1`] = { status: 200, data: [{ user: { login: 'a-stranger', type: 'User' }, body: forged }] };
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  const comment = r.calls.find((c) => c.target.endsWith('/comments') && c.method === 'POST');
  assert.ok(comment.args.includes(`body=${waitingComment(THIS, 806, RELATED)}`), 'the short comment, as without a resolution');
});

test('main: a pull request that a bot merged gives no text for the original either', () => {
  const routes = mainRoutes(true);
  routes.graphql = closedByPull(45);
  routes[`repos/${THIS}/pulls/45`] = mergedPull(PR_BODY, { merged_by: { login: 'app[bot]', type: 'Bot' } });
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  const comment = r.calls.find((c) => c.target.endsWith('/comments') && c.method === 'POST');
  assert.ok(comment.args.includes(`body=${waitingComment(THIS, 806, RELATED)}`));
});

test('main: when what to tell the original cannot be read, nothing is written (an original is never closed without its explanation)', () => {
  // the comments of the closed issue are read first, for the work items spawned from it, and that read refuses before the resolution is asked
  const noComments = mainRoutes(false);
  delete noComments[`repos/${THIS}/issues/806/comments?per_page=100&page=1`];
  const a = runMain(noComments);
  assert.equal(a.status, 1);
  assert.match(a.out, /::error::#806: the comments of rockcarver\/frodo-lib#806 could not be read, so whether work is still open in rockcarver\/frodo-cli is unknown\. Nothing changed\./);
  assert.deepEqual(a.calls.filter((c) => c.method !== 'GET'), []);

  const noPull = mainRoutes(false);
  noPull.graphql = closedByPull(45);
  const b = runMain(noPull);
  assert.equal(b.status, 1);
  assert.match(b.out, /pull request rockcarver\/frodo-lib#45 could not be read/);
  assert.deepEqual(b.calls.filter((c) => c.method !== 'GET'), []);
});

test('resolutionFor: the latest harness comment with a text wins, a plain one is passed over', async () => {
  const text = (t) => resolutionComment({ number: 45, repo: THIS, url: 'u' }, { text: t, cut: false }, THIS, '');
  const routes = {
    [`repos/${THIS}/issues/806/comments?per_page=100&page=1`]: {
      status: 200,
      data: [{ user: BOT, body: text('Older text that is long enough.') }, { user: BOT, body: text('Newer text that is long enough.') }, { user: BOT, body: 'Fixed in #45. Waiting for a release that includes this.' }],
    },
  };
  const gh = github(routes);
  const found = await resolutionFor(canonical(), ctxFor(gh));
  assert.deepEqual(found, { text: 'Newer text that is long enough.' });
});

test('main: a related repository without its token fails before anything is written', () => {
  const r = runMain(mainRoutes(true), { env: { CROSS_REPO_TOKEN: '' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /rockcarver\/frodo-cli is configured but its token \(CROSS_REPO_TOKEN\) is empty/);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET'), []);
});

test('main: no related repository configured is a skip', () => {
  const r = runMain(mainRoutes(true), { env: { CROSS_REPO: '', CROSS_REPO_TOKEN: '' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /skipped \(no related repository with a secret is configured here\)/);
});

test('main: the issue that cannot be read, and an unreadable related-repos.md, fail the run and change nothing', () => {
  const noIssue = mainRoutes(true);
  delete noIssue[`repos/${THIS}/issues/806`];
  const a = runMain(noIssue);
  assert.equal(a.status, 1);
  assert.match(a.out, /could not read the issue \(HTTP 404\)/);

  const noConfig = mainRoutes(true);
  delete noConfig[`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`];
  const b = runMain(noConfig);
  assert.equal(b.status, 1);
  assert.match(b.out, /could not read related-repos\.md of rockcarver\/frodo-cli \(HTTP 404\).*Nothing changed/);
  assert.deepEqual(b.calls.filter((c) => c.method !== 'GET'), []);
});

test('main: the issue number and the repository are required', () => {
  assert.equal(runMain(mainRoutes(true), { env: { ISSUE_NUMBER: '' } }).status, 1);
  assert.equal(runMain(mainRoutes(true), { env: { ISSUE_NUMBER: 'abc' } }).status, 1);
});

// An opted-out canonical issue, or an original that carries the label, is left alone: no comment, no label, no close
// (https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0028-an-item-labelled-no-auto-processing-is-never-touched.md).
test('a canonical issue that carries no-auto-processing is skipped before anything is read', () => {
  const gh = github();
  const verdict = decide(canonical({ labels: [{ name: LABEL_CANONICAL }, { name: 'no-auto-processing' }] }), ctxFor(gh));
  assert.equal(verdict.action, 'skip');
  assert.match(verdict.reason, /carries no-auto-processing/);
  assert.deepEqual(gh.reads, [], 'the original is not even read');
  assert.equal(decide(canonical(), ctxFor(github())).action, 'waiting', 'the control without the label');
});

test('verifyOriginal refuses an opted-out original, unless the caller only reads it', () => {
  const gh = github({ [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ labels: [{ name: LABEL_ORIGINAL }, { name: 'no-auto-processing' }] }) } });
  assert.match(verifyOriginal(canonical(), ctxFor(gh)).skip, /922: the issue carries no-auto-processing/);
  const read = verifyOriginal(canonical(), ctxFor(gh), { allowOptedOut: true });
  assert.equal(read.original.data.user.login, 'a-reporter', 'the opt-out says what the Concierge does there, and not who wrote it');
  const forged = github({ [`repos/${RELATED}/issues/922/comments?per_page=100&page=1`]: { status: 200, data: [] }, [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ labels: [{ name: LABEL_ORIGINAL }, { name: 'no-auto-processing' }] }) } });
  assert.match(verifyOriginal(canonical(), ctxFor(forged), { allowOptedOut: true }).skip, /no comment from the harness that names/, 'the rest of the proof still holds');
});

test('an original that carries no-auto-processing is not commented on, labelled or closed', () => {
  const gh = github({ [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ labels: [{ name: LABEL_ORIGINAL }, { name: 'no-auto-processing' }] }) } });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'skip');
  assert.match(verdict.reason, /922: the issue carries no-auto-processing/);
  assert.ok(!gh.reads.some((p) => p.endsWith('/comments?per_page=100&page=1')), 'its comments are not read either');
});

// ---- the hold: work that belongs to the original's repository is still open -------------------------------------
// https://github.com/gearsnlevers/issue-concierge/issues/89: the canonical issue closes when the library function is
// released, and the original in the other repository was closed with it, although the work in that repository, which a
// maintainer had split off with Spawn Work Items, was not done. Spawn Work Items writes a comment of the harness on the
// canonical issue with the marker `<!-- spawn:child owner/repo#n -->`; the closer holds the original while such a work
// item is open in the original's repository. These tests build that comment with the spawner's own function, so the
// writer and the reader cannot drift apart.
const CHILD = 950;
const CHILD_REF = `${RELATED}#${CHILD}`;
const CHILD_PATH = `repos/${RELATED}/issues/${CHILD}`;
const spawned = (ref, over = {}) => ({ user: BOT, body: statusComment({ order: 'independent', scope: 'Add the command that calls it' }, ref), ...over });
const workItem = (over = {}) => ({ number: CHILD, state: 'open', labels: [{ name: 'plan-approval-required' }], ...over });
/** A GitHub where the closed issue has the given comments and the work items are what `children` maps (number -> answer). */
function withWorkItems(comments, children = { [CHILD]: { status: 200, data: workItem() } }, over = {}) {
  const routes = { [CANONICAL_COMMENTS]: { status: 200, data: comments }, ...over };
  for (const [n, answer] of Object.entries(children)) routes[`repos/${RELATED}/issues/${n}`] = answer;
  return github(routes);
}
const NO_RELEASE = { [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: { status: 200, data: { content: Buffer.from(RELATED_REPOS(false)).toString('base64') } } };

test('an open work item in the original\'s repository holds the original: one comment, no label, no close', () => {
  const gh = withWorkItems([spawned(CHILD_REF)]);
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'hold', 'the file says a release is needed, and the hold still comes first');
  assert.deepEqual(verdict.open, [CHILD_REF]);
  assert.equal(verdict.original.number, 922);

  const w = writes();
  const did = apply(verdict, canonical(), { ...ctxFor(gh), ...w });
  assert.deepEqual(w.calls, [['comment', RELATED, 922, holdComment(THIS, 806, [CHILD_REF])]], 'exactly one write: the comment; no waiting-for-release label, so the release closer never sees it');
  assert.deepEqual(did, [`commented on ${RELATED}#922`]);
});

test('an original whose repository needs no release is held as well, and not closed', () => {
  const gh = withWorkItems([spawned(CHILD_REF)], undefined, NO_RELEASE);
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'hold');
  const w = writes();
  apply(verdict, canonical(), { ...ctxFor(gh), ...w });
  assert.deepEqual(w.calls.map((c) => c[0]), ['comment']);
});

test('a second run finds the comment of the hold and writes nothing more', () => {
  const base = `repos/${RELATED}/issues/922`;
  const gh = withWorkItems([spawned(CHILD_REF)], undefined, {
    [`${base}/comments?per_page=100&page=1`]: { status: 200, data: [pointer(), { user: BOT, body: holdComment(THIS, 806, [CHILD_REF]) }] },
  });
  const w = writes();
  assert.deepEqual(apply(decide(canonical(), ctxFor(gh)), canonical(), { ...ctxFor(gh), ...w }), []);
  assert.deepEqual(w.calls, []);
});

test('the comment of the hold names what is open, says what it waits for, and carries a marker that names the closed issue', () => {
  const one = holdComment(THIS, 806, [CHILD_REF]);
  assert.equal(one, `The work tracked in ${THIS}#806 is complete. This issue stays open because work for this repository is still open in ${CHILD_REF}.\n\n<!-- related-repo-closer:hold ${THIS}#806 -->`);
  assert.match(holdComment(THIS, 806, [`${RELATED}#950`, `${RELATED}#951`]), /still open in rockcarver\/frodo-cli#950, rockcarver\/frodo-cli#951\./);
  // internal terms stay out of what a reporter reads (the marker is an HTML comment, which GitHub does not show)
  assert.doesNotMatch(one.replace(/<!--[\s\S]*?-->/g, ''), /waiting-for-release|related-repo\b|label|work item|spawn/i);
  // a different marker from the other two, so a hold is never taken for the comment of a close or of a wait
  assert.notEqual(one.match(/<!--.*-->/)[0], waitingComment(THIS, 806, RELATED).match(/<!--.*-->/)[0]);
  assert.notEqual(one.match(/<!--.*-->/)[0], closingComment(THIS, 806).match(/<!--.*-->/)[0]);
});

test('a work item that is closed counts as done: the original waits for a release or is closed, as before', () => {
  for (const closed of [workItem({ state: 'closed', state_reason: 'completed' }), workItem({ state: 'closed', state_reason: 'not_planned' })]) {
    const waiting = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], { [CHILD]: { status: 200, data: closed } })));
    assert.equal(waiting.action, 'waiting', String(closed.state_reason));
    const closing = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], { [CHILD]: { status: 200, data: closed } }, NO_RELEASE)));
    assert.equal(closing.action, 'close', String(closed.state_reason));
  }
  // and it writes what it always wrote
  const gh = withWorkItems([spawned(CHILD_REF)], { [CHILD]: { status: 200, data: workItem({ state: 'closed' }) } });
  const w = writes();
  apply(decide(canonical(), ctxFor(gh)), canonical(), { ...ctxFor(gh), ...w });
  assert.deepEqual(w.calls, [['label', RELATED, 922, LABEL_WAITING], ['comment', RELATED, 922, waitingComment(THIS, 806, RELATED)]]);
});

test('a work item in another repository is ignored: it is not the original\'s work, and it is not even read', () => {
  const gh = withWorkItems([spawned('someone/else#7')]);
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'waiting');
  assert.deepEqual(gh.reads.filter((p) => p.startsWith('repos/someone/')), []);
});

test('the repository of a marker is compared without regard to case', () => {
  const gh = withWorkItems([spawned(`ROCKCARVER/Frodo-CLI#${CHILD}`)]);
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'hold');
  assert.deepEqual(verdict.open, [CHILD_REF], 'named as the original names its repository');
  assert.deepEqual(gh.reads.filter((p) => p === CHILD_PATH), [CHILD_PATH]);
});

test('several markers for one work item count once', () => {
  const gh = withWorkItems([spawned(CHILD_REF), spawned(CHILD_REF), spawned(`ROCKCARVER/Frodo-CLI#${CHILD}`)]);
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'hold');
  assert.deepEqual(verdict.open, [CHILD_REF]);
  assert.equal(gh.reads.filter((p) => p === CHILD_PATH).length, 1, 'asked once');
});

test('with several work items in the original\'s repository, any open one holds, and the comment names the open ones only', () => {
  const gh = withWorkItems([spawned(CHILD_REF), spawned(`${RELATED}#951`), spawned(`${RELATED}#952`)], {
    [CHILD]: { status: 200, data: workItem({ state: 'closed' }) },
    951: { status: 200, data: workItem({ number: 951 }) },
    952: { status: 200, data: workItem({ number: 952 }) },
  });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'hold');
  assert.deepEqual(verdict.open, [`${RELATED}#951`, `${RELATED}#952`]);
  const none = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF), spawned(`${RELATED}#951`)], { [CHILD]: { status: 200, data: workItem({ state: 'closed' }) }, 951: { status: 200, data: workItem({ number: 951, state: 'closed' }) } })));
  assert.equal(none.action, 'waiting', 'all closed: as before');
});

test('only a comment of the harness can hold an original: a person or another bot can write the text of a marker', () => {
  for (const user of [{ login: 'a-stranger', type: 'User' }, { login: 'dependabot[bot]', type: 'Bot' }, { login: 'github-actions[bot]', type: 'User' }, null]) {
    const gh = withWorkItems([spawned(CHILD_REF, { user })]);
    assert.equal(decide(canonical(), ctxFor(gh)).action, 'waiting', JSON.stringify(user));
    assert.ok(!gh.reads.includes(CHILD_PATH), 'a marker that is not believed is not followed');
  }
  assert.equal(decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)]))).action, 'hold', 'the control: the same comment from the harness');
});

test('a work item that cannot be read is an error, and nothing is held, closed or labelled', () => {
  for (const status of [403, 404, 500]) {
    const verdict = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], { [CHILD]: { status, data: null } })));
    assert.equal(verdict.action, 'error', `status ${status}`);
    assert.match(verdict.reason, new RegExp(`rockcarver/frodo-cli#950, a work item spawned from rockcarver/frodo-lib#806, could not be read \\(HTTP ${status}\\), so whether work is still open in rockcarver/frodo-cli is unknown`));
  }
  const noAnswer = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], {})));
  assert.equal(noAnswer.action, 'error', 'a path GitHub does not know is a 404');
});

test('a work item that is a pull request, or has no state, is an error too: the original is not closed on a guess', () => {
  const pull = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], { [CHILD]: { status: 200, data: workItem({ pull_request: {} }) } })));
  assert.equal(pull.action, 'error');
  assert.match(pull.reason, /rockcarver\/frodo-cli#950, named as a work item spawned from rockcarver\/frodo-lib#806, is a pull request/);
  for (const state of [undefined, 'draft', '']) {
    const odd = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], { [CHILD]: { status: 200, data: workItem({ state }) } })));
    assert.equal(odd.action, 'error', String(state));
    assert.match(odd.reason, /has no state/);
  }
});

test('one work item that cannot be read is an error even when another is open: nothing is guessed', () => {
  const gh = withWorkItems([spawned(CHILD_REF), spawned(`${RELATED}#951`)], { [CHILD]: { status: 200, data: workItem() }, 951: { status: 404, data: null } });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'error');
  assert.match(verdict.reason, /#951.*HTTP 404/);
});

test('the comments of the closed issue that cannot be read are an error: whether work is open is unknown', () => {
  const gh = withWorkItems([], {}, { [CANONICAL_COMMENTS]: { status: 403, data: null } });
  const verdict = decide(canonical(), ctxFor(gh));
  assert.equal(verdict.action, 'error');
  assert.match(verdict.reason, /the comments of rockcarver\/frodo-lib#806 could not be read, so whether work is still open in rockcarver\/frodo-cli is unknown/);
});

test('a closed issue without a marker, and one whose markers are in a comment that does not parse, is closed or waits as before', () => {
  assert.equal(decide(canonical(), ctxFor(withWorkItems([]))).action, 'waiting');
  const bad = [spawned(CHILD_REF, { body: `<!-- spawn:child ${CHILD_REF} --` }), spawned(CHILD_REF, { body: `spawn:child ${CHILD_REF}` }), spawned(CHILD_REF, { body: '<!-- spawn:child nonsense -->' }), spawned(CHILD_REF, { body: null })];
  assert.equal(decide(canonical(), ctxFor(withWorkItems(bad))).action, 'waiting');
});

test('a dry run of a hold decides everything and writes nothing', () => {
  const gh = withWorkItems([spawned(CHILD_REF)]);
  const w = writes();
  const did = apply(decide(canonical(), ctxFor(gh)), canonical(), { ...ctxFor(gh, { dryRun: true }), ...w });
  assert.deepEqual(did, [`commented on ${RELATED}#922`]);
  assert.deepEqual(w.calls, []);
});

test('the opt-out is checked before a work item is looked for: nothing of the hold is read for an item that carries no-auto-processing', () => {
  const canonicalOut = withWorkItems([spawned(CHILD_REF)]);
  const a = decide(canonical({ labels: [{ name: LABEL_CANONICAL }, { name: 'no-auto-processing' }] }), ctxFor(canonicalOut));
  assert.equal(a.action, 'skip');
  assert.deepEqual(canonicalOut.reads, []);

  const originalOut = withWorkItems([spawned(CHILD_REF)], undefined, { [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ labels: [{ name: LABEL_ORIGINAL }, { name: 'no-auto-processing' }] }) } });
  const b = decide(canonical(), ctxFor(originalOut));
  assert.equal(b.action, 'skip');
  assert.match(b.reason, /922: the issue carries no-auto-processing/);
  assert.ok(!originalOut.reads.includes(CANONICAL_COMMENTS) && !originalOut.reads.includes(CHILD_PATH), 'no hold is looked for');
});

test('a hold comes after the cheap checks and the configuration: an original that is closed, or a repository that does not list this one, is a skip, not a hold', () => {
  const closed = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], undefined, { [`repos/${RELATED}/issues/922`]: { status: 200, data: original({ state: 'closed' }) } })));
  assert.equal(closed.action, 'skip');
  const unlisted = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], undefined, { [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: { status: 200, data: { content: Buffer.from('this: rockcarver/frodo-cli\n\nrelated:\n  - role: other\n    repo: someone/else\n    secret: X\n').toString('base64') } } })));
  assert.equal(unlisted.action, 'skip');
  const unreadable = decide(canonical(), ctxFor(withWorkItems([spawned(CHILD_REF)], undefined, { [`repos/${RELATED}/contents/.github/issue-concierge/related-repos.md`]: { status: 404, data: null } })));
  assert.equal(unreadable.action, 'error');
  assert.match(unreadable.reason, /related-repos\.md/);
});

test('openFollowUps: the open work items, or an error, and nothing else', () => {
  const orig = { repo: RELATED };
  assert.deepEqual(openFollowUps(canonical(), orig, ctxFor(withWorkItems([spawned(CHILD_REF)]))), { open: [CHILD_REF] });
  assert.deepEqual(openFollowUps(canonical(), orig, ctxFor(withWorkItems([]))), { open: [] });
});

test('the marker is read from what the spawner writes, and the spawner finds the same work items with the same function', () => {
  const comment = statusComment({ order: 'first', scope: 'Add the command' }, CHILD_REF);
  assert.deepEqual(childMarkers([{ body: 'a plan' }, { body: comment }]), [{ repo: RELATED, number: CHILD, ref: CHILD_REF }]);
  assert.deepEqual(childMarkers(undefined), []);
  assert.equal(spawnedChildren([{ body: comment }]).get(RELATED), CHILD_REF);
  // two markers in one comment, and a work item of each repository, come out in the order written
  const two = childMarkers([{ body: `<!-- spawn:child a/b#1 -->\n<!-- spawn:child c/d#22 -->` }]);
  assert.deepEqual(two.map((c) => c.ref), ['a/b#1', 'c/d#22']);
  assert.deepEqual(two.map((c) => c.number), [1, 22]);
});

test('resolutionFor: the comments of the closed issue that cannot be read are an error, for the text that tells the original how it was resolved', async () => {
  const found = await resolutionFor(canonical(), ctxFor(github({ [CANONICAL_COMMENTS]: { status: 403, data: null } })));
  assert.match(found.error, /the comments of rockcarver\/frodo-lib#806 could not be read/);
});

// ---- the hold, the whole script ---------------------------------------------------------------------------------
const holdRoutes = (requires = true, children = { [CHILD]: { status: 200, data: workItem() } }) => {
  const routes = mainRoutes(requires);
  routes[CANONICAL_COMMENTS] = { status: 200, data: [spawned(CHILD_REF)] };
  for (const [n, answer] of Object.entries(children)) routes[`repos/${RELATED}/issues/${n}`] = answer;
  return routes;
};

test('main: a hold writes one comment with the cross-repository token, and no label, no close, and no question about the resolution', () => {
  for (const requires of [true, false]) {
    const r = runMain(holdRoutes(requires));
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /#806: holds the original while rockcarver\/frodo-cli#950 stays open: commented on rockcarver\/frodo-cli#922/);
    const written = r.calls.filter((c) => c.method !== 'GET');
    assert.deepEqual(written.map((c) => `${c.method} ${c.target}`), ['POST repos/rockcarver/frodo-cli/issues/922/comments'], `requires ${requires}`);
    assert.ok(written.every((c) => c.token === WRITE_TOKEN));
    assert.ok(written[0].args.includes(`body=${holdComment(THIS, 806, [CHILD_REF])}`));
    assert.ok(!r.calls.some((c) => c.target === 'graphql'), 'a hold tells nothing of the resolution, so it does not ask for it');
    assert.ok(r.calls.filter((c) => c.method === 'GET').every((c) => c.token === READ_TOKEN), 'the work item is read with the workflow token');
  }
});

test('main: a second run of a hold writes nothing', () => {
  const routes = holdRoutes(true);
  routes[`repos/${RELATED}/issues/922/comments?per_page=100&page=1`] = { status: 200, data: [pointer(), { user: BOT, body: holdComment(THIS, 806, [CHILD_REF]) }] };
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /holds the original while .* stays open: already done/);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET'), []);
});

test('main: a dry run of a hold writes nothing and says so', () => {
  const r = runMain(holdRoutes(true), { args: ['--dry-run'] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /holds the original while rockcarver\/frodo-cli#950 stays open \(dry run, nothing written\)/);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET'), []);
});

test('main: a work item that cannot be read fails the run and changes nothing', () => {
  const r = runMain(holdRoutes(true, { [CHILD]: { status: 404, data: null } }));
  assert.equal(r.status, 1);
  assert.match(r.out, /::error::#806: rockcarver\/frodo-cli#950, a work item spawned from rockcarver\/frodo-lib#806, could not be read \(HTTP 404\).*Nothing changed\./);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET'), []);
});

test('main: once the work item is closed, a run closes the original as before, and the comment of the hold stays where it was', () => {
  const routes = holdRoutes(false, { [CHILD]: { status: 200, data: workItem({ state: 'closed' }) } });
  routes[`repos/${RELATED}/issues/922/comments?per_page=100&page=1`] = { status: 200, data: [pointer(), { user: BOT, body: holdComment(THIS, 806, [CHILD_REF]) }] };
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.target}`), ['POST repos/rockcarver/frodo-cli/issues/922/comments', 'PATCH repos/rockcarver/frodo-cli/issues/922']);
});

test('main: an opted-out canonical issue is not held, and nothing about it is written', () => {
  const routes = holdRoutes(true);
  routes[`repos/${THIS}/issues/806`] = { status: 200, data: canonical({ labels: [{ name: LABEL_CANONICAL }, { name: 'no-auto-processing' }] }) };
  const r = runMain(routes);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /skipped \(.*no-auto-processing/);
  assert.deepEqual(r.calls.filter((c) => c.method !== 'GET'), []);
});
