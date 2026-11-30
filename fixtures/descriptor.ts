// Writes test/fixtures/descriptors/fixture-studio.json, the schema descriptor the fixture Studio
// would have if it were deployed. The Studio's own Sanity compiles its schema, so the file is
// what Sanity stores for that schema. Run it with `pnpm exec tsx fixtures/descriptor.ts`, then
// `prettier --write` the output, as the committed file is formatted.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { schemaSummaryFromSetSynchronization } from '@sanity/schema-descriptor-utils';
import { importFromStudio } from '../src/deployed/studio-tools.js';

const studioDir = fileURLToPath(new URL('./studio', import.meta.url));
const output = fileURLToPath(
  new URL('../test/fixtures/descriptors/fixture-studio.json', import.meta.url),
);

interface SchemaModule {
  Schema: { compile(definition: { name: string; types: unknown[]; parent?: unknown }): unknown };
}

interface InternalModule {
  builtinTypes: unknown[];
  DescriptorConverter: new () => { get(schema: unknown): Promise<unknown> };
}

const { Schema } = await importFromStudio<SchemaModule>(studioDir, '@sanity/schema');
const internal = await importFromStudio<InternalModule>(studioDir, '@sanity/schema/_internal');
const studioTypes = (await import(
  pathToFileURL(join(studioDir, 'schemaTypes', 'index.ts')).href
)) as { schemaTypes: unknown[] };

const parent = Schema.compile({ name: 'studio', types: internal.builtinTypes });
const schema = Schema.compile({ name: 'default', types: studioTypes.schemaTypes, parent });
const set = await new internal.DescriptorConverter().get(schema);
const summary = schemaSummaryFromSetSynchronization(
  set as Parameters<typeof schemaSummaryFromSetSynchronization>[0],
);

await writeFile(output, `${JSON.stringify(summary, null, 2)}\n`);
