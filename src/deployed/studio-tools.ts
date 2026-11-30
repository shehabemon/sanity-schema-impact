import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deployedSanityProblem } from '../sanity-version.js';
import type { SchemaTools } from './extract.js';

/** The Studio's Sanity is too old to read a deployed schema. */
export class SanityTooOldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SanityTooOldError';
  }
}

/**
 * True when the file sits in a `node_modules` folder of the Studio or one of its parents. A global
 * install doesn't count, even when Node's lookup finds it.
 */
function inStudioModules(file: string, studioDir: string): boolean {
  for (let dir = studioDir; ; dir = dirname(dir)) {
    if (file.startsWith(join(dir, 'node_modules') + sep)) return true;
    if (dirname(dir) === dir) return false;
  }
}

/** The `sanity` package the Studio resolves, found from the Studio as its binary is. */
function sanityPackageFile(studioDir: string): string {
  const root = realpathSync(studioDir);
  let file: string | undefined;
  try {
    file = realpathSync(createRequire(join(root, 'package.json')).resolve('sanity/package.json'));
  } catch {
    file = undefined;
  }
  if (file === undefined || !inStudioModules(file, root)) {
    throw new Error("The Studio has no sanity package. Install the Studio's dependencies first.");
  }
  return file;
}

function packageVersion(file: string): string | undefined {
  try {
    const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown };
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Imports a module that the Studio's own Sanity provides. It resolves from the `sanity` package,
 * the way Sanity resolves its own dependencies, so a Studio's install layout doesn't matter.
 */
export async function importFromStudio<T = Record<string, unknown>>(
  studioDir: string,
  specifier: string,
): Promise<T> {
  const sanityFile = sanityPackageFile(studioDir);
  const file = createRequire(sanityFile).resolve(specifier);
  const loaded: unknown = await import(pathToFileURL(file).href);
  return loaded as T;
}

/**
 * The schema functions from the Studio's Sanity. A Sanity without them is named by its version,
 * with the minimum that has them.
 */
export async function loadSchemaTools(studioDir: string): Promise<SchemaTools> {
  const version = packageVersion(join(dirname(sanityPackageFile(studioDir)), 'package.json'));
  const schemaModule = await importFromStudio(studioDir, '@sanity/schema/_internal');
  const { createSchemaFromManifestTypes, extractSchema } = schemaModule;
  if (typeof createSchemaFromManifestTypes !== 'function' || typeof extractSchema !== 'function') {
    throw new SanityTooOldError(deployedSanityProblem(version));
  }
  return {
    createSchemaFromManifestTypes:
      createSchemaFromManifestTypes as SchemaTools['createSchemaFromManifestTypes'],
    extractSchema: extractSchema as SchemaTools['extractSchema'],
  };
}
