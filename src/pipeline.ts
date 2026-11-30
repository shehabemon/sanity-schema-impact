import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import {
  addWorktree,
  currentRef,
  hasUncommittedChanges,
  refExists,
  removeWorktree,
  repoRoot,
  resolveSha,
} from './adapters/git.js';
import { fileNames, linkIfAbsent, pathExists } from './adapters/fs.js';
import type { CommandRunner } from './adapters/process.js';
import type { SanityReader } from './adapters/sanity.js';
import { extractSchema, WorkspaceError } from './adapters/sanity-cli.js';
import type { Cleanup } from './cleanup.js';
import { normalise } from './diff/normalise.js';
import { diffSchemas } from './diff/classify.js';
import { measureImpact } from './impact/run.js';
import { evaluate, warningRules, type FailRule } from './report/fail-on.js';
import {
  buildReport,
  type DatasetReport,
  type Report,
  type ValidationSection,
} from './report/model.js';
import { compareValidation, validateStudio } from './validation/run.js';
import type { SchemaType } from 'groq-js';
import { scanSources } from './adapters/source-files.js';
import { checkQueries, type QueryCheck } from './queries/evaluate.js';
import { findQueries } from './queries/find.js';
import { dirsUpTo, isDotEnvFile } from './workspace.js';

export interface PipelineOptions {
  /** Absolute path to the head Studio. It must sit inside the repository. */
  readonly studioDir: string;
  /** A git ref, or the schema deployed to the dataset. */
  readonly base: string | DeployedBase;
  readonly projectId: string;
  readonly dataset: string;
  readonly token: string;
  readonly failOn: readonly FailRule[];
  readonly skipValidation: boolean;
  readonly runner: CommandRunner;
  readonly reader: SanityReader;
  readonly cleanup: Cleanup;
  /** Where the base worktree and extracts go. Defaults to the system temp directory. */
  readonly scratchRoot?: string;
  /** Labels for the report. They don't change what is checked out or compared. */
  readonly display?: DisplayNames;
  /** Public Studio variables handed to both Sanity child processes. */
  readonly passEnv?: Readonly<Record<string, string>>;
  /** The Studio workspace to check, for a Studio with more than one. Used on both sides. */
  readonly workspace?: string;
  /** Absolute app folders inside the repository to look for GROQ queries in. */
  readonly queryDirs?: readonly string[];
  /** More datasets to count and validate, after `dataset`. Each needs a reader of its own. */
  readonly otherDatasets?: readonly DatasetTarget[];
}

/**
 * The schema deployed to the dataset, from its binding or stored schema. `load` gets a scratch folder
 * and returns the schema as an extract, the same shape a git base gives.
 */
export interface DeployedBase {
  readonly kind: 'deployed';
  readonly load: (workDir: string) => Promise<unknown>;
}

export interface DatasetTarget {
  readonly dataset: string;
  readonly reader: SanityReader;
}

export interface DisplayNames {
  readonly base?: string;
  readonly head?: string;
  readonly headSha?: string;
}

/** The name `--base deployed` uses, and the report shows, unless `--base-name` gives another. */
export const DEPLOYED_BASE_NAME = 'deployed schema';
/** The keyword that picks the deployed schema. A git ref with this name makes it ambiguous. */
export const DEPLOYED_KEYWORD = 'deployed';

const SKIPPED_VALIDATION = 'Skipped with --skip-validation.';
const DEPLOYED_VALIDATION = 'The validation diff needs a git base.';

/** The Studio folders one side's validation runs in. */
interface ValidationSides {
  readonly base: { readonly studioDir: string; readonly repoRoot: string };
  readonly head: { readonly studioDir: string; readonly repoRoot: string };
}

/**
 * Compares the Studio at a git base with the working tree, or the schema deployed to the dataset.
 * A git base is checked out into a temporary worktree, and the untracked files the head has
 * (`node_modules` and `.env` files) are linked into it. Everything the run creates is registered
 * with `cleanup`, and the caller runs it. A deployed base has no worktree and no validation diff.
 */
export async function runPipeline(options: PipelineOptions): Promise<Report> {
  const { runner, reader, cleanup, token } = options;
  const headStudio = options.studioDir;
  const git = { repoDir: headStudio, runner };
  const base = options.base;

  const root = await repoRoot(git);
  // An empty path is a Studio at the repository root, which is fine.
  const studioPath = relative(root, headStudio);
  if (studioPath.startsWith('..') || isAbsolute(studioPath)) {
    throw new Error('The Studio directory must be inside the repository.');
  }

  const current = await currentRef(git);
  const checkedOut = (await hasUncommittedChanges(git, '.'))
    ? { ...current, uncommitted: true }
    : current;
  const head = {
    ...checkedOut,
    ref: options.display?.head ?? checkedOut.ref,
    sha: options.display?.headSha ?? checkedOut.sha,
  };
  if (typeof base !== 'string' && (await refExists(git, DEPLOYED_KEYWORD))) {
    throw new Error(
      `A git ref named ${DEPLOYED_KEYWORD} exists, so --base ${DEPLOYED_KEYWORD} is ambiguous. Rename or delete that ref to compare with the deployed schema.`,
    );
  }

  const scratch = await mkdtemp(join(options.scratchRoot ?? tmpdir(), 'schema-impact-'));
  cleanup.add(() => rm(scratch, { recursive: true, force: true }));

  const headExtract = join(scratch, 'head-schema.json');
  const baseExtract = join(scratch, 'base-schema.json');
  const passEnv = options.passEnv ?? {};
  const workspace = options.workspace === undefined ? {} : { workspace: options.workspace };
  const target = {
    projectId: options.projectId,
    dataset: options.dataset,
    runner,
    passEnv,
    ...workspace,
  };
  const headTarget = { ...target, studioDir: headStudio, repoRoot: root, outputPath: headExtract };

  let baseName: string;
  let baseSha: string | undefined;
  let baseRaw: unknown;
  let sides: ValidationSides | undefined;
  if (typeof base === 'string') {
    baseName = base;
    baseSha = await resolveSha(git, base);

    const worktree = join(scratch, 'base');
    await addWorktree(git, baseSha, worktree);
    cleanup.add(() => removeWorktree(git, worktree));

    const baseStudio = join(worktree, studioPath);
    if (!(await pathExists(baseStudio))) {
      throw new Error(
        `No Studio at ${studioPath === '' ? 'the repository root' : studioPath} in ${base}.`,
      );
    }
    await linkUntracked({ headStudio, root, worktree, cleanup });
    sides = {
      base: { studioDir: baseStudio, repoRoot: worktree },
      head: { studioDir: headStudio, repoRoot: root },
    };

    // Both extracts run at once, and both are waited for, so cleanup never removes the base
    // checkout under a running process. The head's error wins: a mistyped workspace is then
    // reported as missing from the Studio, and only a workspace the head has but the base doesn't
    // gets the base-specific message.
    const [headRun, baseRun] = await Promise.allSettled([
      extractSchema(headTarget),
      extractSchema({
        ...target,
        studioDir: baseStudio,
        repoRoot: worktree,
        outputPath: baseExtract,
      }),
    ]);
    if (headRun.status === 'rejected') throw headRun.reason;
    if (baseRun.status === 'rejected') throw baseWorkspaceError(baseRun.reason, base);
    baseRaw = JSON.parse(await readFile(baseExtract, 'utf8')) as unknown;
  } else {
    baseName = DEPLOYED_BASE_NAME;
    const [headRun, baseRun] = await Promise.allSettled([
      extractSchema(headTarget),
      base.load(scratch),
    ]);
    if (headRun.status === 'rejected') throw headRun.reason;
    if (baseRun.status === 'rejected') throw baseRun.reason;
    baseRaw = baseRun.value;
  }
  const headRaw = JSON.parse(await readFile(headExtract, 'utf8')) as unknown;

  const changes = diffSchemas(normalise(baseRaw), normalise(headRaw));
  const queries =
    options.queryDirs === undefined || options.queryDirs.length === 0
      ? undefined
      : await checkAppQueries(options.queryDirs, root, baseRaw, headRaw);

  const measure = async (dataset: string, reader: SanityReader): Promise<Report> => {
    const shared = {
      projectId: options.projectId,
      dataset,
      token,
      runner,
      reader,
      passEnv,
      ...workspace,
    };
    const validate = options.skipValidation ? undefined : sides;
    // The counts and the two validation runs don't depend on each other, so they run together.
    const [impactRun, beforeRun, afterRun] = await Promise.allSettled([
      measureImpact(changes, reader),
      validate === undefined ? undefined : validateStudio({ ...shared, ...validate.base }),
      validate === undefined ? undefined : validateStudio({ ...shared, ...validate.head }),
    ]);
    const impact = settledValue(impactRun);
    const before = settledValue(beforeRun);
    const after = settledValue(afterRun);

    let validation: ValidationSection;
    if (sides === undefined) {
      validation = { skipped: DEPLOYED_VALIDATION };
    } else if (before === undefined || after === undefined) {
      validation = { skipped: SKIPPED_VALIDATION };
    } else {
      const comparison = compareValidation(before, after);
      validation = { introduced: comparison.groups, resolvedCount: comparison.resolved.length };
    }

    const report = buildReport({
      base: {
        ref: options.display?.base ?? baseName,
        ...(baseSha === undefined ? {} : { sha: baseSha }),
      },
      head,
      projectId: options.projectId,
      dataset,
      ...workspace,
      impact,
      validation,
      ...(queries === undefined ? {} : { queries }),
    });
    return {
      ...report,
      failures: evaluate(report, options.failOn),
      warnings: warningRules(report, options.failOn),
    };
  };

  // One dataset at a time, so no more than two Studio processes run at once.
  const primary = await measure(options.dataset, reader);
  const others = options.otherDatasets ?? [];
  if (others.length === 0) return primary;
  const reports = [primary];
  for (const target of others) reports.push(await measure(target.dataset, target.reader));
  const datasets: DatasetReport[] = reports.map((report) => ({
    dataset: report.dataset,
    summary: report.summary,
    changes: report.changes,
    validation: report.validation,
    failures: report.failures,
    warnings: report.warnings,
  }));
  const failures = [...new Set(reports.flatMap((report) => report.failures))];
  const warnings = [...new Set(reports.flatMap((report) => report.warnings))];
  return { ...primary, datasets, failures, warnings };
}

/**
 * Finds the GROQ queries in the app folders of the head checkout, and types each one against the
 * base and head extracts. The extracts are the format groq-js reads, so no Studio code runs here.
 */
async function checkAppQueries(
  dirs: readonly string[],
  root: string,
  baseRaw: unknown,
  headRaw: unknown,
): Promise<QueryCheck> {
  for (const dir of dirs) {
    const path = relative(root, dir);
    if (path.startsWith('..') || isAbsolute(path)) {
      throw new Error('The query folders must be inside the repository.');
    }
  }
  if (!Array.isArray(baseRaw) || !Array.isArray(headRaw)) {
    throw new Error('The schema extract is not a list of types.');
  }
  const scan = await scanSources(dirs, root);
  const found = findQueries(scan.files, { aliases: scan.aliases });
  return checkQueries(found, baseRaw as SchemaType, headRaw as SchemaType);
}

/** The value of a settled run, or its error. */
function settledValue<T>(run: PromiseSettledResult<T>): T {
  if (run.status === 'rejected') throw run.reason;
  return run.value;
}

/**
 * A workspace the base doesn't have is usually one the pull request adds. Sanity's own message
 * would read as if the name were wrong, so the base is named instead.
 */
function baseWorkspaceError(error: unknown, base: string): unknown {
  if (!(error instanceof WorkspaceError) || error.kind !== 'missing') return error;
  const listed =
    error.available.length === 0 ? '' : ` Its workspaces are ${error.available.join(', ')}.`;
  return new WorkspaceError(
    `${base} has no workspace named "${error.workspace ?? ''}", so there is nothing to compare it with.${listed}`,
    'missing',
    error.available,
    error.workspace,
  );
}

interface LinkOptions {
  readonly headStudio: string;
  /** Root of the head checkout. Parents of the Studio are searched up to here. */
  readonly root: string;
  readonly worktree: string;
  readonly cleanup: Cleanup;
}

/**
 * Links what the head has outside git into the base checkout, and skips anything the base has.
 * That's `node_modules` in the Studio or a parent folder, and the Studio's `.env` files, which the
 * Sanity CLI reads when it loads the Studio. Each link is removed by `cleanup`.
 */
async function linkUntracked(options: LinkOptions): Promise<void> {
  const { headStudio, root, worktree, cleanup } = options;
  for (const headDir of dirsUpTo(headStudio, root)) {
    const headModules = join(headDir, 'node_modules');
    if (!(await pathExists(headModules))) continue;
    const baseModules = join(worktree, relative(root, headDir), 'node_modules');
    if (await linkIfAbsent(headModules, baseModules, 'dir')) {
      cleanup.add(() => unlink(baseModules));
    }
  }

  const baseStudio = join(worktree, relative(root, headStudio));
  for (const name of (await fileNames(headStudio)).filter(isDotEnvFile)) {
    const basePath = join(baseStudio, name);
    if (await linkIfAbsent(join(headStudio, name), basePath, 'file')) {
      cleanup.add(() => unlink(basePath));
    }
  }
}
