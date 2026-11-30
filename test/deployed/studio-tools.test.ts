import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSchemaTools } from '../../src/deployed/studio-tools.js';

const studioDir = fileURLToPath(new URL('../../fixtures/studio', import.meta.url));
let empty: string;

beforeAll(async () => {
  empty = await mkdtemp(join(tmpdir(), 'studio-tools-'));
});

afterAll(async () => {
  await rm(empty, { recursive: true, force: true });
});

describe('loadSchemaTools', () => {
  it("takes the schema functions from the Studio's own Sanity", async () => {
    const tools = await loadSchemaTools(studioDir);

    expect(typeof tools.createSchemaFromManifestTypes).toBe('function');
    expect(typeof tools.extractSchema).toBe('function');
  });

  it('says to install the dependencies when the Studio has no sanity package', async () => {
    await expect(loadSchemaTools(empty)).rejects.toThrow(
      "The Studio has no sanity package. Install the Studio's dependencies first.",
    );
  });
});
