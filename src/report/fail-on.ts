import type { Report } from './model.js';
import { addsRequirement, ruleGroups } from './model.js';

export const RULES = [
  'data-loss',
  'newly-required',
  'type-changed',
  'options-changed',
  'validation-error',
  'validation-warning',
  'query-change',
  'any',
  'none',
] as const;

export type FailRule = (typeof RULES)[number];

export const DEFAULT_FAIL_ON: readonly FailRule[] = [
  'data-loss',
  'newly-required',
  'type-changed',
  'validation-error',
];

function isRule(name: string): name is FailRule {
  return (RULES as readonly string[]).includes(name);
}

/** Parses the `--fail-on` value. Unset means the defaults. Duplicates are dropped. */
export function parseFailOn(value: string | undefined): FailRule[] {
  if (value === undefined) return [...DEFAULT_FAIL_ON];
  const names = value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) throw new Error('--fail-on needs at least one rule.');
  for (const name of names) {
    if (!isRule(name)) {
      throw new Error(`Unknown --fail-on rule "${name}". Use one of: ${RULES.join(', ')}.`);
    }
  }
  const unique = [...new Set(names)].filter(isRule);
  if (unique.includes('none') && unique.length > 1) {
    throw new Error('none cannot be combined with other rules.');
  }
  return unique;
}

/** Returns the rules that matched, in the order they were asked for. */
export function evaluate(report: Report, rules: readonly FailRule[]): FailRule[] {
  if (rules.includes('none')) return [];
  const groups = ruleGroups(report);
  const counted = report.changes.filter(
    (result) => 'published' in result && result.published + result.drafts + result.versions > 0,
  );
  const queriesAffected = (report.queries?.affected.length ?? 0) > 0;
  const hasCountOf = (kinds: readonly string[]): boolean =>
    counted.some((result) => kinds.includes(result.change.kind));

  const matches: Record<FailRule, boolean> = {
    'data-loss': hasCountOf(['removed-field', 'removed-type']),
    'newly-required': counted.some((result) => addsRequirement(result.change)),
    'type-changed': hasCountOf(['type-changed']),
    'options-changed': hasCountOf(['options-changed']),
    'validation-error': groups.some((group) => group.level === 'error'),
    'validation-warning': groups.some((group) => group.level !== 'info'),
    'query-change': queriesAffected,
    any: counted.length > 0 || groups.length > 0 || queriesAffected,
    none: false,
  };
  return rules.filter((rule) => matches[rule]);
}

/** The rules a report can match on its own, without `any` and `none`. */
const CHECKED_RULES: readonly FailRule[] = RULES.filter(
  (rule) => rule !== 'any' && rule !== 'none',
);

/**
 * Rules that matched but aren't in `--fail-on`, so the report can show them without failing the
 * check. `validation-warning` is listed only for warning groups, because an error group is
 * already listed as `validation-error`, and `validation-error` isn't listed when
 * `validation-warning` already fails on errors. With `any` every match fails, so nothing is left.
 */
export function warningRules(report: Report, failOn: readonly FailRule[]): FailRule[] {
  if (failOn.includes('any')) return [];
  const hasWarningGroup = ruleGroups(report).some((group) => group.level === 'warning');
  const errorsFail = failOn.includes('validation-warning');
  return evaluate(report, CHECKED_RULES).filter(
    (rule) =>
      !failOn.includes(rule) &&
      (rule !== 'validation-warning' || hasWarningGroup) &&
      (rule !== 'validation-error' || !errorsFail),
  );
}
