import { posix } from 'node:path';
import type { PathAlias } from './find.js';

/**
 * Parses tsconfig-style JSON: comments and trailing commas are allowed. Strings are copied as
 * they are, so a `//` inside a URL stays. Returns undefined for anything that still isn't JSON.
 */
export function parseJsonc(text: string): unknown {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index] as string;
    const next = text[index + 1];
    if (char === '"') {
      const start = index;
      index += 1;
      while (index < text.length && text[index] !== '"') {
        index += text[index] === '\\' ? 2 : 1;
      }
      index += 1;
      out += text.slice(start, index);
    } else if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? text.length : end + 2;
    } else {
      out += char;
      index += 1;
    }
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The wildcard `paths` of a tsconfig as folder aliases, e.g. `"@/*": ["./src/*"]` in `apps/web`
 * becomes `@/` for `apps/web/src/`. `configDir` is the config's folder, relative to the
 * repository. `extends` isn't followed, and only the first target of each path is used.
 */
export function aliasesFromTsconfig(text: string, configDir: string): PathAlias[] {
  const config = parseJsonc(text);
  if (!isRecord(config) || !isRecord(config['compilerOptions'])) return [];
  const options = config['compilerOptions'];
  const paths = options['paths'];
  if (!isRecord(paths)) return [];
  const baseUrl = typeof options['baseUrl'] === 'string' ? options['baseUrl'] : '.';

  const aliases: PathAlias[] = [];
  for (const [pattern, targets] of Object.entries(paths)) {
    if (!pattern.endsWith('/*') || !Array.isArray(targets)) continue;
    const target: unknown = targets[0];
    if (typeof target !== 'string' || !target.endsWith('*')) continue;
    const folder = posix.normalize(posix.join(configDir, baseUrl, target.slice(0, -1)));
    if (folder === '..' || folder.startsWith('../')) continue;
    aliases.push({
      prefix: pattern.slice(0, -1),
      target: folder === '.' || folder === './' ? '' : folder.replace(/\/?$/, '/'),
    });
  }
  return aliases;
}
