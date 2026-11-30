import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractFromDescriptor, type SchemaTools } from '../../src/deployed/extract.js';
import { loadSchemaTools } from '../../src/deployed/studio-tools.js';
import { normalise } from '../../src/diff/normalise.js';

const fixtures = new URL('../fixtures/', import.meta.url);
const studioDir = fileURLToPath(new URL('../../fixtures/studio', import.meta.url));
const descriptor = JSON.parse(
  await readFile(new URL('descriptors/fixture-studio.json', fixtures), 'utf8'),
) as unknown;
const tools = await loadSchemaTools(studioDir);

const CHANGE_KINDS = [
  'added-field',
  'newly-required',
  'possible-rename',
  'removed-field',
  'removed-type',
  'type-changed',
];

/** A normalised schema as plain arrays, so two of them compare with toEqual. */
function rows(extract: unknown): unknown[] {
  return [...normalise(extract)].map(([docType, fields]) => [docType, [...fields]]);
}

async function extractOf(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(path, fixtures), 'utf8')) as unknown;
}

describe('extractFromDescriptor', () => {
  it('gives the same structure as the extract of the Studio that was deployed', async () => {
    const studioExtract = JSON.parse(
      await readFile(
        fileURLToPath(new URL('../../fixtures/studio/schema.json', import.meta.url)),
        'utf8',
      ),
    ) as unknown;

    expect(rows(extractFromDescriptor(descriptor, tools))).toEqual(rows(studioExtract));
  });

  it.each(CHANGE_KINDS)(
    'gives the structure of the base fixture for the %s change',
    async (kind) => {
      const before = await extractOf(`schemas/${kind}/before.json`);

      expect(rows(extractFromDescriptor(descriptor, tools))).toEqual(rows(before));
    },
  );

  it('compiles the manifest definition and asks for required fields to be enforced', () => {
    const calls: unknown[] = [];
    const fake: SchemaTools = {
      createSchemaFromManifestTypes: (definition) => {
        calls.push(definition);
        return 'compiled';
      },
      extractSchema: (schema, options) => {
        calls.push(schema, options);
        return [];
      },
    };

    expect(extractFromDescriptor(descriptor, fake)).toEqual([]);
    expect(Array.isArray((calls[0] as { types?: unknown }).types)).toBe(true);
    expect(calls[1]).toBe('compiled');
    expect(calls[2]).toEqual({ enforceRequiredFields: true });
  });

  it('refuses a value that is not a schema descriptor', () => {
    expect(() => extractFromDescriptor({ message: 'Not found' }, tools)).toThrow(
      'The stored schema is not a schema descriptor.',
    );
    expect(() => extractFromDescriptor(null, tools)).toThrow(
      'The stored schema is not a schema descriptor.',
    );
  });
});
