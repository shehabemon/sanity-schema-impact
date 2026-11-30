import { describe, expect, it } from 'vitest';
import { describeFinding, queryLabel } from '../../src/queries/describe.js';

describe('describeFinding', () => {
  it.each([
    [
      { path: 'featuredImage', kind: 'always-null', before: 'an object' },
      '`featuredImage` has no type in the new schema (was an object)',
    ],
    [
      { path: '[]', kind: 'no-match', before: 'an object' },
      'The query matches no document type in the new schema',
    ],
    [
      { path: '[].legacySku', kind: 'always-null', before: 'a string' },
      '`legacySku` has no type in the new schema (was a string)',
    ],
    [
      { path: '[].tags[].label', kind: 'removed', before: 'a string' },
      '`tags[].label` is not in the new schema (was a string)',
    ],
    [
      { path: '', kind: 'no-match', before: 'an object' },
      'The query matches no document type in the new schema',
    ],
    [
      { path: 'legacy', kind: 'removed', before: 'a string' },
      '`legacy` is not in the new schema (was a string)',
    ],
    [
      { path: 'slug', kind: 'type-changed', before: 'an object', after: 'a string' },
      '`slug` changes from an object to a string',
    ],
    [
      { path: 'items[].title', kind: 'now-nullable', before: 'a string' },
      '`items[].title` can be null now (was always a string)',
    ],
  ] as const)('describes %j', (finding, sentence) => {
    expect(describeFinding(finding)).toBe(sentence);
  });
});

describe('queryLabel', () => {
  it('names a query by its variable and where it is', () => {
    expect(queryLabel({ name: 'postQuery', file: 'web/lib/queries.ts', line: 5 })).toBe(
      '`postQuery` in `web/lib/queries.ts:5`',
    );
  });

  it('names an inline query by where it is', () => {
    expect(queryLabel({ file: 'pages/about.tsx', line: 12 })).toBe('`pages/about.tsx:12`');
  });

  it('leaves the line out for a whole file', () => {
    expect(queryLabel({ file: 'web/broken.ts', line: 0 })).toBe('`web/broken.ts`');
  });
});
