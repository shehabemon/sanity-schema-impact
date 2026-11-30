import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createClient, EXPERIMENTAL_API_WARNING } from '@sanity/client';
import { plainStderr } from './sanity-cli.js';
import { redact, scrubbedEnv, type CommandRunner } from './process.js';

/** The binding endpoint has no stable version yet, as in the Sanity CLI. */
const BINDING_API_VERSION = 'vX';
const DESCRIPTOR_API_VERSION = 'v2025-06-01';
const CONVERT_TIMEOUT_MS = 5 * 60_000;

/** The two reads a deployed schema needs. Tests pass a fake that implements this. */
export interface DeployedApi {
  getBinding(datasetId: string): Promise<unknown>;
  getDescriptor(schemaVersion: string): Promise<unknown>;
}

export interface DeployedTarget {
  readonly projectId: string;
  readonly dataset: string;
  readonly token: string;
}

/**
 * The reads go to the API host, as the Sanity CLI's do, so the project host isn't needed. The
 * binding read is on the experimental version, and its warning is ignored.
 */
export function createDeployedApi(token: string): DeployedApi {
  const common = { token, useCdn: false, useProjectHostname: false } as const;
  const bindings = createClient({
    ...common,
    apiVersion: BINDING_API_VERSION,
    ignoreWarnings: [EXPERIMENTAL_API_WARNING, 'which will change without warning'],
  });
  const descriptors = createClient({ ...common, apiVersion: DESCRIPTOR_API_VERSION });
  return {
    getBinding: (datasetId) =>
      bindings.request<unknown>({ url: `/schemas/dataset/${encodeURIComponent(datasetId)}` }),
    getDescriptor: (schemaVersion) =>
      descriptors.request<unknown>({
        url: `/descriptors/schemas/${encodeURIComponent(schemaVersion)}`,
      }),
  };
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { statusCode } = error as { statusCode?: unknown };
  return typeof statusCode === 'number' ? statusCode : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

interface Failure {
  readonly what: 'schema binding' | 'deployed schema';
  readonly dataset: string;
  /** The message for a 404, which means the thing isn't there. */
  readonly missing: string;
}

/** Says what went wrong in terms of the schema, and never includes the token. */
function readFailure(error: unknown, token: string, failure: Failure): Error {
  const status = statusOf(error);
  if (status === 404) return new Error(failure.missing);
  if (status === 401 || status === 403) {
    return new Error(
      `Sanity refused the ${failure.what} of ${failure.dataset} (HTTP ${String(status)}). Check that SANITY_AUTH_TOKEN can read the dataset.`,
    );
  }
  const reason = redact(messageOf(error), [token]);
  return new Error(`Sanity could not return the ${failure.what} of ${failure.dataset}: ${reason}`);
}

function schemaVersionOf(binding: unknown): string | undefined {
  if (typeof binding !== 'object' || binding === null) return undefined;
  const meta = (binding as { _meta?: unknown })._meta;
  if (typeof meta !== 'object' || meta === null) return undefined;
  const { schemaVersion } = meta as { schemaVersion?: unknown };
  return typeof schemaVersion === 'string' && schemaVersion !== '' ? schemaVersion : undefined;
}

/**
 * The descriptor of the schema bound to the dataset. The binding names the descriptor, and that
 * is read in a second request.
 */
export async function readDeployedDescriptor(
  api: DeployedApi,
  target: DeployedTarget,
): Promise<unknown> {
  const { projectId, dataset, token } = target;
  let binding: unknown;
  try {
    binding = await api.getBinding(`${projectId}.${dataset}`);
  } catch (error) {
    throw readFailure(error, token, {
      what: 'schema binding',
      dataset,
      missing: `The dataset ${dataset} has no schema binding, so there is no deployed schema to compare with. Use a git base instead.`,
    });
  }

  const schemaVersion = schemaVersionOf(binding);
  if (schemaVersion === undefined) {
    throw new Error(
      `The schema binding of ${dataset} has no schemaVersion, so its schema can't be read.`,
    );
  }

  try {
    return await api.getDescriptor(schemaVersion);
  } catch (error) {
    throw readFailure(error, token, {
      what: 'deployed schema',
      dataset,
      missing: `The deployed schema ${schemaVersion} of ${dataset} was not found.`,
    });
  }
}

export interface ConvertOptions {
  /** The Studio's folder. The converter runs there, so it loads that Studio's Sanity. */
  readonly studioDir: string;
  readonly descriptor: unknown;
  /** A scratch folder for the descriptor and the extract. */
  readonly workDir: string;
  readonly runner: CommandRunner;
  /** The built converter, `deployed-convert.js`, next to the CLI. */
  readonly converterPath: string;
}

/**
 * Turns the descriptor into an extract in a child Node process. The child gets the Studio as its
 * folder and only PATH and HOME, so no token reaches code the Studio's packages run.
 */
export async function convertDescriptor(options: ConvertOptions): Promise<unknown> {
  const { studioDir, descriptor, workDir, runner, converterPath } = options;
  const descriptorPath = join(workDir, 'deployed-descriptor.json');
  const outputPath = join(workDir, 'deployed-extract.json');
  await writeFile(descriptorPath, JSON.stringify(descriptor));

  const result = await runner({
    cmd: process.execPath,
    args: [converterPath, studioDir, descriptorPath, outputPath],
    cwd: studioDir,
    env: scrubbedEnv(),
    timeoutMs: CONVERT_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    throw new Error(plainStderr(result.stderr) || 'Could not convert the deployed schema.');
  }
  return JSON.parse(await readFile(outputPath, 'utf8')) as unknown;
}
