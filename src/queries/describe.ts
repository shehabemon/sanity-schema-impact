import type { QueryCheck } from './evaluate.js';
import type { QueryFinding } from './type-diff.js';

function count(n: number, singular: string, plural: string): string {
  return `${String(n)} ${n === 1 ? singular : plural}`;
}

/** The first line of the queries section, e.g. "Checked 12 queries. 1 reads something ...". */
export function querySummary(check: QueryCheck): string {
  const checked = `Checked ${count(check.checked, 'query', 'queries')}.`;
  const affected = check.affected.length;
  if (affected === 0) return `${checked} None reads anything this change removes or changes.`;
  const verb = affected === 1 ? 'reads' : 'read';
  return `${checked} ${String(affected)} ${verb} something this change removes or changes.`;
}

/**
 * The schema doesn't change stored content, so an affected query keeps returning what old
 * documents hold. This says so under the list.
 */
export const QUERY_NOTE =
  'Existing documents keep what they hold, so these queries still return it until a migration changes it. New and edited documents follow the new schema, and TypeGen types these values from it.';

/** "3 queries could not be checked". */
export function skippedSummary(check: QueryCheck): string {
  return `${count(check.skipped.length, 'query', 'queries')} could not be checked`;
}

/**
 * One sentence per finding, with the path in a code span. Most queries return a list, so a
 * leading `[]` is dropped: `[].title` reads as `title`.
 */
export function describeFinding(finding: QueryFinding): string {
  const path = finding.path.replace(/^\[\]\.?/, '');
  const label = path === '' ? 'The result' : `\`${path}\``;
  switch (finding.kind) {
    case 'no-match':
      return path === ''
        ? 'The query matches no document type in the new schema'
        : `${label} matches no document type in the new schema`;
    case 'always-null':
      return `${label} has no type in the new schema (was ${finding.before})`;
    case 'removed':
      return `${label} is not in the new schema (was ${finding.before})`;
    case 'type-changed':
      return `${label} changes from ${finding.before} to ${finding.after ?? 'another type'}`;
    case 'now-nullable':
      return `${label} can be null now (was always ${finding.before})`;
  }
}

interface QueryPlace {
  readonly name?: string;
  readonly file: string;
  /** 0 for a whole file. */
  readonly line: number;
}

/** The query's variable name and where it is, or just where it is for an inline query. */
export function queryLabel(query: QueryPlace): string {
  const where = query.line > 0 ? `${query.file}:${String(query.line)}` : query.file;
  const place = `\`${where.replace(/`/g, '')}\``;
  return query.name === undefined ? place : `\`${query.name}\` in ${place}`;
}
