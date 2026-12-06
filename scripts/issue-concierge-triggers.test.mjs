import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PULL_REQUEST_TARGET, POLICY_HEADING, anchorOf, declaredEvents, declaresPullRequestTarget, policyDocsUrl } from './issue-concierge-triggers.mjs';
import { triggersOf, workflowFiles } from '../tools/workflow-starts.mjs';

// The reader that tells a deployment which of its workflow files declare `pull_request_target`, which GitHub blocks in a public
// repository without an Actions event policy. It must find the event where it is declared and nowhere else: the dependency
// watch says the word in a comment inside its `on:` and in an `if:`, and a description or a `run:` may say it too.

const read = (file) => fs.readFileSync(new URL(`../workflows/${file}`, import.meta.url), 'utf8');

test('every workflow the Concierge delivers can be read, and the reader finds the same events as the test support does', () => {
  // The gh-aw options that sit under `on:` of a definition next to the events. tools/workflow-starts.mjs knows the events by name and skips these.
  const options = new Set(['permissions', 'roles', 'steps']);
  const files = workflowFiles();
  assert.equal(files.length, 23, 'the workflows/ folder as this test was written; a new file is read here too');
  for (const file of files) {
    const events = declaredEvents(read(file), file);
    assert.ok(events, `${file}: its on: can be read`);
    assert.deepEqual(events.filter((e) => !options.has(e)), Object.keys(triggersOf(read(file))), file);
  }
});

test('exactly four of the delivered files declare pull_request_target: the three plain workflows and the PR triage definition', () => {
  const declaring = workflowFiles().filter((file) => declaresPullRequestTarget(read(file), file));
  assert.deepEqual(declaring, ['dependency-watch.yml', 'issue-concierge.yml', 'janitor.yml', 'pr-ready-signal.yml', 'pr-triage.md']);
});

test('a block mapping: the events are the keys at the indentation of the first, whatever sits under them', () => {
  const yml = `name: x
on:
  # a comment inside the block, saying pull_request_target
  issues:
    types: [labeled]
  pull_request_target:   # and one after a key
    types: [closed]
    branches:
      - main

  workflow_dispatch:
    inputs:
      pull_request_target:
        description: "an input that is named like the event"
        required: false
  schedule:
    - cron: '17 * * * *'
jobs:
  a:
    if: github.event_name == 'pull_request_target'
    steps:
      - run: echo "on:"
`;
  assert.deepEqual(declaredEvents(yml), ['issues', 'pull_request_target', 'workflow_dispatch', 'schedule']);
  assert.equal(declaresPullRequestTarget(yml), true);
});

test('a mention that is not a declaration is not one: a comment, an if, a string, an input, a job, the markdown body', () => {
  const quiet = (text, file) => assert.equal(declaresPullRequestTarget(text, file), false, text.split('\n')[0]);
  quiet('# pull_request_target would be risky here\non:\n  push:\n', 'a.yml');
  quiet("on:\n  push:\n  # pull_request_target:\n    # types: [closed]\njobs:\n  a:\n    if: github.event_name == 'pull_request_target'\n", 'a.yml');
  quiet('name: "on: pull_request_target"\non:\n  push:\n', 'a.yml');
  quiet('description: |\n  on:\n    pull_request_target:\non:\n  push:\n', 'a.yml');
  quiet('on:\n  workflow_dispatch:\n    inputs:\n      pull_request_target:\n        required: false\n', 'a.yml');
  quiet('on:\n  push:\n    branches: [pull_request_target]\n', 'a.yml');
  quiet('on:\n  push:\n    paths:\n      - pull_request_target\n', 'a.yml');
  quiet('on:\n  workflow_run:\n    workflows: [pull_request_target]\n', 'a.yml');
  quiet('jobs:\n  a:\n    env:\n      on: pull_request_target\n', 'a.yml');
  quiet('---\non:\n  push:\n---\n\non:\n  pull_request_target:\n\nThe body talks about pull_request_target.\n', 'a.md');
  quiet('on:\n  pull_request_target:\n', 'no-frontmatter.md');
  quiet('', 'a.yml');
  quiet('name: x\n', 'a.yml');
});

test('the same event written the other ways YAML allows: a scalar, a list in brackets, a list with dashes, quotes, a comment, CRLF', () => {
  const found = (text, file = 'a.yml') => declaredEvents(text, file);
  assert.deepEqual(found('on: pull_request_target\n'), ['pull_request_target']);
  assert.deepEqual(found('on: "pull_request_target"   # why\n'), ['pull_request_target']);
  assert.deepEqual(found("'on': pull_request_target\n"), ['pull_request_target']);
  assert.deepEqual(found('"on":\n  pull_request_target:\n'), ['pull_request_target']);
  assert.deepEqual(found('on: [push, pull_request_target]\n'), ['push', 'pull_request_target']);
  assert.deepEqual(found("on: [ 'push' , \"pull_request_target\" ] # c\n"), ['push', 'pull_request_target']);
  assert.deepEqual(found('on: [push, pull_request_target] # see [the docs]\n'), ['push', 'pull_request_target'], 'a bracket in the comment');
  assert.deepEqual(found('on:\n  - push\n  - pull_request_target\n'), ['push', 'pull_request_target']);
  assert.deepEqual(found('on:\n- push\n- pull_request_target  # at the margin\njobs:\n  a: {}\n'), ['push', 'pull_request_target']);
  assert.deepEqual(found('on:\r\n  "pull_request_target":\r\n    types: [closed]\r\n'), ['pull_request_target']);
  assert.deepEqual(found('on:\n  push:\n  push:\n'), ['push'], 'once');
  assert.deepEqual(found('on:\n'), [], 'nothing under it');
  assert.deepEqual(found('on: # nothing here\nname: x\n'), []);
});

test('a definition is read from its frontmatter, and one that never ends is unreadable', () => {
  const md = '---\nname: PR\non:\n  pull_request_target:\n    types: [labeled]\nif: >-\n  github.event_name == \'pull_request_target\'\n---\n\n# prompt\n';
  assert.deepEqual(declaredEvents(md, 'pr-triage.md'), ['pull_request_target']);
  assert.deepEqual(declaredEvents(md.replace(/\n---\n\n# prompt\n$/, '\n'), 'pr-triage.md'), null, 'an unterminated frontmatter is not guessed');
  assert.deepEqual(declaredEvents('# only a prompt\n', 'a.md'), [], 'no frontmatter, no events');
});

test('what the reader does not understand is null, never "no event"', () => {
  for (const text of [
    'on: { push: {}, pull_request_target: {} }\n',
    'on: [push,\n  pull_request_target]\n',
    'on: *triggers\n',
    'on: &triggers push\n',
    'on: |\n  push\n',
    'on: push pull_request\n',
    'on: [push, [pull_request_target]]\n',
    'on:\n  <<: *base\n  push:\n',
    'on:\n  push:\n pull_request_target:\n',
    'on:\n\tpush:\n',
    'on:\n\t- push\n',
    'on:\n  - push:\n      branches: [main]\n',
    'on:\n  - push\n    - nested\n',
    'on:\n  ? push\n',
  ]) {
    assert.equal(declaredEvents(text, 'a.yml'), null, JSON.stringify(text));
    assert.equal(declaresPullRequestTarget(text, 'a.yml'), null);
  }
});

test('the reader never throws, whatever it is given', () => {
  const pieces = ['on:', 'on: ', '  ', '\t', '-', '- ', '[', ']', '{', '}', ':', '#', '"', "'", '---', 'pull_request_target', '\n', '\r', '\u0000', '\uFEFF', 'x'];
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let i = 0; i < 2000; i += 1) {
    let text = '';
    for (let n = next() % 12; n >= 0; n -= 1) text += pieces[next() % pieces.length];
    for (const file of ['a.yml', 'a.md']) {
      const out = declaredEvents(text, file);
      assert.ok(out === null || Array.isArray(out), JSON.stringify(text));
    }
  }
  for (const odd of [undefined, null, 0, '', Buffer.from('on:\n  pull_request_target:\n')]) assert.doesNotThrow(() => declaredEvents(odd, 'a.yml'));
  assert.deepEqual(declaredEvents(Buffer.from('on:\n  pull_request_target:\n'), 'a.yml'), ['pull_request_target'], 'a buffer is its text');
  assert.deepEqual(declaredEvents('\uFEFFon:\n  push:\n', 'a.yml'), ['push'], 'a byte order mark in front of the key');
});

test('the link to the docs ends in the anchor of the heading, in any release and for any source', () => {
  assert.equal(PULL_REQUEST_TARGET, 'pull_request_target');
  assert.equal(anchorOf(POLICY_HEADING), 'actions-event-policy-for-public-repositories');
  assert.equal(policyDocsUrl(), 'https://github.com/gearsnlevers/issue-concierge/blob/main/docs/deployment.md#actions-event-policy-for-public-repositories');
  assert.equal(policyDocsUrl('v2.6.0', 'o/c'), 'https://github.com/o/c/blob/v2.6.0/docs/deployment.md#actions-event-policy-for-public-repositories');
});
