---
status: accepted
date: 2026-12-09
decision-makers:
  - maintainers
applies-to:
  - workflows/issue-concierge.yml
  - scripts/related-repo-closer.mjs
  - scripts/spawn-work-items.mjs
  - scripts/issue-concierge-updater.mjs
  - scripts/check-deployment.mjs
issues:
  - gearsnlevers/issue-concierge#89
supersedes:
  - 0048
seal: sha256-g1:957df131624d5a3388a087df48daf206b15d45af2f5ed4e94a75393f19434654
---

# The related-repo closer trusts the proof of the link, and holds an original whose repository still has work

## Context and problem statement

When a canonical issue closes, the original issue in the other repository has to be updated ([split repositories link issues and never transfer them](https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0046-split-repositories-link-issues-and-never-transfer-them.md)). The closer is code with no model and trusts the proof of the link, not the author of the issue ([the record this replaces](https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0048-the-related-repo-closer-trusts-the-proof-of-the-link-not-its-author.md)). A maintainer can split a plan with the handler `spawn-work-items` ([a fix that needs two repositories is split from its plan](https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0052-a-fix-that-needs-two-repositories-is-split-from-its-plan-by-a-maintainer.md)): the work in the original's repository becomes an issue of its own there, and a comment of the harness on the canonical issue names it. The closer did not read that comment, so the original was closed, or labelled as waiting for a release, when the canonical issue closed, although the work in its own repository was not done.

## Decision

- The closer is the handler `related-repo-closer`, a job of the entry workflow, and a script, with no model. It reads the closed issue, the original, the original's `related-repos.md` and the work items with the workflow token, and writes to the other repository only, with the token that the updater generates from `related-repos.md` into the environment of the job.
- It acts only on a canonical issue that carries `original-in-related-repo` ([both issues of a link carry a label](https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0047-both-issues-of-a-link-carry-a-label.md)) and was closed as completed. It does not ask who opened the canonical issue. A close as not planned or as a duplicate changes nothing; what the original says then is a maintainer's.
- A `Reported from` line only names a candidate. The candidate must be in `related-repos.md`, carry `related-repo`, be open, and have a comment from the harness that names the canonical issue, and exactly one candidate must confirm. That proof is the check: a stranger's issue cannot make a comment from the harness name it.
- The work items of the canonical issue are the ones that comments of the harness on it name with the marker of `spawn-work-items`; a comment of anyone else is not believed. While one of them is open in the original's repository, the closer writes one comment on the original and nothing else: no label, no close. A work item that is closed counts as done, whatever it was closed as, and one in another repository is not the original's work. One that cannot be read, is not an issue or has no state is an error, and nothing is changed.
- When no work item is open, the original's own `related-repos.md` decides between `waiting-for-release` and closing it. When that file cannot be read, nothing is changed and the run fails.
- A run finishes what an earlier one left and never repeats a write. The handler can also be run by hand for one issue, with a dry run.

## Consequences

- No model call and no wrong target. A close that does nothing says why in the run, and a refused write fails the run.
- Only work that a maintainer split off with `spawn-work-items` holds an original. Work that a plan names only in words, or that nobody split off, does not.
- Nothing ends a hold: closing a work item starts nothing in the other repository. A maintainer closes the original, or runs the handler again for the canonical issue, which then waits for a release or closes the original.
- The marker is a contract between the two scripts, and one function reads it for both. Changing its form changes this rule.
- A new check that depends on what a token can see has to be tried with the workflow token, in the workflow. The first live run is the test.
- The updater generates two kinds of cross-repository settings, and `check-deployment` reads the text of the entry workflow for the closer instead of a compiled lock. The token of the related repository is in the environment of the closer's job.

## Alternatives considered

- Keeping the check of the author's role, or asking the permission API for it: rejected. Its answer depends on the reading token, and the proof of the link already stops a forged link.
- A prompt that names the repository and the issue number to use: rejected. A sentence is a first layer and the model may ignore it.
- Practice and documentation only, with a maintainer opting the original out: rejected. The opt-out switches off everything else for that issue, and it relies on memory.
- A line in the plan that says what remains in the original's repository, read by the closer: not chosen. It changes a gh-aw definition, needs a recompile and a run in the sandbox, and lets model text hold an original.
