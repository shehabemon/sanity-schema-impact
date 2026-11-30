import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  convertDeployedSchema,
  readDeployedSchema,
  type DeployedApi,
} from '../../src/adapters/deployed-schema.js';
import type { CommandOptions, CommandRunner } from '../../src/adapters/process.js';

const TOKEN = 'sk-viewer-token-for-test';
const DESCRIPTOR = { types: {}, hoisted: {}, registries: ['abc'] };
const MANIFEST_TYPES = [{ name: 'post', type: 'document', fields: [] }];
const options = { projectId: 'proj1', dataset: 'production', token: TOKEN };
const NO_BINDING = 'No default schema binding found for dataset proj1.production';

/** An error shaped like the client's HTTP errors: a status code and a message. */
function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

function apiWith(overrides: Partial<DeployedApi>): DeployedApi {
  return {
    getBinding: () => Promise.resolve({ _meta: { schemaVersion: 'v-1' } }),
    getDescriptor: () => Promise.resolve(DESCRIPTOR),
    getStoredSchema: () => Promise.reject(new Error('getStoredSchema not expected')),
    ...overrides,
  };
}

describe('readDeployedSchema', () => {
  it('reads the binding of the dataset, then the descriptor it names', async () => {
    const calls: string[] = [];
    const api = apiWith({
      getBinding: (id) => {
        calls.push(`binding ${id}`);
        return Promise.resolve({ _meta: { schemaVersion: 'v-1' } });
      },
      getDescriptor: (id) => {
        calls.push(`descriptor ${id}`);
        return Promise.resolve(DESCRIPTOR);
      },
    });

    expect(await readDeployedSchema(api, options)).toEqual({
      kind: 'descriptor',
      descriptor: DESCRIPTOR,
    });
    expect(calls).toEqual(['binding proj1.production', 'descriptor v-1']);
  });

  it('reads the stored schema of the default workspace when the dataset has no binding', async () => {
    const ids: string[] = [];
    const api = apiWith({
      getBinding: () => Promise.reject(httpError(404, NO_BINDING)),
      getStoredSchema: (target, id) => {
        ids.push(`${target.projectId}.${target.dataset} ${id}`);
        return Promise.resolve({ schema: JSON.stringify(MANIFEST_TYPES) });
      },
    });

    expect(await readDeployedSchema(api, options)).toEqual({
      kind: 'manifest',
      workspace: 'default',
      types: MANIFEST_TYPES,
    });
    expect(ids).toEqual(['proj1.production _.schemas.default']);
  });

  it('reads the stored schema of the named workspace', async () => {
    const ids: string[] = [];
    const api = apiWith({
      getBinding: () => Promise.reject(httpError(404, NO_BINDING)),
      getStoredSchema: (_target, id) => {
        ids.push(id);
        return Promise.resolve({ schema: MANIFEST_TYPES });
      },
    });

    const schema = await readDeployedSchema(api, { ...options, workspace: 'blog-en' });

    expect(schema).toEqual({ kind: 'manifest', workspace: 'blog-en', types: MANIFEST_TYPES });
    expect(ids).toEqual(['_.schemas.blog-en']);
  });

  it('says how to deploy a schema when there is no binding and no stored schema', async () => {
    const api = apiWith({
      getBinding: () => Promise.reject(httpError(404, NO_BINDING)),
      getStoredSchema: () => Promise.resolve(null),
    });

    await expect(readDeployedSchema(api, options)).rejects.toThrow(
      'The dataset production has no deployed schema for the workspace default: no schema binding and no _.schemas.default document. Deploy one with `sanity deploy` or `sanity schemas deploy`, or use a git base instead.',
    );
  });

  it('refuses a stored schema whose schema is not a list of types', async () => {
    const api = apiWith({
      getBinding: () => Promise.reject(httpError(404, NO_BINDING)),
      getStoredSchema: () => Promise.resolve({ schema: '{not json' }),
    });

    await expect(readDeployedSchema(api, options)).rejects.toThrow(
      "The deployed schema _.schemas.default of production can't be read: its schema is not a list of types.",
    );
  });

  it.each([401, 403])(
    'names the token and the status when Sanity refuses the stored schema (%s)',
    async (status) => {
      const api = apiWith({
        getBinding: () => Promise.reject(httpError(404, NO_BINDING)),
        getStoredSchema: () => Promise.reject(httpError(status, 'Unauthorized')),
      });

      await expect(readDeployedSchema(api, options)).rejects.toThrow(
        `Sanity refused the deployed schema of production (HTTP ${String(status)}). Check that SANITY_AUTH_TOKEN can read the dataset.`,
      );
    },
  );

  it.each([401, 403])(
    'names the token and the status when Sanity refuses the binding (%s)',
    async (status) => {
      const api = apiWith({
        getBinding: () => Promise.reject(httpError(status, 'Forbidden')),
      });

      await expect(readDeployedSchema(api, options)).rejects.toThrow(
        `Sanity refused the schema binding of production (HTTP ${String(status)}). Check that SANITY_AUTH_TOKEN can read the dataset.`,
      );
    },
  );

  it('says the binding has no schemaVersion when it lacks one', async () => {
    const api = apiWith({ getBinding: () => Promise.resolve({ _meta: {} }) });

    await expect(readDeployedSchema(api, options)).rejects.toThrow(
      "The schema binding of production has no schemaVersion, so its schema can't be read.",
    );
  });

  it('names the deployed schema when its descriptor is not found', async () => {
    const api = apiWith({
      getDescriptor: () => Promise.reject(httpError(404, 'Descriptor not found')),
    });

    await expect(readDeployedSchema(api, options)).rejects.toThrow(
      'The deployed schema v-1 of production was not found.',
    );
  });

  it('keeps the token out of any message Sanity returns', async () => {
    const api = apiWith({
      getBinding: () => Promise.reject(new Error(`request failed for ${TOKEN}`)),
    });

    const failure = await readDeployedSchema(api, options).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('[redacted]');
    expect((failure as Error).message).not.toContain(TOKEN);
  });
});

describe('convertDeployedSchema', () => {
  let scratch: string;

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'deployed-adapter-'));
  });

  afterAll(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  it('runs the converter in the Studio folder, with no token in its environment', async () => {
    const calls: CommandOptions[] = [];
    const runner: CommandRunner = async (call) => {
      calls.push(call);
      await writeFile(call.args[3] ?? '', '[]');
      return { code: 0, stdout: '', stderr: '' };
    };

    const schema = { kind: 'descriptor', descriptor: DESCRIPTOR } as const;
    const extract = await convertDeployedSchema({
      studioDir: '/repo/studio',
      schema,
      workDir: scratch,
      runner,
      converterPath: '/dist/deployed-convert.js',
    });

    expect(extract).toEqual([]);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.cwd).toBe('/repo/studio');
    expect(call?.args[0]).toBe('/dist/deployed-convert.js');
    expect(call?.args.slice(1, 3)).toEqual(['/repo/studio', join(scratch, 'deployed-schema.json')]);
    expect(Object.keys(call?.env ?? {}).sort()).toEqual(['HOME', 'PATH']);
    expect(call?.env).not.toHaveProperty('SANITY_AUTH_TOKEN');
    expect(JSON.parse(await readFile(join(scratch, 'deployed-schema.json'), 'utf8'))).toEqual(
      schema,
    );
  });

  it('gives the converter stderr as the reason when it fails', async () => {
    const runner: CommandRunner = () =>
      Promise.resolve({
        code: 3,
        stdout: '',
        stderr: ' ›   The Studio has Sanity 3.79.0. --base deployed needs Sanity 4.5.0 or newer.\n',
      });

    await expect(
      convertDeployedSchema({
        studioDir: '/repo/studio',
        schema: { kind: 'descriptor', descriptor: DESCRIPTOR },
        workDir: scratch,
        runner,
        converterPath: '/dist/deployed-convert.js',
      }),
    ).rejects.toThrow('The Studio has Sanity 3.79.0. --base deployed needs Sanity 4.5.0 or newer.');
  });
});
