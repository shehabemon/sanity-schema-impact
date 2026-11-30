import { readFile, writeFile } from 'node:fs/promises';
import { extractFromDeployed } from './extract.js';
import { loadSchemaTools, SanityTooOldError } from './studio-tools.js';

/** Exit code for a Studio whose Sanity can't read a deployed schema. */
const TOO_OLD = 3;

/**
 * Turns a deployed schema into an extract, using the Studio's own Sanity. It runs in a child
 * process with the Studio as its folder and no token in its environment. Arguments: the Studio
 * folder, the deployed schema file (tagged with its format) and the output file.
 */
async function main(args: readonly string[]): Promise<number> {
  const [studioDir, schemaPath, outputPath] = args;
  if (studioDir === undefined || schemaPath === undefined || outputPath === undefined) {
    process.stderr.write('Usage: deployed-convert <studio-dir> <schema.json> <output.json>\n');
    return 2;
  }
  try {
    const tools = await loadSchemaTools(studioDir);
    const schema = JSON.parse(await readFile(schemaPath, 'utf8')) as unknown;
    const extract = extractFromDeployed(schema, tools);
    await writeFile(outputPath, `${JSON.stringify(extract, null, 2)}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected error.';
    process.stderr.write(`${message}\n`);
    return error instanceof SanityTooOldError ? TOO_OLD : 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
