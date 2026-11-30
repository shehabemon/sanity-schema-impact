import { describe, expect, it } from 'vitest';
import { sanityVersionProblem } from '../src/sanity-version.js';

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
