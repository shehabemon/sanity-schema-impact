import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CommandResult, CommandRunner } from './process.js';
import { redact } from './process.js';
import type { MarkerLevel } from '../validation/markers.js';
import { dirsUpTo } from '../workspace.js';
import { isStudioVariable } from '../studio-env.js';
import { sanityVersionProblem } from '../sanity-version.js';

const EXTRACT_TIMEOUT_MS = 5 * 60_000;
const VALIDATE_TIMEOUT_MS = 10 * 60_000;
const STDERR_TAIL = 500;

function packageVersion(path: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { version } = parsed as Record<string, unknown>;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the Sanity install next to a binary, and throws when it's too old for the check. */
function checkSanityVersion(modules: string): void {
  const sanity = join(modules, 'sanity', 'package.json');
  const version = existsSync(sanity) ? packageVersion(sanity) : undefined;
  const legacyStudio =
    !existsSync(sanity) && existsSync(join(modules, '@sanity', 'core', 'package.json'));
  const problem = sanityVersionProblem({
    ...(version === undefined ? {} : { version }),
    legacyStudio,
  });
  if (problem !== undefined) throw new Error(problem);
}

/**
 * The `sanity` binary for a Studio. It's looked for in the Studio and then each parent up to the
 * repository root, because a workspace install puts it in the root's `node_modules`. The Sanity
 * version installed beside it is checked, so an old Studio gets a clear message instead of
 * Sanity's unknown-command error.
 */
export function sanityBinary(studioDir: string, repoRoot: string): string {
  for (const dir of dirsUpTo(studioDir, repoRoot)) {
    const modules = join(dir, 'node_modules');
    const binary = join(modules, '.bin', 'sanity');
    if (existsSync(binary)) {
      checkSanityVersion(modules);
      return binary;
    }
  }
  throw new Error(
    `Sanity CLI not found for the Studio at ${studioDir}. Install the Studio's dependencies first.`,
  );
}

/**
 * Only PATH and HOME reach the child, plus the pass-env values and whatever the caller adds.
 * Nothing else is inherited. A pass-env name outside the Studio prefix is refused here too.
 */
function childEnv(
  passEnv: Readonly<Record<string, string>>,
  extra: Readonly<Record<string, string>>,
): Record<string, string> {
  for (const name of Object.keys(passEnv)) {
    if (!isStudioVariable(name)) throw new Error(`${name} can't be passed to the Studio.`);
  }
  return {
    PATH: process.env['PATH'] ?? '',
    HOME: process.env['HOME'] ?? '',
    ...passEnv,
    ...extra,
  };
}

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * Sanity's stderr as one plain line: colour codes removed, and the `›` its CLI puts at the start
 * of each wrapped error line dropped, so a message split over lines reads as one sentence.
 */
export function plainStderr(stderr: string): string {
  return stderr
    .replace(ANSI_ESCAPE, '')
    .replace(/(^|\n)\s*›\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stderrTail(result: CommandResult, secrets: readonly string[]): string {
  return redact(plainStderr(result.stderr).slice(-STDERR_TAIL), secrets);
}

/** A Studio with several workspaces needs one named, and a named one has to exist. */
export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly kind: 'multiple' | 'missing',
    /** The workspaces the Studio has, as Sanity listed them. */
    readonly available: readonly string[],
    readonly workspace?: string,
  ) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

/** Turns Sanity's workspace errors into one that says what to do. Anything else gives undefined. */
export function workspaceError(stderr: string): WorkspaceError | undefined {
  const text = plainStderr(stderr);
  const list = /Available workspaces: ([A-Za-z0-9_,\s-]+)/.exec(text)?.[1] ?? '';
  const available = list
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const names = available.join(', ');
  if (text.includes('Multiple workspaces found')) {
    const listed = names === '' ? '' : ` (${names})`;
    return new WorkspaceError(
      `The Studio has more than one workspace${listed}. Choose one with --workspace <name>, or the workspace input of the Action.`,
      'multiple',
      available,
    );
  }
  const missing = /Could not find "([^"]+)" workspace/.exec(text)?.[1];
  if (missing !== undefined) {
    const listed = names === '' ? '' : ` Its workspaces are ${names}.`;
    return new WorkspaceError(
      `The Studio has no workspace named "${missing}".${listed}`,
      'missing',
      available,
      missing,
    );
  }
  return undefined;
}

function workspaceArgs(workspace: string | undefined): string[] {
  return workspace === undefined ? [] : ['--workspace', workspace];
}

export interface ExtractOptions {
  readonly studioDir: string;
  /** The checkout the Studio sits in. The binary is looked for up to here. */
  readonly repoRoot: string;
  readonly outputPath: string;
  readonly runner: CommandRunner;
  /** Studios read these at load time, so the resolved values are passed on. */
  readonly projectId: string;
  readonly dataset: string;
  /** `SANITY_STUDIO_*` variables from `--pass-env`. */
  readonly passEnv?: Readonly<Record<string, string>>;
  /** The workspace to extract, for a Studio with more than one. */
  readonly workspace?: string;
}

/** Writes the Studio's schema to `outputPath`. Any non-zero exit is a failure here. */
export async function extractSchema(options: ExtractOptions): Promise<void> {
  const { studioDir, outputPath, runner, projectId, dataset } = options;
  const result = await runner({
    cmd: sanityBinary(studioDir, options.repoRoot),
    args: [
      'schema',
      'extract',
      '--enforce-required-fields',
      '--path',
      outputPath,
      ...workspaceArgs(options.workspace),
    ],
    cwd: studioDir,
    env: childEnv(options.passEnv ?? {}, {
      SANITY_STUDIO_PROJECT_ID: projectId,
      SANITY_STUDIO_DATASET: dataset,
    }),
    timeoutMs: EXTRACT_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    const workspace = workspaceError(result.stderr);
    if (workspace !== undefined) throw workspace;
    throw new Error(
      `sanity schema extract exited with code ${String(result.code)}. ${stderrTail(result, [])}`,
    );
  }
}

export interface ValidationOptions {
  readonly studioDir: string;
  /** The checkout the Studio sits in. The binary is looked for up to here. */
  readonly repoRoot: string;
  readonly projectId: string;
  readonly dataset: string;
  readonly token: string;
  readonly level: MarkerLevel;
  readonly runner: CommandRunner;
  readonly timeoutMs?: number;
  /** `SANITY_STUDIO_*` variables from `--pass-env`. */
  readonly passEnv?: Readonly<Record<string, string>>;
  /** The workspace whose schema validates the documents, for a Studio with more than one. */
  readonly workspace?: string;
}

/**
 * Runs `documents validate` in ndjson mode. Exit 0 and 1 are both results: 1 means errors were
 * found. The token goes in the environment only.
 */
export async function runValidation(options: ValidationOptions): Promise<CommandResult> {
  const { studioDir, projectId, dataset, token, level, runner } = options;
  const result = await runner({
    cmd: sanityBinary(studioDir, options.repoRoot),
    args: [
      'documents',
      'validate',
      '--project',
      projectId,
      '--dataset',
      dataset,
      '--format',
      'ndjson',
      '--level',
      level,
      '--yes',
      ...workspaceArgs(options.workspace),
    ],
    cwd: studioDir,
    env: childEnv(options.passEnv ?? {}, { SANITY_AUTH_TOKEN: token }),
    timeoutMs: options.timeoutMs ?? VALIDATE_TIMEOUT_MS,
    secrets: [token],
  });
  if (result.code !== 0 && result.code !== 1) {
    throw new Error(
      `sanity documents validate exited with code ${String(result.code)}. ${stderrTail(result, [token])}`,
    );
  }
  return result;
}
