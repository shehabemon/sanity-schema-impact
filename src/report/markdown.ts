import { describeResult, documentsPhrase } from './describe.js';
import {
  datasetReports,
  hasNoImpact,
  NO_FOLDS,
  rowFolds,
  ruleLabel,
  visibleGroups,
  type RefInfo,
  type Report,
} from './model.js';
import type { ImpactResult } from '../impact/run.js';
import type { MarkerGroup } from '../validation/diff.js';
import {
  describeFinding,
  QUERY_NOTE,
  queryLabel,
  querySummary,
  skippedSummary,
} from '../queries/describe.js';
import type { QueryCheck } from '../queries/evaluate.js';

/** The Action looks for this line to find and update its own comment. */
export const COMMENT_MARKER = '<!-- sanity-schema-impact -->';

/** The second line of a comment with nothing to show. The Action doesn't create a comment for it. */
export const NOTHING_TO_REPORT = '<!-- sanity-schema-impact: nothing to report -->';

const MIGRATIONS_NOTE =
  'To clean up what the change leaves behind, run the CLI locally with `--migrations`. It writes migration files for you to review ([how](https://github.com/shehabemon/sanity-schema-impact/blob/main/docs/reference.md#migration-scaffolds)).';

/**
 * The marker for one check. Each workspace gets its own comment, and a check against the deployed
 * schema gets another, so two checks on the same pull request don't overwrite each other. Without
 * either, the plain marker is used.
 */
export function commentMarker(options: { workspace?: string; deployed?: boolean } = {}): string {
  const parts = ['<!-- sanity-schema-impact'];
  if (options.workspace !== undefined) parts.push(`workspace=${options.workspace}`);
  if (options.deployed === true) parts.push('base=deployed');
  return `${parts.join(' ')} -->`;
}

function targetText(report: Report): string {
  const workspace = report.workspace === undefined ? '' : `, workspace \`${report.workspace}\``;
  const names = datasetReports(report).map((each) => `\`${each.dataset}\``);
  const datasets =
    names.length === 1 ? `dataset ${names.join('')}` : `datasets ${names.join(', ')}`;
  return `project \`${report.projectId}\`, ${datasets}${workspace}`;
}

const MAX_GROUP_ROWS = 25;
const MAX_MESSAGE_LENGTH = 160;
const SPECIAL_CHARACTERS = /[\\`*_[\]<>|~]/g;

/** Escapes text for a paragraph or a table cell. */
export function escapeText(text: string): string {
  return text.replace(SPECIAL_CHARACTERS, '\\$&').replace(/\r?\n/g, ' ');
}

/** Like `escapeText`, but code spans are copied as they are, so nothing gets escaped twice. */
export function escapeMarkdown(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part, index) => (index % 2 === 1 ? part.replace(/\r?\n/g, ' ') : escapeText(part)))
    .join('');
}

function plural(n: number, singular: string, pluralForm: string): string {
  return `${String(n)} ${n === 1 ? singular : pluralForm}`;
}

function truncate(text: string): string {
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...` : text;
}

/** Branch or commit, then its short SHA. A detached head only shows the short SHA once. */
function refText(ref: RefInfo): string {
  const name = ref.ref.replace(/`/g, '');
  if (ref.sha === undefined) return `\`${name}\``;
  const short = ref.sha.slice(0, 7);
  const label = name === short ? `\`${short}\`` : `\`${name}\` (\`${short}\`)`;
  return ref.uncommitted === true ? `${label} + uncommitted changes` : label;
}

function groupRow(group: MarkerGroup): string {
  const rule = ruleLabel(group.code, truncate(group.message));
  return `| ${group.level} | ${escapeText(group.documentType)} | ${escapeText(group.pathPattern)} | ${escapeText(rule)} | ${documentsPhrase(group)} |`;
}

function changeTable(sentences: readonly string[]): string[] {
  return ['| Schema change |', '|---|', ...sentences.map((sentence) => `| ${sentence} |`)];
}

/**
 * One row per change. Changes with no documents go into a collapsed block below the rest, unless
 * every change is like that, in which case the table stays as it is.
 */
function structureSection(report: Report): string[] {
  if (report.changes.length === 0) return ['No schema changes found.'];
  const folds = rowFolds(report);
  const rows = report.changes.map((result, index) => {
    const fold = folds.get(index) ?? NO_FOLDS;
    return {
      sentence: escapeMarkdown(describeResult(result, fold)),
      quiet: hasNoImpact(result, fold),
    };
  });
  const shown = rows.filter((row) => !row.quiet).map((row) => row.sentence);
  const quiet = rows.filter((row) => row.quiet).map((row) => row.sentence);
  if (shown.length === 0) return changeTable(rows.map((row) => row.sentence));

  const lines = changeTable(shown);
  if (quiet.length > 0) {
    lines.push(
      '',
      '<details>',
      `<summary>${plural(quiet.length, 'more change', 'more changes')} with no existing documents</summary>`,
      '',
      ...changeTable(quiet),
      '',
      '</details>',
    );
  }
  return lines;
}

/** Queries are named by their variable or their place, and each finding is one line in the cell. */
function queriesSection(check: QueryCheck): string[] {
  const lines = [escapeMarkdown(querySummary(check))];
  if (check.affected.length > 0) {
    lines.push(
      '',
      '| Query | What changes in its result |',
      '|---|---|',
      ...check.affected.map(
        (query) =>
          `| ${escapeMarkdown(queryLabel(query))} | ${query.findings.map((finding) => escapeMarkdown(describeFinding(finding))).join('<br>')} |`,
      ),
      '',
      escapeMarkdown(QUERY_NOTE),
    );
  }
  if (check.skipped.length > 0) {
    lines.push(
      '',
      '<details>',
      `<summary>${skippedSummary(check)}</summary>`,
      '',
      '| Query | Why |',
      '|---|---|',
      ...check.skipped.map(
        (query) => `| ${escapeMarkdown(queryLabel(query))} | ${escapeMarkdown(query.reason)} |`,
      ),
      '',
      '</details>',
    );
  }
  return lines;
}

function validationSection(report: Report): string[] {
  const validation = report.validation;
  if (!('introduced' in validation)) {
    return [`Validation skipped: ${escapeText(validation.skipped)}`];
  }

  const groups = visibleGroups(report);
  const lines: string[] = [];
  if (groups.length === 0) {
    lines.push('No new validation problems.');
  } else {
    lines.push('| Level | Type | Path | Rule | Documents |', '|---|---|---|---|---|');
    lines.push(...groups.slice(0, MAX_GROUP_ROWS).map(groupRow));
    const left = groups.length - MAX_GROUP_ROWS;
    if (left > 0) {
      lines.push(
        '',
        `${plural(left, 'more group', 'more groups')} not shown. The JSON output has all of them.`,
      );
    }
  }
  if (validation.resolvedCount > 0) {
    lines.push(
      '',
      `${plural(validation.resolvedCount, 'problem', 'problems')} fixed by this change.`,
    );
  }
  return lines;
}

function rules(failures: readonly string[]): string {
  return failures.map((rule) => `\`${rule}\``).join(', ');
}

type RuleList = 'failures' | 'warnings';

/** With several datasets, each dataset is named with its own rules. */
function ruleText(report: Report, list: RuleList): string {
  if (report.datasets === undefined) return rules(report[list]);
  return report.datasets
    .filter((dataset) => dataset[list].length > 0)
    .map((dataset) => `${rules(dataset[list])} in \`${dataset.dataset}\``)
    .join('; ');
}

/** Problems the change fixed, which the report shows too. Zero when validation was skipped. */
function fixedCount(report: Report): number {
  return 'introduced' in report.validation ? report.validation.resolvedCount : 0;
}

/**
 * True when no dataset has a change, a visible validation group or a fixed problem, and no query is
 * affected. Such a report has nothing worth a comment.
 */
export function nothingToReport(report: Report): boolean {
  return (
    (report.queries?.affected.length ?? 0) === 0 &&
    datasetReports(report).every(
      (each) =>
        each.changes.length === 0 && visibleGroups(each).length === 0 && fixedCount(each) === 0,
    )
  );
}

/** Removing a field, renaming it or deleting a type leaves data behind, and a migration can clean it up. */
function leavesDataBehind(result: ImpactResult): boolean {
  if (!('published' in result)) return false;
  if (result.published + result.drafts + result.versions === 0) return false;
  const kind = result.change.kind;
  return kind === 'removed-field' || kind === 'possible-rename' || kind === 'removed-type';
}

function resultLines(report: Report): string[] {
  const lines = [
    report.failures.length === 0
      ? 'No rules failed.'
      : `Failed rules: ${ruleText(report, 'failures')}.`,
  ];
  if (report.failures.length > 0 && report.accepted !== undefined) {
    lines.push(
      '',
      `Accepted: the pull request has the **${escapeText(report.accepted.label)}** label, so the check passes.`,
    );
  }
  if (report.warnings.length > 0) {
    lines.push('', `Warnings, not failing the check: ${ruleText(report, 'warnings')}.`);
  }
  return lines;
}

/** Structure and validation for one dataset, under headings of the given level. */
function datasetSections(report: Report, heading: string): string[] {
  return [
    `${heading} Structure`,
    '',
    ...structureSection(report),
    '',
    `${heading} Validation`,
    '',
    ...validationSection(report),
    '',
  ];
}

/** The PR comment body. It holds no timestamp, so the same inputs give the same text. */
export function toMarkdown(report: Report): string {
  const queries =
    report.queries === undefined ? [] : ['### Queries', '', ...queriesSection(report.queries), ''];
  const body =
    report.datasets === undefined
      ? [
          '### Structure',
          '',
          ...structureSection(report),
          '',
          ...queries,
          '### Validation',
          '',
          ...validationSection(report),
          '',
        ]
      : [
          ...datasetReports(report).flatMap((each) => [
            `### Dataset \`${each.dataset}\``,
            '',
            ...datasetSections(each, '####'),
          ]),
          ...queries,
        ];
  const lines = [
    commentMarker({
      ...(report.workspace === undefined ? {} : { workspace: report.workspace }),
      // A git base always has a commit. A base without one is the deployed schema.
      deployed: report.base.sha === undefined,
    }),
    ...(nothingToReport(report) ? [NOTHING_TO_REPORT] : []),
    '## Schema impact',
    '',
    `${refText(report.base)} to ${refText(report.head)}, ${targetText(report)}.`,
    '',
    ...body,
    '### Result',
    '',
    ...resultLines(report),
    ...(datasetReports(report).some((each) => each.changes.some(leavesDataBehind))
      ? ['', MIGRATIONS_NOTE]
      : []),
  ];
  return `${lines.join('\n')}\n`;
}
