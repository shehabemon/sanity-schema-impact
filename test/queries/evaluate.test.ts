import { readFileSync } from 'node:fs';
import type { SchemaType } from 'groq-js';
import { describe, expect, it } from 'vitest';
import { checkQueries } from '../../src/queries/evaluate.js';
import type { FindResult, FoundQuery } from '../../src/queries/find.js';

function schema(change: string, side: 'before' | 'after'): SchemaType {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/schemas/${change}/${side}.json`, import.meta.url), 'utf8'),
  ) as SchemaType;
}

function found(queries: FoundQuery[], extra: Partial<FindResult> = {}): FindResult {
  return { queries, skipped: [], unparsed: [], ...extra };
}

const at = { file: 'web/lib/queries.ts', line: 3 };

describe('checkQueries', () => {
  it('reports a query that reads a removed field, and counts the ones it checked', () => {
    const result = checkQueries(
      found([
        { ...at, name: 'productQuery', query: '*[_type == "product"]{ title, legacySku }' },
        { ...at, line: 9, query: '*[_type == "product"]{ title }' },
      ]),
      schema('removed-field', 'before'),
      schema('removed-field', 'after'),
    );

    expect(result.checked).toBe(2);
    expect(result.affected).toEqual([
      {
        name: 'productQuery',
        ...at,
        findings: [{ path: '[].legacySku', kind: 'always-null', before: 'a string' }],
      },
    ]);
    expect(result.skipped).toEqual([]);
  });

  it('reports a query on a deleted type as matching nothing', () => {
    const result = checkQueries(
      found([{ ...at, query: '*[_type == "product"]{ title }' }]),
      schema('removed-type', 'before'),
      schema('removed-type', 'after'),
    );

    expect(result.affected[0]?.findings).toEqual([
      // A projection drops `_type`, so the base is only known as an object.
      { path: '[]', kind: 'no-match', before: 'an object' },
    ]);
  });

  it('reports the old name of a renamed field', () => {
    const result = checkQueries(
      found([{ ...at, query: '*[_type == "post"][0]{ title, featuredImage }' }]),
      schema('possible-rename', 'before'),
      schema('possible-rename', 'after'),
    );

    expect(result.affected[0]?.findings).toEqual([
      { path: 'featuredImage', kind: 'always-null', before: 'an object of type `image`' },
    ]);
  });

  it('skips text that is not valid GROQ, and says where the error is', () => {
    const result = checkQueries(
      found([{ ...at, query: '*[_type == "post"' }]),
      schema('removed-field', 'before'),
      schema('removed-field', 'after'),
    );

    expect(result.checked).toBe(0);
    expect(result.skipped).toEqual([{ ...at, reason: 'not valid GROQ (line 1, column 17)' }]);
  });

  it('passes on the queries and files that discovery skipped', () => {
    const result = checkQueries(
      found([], {
        skipped: [{ ...at, reason: '`x()` is not a constant' }],
        unparsed: ['web/broken.ts'],
      }),
      schema('removed-field', 'before'),
      schema('removed-field', 'after'),
    );

    expect(result.skipped).toEqual([
      { ...at, reason: '`x()` is not a constant' },
      { file: 'web/broken.ts', line: 0, reason: 'the file could not be parsed' },
    ]);
  });
});
