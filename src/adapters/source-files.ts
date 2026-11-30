import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { PathAlias, SourceFile } from '../queries/find.js';
import { aliasesFromTsconfig } from '../queries/tsconfig.js';

const SOURCE_EXTENSION = /\.(m|c)?(j|t)sx?$/;
const SKIPPED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.turbo',
  '.vercel',
  '.sanity',
  'dist',
  'build',
  'out',
  'coverage',
]);
/** Bundles and generated files are big and hold no hand-written queries. */
const MAX_FILE_BYTES = 1_000_000;

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

async function walk(dir: string, found: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) await walk(join(dir, entry.name), found);
    } else if (
      entry.isFile() &&
      SOURCE_EXTENSION.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      found.push(join(dir, entry.name));
    }
  }
}

export interface SourceScan {
  readonly files: SourceFile[];
  readonly aliases: PathAlias[];
}

/**
 * Reads the source files under each folder that could hold a GROQ query, and the path aliases
 * from a `tsconfig.json` or `jsconfig.json` at the top of each folder. Paths are relative to the
 * repository, with forward slashes.
 */
export async function scanSources(dirs: readonly string[], repoRoot: string): Promise<SourceScan> {
  const paths: string[] = [];
  const aliases: PathAlias[] = [];
  for (const dir of dirs) {
    let info;
    try {
      info = await stat(dir);
    } catch {
      throw new Error(
        `No folder at ${toPosix(relative(repoRoot, dir)) || '.'} to look for queries in.`,
      );
    }
    if (!info.isDirectory()) {
      throw new Error(`${toPosix(relative(repoRoot, dir))} is not a folder.`);
    }
    await walk(dir, paths);
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      try {
        const text = await readFile(join(dir, name), 'utf8');
        aliases.push(...aliasesFromTsconfig(text, toPosix(relative(repoRoot, dir)) || '.'));
        break;
      } catch {
        // No config of this name.
      }
    }
  }

  const files: SourceFile[] = [];
  for (const path of [...new Set(paths)].sort()) {
    const info = await stat(path);
    if (info.size > MAX_FILE_BYTES) continue;
    files.push({ path: toPosix(relative(repoRoot, path)), text: await readFile(path, 'utf8') });
  }
  return { files, aliases };
}
