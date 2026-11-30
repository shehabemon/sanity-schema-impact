import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCommand } from '../../src/adapters/process.js';

const childScript = fileURLToPath(new URL('../../src/deployed/convert-child.ts', import.meta.url));
const tsxLoader = createRequire(import.meta.url).resolve('tsx/esm');
const fixtureStudio = fileURLToPath(new URL('../../fixtures/studio', import.meta.url));
const fixtureFile = (path: string): URL => new URL(`../fixtures/${path}`, import.meta.url);

let scratch: string;
let descriptorPath: string;
let manifestPath: string;

/** Writes the child's input: the deployed schema, tagged with its format. */
async function input(name: string, schema: unknown): Promise<string> {
  const path = join(scratch, name);
  await writeFile(path, JSON.stringify(schema));
  return path;
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'convert-child-'));
  const read = async (path: string): Promise<unknown> =>
    JSON.parse(await readFile(fixtureFile(path), 'utf8')) as unknown;
  descriptorPath = await input('descriptor.json', {
    kind: 'descriptor',
    descriptor: await read('descriptors/fixture-studio.json'),
  });
  manifestPath = await input('manifest.json', {
    kind: 'manifest',
    workspace: 'default',
    types: await read('manifests/fixture-studio.json'),
  });
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** Runs the converter the way the CLI does: Node, the Studio as cwd, and no token. */
function convert(studioDir: string, descriptor: string, output: string) {
  return runCommand({
    cmd: process.execPath,
    args: ['--import', tsxLoader, childScript, studioDir, descriptor, output],
    cwd: studioDir,
    env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' },
    timeoutMs: 120_000,
  });
}

describe('convert-child', () => {
  it("writes the extract of a descriptor, using the Studio's Sanity", async () => {
    const output = join(scratch, 'fixture-extract.json');

    const result = await convert(fixtureStudio, descriptorPath, output);

    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const extract = JSON.parse(await readFile(output, 'utf8')) as Array<{ name?: string }>;
    expect(extract.map((entry) => entry.name)).toContain('post');
  });

  it("writes the Studio's own extract for a stored manifest", async () => {
    const output = join(scratch, 'manifest-extract.json');

    const result = await convert(fixtureStudio, manifestPath, output);

    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const studioExtract = JSON.parse(
      await readFile(join(fixtureStudio, 'schema.json'), 'utf8'),
    ) as unknown;
    expect(JSON.parse(await readFile(output, 'utf8'))).toEqual(studioExtract);
  });

  it('exits 3 and names the version when the Studio predates the schema functions', async () => {
    const studio = join(scratch, 'old-studio');
    const sanity = join(studio, 'node_modules', 'sanity');
    const schema = join(sanity, 'node_modules', '@sanity', 'schema');
    await mkdir(join(schema, 'lib'), { recursive: true });
    await writeFile(join(sanity, 'package.json'), '{"name":"sanity","version":"3.79.0"}');
    await writeFile(
      join(schema, 'package.json'),
      '{"name":"@sanity/schema","version":"3.79.0","type":"module","exports":{"./_internal":"./lib/_internal.js"}}',
    );
    await writeFile(join(schema, 'lib', '_internal.js'), 'export const other = 1;\n');

    const result = await convert(studio, descriptorPath, join(scratch, 'old-out.json'));

    expect(result.code).toBe(3);
    expect(result.stderr).toContain(
      'The Studio has Sanity 3.79.0. --base deployed needs Sanity 4.5.0 or newer',
    );
  });
});
