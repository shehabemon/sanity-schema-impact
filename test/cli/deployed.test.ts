import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeployedTarget } from '../../src/adapters/deployed-schema.js';
import { runCommand, type CommandOptions, type CommandRunner } from '../../src/adapters/process.js';
import type { SanityReader } from '../../src/adapters/sanity.js';
import type { SignalSource } from '../../src/cleanup.js';
import { runCli, type RunDeps } from '../../src/cli/run.js';
import type { FetchLike } from '../../src/github/comment.js';

const fixtures = new URL('../fixtures/schemas/removed-field/', import.meta.url);
const after = new URL('after.json', fixtures);
const before = new URL('before.json', fixtures);
const converterPath = '/fake/deployed-convert.js';
const token = 'viewer-token-for-test';

let scratch: string;
let repo: string;
let studio: string;

function git(args: string[]): void {
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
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

/**
 * Real git. The Sanity CLI and the converter are faked: the head extract is the change's after
 * fixture, the converter writes the before fixture as the deployed extract, and validation fails
 * the test if it runs.
 */
function fakeRunner(calls: CommandOptions[]): CommandRunner {
  return async (call) => {
    if (call.cmd === 'git') return runCommand(call);
    calls.push(call);
    if (call.args[0] === converterPath) {
      await copyFile(before, call.args[3] ?? '');
      return { code: 0, stdout: '', stderr: '' };
    }
    if (call.args[0] === 'schema') {
      await copyFile(after, call.args[call.args.indexOf('--path') + 1] ?? '');
      return { code: 0, stdout: '', stderr: '' };
    }
    throw new Error('validation should not run for a deployed base');
  };
}

function deps(
  cwd: string,
  options: {
    calls?: CommandOptions[];
    readDescriptor?: (target: DeployedTarget) => Promise<unknown>;
    out?: string[];
    err?: string[];
  } = {},
): RunDeps {
  const out = options.out ?? [];
  const err = options.err ?? [];
  const fetch: FetchLike = () => Promise.reject(new Error('fetch should not be called'));
  const signals: SignalSource = { on: () => undefined, exit: () => undefined };
  return {
    cwd,
    env: {
      SANITY_STUDIO_PROJECT_ID: 'proj1',
      SANITY_STUDIO_DATASET: 'fixture',
      SANITY_AUTH_TOKEN: token,
    },
    stdout: { write: (text) => out.push(text), isTTY: false },
    stderr: { write: (text) => err.push(text) },
    runner: fakeRunner(options.calls ?? []),
    createReader: () => reader,
    signals,
    fetch,
    readDescriptor:
      options.readDescriptor ?? (() => Promise.reject(new Error('readDescriptor not expected'))),
    converterPath,
  };
}

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'cli-deployed-')));
  repo = join(scratch, 'repo');
  studio = join(repo, 'studio');
  await mkdir(join(studio, 'node_modules', '.bin'), { recursive: true });
  await writeFile(join(studio, 'node_modules', '.bin', 'sanity'), '');
  await writeFile(join(studio, 'sanity.config.ts'), 'export default {};\n');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(['add', 'studio/sanity.config.ts']);
  git(['commit', '-q', '-m', 'studio']);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('runCli with --base deployed', () => {
  it('reports the change against the deployed schema, with the base named and no validation', async () => {
    const out: string[] = [];
    const calls: CommandOptions[] = [];
    const targets: DeployedTarget[] = [];
    const code = await runCli(
      ['--studio', studio, '--base', 'deployed', '--format', 'json'],
      deps(repo, {
        calls,
        out,
        readDescriptor: (target) => {
          targets.push(target);
          return Promise.resolve({ types: {}, hoisted: {}, registries: [] });
        },
      }),
    );

    expect(code).toBe(1);
    const report = JSON.parse(out.join('')) as {
      base: { ref: string; sha?: string };
      validation: { skipped?: string };
      changes: { change: { kind: string } }[];
    };
    expect(report.base).toEqual({ ref: 'deployed schema' });
    expect(report.validation).toEqual({ skipped: 'The validation diff needs a git base.' });
    expect(report.changes.map((result) => result.change.kind)).toEqual(['removed-field']);
    expect(targets).toEqual([{ projectId: 'proj1', dataset: 'fixture', token }]);
  });

  it('runs the converter with no token in its environment', async () => {
    const calls: CommandOptions[] = [];
    await runCli(
      ['--studio', studio, '--base', 'deployed', '--format', 'json'],
      deps(repo, {
        calls,
        readDescriptor: () => Promise.resolve({ types: {}, hoisted: {}, registries: [] }),
      }),
    );

    const convert = calls.find((call) => call.args[0] === converterPath);
    expect(convert?.cwd).toBe(studio);
    expect(convert?.env).not.toHaveProperty('SANITY_AUTH_TOKEN');
    expect(Object.values(convert?.env ?? {})).not.toContain(token);
  });

  it('exits 2 and says the dataset has no schema binding', async () => {
    const err: string[] = [];
    const code = await runCli(
      ['--studio', studio, '--base', 'deployed'],
      deps(repo, {
        err,
        readDescriptor: () =>
          Promise.reject(
            new Error(
              'The dataset fixture has no schema binding, so there is no deployed schema to compare with. Use a git base instead.',
            ),
          ),
      }),
    );

    expect(code).toBe(2);
    expect(err.join('')).toContain('The dataset fixture has no schema binding');
  });

  it('refuses several datasets before reading any binding', async () => {
    const err: string[] = [];
    const base = deps(repo, { err });
    const code = await runCli(
      ['--studio', studio, '--base', 'deployed', '--dataset', 'production,staging'],
      { ...base, env: { ...base.env, SANITY_STUDIO_DATASET: undefined } },
    );

    expect(code).toBe(2);
    expect(err.join('')).toContain(
      '--base deployed checks one dataset at a time, because each dataset can have its own schema binding.',
    );
  });

  it('refuses when a git ref named deployed exists, and says how to fix it', async () => {
    git(['update-ref', 'refs/heads/deployed', 'main']);
    const err: string[] = [];
    try {
      const code = await runCli(['--studio', studio, '--base', 'deployed'], deps(repo, { err }));

      expect(code).toBe(2);
      expect(err.join('')).toContain(
        'A git ref named deployed exists, so --base deployed is ambiguous.',
      );
    } finally {
      git(['update-ref', '-d', 'refs/heads/deployed']);
    }
  });
});
