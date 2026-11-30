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

/** `--base deployed` reads the Studio's schema functions, which first appear in Sanity 4.5.0. */
const DEPLOYED_MINIMUM = '4.5.0';

/**
 * Why the Studio's Sanity can't read a deployed schema. A version at or above the minimum that
 * still lacks the functions gets a message of its own.
 */
export function deployedSanityProblem(version: string | undefined): string {
  const [minMajor, minMinor] = DEPLOYED_MINIMUM.split('.').map(Number) as [number, number];
  const match = /^(\d+)\.(\d+)\.\d+/.exec(version ?? '');
  if (match !== null) {
    const major = Number(match[1]);
    const minor = Number(match[2]);
    if (major > minMajor || (major === minMajor && minor >= minMinor)) {
      return `The Studio's Sanity ${String(version)} doesn't export the schema functions --base deployed reads.`;
    }
  }
  const found =
    version === undefined
      ? "The Studio's Sanity version is unknown"
      : `The Studio has Sanity ${version}`;
  return `${found}. --base deployed needs Sanity ${DEPLOYED_MINIMUM} or newer, the first release that exports the schema functions it reads.`;
}
