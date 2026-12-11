# Decision records

A decision record explains one lasting decision: why we chose it, what it means and what we gave up. Records are plain Markdown in the repository, so every contributor and every coding agent, whatever tool it uses, reads the same thing.

This folder holds the decisions of Repo Concierge itself: how it is released and delivered, how its gates behave, what they may and may not do, and how it stays current. It is not delivered to deployments. A deployment writes its own records in its own `docs/decisions/` (or `decisions/` at the root), which the gates read ([0006](0006-gates-read-the-repositorys-own-guidance-and-decision-records.md)). The frodo repositories keep a few records that describe the Concierge from their side (core 0002 and core 0004 in [frodo-cli](https://github.com/rockcarver/frodo-cli/tree/main/docs/decisions/core)).

[Record Keeper](https://github.com/gearsnlevers/record-keeper) keeps these records trustworthy. It is installed in `.github/record-keeper/` (its owners and their approvals are in `.github/record-keeper/settings.yml`), its skill is [record-a-decision](../../.claude/skills/record-a-decision/SKILL.md), and the check `Records integrity` runs on every pull request. An accepted record carries a seal. The kit defines what an act is and what it must contain; this page says what to do and links where it is defined, and does not copy it.

## Rules

- An accepted record is binding for humans and agents until a newer record supersedes it. An agent whose task conflicts with one stops and says so in the issue or pull request.
- Only lasting decisions get a record: something you would be surprised to see reversed without discussion. Not minor implementation notes or routine refactors.
- An accepted record is not edited. It changes only by one of three acts, and the owners approve each one: a new record that replaces it, an erratum that corrects its text, or an entry in its `Known deviations` that notes a case in which it was not followed. What each act must contain and how long it waits are defined in [errata and deviations](https://github.com/gearsnlevers/record-keeper/blob/main/docs/errata-and-deviations.md) and in [checking a change](https://github.com/gearsnlevers/record-keeper/blob/main/docs/checking-a-change.md).
- A changed decision is a new record that lists the records it replaces in `supersedes:`. The pull request that accepts it also sets the status of each of them to `superseded by NNNN` and updates their rows in the index ([checking a change](https://github.com/gearsnlevers/record-keeper/blob/main/docs/checking-a-change.md) checks both sides). Numbers are never reused, and a record is never deleted or renamed.
- A coding agent proposes a record with the status `proposed` and never accepts or seals one: accepting is an act of the owners, made in their own pull request ([approvals](https://github.com/gearsnlevers/record-keeper/blob/main/docs/approvals.md)).
- A pull request that changes a decided behaviour adds or supersedes a record in the same pull request.
- Records are public. No credentials, tenant names, security-incident details or personal information.
- Write a record so it stays true: state the rule, not a value that changes. Leave out "currently", "now", "the latest" and any current version, count, size or line number. Say "e.g." or "for example" when an example helps, and date a fact that explains the decision ("on 2026-10-24 the pin was ..."). An accepted record is not edited to keep up with such a fact, so it must not contain one.
- `applies-to:` lists path globs where that helps, preferably folders and prefix globs, because files are renamed; every pattern of an accepted record must match a file (`tools/decision-applies-to.test.mjs`), and the check of a pull request enforces it for a change ([where a record applies](https://github.com/gearsnlevers/record-keeper/blob/main/docs/applies-to.md)). `issues:` lists related issues and pull requests as `owner/repo#N`.
- A record written after the fact says so in its context ("Recorded retroactively from ...") and describes what the code and the history show.

## Writing one

Follow the `record-a-decision` skill. Copy `template.md` to `NNNN-short-title.md` (the next number, starting at 0001), fill it in and add a row to the index. Keep a record short: the front matter keys, the sections and their order, and the length limit are on [the format page](https://github.com/gearsnlevers/record-keeper/blob/main/docs/record-format.md). `node .github/record-keeper/record-keeper.mjs validate docs/decisions` checks this folder; CI runs the same check (`tools/decision-records.test.mjs`).

## Index

| # | Title | Status |
| - | - | - |
| 0001 | [Deployments pin a released version, never main](0001-deployments-pin-a-released-version-never-main.md) | accepted |
| 0002 | [Deployments pull their updates through one pull request](0002-deployments-pull-their-updates-through-one-pull-request.md) | accepted |
| 0003 | [A release is immutable and verified before it is rolled out](0003-a-release-is-immutable-and-verified-before-it-is-rolled-out.md) | accepted |
| 0004 | [Gates advance by labels](0004-gates-advance-by-labels.md) | accepted |
| 0005 | [A maintainer holds the levers of the pipeline](0005-a-maintainer-holds-the-levers-of-the-pipeline.md) | superseded by 0045 |
| 0006 | [Gates read the repository's own guidance and decision records](0006-gates-read-the-repositorys-own-guidance-and-decision-records.md) | accepted |
| 0007 | [Only the issue worker is open to every reporter](0007-only-the-issue-worker-is-open-to-every-reporter.md) | accepted |
| 0008 | [Closed issues and bot activity start no gate](0008-closed-issues-and-bot-activity-start-no-gate.md) | accepted |
| 0009 | [Issue routing decides from the report text](0009-issue-routing-decides-from-the-report-text.md) | accepted |
| 0010 | [Gate budgets follow measured runs](0010-gate-budgets-follow-measured-runs.md) | accepted |
| 0011 | [Code decides what code can decide before a model runs](0011-code-decides-what-code-can-decide-before-a-model-runs.md) | accepted |
| 0012 | [Workflows are named in run order](0012-workflows-are-named-in-run-order.md) | superseded by 0044 |
| 0013 | [The gh-aw version moves only by release, and the pins stay current](0013-the-gh-aw-version-moves-only-by-release-and-the-pins-stay-current.md) | accepted |
| 0014 | [The Concierge does not configure Dependabot in deployments](0014-the-concierge-does-not-configure-dependabot-in-deployments.md) | accepted |
| 0015 | [Every gate has a worker that produces and a triage agent that classifies](0015-every-gate-has-a-worker-that-produces-and-a-triage-agent-that-classifies.md) | accepted |
| 0016 | [Complexity and risk are separate gauges, and either one at high stops for approval](0016-complexity-and-risk-are-separate-gauges-and-either-high-stops-for-approval.md) | accepted |
| 0017 | [The issue gate closes an issue only on evidence](0017-the-issue-gate-closes-an-issue-only-on-evidence.md) | accepted |
| 0018 | [Reporters are guided by plain comments, never by labels](0018-reporters-are-guided-by-plain-comments-never-by-labels.md) | superseded by 0029 |
| 0019 | [Split repositories link issues and never transfer them](0019-split-repositories-link-issues-and-never-transfer-them.md) | superseded by 0046 |
| 0020 | [Agents are read-only, and threat detection runs where untrusted text meets a write](0020-agents-are-read-only-and-threat-detection-runs-where-untrusted-text-meets-a-write.md) | accepted |
| 0021 | [One secret per privilege](0021-one-secret-per-privilege.md) | accepted |
| 0022 | [The environment agent is optional, and any worker may use it](0022-the-environment-agent-is-optional-and-any-worker-may-use-it.md) | accepted |
| 0023 | [A repository tunes the gates with optional files, never by editing them](0023-a-repository-tunes-the-gates-with-optional-files-never-by-editing-them.md) | superseded by 0038 |
| 0024 | [A release contains a fix when git says so, not when the notes do](0024-a-release-contains-a-fix-when-git-says-so-not-when-the-notes-do.md) | accepted |
| 0025 | [Both issues of a link carry a label](0025-both-issues-of-a-link-carry-a-label.md) | superseded by 0047 |
| 0026 | [The related-repo closer is code, not a model](0026-the-related-repo-closer-is-code-not-a-model.md) | superseded by 0027 |
| 0027 | [The related-repo closer trusts the proof of the link, not the author of the issue](0027-the-related-repo-closer-trusts-the-proof-of-the-link-not-its-author.md) | superseded by 0048 |
| 0028 | [An item labelled no-auto-processing is never touched by the Concierge](0028-an-item-labelled-no-auto-processing-is-never-touched.md) | superseded by 0043 |
| 0029 | [The reporter is told how an issue was resolved](0029-the-reporter-is-told-how-an-issue-was-resolved.md) | superseded by 0049 |
| 0030 | [A stalled issue is given the gate label again by code](0030-a-stalled-issue-is-given-the-gate-label-again-by-code.md) | superseded by 0050 |
| 0031 | [The work of a link is routed back by one explicit act](0031-the-work-of-a-link-is-routed-back-by-one-explicit-act.md) | superseded by 0051 |
| 0032 | [A fix that needs two repositories is split from its plan by a maintainer](0032-a-fix-that-needs-two-repositories-is-split-from-its-plan-by-a-maintainer.md) | superseded by 0052 |
| 0033 | [The Concierge is tested end to end in a sandbox of its own](0033-the-concierge-is-tested-end-to-end-in-a-sandbox-of-its-own.md) | superseded by 0039 |
| 0034 | [A request that changes what exists is held for a maintainer](0034-a-request-that-changes-what-exists-is-held-for-a-maintainer.md) | accepted |
| 0035 | [Each repository has a status view of its own](0035-each-repository-has-a-status-view-of-its-own.md) | superseded by 0040 |
| 0036 | [A maintainer decides by command, from the issue](0036-a-maintainer-decides-by-command-from-the-issue.md) | superseded by 0053 |
| 0037 | [The Concierge is paused by a repository variable](0037-the-concierge-is-paused-by-a-repository-variable.md) | superseded by 0054 |
| 0038 | [Everything the Issue Concierge puts in a repository is named for the product](0038-everything-the-issue-concierge-puts-in-a-repository-is-named-for-the-product.md) | accepted |
| 0039 | [The Concierge is tested end to end on demand, in proportion to what changed](0039-the-concierge-is-tested-end-to-end-on-demand-in-proportion-to-what-changed.md) | accepted |
| 0040 | [Each repository has a status view of its own, and it tells a reporter from a maintainer by role](0040-each-repository-has-a-status-view-of-its-own-and-it-names-the-reporter-by-role.md) | superseded by 0055 |
| 0041 | [A coding agent that did not start is reported, and only a maintainer starts it again](0041-a-coding-agent-that-did-not-start-is-reported-and-only-a-maintainer-starts-it-again.md) | superseded by 0056 |
| 0042 | [A plan that rests on a fact it could not confirm is held for a maintainer](0042-a-plan-that-rests-on-a-fact-it-could-not-confirm-is-held-for-a-maintainer.md) | accepted |
| 0043 | [An item a person handles is never touched by the Concierge](0043-an-item-a-person-handles-is-never-touched-by-the-concierge.md) | accepted |
| 0044 | [One entry workflow runs the plain handlers as jobs](0044-one-entry-workflow-runs-the-plain-handlers-as-jobs.md) | accepted |
| 0045 | [A maintainer holds the levers of the pipeline](0045-a-maintainer-holds-the-levers-of-the-pipeline.md) | accepted |
| 0046 | [Split repositories link issues and never transfer them](0046-split-repositories-link-issues-and-never-transfer-them.md) | accepted |
| 0047 | [Both issues of a link carry a label](0047-both-issues-of-a-link-carry-a-label.md) | accepted |
| 0048 | [The related-repo closer trusts the proof of the link, not the author of the issue](0048-the-related-repo-closer-trusts-the-proof-of-the-link-not-its-author.md) | superseded by 0057 |
| 0049 | [The reporter is told how an issue was resolved](0049-the-reporter-is-told-how-an-issue-was-resolved.md) | accepted |
| 0050 | [A stalled issue is given the gate label again by code](0050-a-stalled-issue-is-given-the-gate-label-again-by-code.md) | accepted |
| 0051 | [The work of a link is routed back by one explicit act](0051-the-work-of-a-link-is-routed-back-by-one-explicit-act.md) | accepted |
| 0052 | [A fix that needs two repositories is split from its plan by a maintainer](0052-a-fix-that-needs-two-repositories-is-split-from-its-plan-by-a-maintainer.md) | accepted |
| 0053 | [A maintainer decides by command, from the issue](0053-a-maintainer-decides-by-command-from-the-issue.md) | accepted |
| 0054 | [The Concierge is paused by a repository variable](0054-the-concierge-is-paused-by-a-repository-variable.md) | accepted |
| 0055 | [Each repository has a status view of its own, and it tells a reporter from a maintainer by role](0055-each-repository-has-a-status-view-of-its-own-and-it-names-the-reporter-by-role.md) | accepted |
| 0056 | [A coding agent that did not start is reported, and only a maintainer starts it again](0056-a-coding-agent-that-did-not-start-is-reported-and-only-a-maintainer-starts-it-again.md) | accepted |
| 0057 | [The related-repo closer trusts the proof of the link, and holds an original whose repository still has work](0057-the-related-repo-closer-holds-an-original-whose-repository-has-open-work.md) | accepted |
