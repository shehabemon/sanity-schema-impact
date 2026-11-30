import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCommand, type CommandOptions, type CommandResult } from '../src/adapters/process.js';
import type { SanityReader } from '../src/adapters/sanity.js';
import { createCleanup } from '../src/cleanup.js';
import { runPipeline, type DeployedBase, type PipelineOptions } from '../src/pipeline.js';

const fixtures = new URL('./fixtures/', import.meta.url);
const removedFieldAfter = new URL('schemas/removed-field/after.json', fixtures);
const removedFieldBefore = new URL('schemas/removed-field/before.json', fixtures);

let scratch: string;
let repo: string;
let studio: string;
const token = 'viewer-token-for-test';

function git(args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd: repo, encoding: 'utf8' },
  ).trim();
}

/** Real git. The Sanity CLI is faked: the head extract is copied in, and validation must never run. */
function fakeCli(calls: CommandOptions[]) {
  return async (call: CommandOptions): Promise<CommandResult> => {
    if (call.cmd === 'git') return runCommand(call);
    calls.push(call);
    if (call.args[0] === 'schema') {
      const out = call.args[call.args.indexOf('--path') + 1] ?? '';
      await copyFile(removedFieldAfter, out);
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'validation should not run for a deployed base' };
  };
}

const reader: SanityReader = {
  fetch: <T>(query: string): Promise<T> => {
    if (query.startsWith('count(')) return Promise.resolve(3 as T);
    const ids = [...query.matchAll(/"(\d+)": \{/g)].map((match) => match[1] ?? '');
    return Promise.resolve(
      Object.fromEntries(
        ids.map((id) => [id, { published: 2, drafts: 1, versions: 0, sample: ['post-0001'] }]),
      ) as T,
    );
  },
};

/** The deployed base is the schema before the change, as the stored descriptor converts to. */
function deployed(loads: string[] = []): DeployedBase {
  return {
    kind: 'deployed',
    load: async (workDir: string) => {
      loads.push(workDir);
      return JSON.parse(await readFile(removedFieldBefore, 'utf8')) as unknown;
    },
  };
}

function options(
  cleanup: ReturnType<typeof createCleanup>,
  base: PipelineOptions['base'],
  calls: CommandOptions[] = [],
  extra: Partial<PipelineOptions> = {},
): PipelineOptions {
  return {
    studioDir: studio,
    base,
    projectId: 'proj1',
    dataset: 'fixture',
    token,
    failOn: ['data-loss'],
    skipValidation: false,
    runner: fakeCli(calls),
    reader,
    cleanup,
    scratchRoot: scratch,
    ...extra,
  };
}

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'pipeline-deployed-')));
  repo = join(scratch, 'repo');
  studio = join(repo, 'studio');
  await mkdir(join(studio, 'node_modules', '.bin'), { recursive: true });
  await writeFile(join(studio, 'node_modules', '.bin', 'sanity'), '');
  await writeFile(join(studio, 'sanity.config.ts'), 'export default {};\n');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(['add', 'studio/sanity.config.ts']);
  git(['commit', '-q', '-m', 'studio']);
  studio = await realpath(studio);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('runPipeline with the deployed schema as the base', () => {
  it('compares the head with the deployed schema, with no git base and no validation', async () => {
    const cleanup = createCleanup();
    const calls: CommandOptions[] = [];
    const loads: string[] = [];

    const report = await runPipeline(options(cleanup, deployed(loads), calls));
    await cleanup.run();

    expect(report.changes.map((result) => result.change.kind)).toEqual(['removed-field']);
    expect(report.changes[0]?.change).toMatchObject({ kind: 'removed-field' });
    expect(report.failures).toEqual(['data-loss']);
    expect(report.base).toEqual({ ref: 'deployed schema' });
    expect(report.validation).toEqual({
      skipped: 'The validation diff needs a git base.',
    });
    expect(loads).toHaveLength(1);
    expect(calls.every((call) => call.args[0] === 'schema')).toBe(true);
    expect(calls.filter((call) => call.cwd !== studio)).toHaveLength(0);
  });

  it('uses the name it is given for the base in the report', async () => {
    const cleanup = createCleanup();

    const report = await runPipeline(
      options(cleanup, deployed(), [], { display: { base: 'production schema' } }),
    );
    await cleanup.run();

    expect(report.base).toEqual({ ref: 'production schema' });
  });

  it('refuses when a git ref named deployed exists, before reading the deployed schema', async () => {
    git(['update-ref', 'refs/heads/deployed', 'main']);
    const cleanup = createCleanup();
    const loads: string[] = [];
    try {
      await expect(runPipeline(options(cleanup, deployed(loads)))).rejects.toThrow(
        'A git ref named deployed exists, so --base deployed is ambiguous.',
      );
      expect(loads).toEqual([]);
    } finally {
      git(['update-ref', '-d', 'refs/heads/deployed']);
      await cleanup.run();
    }
  });
});
