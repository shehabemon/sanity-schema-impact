import { describeResult, documentsPhrase } from './describe.js';
import { describeFinding, queryLabel, querySummary, skippedSummary } from '../queries/describe.js';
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

export interface TableOptions {
  readonly colour: boolean;
}

const RED = '\u001b[31m';
const GREEN = '\u001b[32m';
const YELLOW = '\u001b[33m';
const RESET = '\u001b[0m';

function paint(text: string, code: string, enabled: boolean): string {
  return enabled ? `${code}${text}${RESET}` : text;
}

/** Pads each cell to the widest cell in its column. Cells are plain text, so `length` is exact. */
function columns(rows: string[][]): string[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  }
  return rows.map((row) =>
    row
      .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
      .join('  ')
      .trimEnd(),
  );
}

function refLine(ref: RefInfo): string {
  const label = ref.sha === undefined ? ref.ref : `${ref.ref} (${ref.sha.slice(0, 7)})`;
  return ref.uncommitted === true ? `${label} + uncommitted changes` : label;
}

function structureLines(report: Report): string[] {
  if (report.changes.length === 0) return ['  No schema changes found.'];
  // Rows with documents, or with something the Studio flags, come first. Each part keeps its order.
  const folds = rowFolds(report);
  const rows = report.changes.map((result, index) => ({
    result,
    fold: folds.get(index) ?? NO_FOLDS,
  }));
  const ordered = [
    ...rows.filter(({ result, fold }) => !hasNoImpact(result, fold)),
    ...rows.filter(({ result, fold }) => hasNoImpact(result, fold)),
  ];
  return ordered.map(({ result, fold }) => `  ${describeResult(result, fold)}`);
}

function validationLines(report: Report): string[] {
  if (!('introduced' in report.validation)) return [`  Skipped: ${report.validation.skipped}`];
  const lines: string[] = [];
  const groups = visibleGroups(report);
  if (groups.length === 0) {
    lines.push('  No new validation problems.');
  } else {
    const rows = [
      ['Level', 'Type', 'Path', 'Rule', 'Documents'],
      ...groups.map((group) => [
        group.level,
        group.documentType,
        group.pathPattern,
        ruleLabel(group.code, group.message),
        documentsPhrase(group),
      ]),
    ];
    lines.push(...columns(rows).map((line) => `  ${line}`));
  }
  if (report.validation.resolvedCount > 0) {
    const n = report.validation.resolvedCount;
    lines.push(`  ${String(n)} ${n === 1 ? 'problem' : 'problems'} fixed by this change`);
  }
  return lines;
}

function queryLines(report: Report): string[] {
  const check = report.queries;
  if (check === undefined) return [];
  const lines = ['', 'Queries', `  ${querySummary(check)}`];
  for (const query of check.affected) {
    for (const finding of query.findings) {
      lines.push(`  ${queryLabel(query)}: ${describeFinding(finding)}`);
    }
  }
  if (check.skipped.length > 0) {
    lines.push(`  ${skippedSummary(check)}. The JSON report lists them.`);
  }
  return lines;
}

/** The rules of one list, with several datasets each dataset named with its own. */
function ruleText(report: Report, list: 'failures' | 'warnings'): string {
  if (report.datasets === undefined) return report[list].join(', ');
  return report.datasets
    .filter((dataset) => dataset[list].length > 0)
    .map((dataset) => `${dataset[list].join(', ')} in ${dataset.dataset}`)
    .join('; ');
}

/** A plain-text summary for a terminal. Colour is only added when the caller asks for it. */
export function toTable(report: Report, options: TableOptions): string {
  const each = datasetReports(report);
  const datasets =
    each.length === 1
      ? `dataset ${report.dataset}`
      : `datasets ${each.map((one) => one.dataset).join(', ')}`;
  const workspace = report.workspace === undefined ? '' : `, workspace ${report.workspace}`;
  const lines: string[] = [
    `${refLine(report.base)} to ${refLine(report.head)}`,
    `project ${report.projectId}, ${datasets}${workspace}`,
  ];

  if (report.datasets === undefined) {
    lines.push('', 'Structure', ...structureLines(report), ...queryLines(report));
    lines.push('', 'Validation', ...validationLines(report));
  } else {
    for (const one of each) {
      lines.push('', `Dataset ${one.dataset}`, '', 'Structure', ...structureLines(one));
      lines.push('', 'Validation', ...validationLines(one));
    }
    lines.push(...queryLines(report));
  }

  lines.push('');
  const warned = report.warnings.length > 0;
  if (report.failures.length > 0) {
    lines.push(paint(`Failed: ${ruleText(report, 'failures')}`, RED, options.colour));
    if (report.accepted !== undefined) {
      const text = `Accepted with the ${report.accepted.label} label, so the check passes`;
      lines.push(paint(text, YELLOW, options.colour));
    }
    if (warned)
      lines.push(paint(`Warnings: ${ruleText(report, 'warnings')}`, YELLOW, options.colour));
  } else if (warned) {
    lines.push(
      paint(`Passed with warnings: ${ruleText(report, 'warnings')}`, YELLOW, options.colour),
    );
  } else {
    lines.push(paint('Passed', GREEN, options.colour));
  }
  return `${lines.join('\n')}\n`;
}
