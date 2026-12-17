import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDecisions, checkDeployment, checkGuidance, checkLegacyFolder, checkPullRequestTarget, checkTemplates, DECISIONS_DIRS, GUIDANCE_FILES, main, readHandlerConfig, readSafeOutputsConfig, TEMPLATE_DIR, WORKFLOW_DIR } from './check-deployment.mjs';

const RELATED = (secret = 'FRODO_CLI_ISSUES_TOKEN') => `
this: rockcarver/frodo-lib

related:
  - role: cli
    repo: rockcarver/frodo-cli
${secret ? `    secret: ${secret}\n` : ''}    when: |
      CLI only.
`;

const out = (over = {}) => ({
  allowed_repos: ['rockcarver/frodo-cli'],
  'github-token': '${GH_AW_SECRET_FRODO_CLI_ISSUES_TOKEN}',
  max: 1,
  ...over,
});
const lock = (config) =>
  `env:\n  GH_AW_SAFE_OUTPUTS_CONFIG: ${JSON.stringify(JSON.stringify(config))}\n  OTHER: x\n`;
// The closer is a job of the entry workflow: the updater writes the related repository and its secret into its environment.
const closer = (repo = 'rockcarver/frodo-cli', secret = 'FRODO_CLI_ISSUES_TOKEN') =>
  `jobs:\n  close-original:\n    steps:\n      - env:\n          GH_TOKEN: \${{ github.token }}\n          CROSS_REPO: ${repo}\n          CROSS_REPO_TOKEN: \${{ secrets.${secret} }}\n`;
const healthy = () => ({
  'issue-worker.lock.yml': lock({ create_issue: out(), add_comment: { max: 2 } }),
  'issue-concierge.yml': closer(),
});

test('a fully wired deployment passes', () => {
  assert.deepEqual(checkDeployment(RELATED(), healthy()), { errors: [], warnings: [] });
});

test('no related repositories: nothing to check', () => {
  assert.deepEqual(checkDeployment('this: a/b\n', {}), { errors: [], warnings: [] });
});

test('the failure behind frodo-lib#757: token set but repository not allowed', () => {
  const locks = healthy();
  locks['issue-worker.lock.yml'] = lock({ create_issue: out({ allowed_repos: undefined }) });
  const { errors } = checkDeployment(RELATED(), locks);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /issue-worker\.lock\.yml: create-issue does not allow rockcarver\/frodo-cli/);
  assert.match(errors[0], /allowed-repos/);
});

test('an unconfigured create-issue placeholder is an error (frodo-lib issue worker)', () => {
  const locks = healthy();
  locks['issue-worker.lock.yml'] = lock({ create_issue: { max: 1 } });
  const { errors } = checkDeployment(RELATED(), locks);
  assert.equal(errors.length, 2);
  assert.match(errors.join('\n'), /create-issue does not allow/);
  assert.match(errors.join('\n'), /does not use the secret FRODO_CLI_ISSUES_TOKEN/);
});

test('the wrong secret is an error', () => {
  const locks = healthy();
  locks['issue-worker.lock.yml'] = lock({ create_issue: out({ 'github-token': '${GH_AW_SECRET_SIGNAL_TOKEN}' }) });
  const { errors } = checkDeployment(RELATED(), locks);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /create-issue does not use the secret FRODO_CLI_ISSUES_TOKEN/);
});

// Where the token is. gh-aw before v1.2 wrote a safe output's github-token into the safe-outputs configuration as
// ${GH_AW_SECRET_NAME} and into the handler configuration as ${{ secrets.NAME }}. gh-aw v1.2 writes it only into the handler
// configuration (the shapes of a real compiled issue worker, shortened), and the check reads it where the handlers do.
const handlerLock = (config, handlerConfig) =>
  `env:\n  GH_AW_SAFE_OUTPUTS_CONFIG: ${JSON.stringify(JSON.stringify(config))}\n  GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG: ${JSON.stringify(JSON.stringify(handlerConfig))}\n  OTHER: x\n`;
const v12 = (token = '${{ secrets.FRODO_CLI_ISSUES_TOKEN }}', over = {}) => ({
  config: { add_comment: { max: 2 }, create_issue: { allowed_repos: ['rockcarver/frodo-cli'], max: 1, max_issue_artifacts: 10, ...over } },
  handler: {
    add_comment: { max: 2 },
    create_issue: { allowed_repos: ['rockcarver/frodo-cli'], ...(token ? { 'github-token': token } : {}), max: 1, max_issue_artifacts: 10 },
  },
});
const v12Locks = (shape) => ({ 'issue-worker.lock.yml': handlerLock(shape.config, shape.handler), 'issue-concierge.yml': closer() });

test('gh-aw 1.2: the token is in the handler configuration only, and a fully wired deployment passes', () => {
  const shape = v12();
  assert.equal(shape.config.create_issue['github-token'], undefined);
  assert.deepEqual(checkDeployment(RELATED(), v12Locks(shape)), { errors: [], warnings: [] });
});

test('gh-aw 1.2: the wrong secret in the handler configuration is an error', () => {
  const { errors } = checkDeployment(RELATED(), v12Locks(v12('${{ secrets.SIGNAL_TOKEN }}')));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /issue-worker\.lock\.yml: create-issue does not use the secret FRODO_CLI_ISSUES_TOKEN; set github-token: \$\{\{ secrets\.FRODO_CLI_ISSUES_TOKEN \}\} and recompile/);
});

test('gh-aw 1.2: no token in either configuration is an error', () => {
  const { errors } = checkDeployment(RELATED(), v12Locks(v12(null)));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /create-issue does not use the secret FRODO_CLI_ISSUES_TOKEN/);
  const noOutput = v12();
  delete noOutput.handler.create_issue;
  assert.match(checkDeployment(RELATED(), v12Locks(noOutput)).errors.join('\n'), /create-issue does not use the secret FRODO_CLI_ISSUES_TOKEN/);
});

test('gh-aw 1.2: the allowed repositories are still read from the safe-outputs configuration', () => {
  const { errors } = checkDeployment(RELATED(), v12Locks(v12(undefined, { allowed_repos: undefined })));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /create-issue does not allow rockcarver\/frodo-cli/);
});

test('gh-aw 1.2: the form the older versions wrote into the safe-outputs configuration is not a token the handlers read', () => {
  const shape = v12(null, { 'github-token': '${GH_AW_SECRET_FRODO_CLI_ISSUES_TOKEN}' });
  assert.match(checkDeployment(RELATED(), v12Locks(shape)).errors.join('\n'), /create-issue does not use the secret FRODO_CLI_ISSUES_TOKEN/);
  const placeholder = v12('${GH_AW_SECRET_FRODO_CLI_ISSUES_TOKEN}');
  assert.match(checkDeployment(RELATED(), v12Locks(placeholder)).errors.join('\n'), /create-issue does not use the secret FRODO_CLI_ISSUES_TOKEN/);
});

test('gh-aw before 1.2: both configurations carry the token, and both forms still pass or fail as before', () => {
  const old = (configToken, handlerToken) => ({
    config: { create_issue: { allowed_repos: ['rockcarver/frodo-cli'], 'github-token': configToken, max: 1 } },
    handler: { create_issue: { allowed_repos: ['rockcarver/frodo-cli'], 'github-token': handlerToken, max: 1 } },
  });
  const right = ['${GH_AW_SECRET_FRODO_CLI_ISSUES_TOKEN}', '${{ secrets.FRODO_CLI_ISSUES_TOKEN }}'];
  const wrong = ['${GH_AW_SECRET_SIGNAL_TOKEN}', '${{ secrets.SIGNAL_TOKEN }}'];
  assert.deepEqual(checkDeployment(RELATED(), v12Locks(old(...right))), { errors: [], warnings: [] });
  const { errors } = checkDeployment(RELATED(), v12Locks(old(...wrong)));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /create-issue does not use the secret FRODO_CLI_ISSUES_TOKEN/);
  // the handlers run the safe outputs: their token decides, not the copy in the safe-outputs configuration
  assert.equal(checkDeployment(RELATED(), v12Locks(old(right[0], wrong[1]))).errors.length, 1);
  // a lock without a handler configuration (the shape of the older tests above) is read from the safe-outputs configuration
  assert.deepEqual(checkDeployment(RELATED(), healthy()), { errors: [], warnings: [] });
});

test('gh-aw 1.2: a handler configuration that cannot be read is one error, not a second one about the token', () => {
  const locks = v12Locks(v12());
  locks['issue-worker.lock.yml'] = `env:\n  GH_AW_SAFE_OUTPUTS_CONFIG: ${JSON.stringify(JSON.stringify(v12().config))}\n  GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG: "not json"\n`;
  const { errors } = checkDeployment(RELATED(), locks);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /cannot read the compiled safe-output handler configuration/);
  assert.equal(readHandlerConfig('nothing here'), null);
  assert.equal(readHandlerConfig('GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG: "not json"'), null);
  assert.deepEqual(readHandlerConfig(handlerLock({}, { create_issue: { max: 1 } })), { create_issue: { max: 1 } });
  assert.equal(readSafeOutputsConfig(handlerLock({ a: 1 }, { b: 2 })).a, 1, 'the handler configuration is not mistaken for the safe-outputs configuration');
});

test('the compile smoke runs this check on a compiled deployment with a related repository, so a gh-aw that moves the token again is caught in CI', () => {
  const smoke = fs.readFileSync(new URL('../tools/ci-compile-smoke.sh', import.meta.url), 'utf8');
  assert.ok(smoke.includes('applyCrossRepo'), 'the deployment is built with the updater\'s own settings for a related repository');
  assert.ok(smoke.includes('gh aw compile issue-worker'), 'its issue worker is compiled by the pinned gh-aw');
  assert.ok(smoke.includes('node "$root/scripts/check-deployment.mjs"'), 'and the check runs on it');
});

test('a disabled safe output and a missing lock file are errors', () => {
  const locks = healthy();
  locks['issue-worker.lock.yml'] = lock({ add_comment: { max: 2 } });
  assert.match(checkDeployment(RELATED(), locks).errors.join('\n'), /create-issue is not enabled/);
  delete locks['issue-worker.lock.yml'];
  assert.match(checkDeployment(RELATED(), locks).errors.join('\n'), /issue-worker\.lock\.yml: not found/);
});

// The closer: a job of the entry workflow whose environment the updater generates from related-repos.md.

test('the closer must exist, write to the related repository and use its secret', () => {
  const missing = healthy();
  delete missing['issue-concierge.yml'];
  assert.match(checkDeployment(RELATED(), missing).errors.join('\n'), /issue-concierge\.yml: not found; rockcarver\/frodo-cli needs it/);

  const wrongRepo = healthy();
  wrongRepo['issue-concierge.yml'] = closer('x/y');
  const repoErrors = checkDeployment(RELATED(), wrongRepo).errors;
  assert.equal(repoErrors.length, 1);
  assert.match(repoErrors[0], /CROSS_REPO is not rockcarver\/frodo-cli/);

  const wrongSecret = healthy();
  wrongSecret['issue-concierge.yml'] = closer('rockcarver/frodo-cli', 'SIGNAL_TOKEN');
  const secretErrors = checkDeployment(RELATED(), wrongSecret).errors;
  assert.equal(secretErrors.length, 1);
  assert.match(secretErrors[0], /CROSS_REPO_TOKEN does not use the secret FRODO_CLI_ISSUES_TOKEN/);

  const neither = healthy();
  neither['issue-concierge.yml'] = 'env:\n  GH_TOKEN: x\n';
  assert.equal(checkDeployment(RELATED(), neither).errors.length, 2);
});

test('the newer spelling of the marker, left in a closer, is the same warning to finish', () => {
  const locks = healthy();
  locks['issue-concierge.yml'] = 'env:\n  GH_TOKEN: x\n  # issue-concierge:cross-repo-env\n';
  const { errors, warnings } = checkDeployment(RELATED(), locks);
  assert.deepEqual(errors, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /still has the # issue-concierge:cross-repo-env marker/);
  locks['issue-concierge.yml'] = 'env:\n  # issue-concierge:cross-repo-env\n  CROSS_REPO: rockcarver/frodo-cli\n  CROSS_REPO_TOKEN: ${{ secrets.CLI_TOKEN }}\n';
  assert.deepEqual(checkDeployment(RELATED(), locks).warnings, [], 'a marker beside the generated lines is not a leftover');
});

test('a closer the previous updater installed, with the marker not yet replaced, is a warning to finish, not an error', () => {
  const locks = healthy();
  locks['issue-concierge.yml'] = 'env:\n  GH_TOKEN: x\n  # concierge:cross-repo-env\n';
  const { errors, warnings } = checkDeployment(RELATED(), locks);
  assert.deepEqual(errors, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /still has the # concierge:cross-repo-env marker/);
  assert.match(warnings[0], /Run the Concierge updater again/);
  assert.match(warnings[0], /updates nothing in rockcarver\/frodo-cli/);

  // a marker beside a wrong value is a mistake, not a transition
  locks['issue-concierge.yml'] = 'env:\n  # concierge:cross-repo-env\n  CROSS_REPO: x/y\n';
  assert.match(checkDeployment(RELATED(), locks).errors.join('\n'), /CROSS_REPO is not rockcarver\/frodo-cli/);
});

test('a repository name that only contains the related one is not accepted', () => {
  const locks = healthy();
  locks['issue-concierge.yml'] = closer('rockcarver/frodo-cli-fork');
  assert.match(checkDeployment(RELATED(), locks).errors.join('\n'), /CROSS_REPO is not rockcarver\/frodo-cli/);
});

test('a related repository without a secret is a warning, not an error', () => {
  const { errors, warnings } = checkDeployment(RELATED(''), healthy());
  assert.deepEqual(errors, []);
  assert.match(warnings.join('\n'), /names no secret/);
});

test('an allowed repository that related-repos.md does not list is a warning', () => {
  const locks = healthy();
  locks['issue-worker.lock.yml'] = lock({ create_issue: out({ allowed_repos: ['rockcarver/frodo-cli', 'x/y'] }) });
  const { errors, warnings } = checkDeployment(RELATED(), locks);
  assert.deepEqual(errors, []);
  assert.match(warnings.join('\n'), /allows x\/y/);
});

test('an unreadable lock file is an error, and the parser tolerates garbage', () => {
  assert.equal(readSafeOutputsConfig('nothing here'), null);
  assert.equal(readSafeOutputsConfig('GH_AW_SAFE_OUTPUTS_CONFIG: "not json"'), null);
  const locks = healthy();
  locks['issue-worker.lock.yml'] = 'env: {}\n';
  assert.match(checkDeployment(RELATED(), locks).errors.join('\n'), /cannot read the compiled safe-outputs configuration/);
});

// Repository guidance: a notice, never a failure.

test('guidance files: AGENTS.md or .github/copilot-instructions.md is enough, neither gives one notice', () => {
  assert.deepEqual(GUIDANCE_FILES, ['AGENTS.md', '.github/copilot-instructions.md']);
  assert.deepEqual(checkGuidance((f) => f === 'AGENTS.md'), []);
  assert.deepEqual(checkGuidance((f) => f === '.github/copilot-instructions.md'), []);
  const notices = checkGuidance(() => false);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /no repository guidance/);
  assert.match(notices[0], /shared\/agents\.md/);
});

/** Run main() in a scratch repository and return its exit code and what it printed. */
function runMain(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-deployment-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      if (text === null) fs.mkdirSync(path.join(dir, name)); // a directory with that name
      else fs.writeFileSync(path.join(dir, name), text);
    }
    const lines = [];
    const original = console.log;
    console.log = (...a) => lines.push(a.join(' '));
    let code;
    try {
      code = main(dir);
    } finally {
      console.log = original;
    }
    return { code, out: lines.join('\n') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('main: a repository without guidance gets a notice and still exits 0, with or without related-repos.md', () => {
  const bare = runMain({});
  assert.equal(bare.code, 0);
  assert.match(bare.out, /^::notice::Coding agents get no repository guidance/m);
  assert.match(bare.out, /nothing to check/);

  const other = runMain({ 'README.md': 'x' });
  assert.equal(other.code, 0);
  assert.match(other.out, /^::notice::Coding agents get no repository guidance/m);
});

test('main: AGENTS.md or copilot-instructions.md silences the notice; a directory of that name does not', () => {
  assert.doesNotMatch(runMain({ 'AGENTS.md': '# Agents' }).out, /Coding agents get no repository guidance/);
  assert.doesNotMatch(runMain({ '.github/copilot-instructions.md': 'x' }).out, /Coding agents get no repository guidance/);
  assert.match(runMain({ 'AGENTS.md': null }).out, /Coding agents get no repository guidance/);
});

test('main: the notice never changes the outcome of the real checks', () => {
  const related = 'this: a/b\n\nrelated:\n  - role: cli\n    repo: a/c\n    secret: C_TOKEN\n    when: |\n      x\n';
  // A related repository whose compiled workflows are missing: the existing error still fails the check.
  const failing = runMain({ '.github/issue-concierge/related-repos.md': related });
  assert.equal(failing.code, 1);
  assert.match(failing.out, /::error::/);
  assert.match(failing.out, /::notice::/);
  assert.equal(runMain({ '.github/issue-concierge/related-repos.md': related, 'AGENTS.md': 'x' }).code, 1);
});

// Decision records: a notice, never a failure.

test('decision records: docs/decisions/ silences the notice, its absence gives exactly one', () => {
  assert.deepEqual(DECISIONS_DIRS, ['docs/decisions', 'decisions']);
  assert.deepEqual(checkDecisions((d) => d === 'docs/decisions'), []);
  const notices = checkDecisions(() => false);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /docs\/decisions\/ \(or decisions\/ at the repository root when docs\/ is generated\) does not exist/);
  assert.match(notices[0], /shared\/decision-record\.md/);
});

test('decision records: decisions/ at the repository root silences the notice too, and so does having both', () => {
  assert.deepEqual(checkDecisions((d) => d === 'decisions'), []);
  assert.deepEqual(checkDecisions((d) => d === 'decisions' || d === 'docs/decisions'), []);
  // only directories count, and only these two places
  assert.equal(checkDecisions((d) => d === 'decisions/README.md').length, 1);
  assert.equal(checkDecisions((d) => d === 'docs').length, 1);
});

test('main: a repository without decision records gets the notice and still exits 0', () => {
  const bare = runMain({});
  assert.equal(bare.code, 0);
  assert.match(bare.out, /^::notice::Design decisions are not preserved for contributors and agents/m);

  const withGuidance = runMain({ 'AGENTS.md': '# Agents' });
  assert.equal(withGuidance.code, 0);
  assert.match(withGuidance.out, /^::notice::Design decisions are not preserved/m);
  assert.doesNotMatch(withGuidance.out, /Coding agents get no repository guidance/);
});

test('main: docs/decisions/ silences the decision notice; a file of that name does not; the two notices are independent', () => {
  const ok = runMain({ 'docs/decisions/README.md': '# Decisions', 'AGENTS.md': '# Agents' });
  assert.equal(ok.code, 0);
  assert.doesNotMatch(ok.out, /::notice::/);
  assert.match(runMain({ 'docs/decisions': 'x', 'AGENTS.md': '# Agents' }).out, /Design decisions are not preserved/);
  const onlyDecisions = runMain({ 'docs/decisions/0001-x.md': 'x' });
  assert.doesNotMatch(onlyDecisions.out, /Design decisions are not preserved/);
  assert.match(onlyDecisions.out, /Coding agents get no repository guidance/);
});

test('main: decisions/ at the repository root silences the decision notice; a file of that name does not', () => {
  const ok = runMain({ 'decisions/README.md': '# Decisions', 'AGENTS.md': '# Agents' });
  assert.equal(ok.code, 0);
  assert.doesNotMatch(ok.out, /::notice::/);
  assert.match(runMain({ decisions: 'x', 'AGENTS.md': '# Agents' }).out, /Design decisions are not preserved/);
  // a repository with generated docs/: the records live at the root, the guidance notice stays independent
  const generatedDocs = runMain({ 'docs/api/index.html': 'x', 'decisions/0001-x.md': 'x' });
  assert.doesNotMatch(generatedDocs.out, /Design decisions are not preserved/);
  assert.match(generatedDocs.out, /Coding agents get no repository guidance/);
  // the notice names both places
  assert.match(runMain({}).out, /docs\/decisions\/ \(or decisions\/ at the repository root when docs\/ is generated\) does not exist/);
});

test('main: the decision notice never changes the outcome of the real checks', () => {
  const related = 'this: a/b\n\nrelated:\n  - role: cli\n    repo: a/c\n    secret: C_TOKEN\n    when: |\n      x\n';
  const failing = runMain({ '.github/issue-concierge/related-repos.md': related, 'AGENTS.md': '# Agents' });
  assert.equal(failing.code, 1);
  assert.match(failing.out, /Design decisions are not preserved/);
});

// The folder of a repository's own files was `.github/agentic-workflows/` until the update moves it to
// `.github/issue-concierge/`. Until then the old folder is read, and the check says so; in the 2.x releases that never fails it.
const FAILING_RELATED = 'this: a/b\n\nrelated:\n  - role: cli\n    repo: a/c\n    secret: C_TOKEN\n    when: |\n      x\n';
const OLD = (name) => `.github/agentic-workflows/${name}`;
const NEW = (name) => `.github/issue-concierge/${name}`;

test('checkLegacyFolder: a notice for files only in the old folder, a warning for files in both, nothing otherwise', () => {
  const has = (...present) => (p) => present.includes(p);
  assert.deepEqual(checkLegacyFolder(has()), { notices: [], warnings: [] });
  assert.deepEqual(checkLegacyFolder(has(NEW('scope.md'))), { notices: [], warnings: [] }, 'a repository that has moved has nothing to say');
  assert.deepEqual(checkLegacyFolder(has(OLD('scope.md'))).notices, [
    'scope.md is still in .github/agentic-workflows/. The update moves it to .github/issue-concierge/; until then it is read from there.',
  ]);
  const two = checkLegacyFolder(has(OLD('scope.md'), OLD('related-repos.md')));
  assert.equal(two.notices.length, 1, 'one notice, not one per file');
  assert.match(two.notices[0], /^related-repos\.md, scope\.md are still in \.github\/agentic-workflows\/\. The update moves them to \.github\/issue-concierge\/; until then they are read from there\.$/);
  const dup = checkLegacyFolder(has(OLD('scope.md'), NEW('scope.md'), OLD('guard.md')));
  assert.deepEqual(dup.warnings, ['scope.md is in both .github/agentic-workflows/ and .github/issue-concierge/. The one in .github/issue-concierge/ is used and the one in .github/agentic-workflows/ is ignored: delete it.']);
  assert.match(dup.notices[0], /^guard\.md is still in/, 'a file in both places is a warning only, the other is the notice');
  assert.deepEqual(checkLegacyFolder(has('.github/agentic-workflows/notes.txt')), { notices: [], warnings: [] }, 'a file the Concierge does not know is none of its business');
});

test('main: files still in the old folder give one notice, the old related-repos.md is checked, and the exit code is the real checks\'', () => {
  const only = runMain({ [OLD('scope.md')]: 'x', 'AGENTS.md': '# Agents', 'docs/decisions/README.md': '# D' });
  assert.equal(only.code, 0, 'the notice alone never fails');
  assert.match(only.out, /^::notice::scope\.md is still in \.github\/agentic-workflows\/\. The update moves it to \.github\/issue-concierge\/; until then it is read from there\.$/m);
  assert.match(only.out, /nothing to check/);

  const failing = runMain({ [OLD('related-repos.md')]: FAILING_RELATED, 'AGENTS.md': '# Agents', 'docs/decisions/README.md': '# D' });
  assert.equal(failing.code, 1, 'the related-repos.md of the old folder is read and its problems are errors as before');
  assert.match(failing.out, /^::notice::related-repos\.md is still in/m);
  assert.match(failing.out, /::error::/);
});

test('main: with the file in both folders the new one is read, the old one is ignored with a warning, and a clean new file passes', () => {
  const both = runMain({ [NEW('related-repos.md')]: 'this: a/b\n', [OLD('related-repos.md')]: FAILING_RELATED, 'AGENTS.md': '# Agents', 'docs/decisions/README.md': '# D' });
  assert.equal(both.code, 0, 'the failing old file is not read');
  assert.match(both.out, /^::warning::related-repos\.md is in both \.github\/agentic-workflows\/ and \.github\/issue-concierge\/\./m);
  assert.doesNotMatch(both.out, /::error::/);
  assert.doesNotMatch(both.out, /^::notice::related-repos\.md is still in/m, 'it is not "still" in the old folder: it is in both');
});

test('main: settings.yml is read from the old folder when the new one has none, and the new one wins', () => {
  const quiet = { 'AGENTS.md': '# Agents', 'docs/decisions/README.md': '# D' };
  const old = runMain({ ...quiet, [OLD('settings.yml')]: 'colour: red\n' });
  assert.equal(old.code, 0);
  assert.match(old.out, /^::warning::settings\.yml line 1: unknown setting "colour"/m, 'a bad line in the old file is reported');
  const both = runMain({ ...quiet, [OLD('settings.yml')]: 'colour: red\n', [NEW('settings.yml')]: 'status-issue: true\n' });
  assert.doesNotMatch(both.out, /unknown setting "colour"/, 'the new file wins');
  const moved = runMain({ ...quiet, [NEW('settings.yml')]: 'colour: red\n' });
  assert.match(moved.out, /unknown setting "colour"/);
  assert.doesNotMatch(moved.out, /still in \.github\/agentic-workflows/);
});

test('main: nothing to check names the place the file belongs in, which is the new folder', () => {
  assert.match(runMain({}).out, /^No \.github\/issue-concierge\/related-repos\.md: nothing to check\.$/m);
});

// Issue templates that assign: a warning, never a failure. An issue assigned to a person is handled by that person, and the Concierge
// gives it no-auto-processing (docs/decisions/0043), so a template that assigns every issue would keep every one of them out of the gates.

const MD = (frontmatter) => `---\nname: Bug report\nabout: Something is broken\n${frontmatter}---\n\nDescribe the bug.\n`;

test('checkTemplates: a markdown template or a form that assigns someone is named, one warning each', () => {
  assert.equal(TEMPLATE_DIR, '.github/ISSUE_TEMPLATE');
  for (const fm of ["assignees: octocat\n", "assignees: 'octocat'\n", 'assignees: a, b\n', 'assignees:\n  - octocat\n', 'assignees: [octocat]\n']) {
    const warnings = checkTemplates({ 'bug.md': MD(fm) });
    assert.equal(warnings.length, 1, fm);
    assert.match(warnings[0], /^\.github\/ISSUE_TEMPLATE\/bug\.md assigns every issue it creates \(assignees:\)/);
    assert.match(warnings[0], /no-auto-processing/);
  }
  assert.equal(checkTemplates({ 'form.yml': 'name: Bug\nassignees:\n  - octocat\nbody:\n  - type: input\n' }).length, 1, 'a form');
  assert.equal(checkTemplates({ 'form.yaml': 'name: Bug\nassignees: octocat\n' }).length, 1, 'either extension');
  assert.equal(checkTemplates({ 'a.md': MD('assignees: x\n'), 'b.md': MD('assignees: y\n') }).length, 2);
});

test('checkTemplates: no assignees, an empty value, a config file, other files and nested keys give no warning', () => {
  for (const fm of ['', "assignees: ''\n", 'assignees: ""\n', 'assignees: []\n', 'assignees:\nlabels: bug\n', "assignees: '' # nobody\n"]) assert.deepEqual(checkTemplates({ 'bug.md': MD(fm) }), [], JSON.stringify(fm));
  assert.deepEqual(checkTemplates({ 'config.yml': 'blank_issues_enabled: false\nassignees: octocat\n' }), [], 'config.yml has no such key');
  assert.deepEqual(checkTemplates({ 'notes.txt': 'assignees: octocat\n' }), []);
  assert.deepEqual(checkTemplates({ 'form.yml': 'name: x\nbody:\n  - type: input\n    attributes:\n      assignees: octocat\n' }), [], 'only the top-level key counts');
  assert.deepEqual(checkTemplates({ 'bug.md': '# not front matter\nassignees: octocat\n' }), [], 'a markdown template without front matter assigns nobody');
  assert.deepEqual(checkTemplates({}), []);
  assert.deepEqual(checkTemplates(undefined), []);
});

test('main: a template that assigns gives a warning and never changes the outcome; the folder is read only when it exists', () => {
  const assigning = runMain({ '.github/ISSUE_TEMPLATE/bug.md': MD('assignees: octocat\n') });
  assert.equal(assigning.code, 0);
  assert.match(assigning.out, /^::warning::\.github\/ISSUE_TEMPLATE\/bug\.md assigns every issue it creates/m);
  assert.equal(runMain({ '.github/ISSUE_TEMPLATE/bug.md': MD("assignees: ''\n") }).out.includes('assigns every issue'), false);
  assert.equal(runMain({}).out.includes('assigns every issue'), false, 'no folder');
  assert.equal(runMain({ '.github/ISSUE_TEMPLATE': 'x' }).code, 0, 'a file of that name is not a folder');
  assert.equal(runMain({ '.github/ISSUE_TEMPLATE/sub': null }).code, 0, 'a directory inside the folder is not a template');
  const related = 'this: a/b\n\nrelated:\n  - role: cli\n    repo: a/c\n    secret: C_TOKEN\n    when: |\n      x\n';
  const failing = runMain({ '.github/ISSUE_TEMPLATE/bug.md': MD('assignees: octocat\n'), '.github/issue-concierge/related-repos.md': related });
  assert.equal(failing.code, 1, 'the real checks decide the exit code');
  assert.match(failing.out, /::warning::\.github\/ISSUE_TEMPLATE\/bug\.md/);
});

test('the deployment check runs for a pull request that changes an issue template', () => {
  const on = fs.readFileSync(new URL('../workflows/check-deployment.yml', import.meta.url), 'utf8').split('\njobs:')[0];
  assert.ok(on.includes("- '.github/ISSUE_TEMPLATE/**'"));
});

// GitHub blocks `pull_request_target` in a public repository that has no Actions event policy for it. The check cannot see the policy or
// whether the repository is public, so a workflow file that declares the event gets a notice (never a warning or a failure) that says "if".

const DOCS = 'https://github.com/gearsnlevers/issue-concierge/blob/main/docs/deployment.md#actions-event-policy-for-public-repositories';
const ON = (events) => `name: x\non:\n${events.map((e) => `  ${e}:\n`).join('')}jobs:\n  a:\n    if: github.event_name == 'pull_request_target'\n`;

test('checkPullRequestTarget: one notice that names every workflow file that declares the event, and links to what to do', () => {
  assert.equal(WORKFLOW_DIR, '.github/workflows');
  const notices = checkPullRequestTarget({
    'janitor.yml': ON(['issues', 'pull_request_target']),
    'pr-triage.lock.yml': ON(['pull_request_target']),
    'ci.yml': ON(['push', 'pull_request']),
    'comment.yml': '# pull_request_target\non:\n  push:\n',
  });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^\.github\/workflows\/janitor\.yml, \.github\/workflows\/pr-triage\.lock\.yml declare pull_request_target\. If this repository is public, GitHub blocks that event unless an Actions event policy allows it: the run ends startup_failure and the workflow does nothing\. A repository admin creates the policy \(a private or internal repository needs none\); what it has to say and how to check it: /);
  assert.ok(notices[0].endsWith(DOCS));
  assert.match(checkPullRequestTarget({ 'a.yml': ON(['pull_request_target']) })[0], /^\.github\/workflows\/a\.yml declares pull_request_target\./, 'one file, one verb');
});

test('checkPullRequestTarget: nothing for a repository whose workflows do not declare it, and the sources of definitions are not named twice', () => {
  assert.deepEqual(checkPullRequestTarget({}), []);
  assert.deepEqual(checkPullRequestTarget(undefined), []);
  assert.deepEqual(checkPullRequestTarget({ 'ci.yml': ON(['push']), 'x.yaml': ON(['schedule']) }), []);
  assert.deepEqual(checkPullRequestTarget({ 'pr-triage.md': '---\non:\n  pull_request_target:\n---\n', 'README.md': 'on:\n  pull_request_target:\n', 'notes.txt': ON(['pull_request_target']) }), [], 'only the YAML files run');
  assert.equal(checkPullRequestTarget({ 'a.yaml': ON(['pull_request_target']) }).length, 1, 'either extension');
  assert.equal(checkPullRequestTarget({ 'A.YML': ON(['pull_request_target']) }).length, 1);
});

test('checkPullRequestTarget: a file whose triggers cannot be read gets a notice of its own, not silence', () => {
  const notices = checkPullRequestTarget({ 'odd.yml': 'on: { push: {}, pull_request_target: {} }\n', 'janitor.yml': ON(['pull_request_target']), 'fine.yml': ON(['push']) });
  assert.equal(notices.length, 2);
  assert.match(notices[0], /^\.github\/workflows\/janitor\.yml declares pull_request_target\./);
  assert.match(notices[1], /^The triggers of \.github\/workflows\/odd\.yml could not be read, so it may declare pull_request_target \(a public repository needs an Actions event policy for that event\): /);
  assert.ok(notices[1].endsWith(DOCS));
  assert.match(checkPullRequestTarget({ 'a.yml': 'on: *x\n', 'b.yml': 'on: *y\n' })[0], /^The triggers of \.github\/workflows\/a\.yml, \.github\/workflows\/b\.yml could not be read, so they may declare/);
});

test('main: the notice is printed with the other notices, never as a warning or an error, and never changes the exit code', () => {
  const quiet = { 'AGENTS.md': '# Agents', 'docs/decisions/README.md': '# D' };
  const declares = runMain({ ...quiet, '.github/workflows/janitor.yml': ON(['pull_request_target']), '.github/workflows/ci.yml': ON(['push']) });
  assert.equal(declares.code, 0);
  assert.match(declares.out, /^::notice::\.github\/workflows\/janitor\.yml declares pull_request_target\. If this repository is public/m);
  assert.doesNotMatch(declares.out, /ci\.yml/);
  assert.doesNotMatch(declares.out, /::warning::|::error::/);
  assert.match(declares.out, /nothing to check/, 'the rest of the check goes on');
  const none = runMain({ ...quiet, '.github/workflows/ci.yml': ON(['push']) });
  assert.doesNotMatch(none.out, /pull_request_target|startup_failure/);
  assert.doesNotMatch(runMain({ ...quiet }).out, /pull_request_target/, 'no workflow folder at all');
  assert.equal(runMain({ ...quiet, '.github/workflows': 'x' }).code, 0, 'a file of that name is not a folder');
  assert.equal(runMain({ ...quiet, '.github/workflows/sub': null }).code, 0, 'a directory inside it is not a workflow');
  assert.doesNotMatch(runMain({ ...quiet, '.github/workflows/sub.yml': null }).out, /pull_request_target/, 'nor is a directory called sub.yml');
  const failing = runMain({ ...quiet, '.github/workflows/janitor.yml': ON(['pull_request_target']), '.github/issue-concierge/related-repos.md': FAILING_RELATED });
  assert.equal(failing.code, 1, 'the real checks decide the exit code');
  assert.match(failing.out, /::notice::\.github\/workflows\/janitor\.yml declares/);
});

test('the deployment check runs for the pull request that brings a workflow that declares the event: an update always touches the pin', () => {
  const on = fs.readFileSync(new URL('../workflows/check-deployment.yml', import.meta.url), 'utf8').split('\njobs:')[0];
  for (const watched of ["- '.github/issue-concierge.yml'", "- '.github/workflows/*.lock.yml'", "- '.github/workflows/*.md'"]) assert.ok(on.includes(watched), watched);
});
