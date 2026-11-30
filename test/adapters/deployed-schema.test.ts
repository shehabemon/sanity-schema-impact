import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  convertDescriptor,
  readDeployedDescriptor,
  type DeployedApi,
} from '../../src/adapters/deployed-schema.js';
import type { CommandOptions, CommandRunner } from '../../src/adapters/process.js';

const TOKEN = 'sk-viewer-token-for-test';
const DESCRIPTOR = { types: {}, hoisted: {}, registries: ['abc'] };
const options = { projectId: 'proj1', dataset: 'production', token: TOKEN };

/** An error shaped like the client's HTTP errors: a status code and a message. */
function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

function apiWith(overrides: Partial<DeployedApi>): DeployedApi {
  return {
    getBinding: () => Promise.resolve({ _meta: { schemaVersion: 'v-1' } }),
    getDescriptor: () => Promise.resolve(DESCRIPTOR),
    ...overrides,
  };
}

describe('readDeployedDescriptor', () => {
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

    expect(await readDeployedDescriptor(api, options)).toEqual(DESCRIPTOR);
    expect(calls).toEqual(['binding proj1.production', 'descriptor v-1']);
  });

  it('says the dataset has no binding when the binding is missing', async () => {
    const api = apiWith({
      getBinding: () => Promise.reject(httpError(404, 'No default schema binding found')),
    });

    await expect(readDeployedDescriptor(api, options)).rejects.toThrow(
      'The dataset production has no schema binding, so there is no deployed schema to compare with. Use a git base instead.',
    );
  });

  it.each([401, 403])(
    'names the token and the status when Sanity refuses the binding (%s)',
    async (status) => {
      const api = apiWith({
        getBinding: () => Promise.reject(httpError(status, 'Forbidden')),
      });

      await expect(readDeployedDescriptor(api, options)).rejects.toThrow(
        `Sanity refused the schema binding of production (HTTP ${String(status)}). Check that SANITY_AUTH_TOKEN can read the dataset.`,
      );
    },
  );

  it('says the binding has no schemaVersion when it lacks one', async () => {
    const api = apiWith({ getBinding: () => Promise.resolve({ _meta: {} }) });

    await expect(readDeployedDescriptor(api, options)).rejects.toThrow(
      "The schema binding of production has no schemaVersion, so its schema can't be read.",
    );
  });

  it('names the deployed schema when its descriptor is not found', async () => {
    const api = apiWith({
      getDescriptor: () => Promise.reject(httpError(404, 'Descriptor not found')),
    });

    await expect(readDeployedDescriptor(api, options)).rejects.toThrow(
      'The deployed schema v-1 of production was not found.',
    );
  });

  it('keeps the token out of any message Sanity returns', async () => {
    const api = apiWith({
      getBinding: () => Promise.reject(new Error(`request failed for ${TOKEN}`)),
    });

    const failure = await readDeployedDescriptor(api, options).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('[redacted]');
    expect((failure as Error).message).not.toContain(TOKEN);
  });
});

describe('convertDescriptor', () => {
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

    const extract = await convertDescriptor({
      studioDir: '/repo/studio',
      descriptor: DESCRIPTOR,
      workDir: scratch,
      runner,
      converterPath: '/dist/deployed-convert.js',
    });

    expect(extract).toEqual([]);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.cwd).toBe('/repo/studio');
    expect(call?.args[0]).toBe('/dist/deployed-convert.js');
    expect(call?.args.slice(1, 3)).toEqual([
      '/repo/studio',
      join(scratch, 'deployed-descriptor.json'),
    ]);
    expect(Object.keys(call?.env ?? {}).sort()).toEqual(['HOME', 'PATH']);
    expect(call?.env).not.toHaveProperty('SANITY_AUTH_TOKEN');
    expect(JSON.parse(await readFile(join(scratch, 'deployed-descriptor.json'), 'utf8'))).toEqual(
      DESCRIPTOR,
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
      convertDescriptor({
        studioDir: '/repo/studio',
        descriptor: DESCRIPTOR,
        workDir: scratch,
        runner,
        converterPath: '/dist/deployed-convert.js',
      }),
    ).rejects.toThrow('The Studio has Sanity 3.79.0. --base deployed needs Sanity 4.5.0 or newer.');
  });
});
