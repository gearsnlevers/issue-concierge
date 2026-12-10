// The entry workflow of the Issue Concierge, as test support: tools/entry-workflow.test.mjs, tools/workflow-starts.test.mjs and the tests of the
// handlers read `workflows/issue-concierge.yml` through this file. Not part of a release.
//
// Terms. The ENTRY WORKFLOW is the one plain workflow `workflows/issue-concierge.yml`. A HANDLER is one of the 13 plain workflows of v2.6.0
// (the files in tools/fixtures/handlers-before-the-entry/, byte for byte); it is now a set of JOBS of the entry. There is no router: no job
// decides which handlers run. A job starts for an event when the term added to its former `if:` holds, and that term is derived here from the
// `on:` of the former file, so that the one place that says it is the one place a test can check.
import { read } from './workflow-condition.mjs';

/** The file of the entry workflow in `workflows/`, and the folder of the former files of the handlers. */
export const ENTRY_FILE = 'issue-concierge.yml';
export const BEFORE_DIR = 'tools/fixtures/handlers-before-the-entry';

/** The handlers, in the order of the pipeline (the order the jobs have in the entry): the file stem of the former workflow, which is also the value of the input `handler`. */
export const HANDLERS = [
  'dependency-watch', 'reporter-notify', 'stalled-issue-sweep', 'plan-approval-resume', 'spawn-work-items', 'pr-ready-signal', 'agent-start-watch',
  'janitor', 'related-repo-closer', 'waiting-for-release', 'route-back', 'status', 'commands',
];

/**
 * The ONE place that maps the names of the table (tools/fixtures/workflow-starts.json: the file stem of the former workflow for its first job, `stem/job` for
 * another) to the ids of the jobs of the entry (an id has no slash). The first job of a handler keeps the stem.
 */
export const JOB_ID_OF = {
  'dependency-watch': 'dependency-watch',
  'reporter-notify': 'reporter-notify',
  'stalled-issue-sweep': 'stalled-issue-sweep',
  'plan-approval-resume': 'plan-approval-resume',
  'spawn-work-items': 'spawn-work-items',
  'pr-ready-signal': 'pr-ready-signal',
  'agent-start-watch': 'agent-start-watch',
  janitor: 'janitor',
  'janitor/held-runs': 'janitor-held-runs',
  'janitor/assigned': 'janitor-assigned',
  'related-repo-closer': 'related-repo-closer',
  'waiting-for-release': 'waiting-for-release',
  'route-back': 'route-back',
  status: 'status',
  commands: 'commands',
  'commands/delete-branches': 'commands-delete-branches',
};
/** The name in the table of a job of the entry, or undefined. */
export const tableNameOfJob = (id) => Object.keys(JOB_ID_OF).find((name) => JOB_ID_OF[name] === id);
/** The handler a job of the entry belongs to: its table name up to the slash. */
export const handlerOfJob = (id) => tableNameOfJob(id)?.split('/')[0];

/** Job ids whose former `if:` named a job by its old id. A condition that reads another job's result is written with the new id. */
export const RENAMED_NEEDS = { clean: 'janitor' };

// ------------------------------------------------------------------ the terms

const jsonList = (list) => `fromJSON('${JSON.stringify(list)}')`;

/**
 * The alternatives of the term a job gets for its handler, from the `on:` of the former file (`triggers` is `triggersOf` of that text): the run by hand of this
 * handler (only with `issue_number` when the former workflow required it, which GitHub enforced then, and not with `dry_run` when the former workflow had
 * no such input, so that a run that asks for no change never makes one), and each event with its actions, each schedule string. A branch or path filter of the `on:` stays in the `on:` of the entry (only one handler has it), so the term names the event only.
 * The janitor has three jobs and every one gets the term of the janitor: its former `if:` then decides, as it did.
 */
export function termAlternatives(handler, triggers, { requiresIssueNumber = false, hasDryRun = true } = {}) {
  const alternatives = [`github.event_name == 'workflow_dispatch' && inputs.handler == '${handler}'${requiresIssueNumber ? " && inputs.issue_number != ''" : ''}${hasDryRun ? '' : ' && !inputs.dry_run'}`];
  for (const [event, t] of Object.entries(triggers)) {
    if (event === 'workflow_dispatch') continue;
    if (event === 'schedule') for (const cron of t.cron) alternatives.push(`github.event_name == 'schedule' && github.event.schedule == '${cron}'`);
    else if (event === 'push') alternatives.push("github.event_name == 'push'");
    else if (t.types.length === 1) alternatives.push(`github.event_name == '${event}' && github.event.action == '${t.types[0]}'`);
    else alternatives.push(`github.event_name == '${event}' && contains(${jsonList(t.types)}, github.event.action)`);
  }
  return alternatives;
}
/** The term as one expression, normalised: the alternatives joined by `||`. */
export const termOf = (handler, triggers, inputs) => termAlternatives(handler, triggers, inputs).join(' || ');

/** The `${{ }}` parts of a template such as `janitor-${{ a }}-${{ b }}`, as `{ format, args }` for `format()`; a template without one gives `{ constant }`. */
export function groupParts(template) {
  const args = [];
  const format = template
    .split(/(\$\{\{.*?\}\})/)
    .map((part) => {
      const m = part.match(/^\$\{\{\s*(.*?)\s*\}\}$/);
      if (!m) return part.replace(/[{}]/g, (c) => c + c);
      args.push(m[1]);
      return `{${args.length - 1}}`;
    })
    .join('');
  return args.length ? { format, args } : { constant: template };
}

/** The group a job has in the entry: the group of the former workflow (the janitor's second and third job get their own, see the entry) when the term holds, a key of its own for this run when it does not. */
export function hedgedGroup(term, id, template) {
  const parts = groupParts(template);
  const own = parts.constant !== undefined ? `'${parts.constant}'` : `format('${parts.format}', ${parts.args.join(', ')})`;
  return `(${term}) && ${own} || format('${id}-skipped-{0}', github.run_id)`;
}

// ------------------------------------------------------------------ reading a workflow file

const indentOf = (line) => line.search(/\S/);

/** The jobs of a workflow text: `{ id, comment: [lines above], lines: [the job, from its id line] }`, and the lines before `jobs:` and the jobs' comments. */
export function splitJobs(text) {
  const lines = text.replace(/\n$/, '').split('\n');
  const start = lines.findIndex((l) => l === 'jobs:');
  if (start < 0) throw new Error('no jobs:');
  const ids = [];
  for (let i = start + 1; i < lines.length; i += 1) if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i])) ids.push(i);
  const jobs = ids.map((at, k) => {
    let from = at;
    while (from - 1 > (k ? ids[k - 1] : start) && /^ {2}#/.test(lines[from - 1])) from -= 1;
    const next = k + 1 < ids.length ? ids[k + 1] : lines.length;
    let end = next;
    if (k + 1 < ids.length) while (end - 1 > at && /^ {2}#/.test(lines[end - 1])) end -= 1;
    while (end - 1 > at && lines[end - 1].trim() === '') end -= 1;
    return { id: lines[at].trim().slice(0, -1), comment: lines.slice(from, at), lines: lines.slice(at, end), from };
  });
  return { before: lines.slice(0, start + 1), jobs };
}

/** The keys of a job at indent 4 with the lines each owns (a comment at indent 4 above a key belongs to that key): `{ key, lines }` in order. `steps` runs to the end of the job. */
export function jobFields(job) {
  const fields = [];
  let pending = [];
  for (const line of job.lines.slice(1)) {
    const key = line.match(/^ {4}([A-Za-z-]+):(.*)$/);
    if (key) {
      fields.push({ key: key[1], lines: [...pending, line], keyLine: line });
      pending = [];
    } else if (/^ {4}#/.test(line) && fields.at(-1)?.key !== 'steps') pending.push(line);
    else if (fields.length) fields.at(-1).lines.push(line);
  }
  return fields;
}
export const fieldOf = (job, key) => jobFields(job).find((f) => f.key === key) ?? null;

/** The value of a scalar key, joined if it is a folded block (`>-`); the `${{ }}` around a whole expression is dropped. */
export function scalarOf(field) {
  if (!field) return null;
  const first = field.keyLine.replace(/^ {4}[A-Za-z-]+:\s*/, '').trim();
  let value = first;
  if (/^[>|][-+]?$/.test(first)) {
    value = field.lines
      .slice(field.lines.indexOf(field.keyLine) + 1)
      .filter((l) => l.trim() !== '' && !l.trim().startsWith('#'))
      .map((l) => l.trim())
      .join(' ');
  }
  return value.replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1');
}

/** The lines of a nested block (permissions, outputs, concurrency) as `{ key: value }`. */
export function mapOf(field) {
  const out = {};
  for (const line of field.lines.slice(field.lines.indexOf(field.keyLine) + 1)) {
    const m = line.match(/^ {6}([A-Za-z-]+):\s*(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
/** The folded or plain value of `concurrency.group`. */
export function groupOf(job) {
  const field = fieldOf(job, 'concurrency');
  if (!field) return null;
  const at = field.lines.findIndex((l) => /^ {6}group:/.test(l));
  const first = field.lines[at].replace(/^ {6}group:\s*/, '').trim();
  if (!/^[>|][-+]?$/.test(first)) return first;
  const parts = [];
  for (let i = at + 1; i < field.lines.length && indentOf(field.lines[i]) > 6; i += 1) parts.push(field.lines[i].trim());
  return parts.join(' ');
}

/** The workflow-level `permissions:` block of a former file, with the comment above it: lines. */
export function workflowPermissions(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^permissions:/.test(l));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && /^ {2}\S/.test(lines[end])) end += 1;
  let from = at;
  while (from > 0 && lines[from - 1].startsWith('#')) from -= 1;
  return { comment: lines.slice(from, at), lines: lines.slice(at, end) };
}
/** The workflow-level `concurrency.group` of a former file. */
export function workflowGroup(text) {
  return text.match(/^concurrency:\n  group: (.*)\n/m)?.[1] ?? null;
}

/** The inputs of the run by hand of a former file: `{ name: { required, type, description, default } }`. */
export function inputsOf(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^ {2}workflow_dispatch:/.test(l));
  const out = {};
  if (at < 0) return out;
  let current = null;
  for (let i = at + 1; i < lines.length && (/^ {3,}/.test(lines[i]) || lines[i].trim() === ''); i += 1) {
    const name = lines[i].match(/^ {6}([A-Za-z_-]+):\s*$/);
    const prop = lines[i].match(/^ {8}([a-z]+):\s*(.*)$/);
    if (name) {
      current = name[1];
      out[current] = {};
    } else if (prop && current) out[current][prop[1]] = prop[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  for (const input of Object.values(out)) input.required = input.required === 'true';
  return out;
}

// ------------------------------------------------------------------ the former files and the entry

/** The former files of the handlers: `{ handler: text }`. */
export const beforeTexts = () => Object.fromEntries(HANDLERS.map((h) => [h, read(`${BEFORE_DIR}/${h}.yml`)]));
export const entryText = () => read(`workflows/${ENTRY_FILE}`);
/** The jobs of the entry as `splitJobs` reads them. */
export const entryJobs = () => splitJobs(entryText()).jobs;
export const entryJob = (id) => {
  const job = entryJobs().find((j) => j.id === id);
  if (!job) throw new Error(`no job ${id} in the entry workflow`);
  return job;
};
/** The jobs of a handler in the entry, in order. */
export const jobsOfHandler = (handler) => entryJobs().filter((j) => handlerOfJob(j.id) === handler);
/** The text of a handler in the entry: the comment above each of its jobs and the jobs themselves. For the tests that read what a handler says and does. */
export const handlerText = (handler) => jobsOfHandler(handler).map((j) => [...j.comment, ...j.lines].join('\n')).join('\n') + '\n';
/** The `if:` of a job of the entry, with the term, as one line. */
export const jobCondition = (id) => scalarOf(fieldOf(entryJob(id), 'if'));

/**
 * The start term of a job, without the parentheses: the group at the front of its condition that says which events, which schedule
 * strings and which run by hand start it. What follows it is the condition its former workflow had, unchanged.
 */
export function jobTerm(id) {
  const condition = jobCondition(id);
  let depth = 0;
  let inString = false;
  for (let i = 0; i < condition.length; i += 1) {
    const char = condition[i];
    if (char === "'") inString = !inString;
    if (inString) continue;
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return condition.slice(1, i);
    }
  }
  throw new Error(`${id}: the condition does not start with a term`);
}

/**
 * A hand-built context of an event, completed for a job of the entry as GitHub would give it: for a run by hand the input `handler`
 * of the job (and an issue and pull request number, which the context may override), for a schedule the string that starts the job.
 * The tests that evaluate a condition for an event they describe in a few fields use it to leave the term out of their way.
 */
export function startContext(id, ctx) {
  const out = { ...ctx, inputs: { ...ctx.inputs }, github: { ...ctx.github, event: { ...ctx.github?.event } } };
  if (out.github.event_name === 'workflow_dispatch') out.inputs = { handler: handlerOfJob(id), issue_number: '5', pr_number: '5', ...ctx.github.event?.inputs, ...ctx.inputs };
  if (out.github.event_name === 'schedule') out.github.event.schedule ??= /github\.event\.schedule == '([^']+)'/.exec(jobTerm(id))?.[1];
  return out;
}
