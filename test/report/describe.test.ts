import { describe, expect, it } from 'vitest';
import type { Change, FieldInfo } from '../../src/diff/types.js';
import type { ImpactResult } from '../../src/impact/run.js';
import { describeResult, documentsPhrase } from '../../src/report/describe.js';
import { NO_FOLDS, type RowFolds } from '../../src/report/model.js';

const field: FieldInfo = { kind: 'image', required: false };

const removedFeaturedImage: Change = {
  kind: 'removed-field',
  docType: 'post',
  path: 'featuredImage',
  before: field,
};

function counted(change: Change, published: number, drafts = 0, versions = 0): ImpactResult {
  return { change, published, drafts, versions, sample: [] };
}

function folds(overrides: Partial<RowFolds>): RowFolds {
  return { ...NO_FOLDS, ...overrides };
}

describe('documentsPhrase', () => {
  it('leaves the brackets out when there are no drafts or releases', () => {
    expect(documentsPhrase({ published: 125, drafts: 0, versions: 0 })).toBe(
      '125 published documents',
    );
  });

  it('puts drafts and releases in brackets, each only when it is above zero', () => {
    expect(documentsPhrase({ published: 125, drafts: 7, versions: 0 })).toBe(
      '125 published documents (7 drafts)',
    );
    expect(documentsPhrase({ published: 0, drafts: 0, versions: 1 })).toBe(
      '0 published documents (1 in release)',
    );
  });
});

describe('describeResult', () => {
  it('says what is left behind, with drafts and release versions in brackets', () => {
    expect(describeResult(counted(removedFeaturedImage, 249, 32, 5), NO_FOLDS)).toBe(
      'Removing `post.featuredImage` leaves data in 249 published documents (32 drafts, 5 in releases)',
    );
  });

  it('uses the singular for one published document and one draft', () => {
    expect(describeResult(counted(removedFeaturedImage, 1, 1), NO_FOLDS)).toBe(
      'Removing `post.featuredImage` leaves data in 1 published document (1 draft)',
    );
  });

  it('leaves out the bracket when there are no drafts or releases', () => {
    expect(describeResult(counted(removedFeaturedImage, 12), NO_FOLDS)).toBe(
      'Removing `post.featuredImage` leaves data in 12 published documents',
    );
  });

  it('says no existing documents are affected when every count is zero', () => {
    expect(describeResult(counted(removedFeaturedImage, 0), NO_FOLDS)).toBe(
      'Removing `post.featuredImage`: no existing documents affected',
    );
  });

  it('adds the unknown-field note to the same sentence, without a number', () => {
    expect(
      describeResult(counted(removedFeaturedImage, 249, 32, 5), folds({ 'unknown-field': 249 })),
    ).toBe(
      'Removing `post.featuredImage` leaves data in 249 published documents (32 drafts, 5 in releases); Studio also flags these as unknown fields',
    );
  });

  it('describes a newly required field', () => {
    const change: Change = {
      kind: 'newly-required',
      docType: 'post',
      path: 'slug',
      before: field,
      after: field,
    };
    expect(describeResult(counted(change, 3), NO_FOLDS)).toBe(
      'Making `post.slug` required adds problems in 3 published documents',
    );
  });

  it('says the Studio flags the same documents when its count matches the change', () => {
    const change: Change = {
      kind: 'newly-required',
      docType: 'product',
      path: 'body',
      before: field,
      after: field,
    };
    expect(describeResult(counted(change, 125, 7), folds({ required: 132 }))).toBe(
      'Making `product.body` required adds problems in 125 published documents (7 drafts); Studio flags the same documents',
    );
  });

  it('gives the Studio count when it differs from the change', () => {
    const change: Change = {
      kind: 'newly-required',
      docType: 'product',
      path: 'tags',
      before: field,
      after: field,
    };
    expect(describeResult(counted(change, 2), folds({ required: 130 }))).toBe(
      'Making `product.tags` required adds problems in 2 published documents; Studio flags 130 documents',
    );
  });

  it('uses the singular for a single document the Studio flags', () => {
    const change: Change = {
      kind: 'newly-required',
      docType: 'post',
      path: 'slug',
      before: field,
      after: field,
    };
    expect(describeResult(counted(change, 0), folds({ required: 1 }))).toBe(
      'Making `post.slug` required: no existing documents affected; Studio flags 1 document',
    );
  });

  it('describes a deleted type', () => {
    expect(
      describeResult(counted({ kind: 'removed-type', docType: 'product' }, 4, 0, 2), NO_FOLDS),
    ).toBe('Deleting type `product` orphans 4 published documents (2 in releases)');
  });

  it('notes when the Studio flags a deleted type', () => {
    expect(
      describeResult(
        counted({ kind: 'removed-type', docType: 'category' }, 15),
        folds({ 'unknown-type': 15 }),
      ),
    ).toBe(
      'Deleting type `category` orphans 15 published documents; Studio also flags this type as unknown',
    );
  });

  it('describes a type change with both kinds', () => {
    const change: Change = {
      kind: 'type-changed',
      docType: 'product',
      path: 'title',
      before: { kind: 'string', required: false },
      after: { kind: 'number', required: false },
      detail: 'kind changed',
    };
    expect(describeResult(counted(change, 2), NO_FOLDS)).toBe(
      'Changing `product.title` from string to number affects 2 published documents',
    );
  });

  it('names the kinds of a type change in plain words', () => {
    const change: Change = {
      kind: 'type-changed',
      docType: 'post',
      path: 'author',
      before: { kind: 'reference', refTo: ['author', 'category'], required: false },
      after: { kind: 'string', required: false },
      detail: 'ref(author|category) → string',
    };
    expect(describeResult(counted(change, 2), NO_FOLDS)).toBe(
      'Changing `post.author` from a reference to author or category to string affects 2 published documents',
    );
  });

  it('names object types, arrays, unions and portable text in a type change', () => {
    const change = (before: FieldInfo, after: FieldInfo): Change => ({
      kind: 'type-changed',
      docType: 'post',
      path: 'field',
      before,
      after,
      detail: 'changed',
    });
    expect(
      describeResult(
        counted(
          change(
            { kind: 'object', typeName: 'seo', required: false },
            { kind: 'portableText', of: ['block'], required: false },
          ),
          1,
        ),
        NO_FOLDS,
      ),
    ).toBe('Changing `post.field` from object `seo` to portable text affects 1 published document');
    expect(
      describeResult(
        counted(
          change(
            { kind: 'array', of: ['file', 'image'], required: false },
            { kind: 'union', of: ['number', 'string'], required: false },
          ),
          1,
        ),
        NO_FOLDS,
      ),
    ).toBe(
      'Changing `post.field` from an array of file, image to one of number, string affects 1 published document',
    );
  });

  it('describes a removed member of a list by its name', () => {
    const change: Change = {
      kind: 'type-changed',
      docType: 'post',
      path: 'body',
      before: { kind: 'portableText', of: ['block', 'image'], required: false },
      after: { kind: 'portableText', of: ['block'], required: false },
      detail: 'portableText(block|image) → portableText(block)',
      removedMembers: ['image'],
    };
    expect(describeResult(counted(change, 2), NO_FOLDS)).toBe(
      'Removing `image` from the allowed items of `post.body` affects 2 published documents',
    );
  });

  it('describes a removed member of a union as an allowed type', () => {
    const change: Change = {
      kind: 'type-changed',
      docType: 'post',
      path: 'blocks',
      before: { kind: 'union', of: ['embed', 'quote'], required: false },
      after: { kind: 'union', of: ['quote'], required: false },
      detail: 'union(embed|quote) → union(quote)',
      removedMembers: ['embed'],
    };
    expect(describeResult(counted(change, 1), NO_FOLDS)).toBe(
      'Removing `embed` from the allowed types of `post.blocks` affects 1 published document',
    );
  });

  it('describes an object type removed from a field as an allowed type', () => {
    const change: Change = {
      kind: 'type-changed',
      docType: 'post',
      path: 'meta',
      before: { kind: 'object', typeName: 'seoBlock', required: false },
      after: { kind: 'union', of: ['imageBlock', 'linkBlock'], required: false },
      detail: 'object(seoBlock) → union(imageBlock|linkBlock)',
      removedMembers: ['seoBlock'],
    };
    expect(describeResult(counted(change, 2), NO_FOLDS)).toBe(
      'Removing `seoBlock` from the allowed types of `post.meta` affects 2 published documents',
    );
  });

  it('describes a removed reference target with the drafts in brackets', () => {
    const change: Change = {
      kind: 'type-changed',
      docType: 'post',
      path: 'categories[]',
      before: { kind: 'reference', refTo: ['author', 'category'], required: false },
      after: { kind: 'reference', refTo: ['author'], required: false },
      detail: 'ref(author|category) → ref(author)',
      removedTargets: ['category'],
    };
    expect(describeResult(counted(change, 3, 1), NO_FOLDS)).toBe(
      'Removing `category` from the reference targets of `post.categories[]` affects 3 published documents (1 draft)',
    );
  });

  it('describes a removed primitive member as a change of the whole field', () => {
    const change: Change = {
      kind: 'type-changed',
      docType: 'product',
      path: 'tags',
      before: { kind: 'array', of: ['number', 'string'], required: false },
      after: { kind: 'array', of: ['number'], required: false },
      detail: 'number|string[] → number[]',
      removedMembers: ['string'],
    };
    expect(describeResult(counted(change, 4), NO_FOLDS)).toBe(
      'Changing `product.tags` from an array of number, string to an array of number affects 4 published documents',
    );
  });

  it('describes a required field added to a document type with the documents that lack it', () => {
    const change: Change = {
      kind: 'added-field',
      docType: 'post',
      path: 'subtitle',
      after: { kind: 'string', required: true },
    };
    expect(describeResult(counted(change, 360, 9), NO_FOLDS)).toBe(
      "Adding required `post.subtitle`: 360 published documents (9 drafts) don't have it yet",
    );
    expect(describeResult(counted(change, 0), NO_FOLDS)).toBe(
      'Adding required `post.subtitle`: no existing documents affected',
    );
  });

  it('says the Studio flags the same documents for a required field that was added', () => {
    const change: Change = {
      kind: 'added-field',
      docType: 'post',
      path: 'subtitle',
      after: { kind: 'string', required: true },
    };
    expect(describeResult(counted(change, 360), folds({ required: 360 }))).toBe(
      "Adding required `post.subtitle`: 360 published documents don't have it yet; Studio flags the same documents",
    );
  });

  it('describes a possible rename with both names', () => {
    const change: Change = {
      kind: 'possible-rename',
      docType: 'post',
      from: 'featuredImage',
      to: 'heroImage',
      before: field,
      after: field,
    };
    expect(describeResult(counted(change, 3), NO_FOLDS)).toBe(
      'Possibly renamed `post.featuredImage` → `post.heroImage`: 3 published documents still use the old name',
    );
    expect(describeResult(counted(change, 0), NO_FOLDS)).toBe(
      'Possibly renamed `post.featuredImage` → `post.heroImage`: no existing documents affected',
    );
  });

  it('describes removed option values', () => {
    const change: Change = {
      kind: 'options-changed',
      docType: 'post',
      path: 'status',
      before: { kind: 'string', required: false, values: ['draft', 'live'] },
      after: { kind: 'string', required: false, values: ['live'] },
      removed: ['draft'],
      added: [],
    };
    expect(describeResult(counted(change, 2), NO_FOLDS)).toBe(
      'Removing `draft` from the allowed values of `post.status` affects 2 published documents',
    );
  });

  it('names the change and gives the reason when it was not measured', () => {
    const skipped: ImpactResult = {
      change: { kind: 'added-field', docType: 'post', path: 'x', after: field },
      skipped: 'adding a field changes no existing document',
    };
    expect(describeResult(skipped, NO_FOLDS)).toBe(
      'Adding `post.x`: not measured, adding a field changes no existing document',
    );
  });

  it('names a relaxed required flag', () => {
    const skipped: ImpactResult = {
      change: {
        kind: 'no-longer-required',
        docType: 'post',
        path: 'x',
        before: field,
        after: field,
      },
      skipped: 'relaxing a required flag changes no existing document',
    };
    expect(describeResult(skipped, NO_FOLDS)).toBe(
      'Making `post.x` optional: not measured, relaxing a required flag changes no existing document',
    );
  });

  it('names a removed type when its query failed', () => {
    const skipped: ImpactResult = {
      change: { kind: 'removed-type', docType: 'post' },
      skipped: 'request timed out',
    };
    expect(describeResult(skipped, NO_FOLDS)).toBe(
      'Deleting type `post`: not measured, request timed out',
    );
  });
});
