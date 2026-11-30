import { describe, expect, it } from 'vitest';
import type { Change, FieldInfo } from '../../src/diff/types.js';
import type { ImpactResult } from '../../src/impact/run.js';
import { buildReport, type ReportInput } from '../../src/report/model.js';
import { toMarkdown } from '../../src/report/markdown.js';
import type { MarkerGroup } from '../../src/validation/diff.js';

const field: FieldInfo = { kind: 'image', required: false };
const featuredImage: Change = {
  kind: 'removed-field',
  docType: 'post',
  path: 'featuredImage',
  before: field,
};

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    base: { ref: 'main', sha: 'a'.repeat(40) },
    head: { ref: 'change', sha: 'b'.repeat(40) },
    projectId: 'proj1',
    dataset: 'fixture',
    impact: [],
    validation: { introduced: [], resolvedCount: 0 },
    ...overrides,
  };
}

function group(overrides: Partial<MarkerGroup> = {}): MarkerGroup {
  return {
    documentType: 'post',
    pathPattern: 'title',
    code: 'string.maximum-length',
    message: 'Must be at most 40 characters long',
    level: 'error',
    published: 129,
    drafts: 25,
    versions: 6,
    sample: ['drafts.post-0020'],
    ...overrides,
  };
}

const removed: ImpactResult = {
  change: featuredImage,
  published: 249,
  drafts: 32,
  versions: 5,
  sample: ['post-0001'],
};

describe('toMarkdown', () => {
  it('starts with the hidden marker the Action uses to find its comment', () => {
    const text = toMarkdown(buildReport(input()));

    expect(text.split('\n')[0]).toBe('<!-- sanity-schema-impact -->');
  });

  it('marks a deployed-base report apart from the git-base comment for the same workspace', () => {
    const deployed = toMarkdown(
      buildReport(input({ base: { ref: 'deployed schema' }, workspace: 'staging' })),
    );
    const gitBase = toMarkdown(buildReport(input({ workspace: 'staging' })));

    expect(deployed.split('\n')[0]).toBe(
      '<!-- sanity-schema-impact workspace=staging base=deployed -->',
    );
    expect(gitBase.split('\n')[0]).toBe('<!-- sanity-schema-impact workspace=staging -->');
  });

  it('marks a deployed-base report without a workspace', () => {
    const text = toMarkdown(buildReport(input({ base: { ref: 'deployed schema' } })));

    expect(text.split('\n')[0]).toBe('<!-- sanity-schema-impact base=deployed -->');
  });

  it('names the workspace in the marker and the heading line when one is checked', () => {
    const text = toMarkdown(buildReport(input({ workspace: 'staging' })));
    const lines = text.split('\n');

    expect(lines[0]).toBe('<!-- sanity-schema-impact workspace=staging -->');
    expect(text).toContain('project `proj1`, dataset `fixture`, workspace `staging`.');
  });

  it('puts one sentence per structural change in a table row', () => {
    const text = toMarkdown(buildReport(input({ impact: [removed] })));

    expect(text).toContain('| Schema change |');
    expect(text).toContain(
      '| Removing `post.featuredImage` leaves data in 249 published documents (32 drafts, 5 in releases) |',
    );
  });

  it('says so when no schema change was found', () => {
    const text = toMarkdown(buildReport(input()));

    expect(text).toContain('No schema changes found.');
    expect(text).not.toContain('| Change |');
  });

  it('shows the base and head refs with short SHAs', () => {
    const text = toMarkdown(buildReport(input()));

    expect(text).toContain('`main` (`aaaaaaa`) to `change` (`bbbbbbb`)');
  });

  it('shows a detached head as its short SHA alone', () => {
    const text = toMarkdown(buildReport(input({ head: { ref: 'bbbbbbb', sha: 'b'.repeat(40) } })));

    expect(text).toContain('to `bbbbbbb`, project');
  });

  it('marks a head with uncommitted Studio changes', () => {
    const text = toMarkdown(
      buildReport(input({ head: { ref: 'change', sha: 'b'.repeat(40), uncommitted: true } })),
    );

    expect(text).toContain('to `change` (`bbbbbbb`) + uncommitted changes, project');
  });

  it('lists the introduced validation groups with their documents split by kind', () => {
    const text = toMarkdown(
      buildReport(input({ validation: { introduced: [group()], resolvedCount: 0 } })),
    );

    expect(text).toContain(
      '| error | post | title | string.maximum-length: Must be at most 40 characters long | 129 published documents (25 drafts, 6 in releases) |',
    );
  });

  it('caps the validation table and says how many groups were left out', () => {
    const groups = Array.from({ length: 30 }, (_, i) =>
      group({ pathPattern: `field${String(i).padStart(2, '0')}` }),
    );
    const text = toMarkdown(
      buildReport(input({ validation: { introduced: groups, resolvedCount: 0 } })),
    );

    expect(text.match(/^\| error \|/gm)).toHaveLength(25);
    expect(text).toContain('5 more groups not shown. The JSON output has all of them.');
  });

  it('escapes markdown and table syntax in validation messages', () => {
    const text = toMarkdown(
      buildReport(
        input({
          validation: {
            introduced: [group({ message: 'Bad | <script>*x*' })],
            resolvedCount: 0,
          },
        }),
      ),
    );

    expect(text).toContain('Bad \\| \\<script\\>\\*x\\*');
  });

  it('says how many problems the change fixed', () => {
    const text = toMarkdown(
      buildReport(input({ validation: { introduced: [], resolvedCount: 3 } })),
    );

    expect(text).toContain('3 problems fixed by this change.');
  });

  it('leaves the fixed line out when nothing was fixed', () => {
    const text = toMarkdown(buildReport(input()));

    expect(text).not.toContain('fixed by this change');
    expect(text).not.toContain('resolved');
  });

  it('adds the unknown-field note to the row of a removed field the Studio still flags', () => {
    const text = toMarkdown(
      buildReport(
        input({
          impact: [removed],
          validation: {
            introduced: [
              group({
                code: 'object.unknown-field',
                pathPattern: 'featuredImage',
                level: 'warning',
                published: 249,
                drafts: 32,
                versions: 5,
              }),
            ],
            resolvedCount: 0,
          },
        }),
      ),
    );

    expect(text).toContain('; Studio also flags these as unknown fields |');
    expect(text).not.toContain('object.unknown-field');
  });

  it('moves the rows with no documents into a collapsed block after the main table', () => {
    const quiet: ImpactResult = {
      change: { kind: 'removed-field', docType: 'post', path: 'old', before: field },
      published: 0,
      drafts: 0,
      versions: 0,
      sample: [],
    };
    const text = toMarkdown(buildReport(input({ impact: [removed, quiet] })));

    expect(text).toContain(
      [
        '<details>',
        '<summary>1 more change with no existing documents</summary>',
        '',
        '| Schema change |',
        '|---|',
        '| Removing `post.old`: no existing documents affected |',
        '',
        '</details>',
      ].join('\n'),
    );
    expect(text.indexOf('| Removing `post.featuredImage`')).toBeLessThan(text.indexOf('<details>'));
    expect(text.indexOf('<details>')).toBeLessThan(text.indexOf('| Removing `post.old`'));
  });

  it('pluralises the summary of the collapsed block', () => {
    const quiet = (path: string): ImpactResult => ({
      change: { kind: 'removed-field', docType: 'post', path, before: field },
      published: 0,
      drafts: 0,
      versions: 0,
      sample: [],
    });
    const text = toMarkdown(buildReport(input({ impact: [removed, quiet('a'), quiet('b')] })));

    expect(text).toContain('<summary>2 more changes with no existing documents</summary>');
  });

  it('keeps every row visible when none of them has documents', () => {
    const quiet: ImpactResult = {
      change: { kind: 'removed-field', docType: 'post', path: 'old', before: field },
      published: 0,
      drafts: 0,
      versions: 0,
      sample: [],
    };
    const text = toMarkdown(buildReport(input({ impact: [quiet] })));

    expect(text).not.toContain('<details>');
    expect(text).toContain('| Removing `post.old`: no existing documents affected |');
  });

  it('keeps a row with no documents in the main table when the Studio still flags documents on it', () => {
    const flagged: ImpactResult = {
      change: {
        kind: 'newly-required',
        docType: 'product',
        path: 'tags',
        before: field,
        after: field,
      },
      published: 0,
      drafts: 0,
      versions: 0,
      sample: [],
    };
    const text = toMarkdown(
      buildReport(
        input({
          impact: [flagged],
          validation: {
            introduced: [
              group({
                documentType: 'product',
                pathPattern: 'tags',
                code: 'value.required',
                message: 'Required',
                published: 2,
                drafts: 0,
                versions: 0,
              }),
            ],
            resolvedCount: 0,
          },
        }),
      ),
    );

    expect(text).not.toContain('<details>');
    expect(text).toContain(
      '| Making `product.tags` required: no existing documents affected; Studio flags 2 documents |',
    );
  });

  it('folds a Required group onto its newly required row and says the Studio flags the same documents', () => {
    const requiredBody: ImpactResult = {
      change: {
        kind: 'newly-required',
        docType: 'product',
        path: 'body',
        before: field,
        after: field,
      },
      published: 125,
      drafts: 7,
      versions: 0,
      sample: [],
    };
    const text = toMarkdown(
      buildReport(
        input({
          impact: [requiredBody],
          validation: {
            introduced: [
              group({
                documentType: 'product',
                pathPattern: 'body',
                code: 'value.required',
                message: 'Required',
                published: 125,
                drafts: 7,
                versions: 0,
              }),
            ],
            resolvedCount: 0,
          },
        }),
      ),
    );

    expect(text).toContain(
      '| Making `product.body` required adds problems in 125 published documents (7 drafts); Studio flags the same documents |',
    );
    expect(text).toContain('No new validation problems.');
    expect(text).not.toContain('value.required');
  });

  it('gives the Studio count on a newly required row when it differs from the change', () => {
    const requiredTags: ImpactResult = {
      change: {
        kind: 'newly-required',
        docType: 'product',
        path: 'tags',
        before: field,
        after: field,
      },
      published: 2,
      drafts: 0,
      versions: 0,
      sample: [],
    };
    const text = toMarkdown(
      buildReport(
        input({
          impact: [requiredTags],
          validation: {
            introduced: [
              group({
                documentType: 'product',
                pathPattern: 'tags',
                code: 'value.required',
                message: 'Required',
                published: 130,
                drafts: 0,
                versions: 0,
              }),
            ],
            resolvedCount: 0,
          },
        }),
      ),
    );

    expect(text).toContain('; Studio flags 130 documents |');
  });

  it('shows why validation was skipped', () => {
    const text = toMarkdown(
      buildReport(input({ validation: { skipped: 'Skipped with --skip-validation.' } })),
    );

    expect(text).toContain('Validation skipped: Skipped with --skip-validation.');
  });

  it('names the rules that failed, or says none did', () => {
    const failed = { ...buildReport(input({ impact: [removed] })), failures: ['data-loss'] };
    expect(toMarkdown(failed)).toContain('Failed rules: `data-loss`.');
    expect(toMarkdown(buildReport(input()))).toContain('No rules failed.');
  });

  it('says the check passes when the failed rules were accepted with a label', () => {
    const accepted = {
      ...buildReport(input({ impact: [removed] })),
      failures: ['data-loss'],
      accepted: { label: 'schema-change-approved' },
    };

    expect(toMarkdown(accepted)).toContain(
      'Failed rules: `data-loss`.\n\nAccepted: the pull request has the **schema-change-approved** label, so the check passes.',
    );
  });

  it('escapes a label that holds Markdown', () => {
    const accepted = {
      ...buildReport(input({ impact: [removed] })),
      failures: ['data-loss'],
      accepted: { label: 'ok_<b>' },
    };

    expect(toMarkdown(accepted)).toContain('has the **ok\\_\\<b\\>** label');
  });

  it('lists the rules that matched without failing the check as warnings', () => {
    const base = buildReport(input({ impact: [removed] }));
    const warned = { ...base, warnings: ['data-loss', 'newly-required'] };
    expect(toMarkdown(warned)).toContain(
      'No rules failed.\n\nWarnings, not failing the check: `data-loss`, `newly-required`.',
    );

    const both = { ...base, failures: ['data-loss'], warnings: ['query-change'] };
    expect(toMarkdown(both)).toContain(
      'Failed rules: `data-loss`.\n\nWarnings, not failing the check: `query-change`.',
    );
  });
});

describe('toMarkdown with Sanity v3 markers', () => {
  it('shows a rule without a code as its message alone', () => {
    const report = buildReport(
      input({
        validation: {
          introduced: [
            group({
              documentType: 'product',
              pathPattern: 'title',
              code: '',
              message: "Field 'title' does not exist on type 'collectionTitle'",
              level: 'warning',
            }),
          ],
          resolvedCount: 0,
        },
      }),
    );

    const text = toMarkdown(report);
    expect(text).toContain(
      "| warning | product | title | Field 'title' does not exist on type 'collectionTitle' | 129 published documents (25 drafts, 6 in releases) |",
    );
    expect(text).not.toContain(': Field');
  });
});

describe('toMarkdown queries section', () => {
  const affected = {
    name: 'postQuery',
    file: 'web/lib/queries.ts',
    line: 5,
    findings: [
      { path: 'featuredImage', kind: 'always-null', before: 'an object' },
      { path: 'slug', kind: 'type-changed', before: 'an object', after: 'a string' },
    ],
  } as const;

  it('leaves the section out when no queries were checked', () => {
    expect(toMarkdown(buildReport(input()))).not.toContain('### Queries');
  });

  it('lists each affected query with what changes in its result', () => {
    const text = toMarkdown(
      buildReport(input({ queries: { checked: 12, affected: [affected], skipped: [] } })),
    );

    expect(text).toContain('### Queries');
    expect(text).toContain('Checked 12 queries. 1 reads something this change removes or changes.');
    expect(text).toContain('| Query | What changes in its result |');
    expect(text).toContain(
      '| `postQuery` in `web/lib/queries.ts:5` | `featuredImage` has no type in the new schema (was an object)<br>`slug` changes from an object to a string |',
    );
    expect(text).toContain(
      'Existing documents keep what they hold, so these queries still return it',
    );
    expect(text.indexOf('### Queries')).toBeLessThan(text.indexOf('### Validation'));
  });

  it('says so when no checked query is affected', () => {
    const text = toMarkdown(
      buildReport(input({ queries: { checked: 1, affected: [], skipped: [] } })),
    );

    expect(text).toContain('Checked 1 query. None reads anything this change removes or changes.');
  });

  it('puts the queries it could not check in a collapsed block with the reason', () => {
    const text = toMarkdown(
      buildReport(
        input({
          queries: {
            checked: 3,
            affected: [],
            skipped: [{ file: 'web/a.ts', line: 7, reason: '`size()` is not a constant' }],
          },
        }),
      ),
    );

    expect(text).toContain('<summary>1 query could not be checked</summary>');
    expect(text).toContain('| `web/a.ts:7` | `size()` is not a constant |');
  });
});

describe('toMarkdown with several datasets', () => {
  it('gives each dataset its own structure and validation, and names the datasets that failed', () => {
    const first = buildReport(input({ impact: [removed] }));
    const quiet = { ...removed, published: 0, drafts: 0, versions: 0, sample: [] };
    const report = {
      ...first,
      failures: ['data-loss'],
      datasets: [
        {
          dataset: 'fixture',
          summary: first.summary,
          changes: first.changes,
          validation: first.validation,
          failures: ['data-loss'],
          warnings: [],
        },
        {
          dataset: 'staging',
          summary: first.summary,
          changes: [quiet],
          validation: first.validation,
          failures: [],
          warnings: [],
        },
      ],
    };
    const text = toMarkdown(report);

    expect(text).toContain('project `proj1`, datasets `fixture`, `staging`.');
    expect(text).toContain('### Dataset `fixture`\n\n#### Structure');
    expect(text).toContain('### Dataset `staging`\n\n#### Structure');
    expect(text.match(/#### Validation/g)).toHaveLength(2);
    expect(text).toContain('Failed rules: `data-loss` in `fixture`.');
  });
});

describe('toMarkdown with the deployed schema as the base', () => {
  it('names the base without a commit and says validation needs a git base', () => {
    const text = toMarkdown(
      buildReport(
        input({
          base: { ref: 'deployed schema' },
          validation: { skipped: 'The validation diff needs a git base.' },
        }),
      ),
    );

    expect(text).toContain('`deployed schema` to `change` (`bbbbbbb`)');
    expect(text).toContain('Validation skipped: The validation diff needs a git base.');
  });
});

const MIGRATIONS_NOTE =
  'To clean up what the change leaves behind, run the CLI locally with `--migrations`. It writes migration files for you to review ([how](https://github.com/shehabemon/sanity-schema-impact/blob/main/docs/reference.md#migration-scaffolds)).';
const NOTHING_TO_REPORT = '<!-- sanity-schema-impact: nothing to report -->';

describe('toMarkdown next steps', () => {
  it('suggests migrations when a removed field still has documents', () => {
    expect(toMarkdown(buildReport(input({ impact: [removed] })))).toContain(MIGRATIONS_NOTE);
  });

  it('suggests migrations for a possible rename and for a removed type', () => {
    const rename: ImpactResult = {
      change: {
        kind: 'possible-rename',
        docType: 'post',
        from: 'featuredImage',
        to: 'heroImage',
        before: field,
        after: field,
      },
      published: 3,
      drafts: 0,
      versions: 0,
      sample: [],
    };
    const deleted: ImpactResult = {
      change: { kind: 'removed-type', docType: 'category' },
      published: 2,
      drafts: 0,
      versions: 0,
      sample: [],
    };
    expect(toMarkdown(buildReport(input({ impact: [rename] })))).toContain(MIGRATIONS_NOTE);
    expect(toMarkdown(buildReport(input({ impact: [deleted] })))).toContain(MIGRATIONS_NOTE);
  });

  it('leaves the suggestion out when the removed field has no documents', () => {
    const none: ImpactResult = { ...removed, published: 0, drafts: 0, versions: 0 };
    expect(toMarkdown(buildReport(input({ impact: [none] })))).not.toContain(MIGRATIONS_NOTE);
  });

  it('leaves the suggestion out for changes a migration cannot clean up', () => {
    const required: ImpactResult = {
      change: {
        kind: 'newly-required',
        docType: 'post',
        path: 'slug',
        before: field,
        after: { ...field, required: true },
      },
      published: 4,
      drafts: 0,
      versions: 0,
      sample: [],
    };
    expect(toMarkdown(buildReport(input({ impact: [required] })))).not.toContain(MIGRATIONS_NOTE);
  });

  it('puts the suggestion after the result', () => {
    const text = toMarkdown(buildReport(input({ impact: [removed] })));
    expect(text.indexOf(MIGRATIONS_NOTE)).toBeGreaterThan(text.indexOf('### Result'));
  });
});

describe('toMarkdown nothing to report', () => {
  it('adds the nothing-to-report line under the marker when the report is empty', () => {
    const lines = toMarkdown(buildReport(input())).split('\n');

    expect(lines[0]).toBe('<!-- sanity-schema-impact -->');
    expect(lines[1]).toBe(NOTHING_TO_REPORT);
  });

  it('leaves the line out when a schema change is listed, even one with no documents', () => {
    const quiet: ImpactResult = { ...removed, published: 0, drafts: 0, versions: 0 };
    expect(toMarkdown(buildReport(input({ impact: [quiet] })))).not.toContain(NOTHING_TO_REPORT);
  });

  it('leaves the line out when a validation group is visible', () => {
    const report = buildReport(input({ validation: { introduced: [group()], resolvedCount: 0 } }));
    expect(toMarkdown(report)).not.toContain(NOTHING_TO_REPORT);
  });

  it('leaves the line out when problems were fixed', () => {
    const report = buildReport(input({ validation: { introduced: [], resolvedCount: 2 } }));
    expect(toMarkdown(report)).not.toContain(NOTHING_TO_REPORT);
  });

  it('leaves the line out when a query is affected', () => {
    const affected = {
      name: 'postQuery',
      file: 'web/lib/queries.ts',
      line: 5,
      findings: [{ path: 'slug', kind: 'type-changed', before: 'an object', after: 'a string' }],
    } as const;
    const report = buildReport(
      input({ queries: { checked: 1, affected: [affected], skipped: [] } }),
    );
    expect(toMarkdown(report)).not.toContain(NOTHING_TO_REPORT);
  });

  it('keeps the line out when another dataset has something to show', () => {
    const first = buildReport(input());
    const report = {
      ...first,
      datasets: [
        { ...first, dataset: 'fixture', changes: [], failures: [], warnings: [] },
        { ...first, dataset: 'staging', changes: [removed], failures: [], warnings: [] },
      ],
    };
    expect(toMarkdown(report)).not.toContain(NOTHING_TO_REPORT);
  });
});
