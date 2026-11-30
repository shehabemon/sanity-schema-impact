import { convertToDefinition, type SchemaSummary } from '@sanity/schema-descriptor-utils';

/** The two functions of the Studio's `@sanity/schema/_internal` that build an extract. */
export interface SchemaTools {
  createSchemaFromManifestTypes(definition: { name: string; types: unknown[] }): unknown;
  extractSchema(schema: unknown, options: { enforceRequiredFields: boolean }): unknown;
}

function isSchemaSummary(value: unknown): value is SchemaSummary {
  if (typeof value !== 'object' || value === null) return false;
  const { types, hoisted, registries } = value as Record<string, unknown>;
  return (
    typeof types === 'object' &&
    types !== null &&
    typeof hoisted === 'object' &&
    hoisted !== null &&
    Array.isArray(registries)
  );
}

/**
 * The extract `sanity schema extract --enforce-required-fields` writes for a stored schema. The
 * manifest format is the one Sanity's CLI uses, because it keeps the validation that required
 * fields are read from.
 */
export function extractFromDescriptor(descriptor: unknown, tools: SchemaTools): unknown {
  if (!isSchemaSummary(descriptor)) {
    throw new Error('The stored schema is not a schema descriptor.');
  }
  const definition = convertToDefinition(descriptor, { format: 'manifest' });
  const schema = tools.createSchemaFromManifestTypes(definition);
  return tools.extractSchema(schema, { enforceRequiredFields: true });
}

/**
 * The extract of a deployed schema in either stored format. A manifest is what `sanity schemas
 * deploy` stores in `_.schemas.<workspace>`, and it compiles as it is. A descriptor is what a
 * schema binding names, and it is converted to a manifest first.
 */
export function extractFromDeployed(input: unknown, tools: SchemaTools): unknown {
  if (typeof input === 'object' && input !== null) {
    const value = input as {
      kind?: unknown;
      descriptor?: unknown;
      workspace?: unknown;
      types?: unknown;
    };
    if (value.kind === 'descriptor') return extractFromDescriptor(value.descriptor, tools);
    if (
      value.kind === 'manifest' &&
      typeof value.workspace === 'string' &&
      Array.isArray(value.types)
    ) {
      const schema = tools.createSchemaFromManifestTypes({
        name: value.workspace,
        types: value.types,
      });
      return tools.extractSchema(schema, { enforceRequiredFields: true });
    }
  }
  throw new Error('The deployed schema has an unknown format.');
}
