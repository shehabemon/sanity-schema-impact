/**
 * Prefixes of variables that are public by design: Sanity bundles `SANITY_STUDIO_*` into the
 * Studio, and Next.js, Astro, SvelteKit and Vite ship theirs to the browser. They're the only
 * ones `--pass-env` may name, so a Sanity or GitHub token can't reach the Studio's code through
 * that flag. An embedded Studio often reads its project ID from `NEXT_PUBLIC_SANITY_PROJECT_ID`.
 */
export const PUBLIC_ENV_PREFIXES = ['SANITY_STUDIO_', 'NEXT_PUBLIC_', 'PUBLIC_', 'VITE_'] as const;

const PASSABLE = new RegExp(`^(${PUBLIC_ENV_PREFIXES.join('|')})[A-Za-z0-9_]+$`);

export function isStudioVariable(name: string): boolean {
  return PASSABLE.test(name);
}

function prefixList(): string {
  const prefixes = [...PUBLIC_ENV_PREFIXES];
  const last = prefixes.pop();
  return `${prefixes.join(', ')} or ${last}`;
}

/** Parses the `--pass-env` value into variable names. Unset or blank means none. */
export function parsePassEnv(value: string | undefined): string[] {
  if (value === undefined) return [];
  const names = value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  for (const name of names) {
    if (!isStudioVariable(name)) {
      throw new Error(
        `--pass-env only takes public variable names that start with ${prefixList()}, such as NEXT_PUBLIC_SANITY_PROJECT_ID.`,
      );
    }
  }
  return [...new Set(names)];
}

/** Copies the named variables from `env`. A name that isn't set is an error, and it's named. */
export function resolvePassEnv(
  names: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value === undefined) {
      throw new Error(`${name} is named in --pass-env but not set.`);
    }
    resolved[name] = value;
  }
  return resolved;
}
