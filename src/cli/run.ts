import { readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  convertDeployedSchema,
  createDeployedApi,
  readDeployedSchema,
  type DeployedSchema,
  type DeployedTarget,
} from '../adapters/deployed-schema.js';
import { redact, runCommand, type CommandRunner } from '../adapters/process.js';
import {
  createSanityReader,
  type SanityReader,
  type SanityReaderOptions,
} from '../adapters/sanity.js';
import { cleanOnSignal, createCleanup, type SignalSource } from '../cleanup.js';
import {
  readPullRequestContext,
  upsertComment,
  type FetchLike,
  type PullRequestContext,
} from '../github/comment.js';
import { planScaffolds } from '../migrate/scaffold.js';
import { writeScaffolds } from '../migrate/write.js';
import { DEPLOYED_KEYWORD, runPipeline, type DeployedBase } from '../pipeline.js';
import { describeResult } from '../report/describe.js';
import { toJson } from '../report/json.js';
import { toMarkdown } from '../report/markdown.js';
import { datasetReports, NO_FOLDS, type Report } from '../report/model.js';
import type { ImpactResult } from '../impact/run.js';
import { annotations } from '../report/annotations.js';
import { toTable } from '../report/table.js';
import { resolvePassEnv } from '../studio-env.js';
import { VERSION } from '../version.js';
import { parseCliArgs, type OutputFormat, type ParsedArgs } from './args.js';

const API_VERSION = '2025-02-19';

export interface RunDeps {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: { write(text: string): unknown; readonly isTTY?: boolean };
  readonly stderr: { write(text: string): unknown };
  readonly runner: CommandRunner;
  readonly createReader: (options: SanityReaderOptions) => SanityReader;
  readonly signals: SignalSource;
  readonly fetch: FetchLike;
  /** Reads the schema deployed to the dataset: its binding, or the workspace's stored schema. */
  readonly readDeployed: (target: DeployedTarget) => Promise<DeployedSchema>;
  /** The built converter, `deployed-convert.js`, which sits next to this file once built. */
  readonly converterPath: string;
}

export function defaultDeps(): RunDeps {
  return {
    cwd: process.cwd(),
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    runner: runCommand,
    createReader: createSanityReader,
    signals: process,
    fetch: globalThis.fetch,
    readDeployed: (target) => readDeployedSchema(createDeployedApi(target.token), target),
    converterPath: fileURLToPath(new URL('./deployed-convert.js', import.meta.url)),
  };
}

const USAGE = `sanity-schema-impact ${VERSION}

Usage: sanity-schema-impact --studio <dir> [options]
       sanity-schema-impact comment --file <report.md>

Options:
  --studio <dir>        Studio directory in this repository (required)
  --base <ref>          Git ref to compare with, or "deployed" for the schema deployed to the dataset (default: main)
  --base-name <name>    Name shown for the base in the report (default: --base)
  --head-name <name>    Name shown for the head in the report (default: the checked-out branch)
  --head-sha <sha>      Full commit SHA shown for the head (default: the checked-out commit)
  --format <format>     table, md or json (default: table)
  --fail-on <rules>     Comma-separated rules that make the exit code 1 (default: data-loss,newly-required,type-changed,validation-error)
  --skip-validation     Skip the validation diff
  --project <id>        Sanity project ID (default: SANITY_STUDIO_PROJECT_ID)
  --dataset <names>     Dataset, or comma-separated datasets to check in one run (default: SANITY_STUDIO_DATASET)
  --workspace <name>    Studio workspace to check, for a Studio with more than one
  --queries <dirs>      Comma-separated app folders whose GROQ queries are checked against the change
  --migrations          Write migration scaffolds to <studio>/migrations
  --migrations-dir <dir> Write migration scaffolds to <dir> (turns --migrations on)
  --accepted-label <name> Pass even when rules fail, saying the pull request has this label
  --pass-env <names>    Comma-separated public variables (SANITY_STUDIO_*, NEXT_PUBLIC_*, PUBLIC_*, VITE_*) for the Studio's Sanity processes
  -h, --help            Show this help
  -v, --version         Show the version

Comment:
  Creates or updates the pull request comment with the markdown report (--format md).
  Reads GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH and GITHUB_API_URL. Outside a
  pull request event it warns and exits 0.

Environment:
  SANITY_AUTH_TOKEN     Viewer token. Required.
  NO_COLOR              Turns colour off in the table output.
  GITHUB_API_URL        API root for GitHub Enterprise (default https://api.github.com).
`;

/** Colour is for a terminal, and NO_COLOR (any non-empty value) turns it off. */
export function colourEnabled(
  env: Readonly<Record<string, string | undefined>>,
  isTTY: boolean,
): boolean {
  return isTTY && (env['NO_COLOR'] ?? '') === '';
}

/** Runs the CLI and returns the exit code: 0 clean, 1 a rule failed, 2 usage or runtime error. */
export async function runCli(argv: readonly string[], deps: RunDeps): Promise<number> {
  let parsed: ParsedArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    deps.stderr.write(`${errorText(error)}\n`);
    return 2;
  }
  if (parsed.kind === 'help') {
    deps.stdout.write(USAGE);
    return 0;
  }
  if (parsed.kind === 'version') {
    deps.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (parsed.kind === 'comment') return runComment(parsed.file, deps);

  const { options } = parsed;
  const projectId = options.project ?? deps.env['SANITY_STUDIO_PROJECT_ID'] ?? '';
  const datasets = splitList(options.dataset ?? deps.env['SANITY_STUDIO_DATASET'] ?? '');
  const dataset = datasets[0] ?? '';
  const token = deps.env['SANITY_AUTH_TOKEN'] ?? '';
  if (projectId.trim() === '') {
    deps.stderr.write('Set --project or SANITY_STUDIO_PROJECT_ID.\n');
    return 2;
  }
  if (dataset.trim() === '') {
    deps.stderr.write('Set --dataset or SANITY_STUDIO_DATASET.\n');
    return 2;
  }
  if (token.trim() === '') {
    deps.stderr.write('SANITY_AUTH_TOKEN is not set. Use a Viewer token.\n');
    return 2;
  }
  const deployed = options.base === DEPLOYED_KEYWORD;
  if (deployed && datasets.length > 1) {
    deps.stderr.write(
      `--base ${DEPLOYED_KEYWORD} checks one dataset at a time, because each dataset can have its own deployed schema. Run one check per dataset.\n`,
    );
    return 2;
  }

  let passEnv: Record<string, string>;
  try {
    passEnv = resolvePassEnv(options.passEnv ?? [], deps.env);
  } catch (error) {
    deps.stderr.write(`${errorText(error)}\n`);
    return 2;
  }

  let studioDir: string;
  try {
    studioDir = await realpath(resolve(deps.cwd, options.studio));
  } catch {
    deps.stderr.write(`No Studio directory at ${options.studio}.\n`);
    return 2;
  }

  const queryDirs: string[] = [];
  for (const folder of options.queries ?? []) {
    try {
      queryDirs.push(await realpath(resolve(deps.cwd, folder)));
    } catch {
      deps.stderr.write(`No folder at ${folder} to look for queries in.\n`);
      return 2;
    }
  }

  const base: string | DeployedBase = deployed
    ? {
        kind: 'deployed',
        load: async (workDir) =>
          convertDeployedSchema({
            studioDir,
            schema: await deps.readDeployed({
              projectId,
              dataset,
              token,
              ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
            }),
            workDir,
            runner: deps.runner,
            converterPath: deps.converterPath,
          }),
      }
    : options.base;

  const cleanup = createCleanup();
  cleanOnSignal(cleanup, deps.signals);
  try {
    const measured = await runPipeline({
      studioDir,
      base,
      projectId,
      dataset,
      token,
      failOn: options.failOn,
      skipValidation: options.skipValidation,
      passEnv,
      ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
      ...(queryDirs.length === 0 ? {} : { queryDirs }),
      ...(datasets.length > 1
        ? {
            otherDatasets: datasets.slice(1).map((other) => ({
              dataset: other,
              reader: deps.createReader({
                projectId,
                dataset: other,
                token,
                apiVersion: API_VERSION,
              }),
            })),
          }
        : {}),
      display: {
        ...(options.baseName === undefined ? {} : { base: options.baseName }),
        ...(options.headName === undefined ? {} : { head: options.headName }),
        ...(options.headSha === undefined ? {} : { headSha: options.headSha }),
      },
      runner: deps.runner,
      reader: deps.createReader({ projectId, dataset, token, apiVersion: API_VERSION }),
      cleanup,
    });
    const report =
      options.acceptedLabel === undefined
        ? measured
        : { ...measured, accepted: { label: options.acceptedLabel } };
    deps.stdout.write(render(report, options.format, deps));
    // On GitHub Actions the matched rules also show on the run's summary page. Workflow commands
    // are read from stderr too, and stdout may be redirected to a file.
    if (deps.env['GITHUB_ACTIONS'] === 'true') {
      for (const annotation of annotations(report)) deps.stderr.write(`${annotation}\n`);
    }
    if (options.migrations !== undefined) {
      const root =
        options.migrations.dir === undefined
          ? join(studioDir, 'migrations')
          : resolve(deps.cwd, options.migrations.dir);
      await reportScaffolds(report, root, deps);
    }
    return report.failures.length > 0 && report.accepted === undefined ? 1 : 0;
  } catch (error) {
    deps.stderr.write(`${redact(errorText(error), [token])}\n`);
    return 2;
  } finally {
    for (const failure of await cleanup.run()) {
      deps.stderr.write(`Cleanup failed: ${redact(failure, [token])}\n`);
    }
  }
}

/** Posts the report as the pull request comment. Exit 0 also covers events that aren't pull requests. */
async function runComment(file: string, deps: RunDeps): Promise<number> {
  const { env } = deps;
  const eventPath = env['GITHUB_EVENT_PATH'] ?? '';
  if (eventPath === '') {
    deps.stderr.write('GITHUB_EVENT_PATH is not set.\n');
    return 2;
  }

  let target: PullRequestContext | null;
  try {
    const event = JSON.parse(await readFile(eventPath, 'utf8')) as unknown;
    target = readPullRequestContext(event, env);
  } catch (error) {
    deps.stderr.write(`${errorText(error)}\n`);
    return 2;
  }
  if (target === null) {
    deps.stderr.write('::warning::Not a pull request event, so no comment was posted.\n');
    return 0;
  }

  const token = env['GITHUB_TOKEN'] ?? '';
  if (token.trim() === '') {
    deps.stderr.write('GITHUB_TOKEN is not set.\n');
    return 2;
  }

  let body: string;
  try {
    body = await readFile(file, 'utf8');
  } catch {
    deps.stderr.write(`No report at ${file}.\n`);
    return 2;
  }
  if (body.trim() === '') {
    deps.stderr.write(`The report at ${file} is empty.\n`);
    return 2;
  }

  const apiUrl = env['GITHUB_API_URL'] ?? '';
  try {
    const result = await upsertComment({
      token,
      owner: target.owner,
      repo: target.repo,
      number: target.number,
      body,
      fetch: deps.fetch,
      ...(apiUrl === '' ? {} : { apiUrl }),
    });
    if (result.action === 'skipped') {
      deps.stdout.write('Nothing to report, so no comment was created.\n');
      return 0;
    }
    const verb = result.action === 'created' ? 'Created' : 'Updated';
    const where = `${target.owner}/${target.repo}#${String(target.number)}`;
    deps.stdout.write(`${verb} comment ${String(result.id)} on ${where}.\n`);
    return 0;
  } catch (error) {
    deps.stderr.write(`${redact(errorText(error), [token])}\n`);
    return 2;
  }
}

/** Writes the migration scaffolds. Progress goes to stderr, so stdout stays the report. */
/** A comma-separated value as a list, without blanks or repeats. */
function splitList(value: string): string[] {
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return [...new Set(items)];
}

function documentTotal(result: ImpactResult): number {
  return 'published' in result ? result.published + result.drafts + result.versions : 0;
}

/**
 * Each change once, with the counts of the dataset where it touches the most documents, so a
 * migration is written when any checked dataset needs it.
 */
function widestResults(report: Report): ImpactResult[] {
  const byChange = new Map<string, ImpactResult>();
  for (const each of datasetReports(report)) {
    for (const result of each.changes) {
      const key = JSON.stringify(result.change);
      const seen = byChange.get(key);
      if (seen === undefined || documentTotal(result) > documentTotal(seen)) {
        byChange.set(key, result);
      }
    }
  }
  return [...byChange.values()];
}

async function reportScaffolds(report: Report, root: string, deps: RunDeps): Promise<void> {
  const plan = planScaffolds(widestResults(report));
  const summary = await writeScaffolds(plan.scaffolds, root);
  for (const slug of summary.existing) {
    deps.stderr.write(`Skipped ${slug}: ${join(root, slug)} already exists.\n`);
  }
  const written = summary.written.length;
  const noun = written === 1 ? 'scaffold' : 'scaffolds';
  deps.stderr.write(`${String(written)} migration ${noun} written to ${root}.\n`);
  for (const item of plan.notScaffolded) {
    deps.stderr.write(
      `Not scaffolded: ${describeResult(item.result, NO_FOLDS)} (${item.reason}).\n`,
    );
  }
}

function render(report: Report, format: OutputFormat, deps: RunDeps): string {
  switch (format) {
    case 'json':
      return toJson(report);
    case 'md':
      return toMarkdown(report);
    case 'table':
      return toTable(report, { colour: colourEnabled(deps.env, deps.stdout.isTTY ?? false) });
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error.';
}
