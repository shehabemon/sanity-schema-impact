import { describe, expect, it } from 'vitest';
import { annotations } from '../../src/report/annotations.js';
import { buildReport, type Report } from '../../src/report/model.js';

function report(overrides: Partial<Report> = {}): Report {
  return {
    ...buildReport({
      base: { ref: 'main', sha: 'a'.repeat(40) },
      head: { ref: 'change', sha: 'b'.repeat(40) },
      projectId: 'proj1',
      dataset: 'fixture',
      impact: [],
      validation: { introduced: [], resolvedCount: 0 },
    }),
    ...overrides,
  };
}

describe('annotations', () => {
  it('writes nothing for a report with no matched rules', () => {
    expect(annotations(report())).toEqual([]);
  });

  it('writes an error for each failed rule and a warning for each warning rule', () => {
    expect(annotations(report({ failures: ['data-loss'], warnings: ['query-change'] }))).toEqual([
      '::error title=Schema impact::data-loss: a removed field or type still has documents.',
      '::warning title=Schema impact::query-change: an app query reads something the change removes or changes.',
    ]);
  });

  it('turns failed rules into warnings that name the label when the change was accepted', () => {
    expect(
      annotations(report({ failures: ['newly-required'], accepted: { label: 'schema ok' } })),
    ).toEqual([
      '::warning title=Schema impact::newly-required: documents lack a field that is now required. Accepted with the "schema ok" label.',
    ]);
  });

  it('explains a type change that fails the check', () => {
    expect(annotations(report({ failures: ['type-changed'] }))).toEqual([
      '::error title=Schema impact::type-changed: documents hold data the new field type no longer allows.',
    ]);
  });

  it('escapes the characters workflow commands treat as special', () => {
    const [line] = annotations(
      report({ failures: ['data-loss'], accepted: { label: '100%\nsure' } }),
    );

    expect(line).toContain('"100%25%0Asure" label');
  });
});
