import { parseArgs } from 'node:util';
import { parseFailOn, type FailRule } from '../report/fail-on.js';
import { parsePassEnv } from '../studio-env.js';

export type OutputFormat = 'table' | 'md' | 'json';

export interface CliOptions {
  readonly base: string;
  /** As typed. The caller resolves it against the working directory. */
  readonly studio: string;
  readonly format: OutputFormat;
  readonly failOn: readonly FailRule[];
  readonly skipValidation: boolean;
  readonly project?: string;
  readonly dataset?: string;
  /** Names and commit shown in the report. They label the refs and don't change what is compared. */
  readonly baseName?: string;
  readonly headName?: string;
  readonly headSha?: string;
  /** Set when migration scaffolds are wanted. Without `dir`, the Studio's own migrations folder is used. */
  readonly migrations?: { readonly dir?: string };
  /** Studio variable names from `--pass-env`, validated but not yet read from the environment. */
  readonly passEnv?: readonly string[];
  /** The Studio workspace to check, for a Studio with more than one. */
  readonly workspace?: string;
  /** App folders to look for GROQ queries in, as typed. The caller resolves them. */
  readonly queries?: readonly string[];
  /** A pull request label that lets failed rules pass. The caller checks that the label is set. */
  readonly acceptedLabel?: string;
}

export type ParsedArgs =
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'run'; readonly options: CliOptions }
  | { readonly kind: 'comment'; readonly file: string };

const FORMATS: readonly OutputFormat[] = ['table', 'md', 'json'];

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

/** The rule Sanity applies to workspace names. It also keeps the name safe in the comment marker. */
const WORKSPACE_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

function label(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined;
  if (value.trim() === '') throw new Error(`${flag} needs a name.`);
  return value;
}

/** `--queries apps/web,apps/admin` as a list. An empty value is a mistake, not "no folders". */
function parseFolders(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const folders = value
    .split(',')
    .map((folder) => folder.trim())
    .filter((folder) => folder !== '');
  if (folders.length === 0) throw new Error('--queries needs at least one folder.');
  return [...new Set(folders)];
}

function isFormat(value: string): value is OutputFormat {
  return (FORMATS as readonly string[]).includes(value);
}

export function parseCliArgs(argv: readonly string[]): ParsedArgs {
  if (argv[0] === 'comment') return parseCommentArgs(argv.slice(1));

  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      base: { type: 'string' },
      studio: { type: 'string' },
      format: { type: 'string' },
      'fail-on': { type: 'string' },
      'skip-validation': { type: 'boolean' },
      project: { type: 'string' },
      dataset: { type: 'string' },
      'base-name': { type: 'string' },
      'head-name': { type: 'string' },
      'head-sha': { type: 'string' },
      'pass-env': { type: 'string' },
      workspace: { type: 'string' },
      queries: { type: 'string' },
      'accepted-label': { type: 'string' },
      migrations: { type: 'boolean' },
      'migrations-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });

  if (values.help === true) return { kind: 'help' };
  if (values.version === true) return { kind: 'version' };

  if (values.studio === undefined) throw new Error('Missing --studio <dir>.');

  const format = values.format ?? 'table';
  if (!isFormat(format)) {
    throw new Error(`Unknown --format "${format}". Use table, md or json.`);
  }

  const migrationsDir = values['migrations-dir'];
  if (migrationsDir !== undefined && migrationsDir.trim() === '') {
    throw new Error('--migrations-dir needs a directory.');
  }
  const headSha = values['head-sha'];
  if (headSha !== undefined && !FULL_SHA.test(headSha)) {
    throw new Error('--head-sha needs a full commit SHA.');
  }
  const baseName = label(values['base-name'], '--base-name');
  const headName = label(values['head-name'], '--head-name');

  const passEnv = parsePassEnv(values['pass-env']);

  const { workspace } = values;
  if (workspace !== undefined && !WORKSPACE_NAME.test(workspace)) {
    throw new Error(
      '--workspace needs a Sanity workspace name: letters, digits, - and _, not starting with - or _.',
    );
  }

  const migrations =
    migrationsDir !== undefined || values.migrations === true
      ? { ...(migrationsDir === undefined ? {} : { dir: migrationsDir }) }
      : undefined;

  const queries = parseFolders(values.queries);

  const acceptedLabel = values['accepted-label'];
  if (
    acceptedLabel !== undefined &&
    (acceptedLabel.trim() === '' || /[\r\n]/.test(acceptedLabel))
  ) {
    throw new Error('--accepted-label needs a label name on one line.');
  }

  return {
    kind: 'run',
    options: {
      base: values.base ?? 'main',
      studio: values.studio,
      format,
      failOn: parseFailOn(values['fail-on']),
      skipValidation: values['skip-validation'] === true,
      ...(values.project === undefined ? {} : { project: values.project }),
      ...(values.dataset === undefined ? {} : { dataset: values.dataset }),
      ...(baseName === undefined ? {} : { baseName }),
      ...(headName === undefined ? {} : { headName }),
      ...(headSha === undefined ? {} : { headSha }),
      ...(migrations === undefined ? {} : { migrations }),
      ...(passEnv.length === 0 ? {} : { passEnv }),
      ...(workspace === undefined ? {} : { workspace }),
      ...(queries === undefined ? {} : { queries }),
      ...(acceptedLabel === undefined ? {} : { acceptedLabel }),
    },
  };
}

function parseCommentArgs(args: readonly string[]): ParsedArgs {
  const { values } = parseArgs({
    args: [...args],
    strict: true,
    allowPositionals: false,
    options: {
      file: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help === true) return { kind: 'help' };
  if (values.file === undefined) throw new Error('Missing --file <report.md>.');
  return { kind: 'comment', file: values.file };
}
