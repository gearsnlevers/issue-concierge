---
status: accepted
date: 2026-12-05
decision-makers:
  - maintainers
applies-to:
  - workflows/issue-concierge.yml
  - tools/workflow-names.test.mjs
  - tools/workflow-starts.test.mjs
  - tools/entry-workflow.test.mjs
issues:
  - gearsnlevers/issue-concierge#150
supersedes:
  - 0012
seal: sha256-g1:14b6621743721a3753f158b9ca6385f00e8fe3e4e18dc0eee80509929f2a2932
---

# One entry workflow runs the plain handlers as jobs

## Context and problem statement

The Actions sidebar sorts workflows by display name. Each plain workflow, one that runs code and no model, was a file and a sidebar entry of its own, and a code in its name kept the entries in pipeline order ([the record this replaces](0012-workflows-are-named-in-run-order.md)). The maintainers decided on 2026-12-03 and 2026-12-05 that these workflows become jobs of one entry workflow. A record cannot name a file in `applies-to` once the file is gone, so each record that named one of these files is replaced by a record of the same title that names the entry file.

## Decision

- The entry workflow is `workflows/issue-concierge.yml`, installed as `.github/workflows/issue-concierge.yml`, with the display name `Issue Concierge`. A **handler** is one of the former plain workflows, a set of jobs of the entry: one job, or more when its workflow had more. The gh-aw agents, the updater (`issue-concierge-updater.yml`) and the deployment check (`check-deployment.yml`) stay separate files.
- There is no router job. A job keeps its former `if:` and gets one added term for the event, action and schedule string its workflow had, so a job starts for the same events as before.
- A job id is the handler's former file stem (`janitor`, `status`, `dependency-watch`). A second job of a handler is `<handler>-<job>` (`janitor-held-runs`, `commands-delete-branches`). A job has a display name, the handler's title without a code.
- A run by hand is `workflow_dispatch` of the entry with the input `handler` (a choice, required), which selects the jobs of one handler. The other inputs are the union of the former ones (`issue_number`, `pr_number`, `include_closed`, `dry_run`). A handler whose former workflow required an input still needs it: its job does not start without it.
- Each job keeps exactly the `permissions:`, steps, environment and secrets it had. The workflow level grants nothing.
- Concurrency is at job level, one group per job with the key the old workflow had (per issue, per label name for the janitor, one group for `commands` and one for `status`), so a handler never waits for another.
- The entry is named `Issue Concierge`, with no code and no marker. The workflows that stay separate keep their coded names, `Issue Concierge <phase digit><step letter> [▸ ]<Name>`: they are not renamed and their codes need not be without gaps. Codes are unique, sorting the names sorts the pipeline, and the marker `▸` is on exactly the coded workflows that can be run by hand. A name stays within 40 characters, because the sidebar truncates longer ones. Jobs carry no code; the order of the jobs in the entry file is the order of the pipeline.
- The delivered list (`aw.yml`) lists the entry and not the files of the handlers. The updater removes what a release no longer lists.
- The tests in `applies-to` enforce the names, the events that start each job and the layout of the entry.

## Consequences

- A release that removes the files of the handlers is a major release.
- A deployment's Actions event policy for `pull_request_target` names the entry file, not the files of the handlers.
- A run by hand is `gh workflow run issue-concierge.yml -f handler=<handler>`, with the inputs that handler needs.
- The entry starts for every event that any handler listens for, and a job whose term does not match is skipped before a runner starts.
- A new handler is a job of the entry, not a file. A new coded workflow needs a code that fits the pipeline, and renaming a workflow is a release.

## Alternatives considered

- A router job that picks the jobs to run: not wanted. Each job decides for itself, by its own `if:`.
