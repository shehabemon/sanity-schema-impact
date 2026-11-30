import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createClient, EXPERIMENTAL_API_WARNING } from '@sanity/client';
import { plainStderr } from './sanity-cli.js';
import { redact, scrubbedEnv, type CommandRunner } from './process.js';

/** The binding endpoint has no stable version yet, as in the Sanity CLI. */
const BINDING_API_VERSION = 'vX';
const DESCRIPTOR_API_VERSION = 'v2025-06-01';
const QUERY_API_VERSION = 'v2025-06-01';
/** The workspace a Studio config without a `name` has, and so its stored schema's ID. */
const DEFAULT_WORKSPACE = 'default';
const CONVERT_TIMEOUT_MS = 5 * 60_000;

/** The reads a deployed schema needs. Tests pass a fake that implements this. */
export interface DeployedApi {
  getBinding(datasetId: string): Promise<unknown>;
  getDescriptor(schemaVersion: string): Promise<unknown>;
  /** The `schema` of a stored schema document, or null when there is no such document. */
  getStoredSchema(target: DeployedTarget, schemaId: string): Promise<unknown>;
}

export interface DeployedTarget {
  readonly projectId: string;
  readonly dataset: string;
  readonly token: string;
  /** The workspace whose stored schema is read when the dataset has no binding. */
  readonly workspace?: string;
}

/**
 * A deployed schema in the format it was stored in: the descriptor a binding names, or the
 * manifest types `sanity schemas deploy` stores in `_.schemas.<workspace>`.
 */
export type DeployedSchema =
  | { readonly kind: 'descriptor'; readonly descriptor: unknown }
  | { readonly kind: 'manifest'; readonly workspace: string; readonly types: readonly unknown[] };

/**
 * The binding and descriptor reads go to the API host, as the Sanity CLI's do. The binding read
 * is on the experimental version, and its warning is ignored. The stored schema is a document in
 * the dataset, read with a query on the project host and the raw perspective.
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
    getStoredSchema: (target, schemaId) =>
      createClient({
        token,
        useCdn: false,
        projectId: target.projectId,
        dataset: target.dataset,
        apiVersion: QUERY_API_VERSION,
        perspective: 'raw',
      }).fetch<unknown>('*[_id == $id][0]{schema}', { id: schemaId }),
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

function isMissing(error: unknown): boolean {
  return statusOf(error) === 404;
}

/** The descriptor the binding names. */
async function readBoundDescriptor(
  api: DeployedApi,
  target: DeployedTarget,
  binding: unknown,
): Promise<DeployedSchema> {
  const { dataset, token } = target;
  const schemaVersion = schemaVersionOf(binding);
  if (schemaVersion === undefined) {
    throw new Error(
      `The schema binding of ${dataset} has no schemaVersion, so its schema can't be read.`,
    );
  }
  try {
    return { kind: 'descriptor', descriptor: await api.getDescriptor(schemaVersion) };
  } catch (error) {
    throw readFailure(error, token, {
      what: 'deployed schema',
      dataset,
      missing: `The deployed schema ${schemaVersion} of ${dataset} was not found.`,
    });
  }
}

/** The types in a stored schema's `schema`, which the API keeps as a JSON string. */
function manifestTypesOf(schema: unknown): unknown[] | undefined {
  let value = schema;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  }
  return Array.isArray(value) ? (value as unknown[]) : undefined;
}

/** The manifest `sanity schemas deploy` stored for the workspace. */
async function readStoredSchema(api: DeployedApi, target: DeployedTarget): Promise<DeployedSchema> {
  const { dataset, token } = target;
  const workspace = target.workspace ?? DEFAULT_WORKSPACE;
  const schemaId = `_.schemas.${workspace}`;
  const missing = `The dataset ${dataset} has no deployed schema for the workspace ${workspace}: no schema binding and no ${schemaId} document. Deploy one with \`sanity deploy\` or \`sanity schemas deploy\`, or use a git base instead.`;
  let stored: unknown;
  try {
    stored = await api.getStoredSchema(target, schemaId);
  } catch (error) {
    throw readFailure(error, token, { what: 'deployed schema', dataset, missing });
  }
  if (typeof stored !== 'object' || stored === null) throw new Error(missing);
  const types = manifestTypesOf((stored as { schema?: unknown }).schema);
  if (types === undefined) {
    throw new Error(
      `The deployed schema ${schemaId} of ${dataset} can't be read: its schema is not a list of types.`,
    );
  }
  return { kind: 'manifest', workspace, types };
}

/**
 * The schema deployed to the dataset. A schema binding wins, because Sanity treats it as the
 * dataset's schema. Without one, the schema the Studio deployed for the workspace is read.
 */
export async function readDeployedSchema(
  api: DeployedApi,
  target: DeployedTarget,
): Promise<DeployedSchema> {
  const { projectId, dataset, token } = target;
  let binding: unknown;
  try {
    binding = await api.getBinding(`${projectId}.${dataset}`);
  } catch (error) {
    if (isMissing(error)) return readStoredSchema(api, target);
    throw readFailure(error, token, {
      what: 'schema binding',
      dataset,
      missing: `The dataset ${dataset} has no schema binding.`,
    });
  }
  return readBoundDescriptor(api, target, binding);
}

export interface ConvertOptions {
  /** The Studio's folder. The converter runs there, so it loads that Studio's Sanity. */
  readonly studioDir: string;
  readonly schema: DeployedSchema;
  /** A scratch folder for the schema and the extract. */
  readonly workDir: string;
  readonly runner: CommandRunner;
  /** The built converter, `deployed-convert.js`, next to the CLI. */
  readonly converterPath: string;
}

/**
 * Turns the deployed schema into an extract in a child Node process. The child gets the Studio as its
 * folder and only PATH and HOME, so no token reaches code the Studio's packages run.
 */
export async function convertDeployedSchema(options: ConvertOptions): Promise<unknown> {
  const { studioDir, schema, workDir, runner, converterPath } = options;
  const schemaPath = join(workDir, 'deployed-schema.json');
  const outputPath = join(workDir, 'deployed-extract.json');
  await writeFile(schemaPath, JSON.stringify(schema));

  const result = await runner({
    cmd: process.execPath,
    args: [converterPath, studioDir, schemaPath, outputPath],
    cwd: studioDir,
    env: scrubbedEnv(),
    timeoutMs: CONVERT_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    throw new Error(plainStderr(result.stderr) || 'Could not convert the deployed schema.');
  }
  return JSON.parse(await readFile(outputPath, 'utf8')) as unknown;
}
