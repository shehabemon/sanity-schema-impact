import { describe, expect, it } from 'vitest';
import { deployedSanityProblem, sanityVersionProblem } from '../src/sanity-version.js';

describe('sanityVersionProblem', () => {
  it.each(['3.33.0', '3.33.0-next.12', '3.79.0', '4.0.0', '6.25.0', '10.1.2'])(
    'accepts %s',
    (version) => {
      expect(sanityVersionProblem({ version })).toBeUndefined();
    },
  );

  it.each(['3.32.1', '3.0.0', '2.36.2'])('refuses %s and names the version found', (version) => {
    expect(sanityVersionProblem({ version })).toBe(
      `The Studio has Sanity ${version}. sanity-schema-impact needs Sanity 3.33 or newer, the first release with \`sanity schema extract\`. Upgrade the Studio's sanity package.`,
    );
  });

  it('refuses a Studio v2, which has @sanity/core and no sanity package', () => {
    expect(sanityVersionProblem({ legacyStudio: true })).toBe(
      'The Studio is a Sanity Studio v2, which has no `sanity schema extract`. sanity-schema-impact needs Sanity 3.33 or newer.',
    );
  });

  it("lets the run go ahead when the version can't be read", () => {
    expect(sanityVersionProblem({})).toBeUndefined();
    expect(sanityVersionProblem({ version: 'workspace:*' })).toBeUndefined();
  });
});

describe('deployedSanityProblem', () => {
  it.each(['4.5.0', '4.22.1', '6.25.0'])(
    'says a Studio at %s lacks the functions, which is not a version problem',
    (version) => {
      expect(deployedSanityProblem(version)).toBe(
        `The Studio's Sanity ${version} doesn't export the schema functions --base deployed reads.`,
      );
    },
  );

  it.each(['4.4.1', '3.79.0'])('refuses %s and names the version found', (version) => {
    expect(deployedSanityProblem(version)).toBe(
      `The Studio has Sanity ${version}. --base deployed needs Sanity 4.5.0 or newer, the first release that exports the schema functions it reads.`,
    );
  });

  it("says the version is unknown when it can't be read", () => {
    expect(deployedSanityProblem(undefined)).toBe(
      "The Studio's Sanity version is unknown. --base deployed needs Sanity 4.5.0 or newer, the first release that exports the schema functions it reads.",
    );
  });
});
