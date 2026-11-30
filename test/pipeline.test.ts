import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  runCommand,
  type CommandOptions,
  type CommandResult,
  type CommandRunner,
} from '../src/adapters/process.js';
import type { SanityReader } from '../src/adapters/sanity.js';
import { createCleanup, type Cleanup } from '../src/cleanup.js';
import { runPipeline } from '../src/pipeline.js';

const fixtures = new URL('./fixtures/', import.meta.url);
const removedFieldBefore = new URL('schemas/removed-field/before.json', fixtures);
const removedFieldAfter = new URL('schemas/removed-field/after.json', fixtures);
const titleNdjson = await readFile(new URL('validation/post-title.ndjson', fixtures), 'utf8');

let scratch: string;
let repo: string;
let studio: string;
const token = 'viewer-token-for-test';

function git(args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
    {
      cwd: repo,
      encoding: 'utf8',
    },
  ).trim();
}

interface FakeOptions {
  failBaseExtract?: boolean;
  /** The base Studio lacks the workspace, as when a pull request adds it. */
  baseLacksWorkspace?: string;
  calls?: CommandOptions[];
}

/** Real git, real schema diff. The Sanity CLI and the dataset are faked. */
function fakeCli(options: FakeOptions = {}): CommandRunner {
  return async (call: CommandOptions): Promise<CommandResult> => {
    if (call.cmd === 'git') return runCommand(call);
    options.calls?.push(call);
    const isHead = call.cwd === studio;
    if (call.args[0] === 'schema') {
      if (!isHead && options.failBaseExtract) {
        return { code: 2, stdout: '', stderr: 'Failed to extract' };
      }
      if (!isHead && options.baseLacksWorkspace !== undefined) {
        const stderr = ` ›   Error: Could not find "${options.baseLacksWorkspace}" workspace. Available workspaces: production\n`;
        return { code: 1, stdout: '', stderr };
      }
      const out = call.args[call.args.indexOf('--path') + 1] ?? '';
      await copyFile(isHead ? removedFieldAfter : removedFieldBefore, out);
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: isHead ? 1 : 0, stdout: isHead ? titleNdjson : '', stderr: '' };
  };
}

const reader: SanityReader = {
  fetch: <T>(query: string): Promise<T> => {
    if (query.startsWith('count(')) return Promise.resolve(10 as T);
    const ids = [...query.matchAll(/"(\d+)": \{/g)].map((match) => match[1] ?? '');
    return Promise.resolve(
      Object.fromEntries(
        ids.map((id) => [id, { published: 4, drafts: 1, versions: 0, sample: ['post-0001'] }]),
      ) as T,
    );
  },
};

function options(
  cleanup: Cleanup,
  extra: { skipValidation?: boolean; failOn?: ('data-loss' | 'validation-error')[] } = {},
  fake: FakeOptions = {},
) {
  return {
    studioDir: studio,
    base: 'main',
    projectId: 'proj1',
    dataset: 'fixture',
    token,
    failOn: extra.failOn ?? ['data-loss'],
    skipValidation: extra.skipValidation ?? false,
    runner: fakeCli(fake),
    reader,
    cleanup,
    scratchRoot: scratch,
  };
}

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'pipeline-')));
  repo = join(scratch, 'repo');
  studio = join(repo, 'studio');
  await mkdir(studio, { recursive: true });
  await mkdir(join(studio, 'node_modules', '.bin'), { recursive: true });
  await writeFile(join(studio, 'node_modules', '.bin', 'sanity'), '');
  await writeFile(join(studio, 'sanity.config.ts'), 'export default {};\n');
  git(['init', '-q', '-b', 'main', repo]);
  git(['add', 'studio/sanity.config.ts']);
  git(['commit', '-q', '-m', 'studio']);
  git(['update-ref', 'refs/remotes/origin/main', 'main']);
  studio = await realpath(studio);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('runPipeline', () => {
  it('reports a removed field with its impact and marks data-loss as failed', async () => {
    const cleanup = createCleanup();
    const report = await runPipeline(options(cleanup, { skipValidation: true }));
    await cleanup.run();

    expect(report.changes.map((result) => result.change.kind)).toEqual(['removed-field']);
    expect(report.summary.affected).toBe(1);
    expect(report.failures).toEqual(['data-loss']);
    expect(report.validation).toEqual({ skipped: 'Skipped with --skip-validation.' });
  });

  it('validates both checkouts and keeps the introduced groups', async () => {
    const cleanup = createCleanup();
    const report = await runPipeline(options(cleanup, { failOn: ['validation-error'] }));
    await cleanup.run();

    expect(report.validation).toMatchObject({ resolvedCount: 0 });
    if (!('introduced' in report.validation)) throw new Error('validation was skipped');
    expect(report.validation.introduced.length).toBeGreaterThan(0);
    expect(report.failures).toEqual(['validation-error']);
  });

  it('removes the base worktree and the linked node_modules when cleanup runs', async () => {
    const cleanup = createCleanup();
    await runPipeline(options(cleanup, { skipValidation: true }));
    await cleanup.run();

    expect(git(['worktree', 'list']).split('\n')).toHaveLength(1);
    expect(await readFile(join(studio, 'node_modules', '.bin', 'sanity'), 'utf8')).toBe('');
  });

  it('checks a Studio at the repository root', async () => {
    const saved = { repo, studio };
    try {
      repo = join(scratch, 'root-repo');
      await mkdir(join(repo, 'node_modules', '.bin'), { recursive: true });
      await writeFile(join(repo, 'node_modules', '.bin', 'sanity'), '');
      await writeFile(join(repo, 'sanity.config.ts'), 'export default {};\n');
      git(['init', '-q', '-b', 'main', repo]);
      git(['add', 'sanity.config.ts']);
      git(['commit', '-q', '-m', 'studio']);
      git(['update-ref', 'refs/remotes/origin/main', 'main']);
      repo = await realpath(repo);
      studio = repo;

      const cleanup = createCleanup();
      const report = await runPipeline(options(cleanup, { skipValidation: true }));
      await cleanup.run();

      expect(report.failures).toEqual(['data-loss']);
      expect(git(['worktree', 'list']).split('\n')).toHaveLength(1);
    } finally {
      ({ repo, studio } = saved);
    }
  });

  it('shows the names it is given, and still compares against the remote branch', async () => {
    const cleanup = createCleanup();
    const report = await runPipeline({
      ...options(cleanup, { skipValidation: true }),
      base: 'origin/main',
      display: { base: 'main', head: 'schema/title-limit', headSha: 'd'.repeat(40) },
    });
    await cleanup.run();

    const mainSha = git(['rev-parse', 'main']);
    expect(report.base).toEqual({ ref: 'main', sha: mainSha });
    expect(report.head).toMatchObject({ ref: 'schema/title-limit', sha: 'd'.repeat(40) });
  });

  it('keeps the checked-out ref when no names are given', async () => {
    const cleanup = createCleanup();
    const report = await runPipeline({
      ...options(cleanup, { skipValidation: true }),
      base: 'origin/main',
    });
    await cleanup.run();

    expect(report.base.ref).toBe('origin/main');
    expect(report.head.ref).toBe('main');
  });

  it('cleans up the worktree when the base extract fails', async () => {
    const cleanup = createCleanup();
    await expect(
      runPipeline(options(cleanup, { skipValidation: true }, { failBaseExtract: true })),
    ).rejects.toThrow('sanity schema extract exited with code 2');
    await cleanup.run();

    expect(git(['worktree', 'list']).split('\n')).toHaveLength(1);
  });

  it('runs every Sanity command on the workspace it is given', async () => {
    const cleanup = createCleanup();
    const calls: CommandOptions[] = [];
    const report = await runPipeline({
      ...options(cleanup, {}, { calls }),
      workspace: 'staging',
    });
    await cleanup.run();

    expect(calls.map((call) => call.args[0])).toEqual([
      'schema',
      'schema',
      'documents',
      'documents',
    ]);
    for (const call of calls) {
      expect(call.args.slice(-2)).toEqual(['--workspace', 'staging']);
    }
    expect(report.workspace).toBe('staging');
  });

  it('explains a workspace that the base branch does not have yet', async () => {
    const cleanup = createCleanup();
    await expect(
      runPipeline({
        ...options(cleanup, { skipValidation: true }, { baseLacksWorkspace: 'staging' }),
        workspace: 'staging',
      }),
    ).rejects.toThrow(
      'main has no workspace named "staging", so there is nothing to compare it with. Its workspaces are production.',
    );
    await cleanup.run();

    expect(git(['worktree', 'list']).split('\n')).toHaveLength(1);
  });

  it('checks the GROQ queries in the app folders against both extracts', async () => {
    const web = join(repo, 'web', 'lib');
    await mkdir(web, { recursive: true });
    await writeFile(
      join(web, 'queries.ts'),
      [
        "import groq from 'groq';",
        'export const productQuery = groq`*[_type == "product"]{ title, legacySku }`;',
        'export const titles = groq`*[_type == "product"]{ title }`;',
      ].join('\n'),
    );
    const cleanup = createCleanup();
    const report = await runPipeline({
      ...options(cleanup, { skipValidation: true }),
      queryDirs: [join(repo, 'web')],
    });
    await cleanup.run();

    expect(report.queries).toEqual({
      checked: 2,
      affected: [
        {
          name: 'productQuery',
          file: 'web/lib/queries.ts',
          line: 2,
          findings: [{ path: '[].legacySku', kind: 'always-null', before: 'a string' }],
        },
      ],
      skipped: [],
    });
  });

  it('refuses a query folder outside the repository', async () => {
    const cleanup = createCleanup();
    await expect(
      runPipeline({ ...options(cleanup, { skipValidation: true }), queryDirs: [scratch] }),
    ).rejects.toThrow('The query folders must be inside the repository.');
    await cleanup.run();
  });

  it('counts and validates each dataset, and fails on the rules any of them match', async () => {
    const staging: SanityReader = {
      fetch: <T>(query: string): Promise<T> => {
        if (query.startsWith('count(')) return Promise.resolve(3 as T);
        const ids = [...query.matchAll(/"(\d+)": \{/g)].map((match) => match[1] ?? '');
        return Promise.resolve(
          Object.fromEntries(
            ids.map((id) => [id, { published: 0, drafts: 0, versions: 0, sample: [] }]),
          ) as T,
        );
      },
    };
    const cleanup = createCleanup();
    const report = await runPipeline({
      ...options(cleanup, { skipValidation: true }),
      otherDatasets: [{ dataset: 'staging', reader: staging }],
    });
    await cleanup.run();

    expect(report.dataset).toBe('fixture');
    expect(
      report.datasets?.map((each) => [each.dataset, each.summary.affected, each.failures]),
    ).toEqual([
      ['fixture', 1, ['data-loss']],
      ['staging', 0, []],
    ]);
    expect(report.failures).toEqual(['data-loss']);
  });
});
