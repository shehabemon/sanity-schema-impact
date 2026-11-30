import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { diffSchemas } from '../../src/diff/classify.js';
import { normalise } from '../../src/diff/normalise.js';
import type { Change } from '../../src/diff/types.js';

const loadExtract = (kind: string, side: 'before' | 'after'): unknown =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/schemas/${kind}/${side}.json`, import.meta.url), 'utf8'),
  );

const diffFixture = (kind: string): Change[] =>
  diffSchemas(normalise(loadExtract(kind, 'before')), normalise(loadExtract(kind, 'after')));

describe('fixture schema pairs', () => {
  it('reports exactly one removed type and nothing for its fields', () => {
    expect(diffFixture('removed-type')).toEqual([{ kind: 'removed-type', docType: 'product' }]);
  });

  it('reports exactly one removed field', () => {
    expect(diffFixture('removed-field')).toEqual([
      {
        kind: 'removed-field',
        docType: 'product',
        path: 'legacySku',
        before: { kind: 'string', required: false },
      },
    ]);
  });

  it('reports exactly one added field', () => {
    expect(diffFixture('added-field')).toEqual([
      {
        kind: 'added-field',
        docType: 'post',
        path: 'subtitle',
        after: { kind: 'string', required: false },
      },
    ]);
  });

  it('reports exactly one type change', () => {
    expect(diffFixture('type-changed')).toEqual([
      {
        kind: 'type-changed',
        docType: 'product',
        path: 'title',
        before: { kind: 'string', required: false },
        after: { kind: 'number', required: false },
        detail: 'string → number',
      },
    ]);
  });

  it('reports exactly one newly required field', () => {
    expect(diffFixture('newly-required')).toEqual([
      {
        kind: 'newly-required',
        docType: 'post',
        path: 'slug',
        before: { kind: 'slug', required: false },
        after: { kind: 'slug', required: true },
      },
    ]);
  });

  it('reports exactly one possible rename', () => {
    expect(diffFixture('possible-rename')).toEqual([
      {
        kind: 'possible-rename',
        docType: 'post',
        from: 'featuredImage',
        to: 'heroImage',
        before: { kind: 'image', required: false },
        after: { kind: 'image', required: false },
      },
    ]);
  });

  it('reports nothing when a field only gains members or reference targets', () => {
    expect(diffFixture('widened')).toEqual([]);
  });

  it('reports the removed members of a portable text field and an array of objects', () => {
    expect(diffFixture('narrowed-members')).toEqual([
      {
        kind: 'type-changed',
        docType: 'author',
        path: 'social.links',
        before: { kind: 'array', of: ['socialLink'], required: false },
        after: { kind: 'array', of: ['pressLink'], required: false },
        removedMembers: ['socialLink'],
        detail: 'socialLink[] → pressLink[]',
      },
      {
        kind: 'type-changed',
        docType: 'post',
        path: 'body',
        before: { kind: 'portableText', of: ['block', 'image'], required: false },
        after: { kind: 'portableText', of: ['block'], required: false },
        removedMembers: ['image'],
        detail: 'portableText(block|image) → portableText(block)',
      },
    ]);
  });

  it('reports an object in an array that gains a second object type as nothing but its new fields', () => {
    expect(diffFixture('object-array-widened')).toEqual([
      {
        kind: 'added-field',
        docType: 'author',
        path: 'social.links[].title',
        after: { kind: 'string', required: false },
      },
    ]);
  });

  it('reports the removed object type of an array of two object types, and no child fields', () => {
    expect(diffFixture('object-array-narrowed')).toEqual([
      {
        kind: 'type-changed',
        docType: 'author',
        path: 'social.links',
        before: { kind: 'array', of: ['pressLink', 'socialLink'], required: false },
        after: { kind: 'array', of: ['pressLink'], required: false },
        removedMembers: ['socialLink'],
        detail: 'pressLink|socialLink[] → pressLink[]',
      },
    ]);
  });

  it('reports the removed reference target of an array member', () => {
    expect(diffFixture('narrowed-target')).toEqual([
      {
        kind: 'type-changed',
        docType: 'post',
        path: 'categories[]',
        before: { kind: 'reference', refTo: ['author', 'category'], required: false },
        after: { kind: 'reference', refTo: ['category'], required: false },
        removedTargets: ['author'],
        detail: 'ref(author|category) → ref(category)',
      },
    ]);
  });

  it('reports a required field added to an existing document type', () => {
    expect(diffFixture('added-required')).toEqual([
      {
        kind: 'added-field',
        docType: 'post',
        path: 'subtitle',
        after: { kind: 'string', required: true },
      },
    ]);
  });

  it('normalises the post fields of the real extract', () => {
    const post = normalise(loadExtract('removed-type', 'before')).get('post');

    expect([...(post?.keys() ?? [])].sort()).toEqual([
      'author',
      'body',
      'categories',
      'categories[]',
      'featuredImage',
      'publishedAt',
      'seo',
      'seo.description',
      'seo.ogImage',
      'seo.title',
      'slug',
      'title',
    ]);
    expect(post?.get('categories[]')).toEqual({
      kind: 'reference',
      refTo: ['category'],
      required: false,
    });
    expect(post?.get('seo.title')).toEqual({ kind: 'string', required: false });
    expect(post?.get('featuredImage')?.kind).toBe('image');
  });
});
