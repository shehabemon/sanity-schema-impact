import type { SchemaType, TypeNode } from 'groq-js';
import { describe, expect, it } from 'vitest';
import { diffTypes } from '../../src/queries/type-diff.js';

const str: TypeNode = { type: 'string' };
const num: TypeNode = { type: 'number' };
const nil: TypeNode = { type: 'null' };
const never: TypeNode = { type: 'union', of: [] };

function nullable(node: TypeNode): TypeNode {
  return { type: 'union', of: [node, nil] };
}

function obj(attributes: Record<string, TypeNode>, extra: { optional?: string[] } = {}): TypeNode {
  return {
    type: 'object',
    attributes: Object.fromEntries(
      Object.entries(attributes).map(([key, value]) => [
        key,
        {
          type: 'objectAttribute',
          value,
          ...(extra.optional?.includes(key) === true ? { optional: true } : {}),
        },
      ]),
    ),
  };
}

function doc(type: string, attributes: Record<string, TypeNode> = {}): TypeNode {
  return obj({ _type: { type: 'string', value: type }, ...attributes });
}

describe('diffTypes', () => {
  it('finds nothing when the types are the same', () => {
    const type = nullable(obj({ title: str, tags: { type: 'array', of: str } }));

    expect(diffTypes(type, type)).toEqual([]);
  });

  it('reports a projected field that is always null now', () => {
    const before = nullable(obj({ title: str, featuredImage: nullable(obj({ url: str })) }));
    const after = nullable(obj({ title: str, featuredImage: nil }));

    expect(diffTypes(before, after)).toEqual([
      { path: 'featuredImage', kind: 'always-null', before: 'an object' },
    ]);
  });

  it('reports a query that matches no schema type now', () => {
    const before: TypeNode = { type: 'array', of: doc('category', { title: nullable(str) }) };
    const after: TypeNode = { type: 'array', of: never };

    expect(diffTypes(before, after)).toEqual([
      { path: '[]', kind: 'no-match', before: '`category` documents' },
    ]);
  });

  it('reports a field that a spread no longer returns', () => {
    const before = doc('post', { title: str, legacy: nullable(str) });
    const after = doc('post', { title: str });

    expect(diffTypes(before, after)).toEqual([
      { path: 'legacy', kind: 'removed', before: 'a string' },
    ]);
  });

  it('reports a type change with both kinds', () => {
    const before = obj({ slug: obj({ current: str }) });
    const after = obj({ slug: str });

    expect(diffTypes(before, after)).toEqual([
      { path: 'slug', kind: 'type-changed', before: 'an object', after: 'a string' },
    ]);
  });

  it('reports a field that can be null now', () => {
    expect(diffTypes(obj({ title: str }), obj({ title: nullable(str) }))).toEqual([
      { path: 'title', kind: 'now-nullable', before: 'a string' },
    ]);
  });

  it('treats an attribute that turned optional as nullable', () => {
    expect(diffTypes(obj({ title: str }), obj({ title: str }, { optional: ['title'] }))).toEqual([
      { path: 'title', kind: 'now-nullable', before: 'a string' },
    ]);
  });

  it('ignores a field that became required, and fields the head adds', () => {
    expect(diffTypes(obj({ title: nullable(str) }), obj({ title: str, summary: str }))).toEqual([]);
  });

  it('walks into arrays and nested objects', () => {
    const before = obj({ items: { type: 'array', of: obj({ author: obj({ name: str }) }) } });
    const after = obj({ items: { type: 'array', of: obj({ author: obj({ name: num }) }) } });

    expect(diffTypes(before, after)).toEqual([
      { path: 'items[].author.name', kind: 'type-changed', before: 'a string', after: 'a number' },
    ]);
  });

  it('pairs document types in a union by _type, and reports a type that is gone', () => {
    const before: TypeNode = {
      type: 'array',
      of: { type: 'union', of: [doc('post', { title: str }), doc('page', { title: str })] },
    };
    const after: TypeNode = {
      type: 'array',
      of: { type: 'union', of: [doc('post', { title: num })] },
    };

    expect(diffTypes(before, after)).toEqual([
      {
        path: '[]',
        kind: 'type-changed',
        before: '`post` documents or `page` documents',
        after: '`post` documents',
      },
      { path: '[].title', kind: 'type-changed', before: 'a string', after: 'a number' },
    ]);
  });

  it('says nothing about a field that was already null in the base', () => {
    expect(diffTypes(obj({ nope: nil }), obj({ nope: nil }))).toEqual([]);
  });

  it('skips anything the evaluator could not type', () => {
    expect(diffTypes({ type: 'unknown' }, str)).toEqual([]);
    expect(diffTypes(obj({ a: str }), { type: 'unknown' })).toEqual([]);
  });

  it('ignores a changed literal value of the same kind', () => {
    expect(diffTypes({ type: 'string', value: 'a' }, { type: 'string', value: 'b' })).toEqual([]);
  });

  it('reports a single-document query whose type is gone as matching nothing', () => {
    expect(diffTypes(nullable(doc('post')), nil)).toEqual([
      { path: '', kind: 'no-match', before: '`post` documents' },
    ]);
  });

  it('leaves alone a lookup that types as every document in the schema', () => {
    const anyDoc = (names: string[]): TypeNode => ({
      type: 'union',
      of: names.map((name) => doc(name, { seo: str })),
    });
    const before = obj({ product: anyDoc(['a', 'b', 'c', 'd', 'page']) });
    const after = obj({ product: anyDoc(['a', 'b', 'c', 'd']) });

    expect(diffTypes(before, after)).toEqual([]);
  });

  it('resolves inline types against the schema of each side', () => {
    const seo = (fields: Record<string, TypeNode>): SchemaType => [
      { type: 'type', name: 'seo', value: obj(fields) },
    ];
    const inline: TypeNode = obj({ seo: { type: 'inline', name: 'seo' } });

    expect(
      diffTypes(inline, inline, {
        base: seo({ title: str, keywords: str }),
        head: seo({ title: str }),
      }),
    ).toEqual([{ path: 'seo.keywords', kind: 'removed', before: 'a string' }]);
  });

  it('stops on a type that refers to itself', () => {
    const schema: SchemaType = [
      { type: 'type', name: 'block', value: obj({ children: { type: 'inline', name: 'block' } }) },
    ];
    const inline: TypeNode = { type: 'inline', name: 'block' };

    expect(diffTypes(inline, inline, { base: schema, head: schema })).toEqual([]);
  });
});
