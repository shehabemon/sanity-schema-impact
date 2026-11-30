import type { Report } from './model.js';

/** What each rule means, worded to follow the rule name in an annotation. */
const MEANING: Readonly<Record<string, string>> = {
  'data-loss': 'a removed field or type still has documents',
  'newly-required': 'documents lack a field that is now required',
  'type-changed': 'documents hold data the new field type no longer allows',
  'options-changed': 'documents hold an option value the schema no longer lists',
  'validation-error': 'the change introduces validation errors',
  'validation-warning': 'the change introduces validation warnings',
  'query-change': 'an app query reads something the change removes or changes',
};

/** Workflow commands end at a line break and read `%` as an escape, so those are encoded. */
function escapeData(text: string): string {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function line(level: 'error' | 'warning', rule: string, note = ''): string {
  const meaning = MEANING[rule] ?? 'matched';
  return `::${level} title=Schema impact::${escapeData(`${rule}: ${meaning}.${note}`)}`;
}

/**
 * GitHub Actions workflow commands that show the matched rules on the run's summary page: an error
 * for each failed rule, and a warning for each rule that doesn't fail the check. Failed rules that
 * were accepted with a label are warnings too, and say so.
 */
export function annotations(report: Report): string[] {
  const accepted = report.accepted;
  const failed =
    accepted === undefined
      ? report.failures.map((rule) => line('error', rule))
      : report.failures.map((rule) =>
          line('warning', rule, ` Accepted with the "${accepted.label}" label.`),
        );
  return [...failed, ...report.warnings.map((rule) => line('warning', rule))];
}
