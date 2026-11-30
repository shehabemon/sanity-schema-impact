/** `sanity schema extract` first shipped in Sanity 3.33.0. */
const MINIMUM = { major: 3, minor: 33 } as const;

export interface InstalledSanity {
  /** `version` from the Studio's `sanity/package.json`, when there is one. */
  readonly version?: string;
  /** A Studio v2 install: `@sanity/core` and no `sanity` package. */
  readonly legacyStudio?: boolean;
}

/**
 * Why the installed Sanity can't run the check, or undefined when it can. A version that doesn't
 * parse lets the run go ahead, so an unusual install fails on Sanity's own error at worst.
 */
export function sanityVersionProblem(installed: InstalledSanity): string | undefined {
  if (installed.legacyStudio === true) {
    return 'The Studio is a Sanity Studio v2, which has no `sanity schema extract`. sanity-schema-impact needs Sanity 3.33 or newer.';
  }
  const match = /^(\d+)\.(\d+)\.\d+/.exec(installed.version ?? '');
  if (match === null) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const supported = major > MINIMUM.major || (major === MINIMUM.major && minor >= MINIMUM.minor);
  if (supported) return undefined;
  return `The Studio has Sanity ${installed.version ?? ''}. sanity-schema-impact needs Sanity 3.33 or newer, the first release with \`sanity schema extract\`. Upgrade the Studio's sanity package.`;
}
