# Issue Concierge

Issue Concierge is an agentic issue-to-release harness for GitHub: a centralized, portable GitHub Agentic Workflows (`gh-aw`) setup for AI-assisted issue triage, planning and tiered fixing, with dependency gating and release tracking. Deployments pin a released version; see [docs/releases.md](docs/releases.md).

Two independent axes control autonomy and blast radius:

- **Complexity** — measures design impact. Higher complexity reduces autonomy and requires more human design input before code is written.
- **Risk** — measures blast radius. Higher risk tightens constraints on what may be changed automatically and requires stronger review gates.

Each stage is a gate.

- Workers signal completion with `<worker-name>-ready`.
- Triage agents signal the next gate with `<triage-name>-handoff`.
- Blocking conditions use `<thing>-required`. Removing the label resumes processing. `dependency-required` is removed automatically by the dependency watcher when the work the issue depends on is finished.

## What it does

These are the flows the Concierge supports, from a first comment to a release. [docs/flows.md](docs/flows.md) says for each one what happens, which workflows carry it out and which live end-to-end scenario tests it, and lists every workflow with the events that start it.

1. From request to pull request
2. A request without enough details
3. A request outside the project's scope
4. A request that changes what exists
5. A valid request that is not urgent
6. A report that is already handled
7. A request that depends on other work
8. An issue kept out of the Concierge
9. A plan that needs a person
10. A request that belongs in another repository
11. Work sent back
12. A fix that needs two repositories
13. A maintainer decides by command
14. The status issue
15. Pausing the Concierge
16. After the merge
17. An issue that stalled
18. Labels and runs kept tidy
19. Staying current
20. A coding agent that did not start

## Releases

Deployments pin a released version, not `main`. Each release carries notes and a `release-manifest.json` with a digest for every deployable file. Versioning rules, the release procedure and what a release contains: [docs/releases.md](docs/releases.md). Deployments pick releases up with the Concierge updater: [docs/updater.md](docs/updater.md).

## Procedures

What the gates do with a real issue, and what GitHub does with a label or a run, is checked end to end in a sandbox of four tiny repositories: scenarios file mock enhancements, the real gates run on them, and the runner asserts what the design promises ([docs/e2e.md](docs/e2e.md)).

Recurring work is written down as agent skills in `.claude/skills/`, which Claude Code and GitHub's Copilot coding agent both load on demand: [`change-a-gate-workflow`](.claude/skills/change-a-gate-workflow/SKILL.md) for editing a gate safely (source, prompt hazards, tests, mutation checks, docs) and [`cut-an-issue-concierge-release`](.claude/skills/cut-an-issue-concierge-release/SKILL.md) for releasing and rolling out to the deployments (maintainers only). A skill says how; the documents in [docs/](docs/) say what the harness does and why. `tools/validate-skills.mjs` keeps the skills honest in `npm test`.

## Quick Start (Consuming Repo)

```bash
# One-time
gh extension install github/gh-aw

# Install core workflows (pin to a released tag in production, for example @v1.0.0)
gh aw add gearsnlevers/issue-concierge/issue-worker@main
gh aw add gearsnlevers/issue-concierge/issue-triage@main
gh aw add gearsnlevers/issue-concierge/plan-worker@main
gh aw add gearsnlevers/issue-concierge/plan-triage@main
gh aw add gearsnlevers/issue-concierge/pr-worker@main
gh aw add gearsnlevers/issue-concierge/pr-triage@main

# Compile and commit the generated lock files
gh aw compile
git add .github/workflows
git commit -m "Add agentic workflows"
git push
```

Update later while preserving local customizations:
```bash
gh aw update
```

For the full procedure (labels, branch protection, verification, organization installs) see [docs/deployment.md](docs/deployment.md).

## Architecture

See `docs/multi-phase-design.md` for the full model.

| Gate | Worker | Ready label | Triage | Handoff label |
|------|--------|-------------|--------|---------------|
| Issue | `issue-worker` | `issue-worker-ready` | `issue-triage` | `issue-triage-handoff` |
| Plan | `plan-worker` | `plan-worker-ready` | `plan-triage` | `plan-triage-handoff` |
| PR | `pr-worker` | `pr-worker-ready` | `pr-triage` | `pr-triage-handoff` |

The workflows are named `Issue Concierge <code> [▸ ]<Name>` so they sort in the order they run and show which ones can be started by hand (`▸`); see [docs/multi-phase-design.md](docs/multi-phase-design.md#workflow-names).

Gate labels are signals, not history: when the next signal exists the earlier gate label is removed, so an issue shows where it is now, and when an issue closes the labels that describe open work go too (the janitor, plain Actions, no LLM). The janitor also deletes the held runs the coding agent leaves behind that approving cannot make useful (the `Issue Worker` run per comment, the `Dependabot Auto-Merge` run per push, and the runs of commits its pull request has moved past), so the one run left to approve is the pipeline run for the newest commit. See [docs/multi-phase-design.md](docs/multi-phase-design.md#label-lifecycle) for the full table.

High complexity or high risk adds `plan-approval-required`, and a maintainer can add it by hand to any issue to read the plan first: the PR worker assigns no coding agent while it is present. When a maintainer removes that label, `plan-approval-resume` (plain Actions, no LLM) applies `plan-triage-handoff` and the PR gate starts. See [docs/multi-phase-design.md](docs/multi-phase-design.md).

Valid but non-urgent issues receive `backlog` and do not enter the plan gate, with one exception: a low-hanging fruit (the issue worker judges the change small and low in risk, which is low complexity and low risk) receives `low-hanging-fruit` and is handed to the plan gate anyway. Plan triage then makes the real complexity and risk call. To move a `backlog` issue forward by hand, remove `backlog` and add `issue-triage-handoff`.

A repository can add `.github/issue-concierge/scope.md` (template: [shared/scope.md](shared/scope.md)) to state what the project is for and what it will not do. A request that matches an explicit exclusion is declined with a short reason and closed as not planned (`out-of-scope`). A request that only looks like it may not fit is held for a maintainer (`scope-review`) and nothing is closed. Without the file the check is off. See [docs/multi-phase-design.md](docs/multi-phase-design.md#scope-check).

A request that changes what already exists is held for a maintainer before anything is planned: removing, renaming or replacing a command, an option, an exported function or a file format, breaking something that works today (a signature, an output format a script may parse), or changing the architecture. This is not part of the scope check and does not need a file. The issue worker judges by what the change does, not by how the issue argues for it ("nobody uses it", "it is safe", a suggested replacement); issue triage applies `needs-decision`, hands nothing on and closes nothing; and a plan that turns out to remove something carries a "Breaking change:" line that makes plan triage hold it. A plan that rests on a fact it could not confirm (the name of an object in another system, say) carries an "Unverified:" line and is held the same way, so that a coding agent is not started on a guess. Fixes, additions and refinements that leave everything working as before go through. A repository can add `.github/issue-concierge/guard.md` (template: [shared/guard.md](shared/guard.md)) to name what it protects and what it lets through freely. To accept a held request, a maintainer removes `needs-decision` and adds `issue-triage-handoff`. See [docs/multi-phase-design.md](docs/multi-phase-design.md#a-change-to-what-exists).

Every repository that runs the Concierge gets a pinned issue, "Issue Concierge status", written and kept current by a plain workflow (no model): what waits for a maintainer, the reporter replies nobody has answered, which issues the Concierge manages and which it does not (opted out, opened by bots, not yet picked up), whether the gates are healthy and what they cost. It is derived from the repository's own state, so it needs no access beyond the repository, and the Concierge never acts on it. `.github/issue-concierge/settings.yml` (template: [shared/settings.yml](shared/settings.yml)) turns it off, changes how far back it looks for replies, or asks it to mention the maintainers about what has waited for them too long (`mention-after-days`). See [docs/multi-phase-design.md](docs/multi-phase-design.md#the-maintainers-view).

An issue that waits for a maintainer carries the command they need next. A comment starting with `/accept`, `/decline [reason]`, `/approve`, `/replan` or `/retry` does what the role can already do by hand with the labels, with the person who gave it named in the thread, and one comment of the bot, always the last, says which command applies to this issue. Triage is the default role, so people who triage but do not write code can decide (`commands-need` in `settings.yml`); `commands: false` turns it off. See [docs/multi-phase-design.md](docs/multi-phase-design.md#commands-and-the-options-comment).

To stop the Concierge in a repository, create the repository variable `ISSUE_CONCIERGE_PAUSED` with the value `true` (anyone with write access in an organisation repository can; `CONCIERGE_PAUSED`, its name in v2.0.x, still works). Every gate and every workflow that acts on an issue or a pull request then skips its run, which costs nothing, the status issue shows a banner, and a run started by hand still works. Delete the variable to resume. See [docs/multi-phase-design.md](docs/multi-phase-design.md#pausing-the-concierge).

A repository can also tell coding agents how to work on it, in the files they already load: `AGENTS.md` at the root (template: [shared/agents.md](shared/agents.md)), `.github/copilot-instructions.md`, and `.github/instructions/*.instructions.md` with `applyTo` globs. The plan worker lists the rules that apply to a change in its plan, the PR worker tells the coding agent to follow them, and PR triage adds a "Repository rules:" line to its comment. Both gates read the default branch only, so a pull request cannot weaken the rules it is judged by, and the guidance stays advisory: it never changes a label, a gate or an approval. Without the files nothing changes, and `check-deployment` only prints a notice. See [docs/multi-phase-design.md](docs/multi-phase-design.md#repository-guidance).

A repository can also keep its design decisions as records in `docs/decisions/` (or `decisions/` at the repository root when `docs/` is generated; `NNNN-short-title.md` files, an index, frontmatter with a `status:` and optional `applies-to:` globs; template: [shared/decision-record.md](shared/decision-record.md)). The plan worker lists the accepted records that apply to a request and says when the request conflicts with one, which makes plan triage hold the issue for a maintainer's decision; the PR worker tells the coding agent to follow them, and PR triage adds a "Decisions:" line to its comment. Both gates read the default branch only, and a record never changes a label, a gate or an approval. Without either folder nothing changes, and `check-deployment` only prints a notice. See [docs/multi-phase-design.md](docs/multi-phase-design.md#decision-records).

The harness only processes work from people. `issue-worker`, `issue-triage`, `plan-worker`, `plan-triage`, `pr-worker`, `related-repo-closer` and `waiting-for-release` skip issues authored by a bot (for example the `[aw] ... failed` issues gh-aw files about its own failures), and `issue-worker` also skips bot comments and comments on pull requests. The check is an activation condition, so a skipped event costs no AI credits. To process a bot-authored issue on purpose, run **Issue Worker** from the Actions tab with its issue number.

To keep an item out of the harness entirely, a maintainer adds the label `no-auto-processing`. Nothing starts for an issue that carries it (not a comment, an edit or a reopen), no gate, workflow or script labels, comments on or closes it, and a closed issue gets no "Fixed in" or "Included in" comment. Removing the label hands the issue over: the issue worker starts once. A repository that adopts the Concierge with issues of its own labels them once. An open issue assigned to a person is kept out the same way: the janitor adds the label when the issue is assigned, unless the coding agent or another bot is assigned too, or plan triage has already handed the issue on or classified it (GitHub assigns the owner of the agent's token with the agent, so a person alone is not enough); unassigning does not take the label away, and the issue worker does not start for an issue opened or reopened with a person assigned. The rule is [an item a person handles is never touched by the Concierge](https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0043-an-item-a-person-handles-is-never-touched-by-the-concierge.md), which replaces [an item labelled no-auto-processing is never touched](https://github.com/gearsnlevers/issue-concierge/blob/main/docs/decisions/0028-an-item-labelled-no-auto-processing-is-never-touched.md); how it works and where each workflow checks it is in [docs/multi-phase-design.md](docs/multi-phase-design.md#opting-an-item-out).

An issue that declares `Depends on:` an unfinished issue or pull request receives `dependency-required` and stops at the issue gate. `dependency-watch` resolves it deterministically (no LLM) and resumes the issue, within a minute of a same-repository dependency merging or closing. For split-repo projects, a library dependency counts only when it is merged, released, installable, and pinned by the consuming repository. See [shared/dependencies.md](shared/dependencies.md).

### Safety Model
- Standard agents run read-only; writes go through validated safe-outputs.
- Threat detection scans proposed outputs before application.
- Network access, credit budgets, and execution time are capped per workflow.
- Auto-merge for the lowest complexity and risk combination is aspirational and not enabled anywhere yet: the harness is new and has not proven reliable, and it must first stop out-of-scope issues reliably. The Concierge never merges or enables it, and it would still depend on repository branch protection.

## Recommended Labels

Create these in consuming repositories (full list and colors in [docs/deployment.md](docs/deployment.md)):

| Label | Axis | Meaning |
|-------|------|---------|
| `complexity/low` | Complexity | Mechanical or minimal design impact; high autonomy possible |
| `complexity/medium` | Complexity | Bounded design decisions; moderate autonomy |
| `complexity/high` | Complexity | Significant design impact |
| `risk/low` | Risk | Limited blast radius |
| `risk/medium` | Risk | Normal code changes |
| `risk/high` | Risk | Security, auth, data integrity, availability, or public API impact |
| `plan-approval-required` | Gate | Added by plan triage for high complexity or high risk, or by a maintainer by hand. Nothing is assigned while it is present. Removing it resumes the issue (`plan-approval-resume` hands it to the PR gate) |
| `agent-start-failed` | Gate | The coding agent said it could not start work on the issue (added by the agent start watch); a maintainer gives `/retry` to take the empty start back and hand the issue on again |
| `needs-info` | Quality | Missing reproduction steps or details |
| `dependency-required` | Gate | Issue declares a dependency that is not finished; the watcher removes it (see [shared/dependencies.md](shared/dependencies.md)) |
| `dependency-satisfied` | Gate | Dependencies finished (or cleared by a maintainer); issue triage lets the issue through |
| `backlog` | Quality | Valid but not urgent; do not plan or implement now |
| `low-hanging-fruit` | Quality | Valid but not urgent, small and low risk; handed to the plan gate anyway |
| `out-of-scope` | Quality | Matches an explicit exclusion in the project's `scope.md`; closed as not planned |
| `scope-review` | Quality | May not fit the project's scope; a maintainer decides |
| `needs-decision` | Quality | Changes what exists (a removal, a rename, a replacement, a change of behavior or architecture); a maintainer decides before anything is planned |
| `declined` | Quality | Closed by a maintainer's decision (`/decline`); not planned |
| `issue-worker-ready` | Gate | Issue worker finished |
| `issue-triage-handoff` | Gate | Issue triage finished; plan worker may run |
| `plan-worker-ready` | Gate | Plan worker finished |
| `plan-triage-handoff` | Gate | Plan triage finished; PR worker may run |
| `pr-worker-ready` | Gate | Coding agent finished |
| `pr-triage-handoff` | Gate | PR triage finished; merge rules may act |
| `duplicate` | Quality | Strong duplicate match |
| `priority/p0` … `priority/p2` | Priority | Urgency |

## Routing Matrix (default)

| Complexity \ Risk | Low | Medium | High |
|-------------------|-----|--------|------|
| Low | Agent + human review (auto-merge is aspirational) | Agent + human review | Stop until `plan-approval-required` is removed, then hand off (agent + human review + tight path limits) |
| Medium | Agent + human review | Agent + human review | Stop until `plan-approval-required` is removed, then hand off (human review required) |
| High | Stop until `plan-approval-required` is removed, then hand off | Stop until `plan-approval-required` is removed, then hand off | Stop until `plan-approval-required` is removed, then hand off |

The matrix is fixed in the workflows. A repository tunes what counts as complex or risky in `complexity.md` and `risk.md` (see Fine-tuning per Repository).

## Repository configuration

The harness relies on ordinary GitHub branch protection; auto-merge is not used yet. Recommended settings for the default branch (details in [docs/deployment.md](docs/deployment.md)):

| Setting | Value | Reason |
|---------|-------|--------|
| Require a pull request before merging | On | Direct pushes bypass the PR gate |
| Required approving reviews | 0 | Would let low/low auto-merge work once it is enabled; human review for medium/high is enforced by labels and process, not by a blanket review requirement |
| Dismiss stale pull request approvals | Off | Only relevant when required reviews > 0 |
| Require status checks to pass | On (your CI) | Any auto-merge waits for green checks |
| Require conversation resolution | Off | Optional; not required for the harness |
| Allow force pushes | Off | Protects history |
| Allow deletions | Off | Protects the branch |
| Auto-merge | Off | Aspirational, not enabled anywhere yet; the Concierge never enables it |

Also create the labels listed above. Without the labels the workflows cannot signal or classify.

## Fine-tuning per Repository

A repository tunes the gates with optional files under `.github/issue-concierge/`, never by editing the installed workflows, because an update replaces those (with the Concierge updater, the update pull request lists every managed file a deployment edited):
- `issue-completeness.md`: what a complete report is, if the issue templates do not say.
- `scope.md`: what the project does not do.
- `guard.md`: what the project protects from change, and what it lets through freely.
- `settings.yml`: what the Concierge does in this repository and what it does not: the status issue, the comment commands and who may use them, how far it looks back for reporter replies, and when to mention the maintainers.
- `complexity.md` and `risk.md`: what the two gauges mean in this repository.
- `related-repos.md`: which repository owns what, with the secret and release rules for each.

Templates are in `shared/`. A repository can also supply an environment agent (see `shared/env-agent-contract.md`). Credit budgets, models and the routing and safety logic stay in this repository and change by release.

## Structure

```
.
├── README.md
├── AGENTS.md, CLAUDE.md     instructions for coding agents that work on this repository
├── CHANGELOG.md
├── aw.yml                   the manifest of the gh-aw definitions
├── requirements.json        the gh-aw version the workflows are compiled with
├── .claude/skills/          agent skills: change-a-gate-workflow, cut-an-issue-concierge-release, record-a-decision
├── .github/workflows/       the CI, release, currency check and end-to-end run of this repository (not delivered)
├── docs/
│   ├── decisions/           the decision records of the Concierge itself
│   ├── deployment.md
│   ├── e2e.md
│   ├── flows.md
│   ├── multi-phase-design.md
│   ├── releases.md
│   └── updater.md
├── workflows/               in the order they run; what each does: docs/flows.md
│   ├── issue-worker.md
│   ├── issue-triage.md
│   ├── dependency-watch.yml
│   ├── reporter-notify.yml
│   ├── stalled-issue-sweep.yml
│   ├── plan-worker.md
│   ├── plan-triage.md
│   ├── plan-approval-resume.yml
│   ├── spawn-work-items.yml
│   ├── pr-worker.md
│   ├── pr-ready-signal.yml
│   ├── agent-start-watch.yml
│   ├── pr-triage.md
│   ├── janitor.yml
│   ├── related-repo-closer.yml
│   ├── waiting-for-release.yml
│   ├── issue-concierge.yml
│   ├── release-closer.md
│   ├── issue-concierge-updater.yml
│   ├── check-deployment.yml
│   ├── route-back.yml
│   ├── status.yml
│   └── commands.yml
├── scripts/                 what the plain workflows run
│   ├── agent-start-watch.mjs
│   ├── assigned.mjs
│   ├── check-deployment.mjs
│   ├── commands.mjs
│   ├── dependency-watch.mjs
│   ├── issue-concierge-paths.mjs
│   ├── issue-concierge-settings.mjs
│   ├── issue-concierge-state.mjs
│   ├── issue-concierge-triggers.mjs
│   ├── issue-concierge-updater.mjs
│   ├── janitor.mjs
│   ├── opt-out.mjs
│   ├── plan-approval-resume.mjs
│   ├── pr-ready-signal.mjs
│   ├── related-repo-closer.mjs
│   ├── reporter-notify.mjs
│   ├── resolution.mjs
│   ├── route-back.mjs
│   ├── spawn-work-items.mjs
│   ├── stalled-issue-sweep.mjs
│   └── status-issue.mjs
├── shared/                  templates for a repository's own files, and the policies the gates read
│   ├── agents.md
│   ├── complexity.md
│   ├── decision-record.md
│   ├── dependencies.md
│   ├── env-agent-contract.md
│   ├── guard.md
│   ├── issue-completeness.md
│   ├── related-repos.md
│   ├── risk.md
│   ├── safety-policy.md
│   ├── scope.md
│   └── settings.yml
└── tools/                   tests, the release manifest builder, the compile smoke and the end-to-end runner (tools/e2e)
```

## Operational Notes

- Inference cost depends on the chosen engine.
- Set `max-ai-credits` and `timeout-minutes` on every workflow. Early gates use smaller budgets.
- Never rely on an HTML comment in a workflow prompt: gh-aw removes them, even inside a code fence, when it renders the prompt. Describe the text in words instead (`tools/prompt-hazards.test.mjs` enforces this).
- Monitor with `gh aw logs` and `gh aw audit`.

## Next Steps

1. Follow [docs/deployment.md](docs/deployment.md) to install, compile, label, and protect the target repository.
2. Optionally inject an environment agent (see `shared/env-agent-contract.md` and `docs/multi-phase-design.md`).
3. Point engines at a self-hosted OpenAI-compatible endpoint if required.
