import { describe, expect, it } from 'vitest';
import { findQueries, type SourceFile } from '../../src/queries/find.js';

function file(path: string, text: string): SourceFile {
  return { path, text };
}

describe('findQueries', () => {
  it('finds a defineQuery call and names it after its variable', () => {
    const result = findQueries([
      file(
        'web/lib/queries.ts',
        [
          "import { defineQuery } from 'next-sanity';",
          '',
          'export const postQuery = defineQuery(`*[_type == "post"][0]{ title }`);',
        ].join('\n'),
      ),
    ]);

    expect(result.queries).toEqual([
      {
        name: 'postQuery',
        file: 'web/lib/queries.ts',
        line: 3,
        query: '*[_type == "post"][0]{ title }',
      },
    ]);
    expect(result.skipped).toEqual([]);
  });

  it('finds a groq-tagged query written inline in a fetch call, with no name', () => {
    const result = findQueries([
      file(
        'pages/about.tsx',
        [
          "import groq from 'groq';",
          'export async function getStaticProps() {',
          '  const data = await client.fetch(',
          '    groq`*[_type == "about"][0]{ heading }`,',
          '  );',
          '  return { props: { data } };',
          '}',
        ].join('\n'),
      ),
    ]);

    expect(result.queries).toEqual([
      { file: 'pages/about.tsx', line: 4, query: '*[_type == "about"][0]{ heading }' },
    ]);
  });

  it('finds a plain template that starts like a query and fills in a constant from the same file', () => {
    const result = findQueries([
      file(
        'apps/web/lib/queries.ts',
        [
          'const PROJECT_FIELDS = `title, "slug": slug.current`;',
          'export function getProjects() {',
          '  return client.fetch(`*[_type == "project"] { ${PROJECT_FIELDS} }`);',
          '}',
        ].join('\n'),
      ),
    ]);

    expect(result.queries).toEqual([
      {
        file: 'apps/web/lib/queries.ts',
        line: 3,
        query: '*[_type == "project"] { title, "slug": slug.current }',
      },
    ]);
  });

  it('fills in a fragment imported from another scanned file, and leaves the fragment out of the list', () => {
    const result = findQueries([
      file('web/lib/fragments.ts', 'export const imageFields = groq`asset->{url}`;'),
      file(
        'web/lib/queries.ts',
        [
          "import { imageFields as image } from './fragments';",
          'export const postQuery = groq`*[_type == "post"]{ featuredImage{ ${image} } }`;',
        ].join('\n'),
      ),
    ]);

    expect(result.queries).toEqual([
      {
        name: 'postQuery',
        file: 'web/lib/queries.ts',
        line: 2,
        query: '*[_type == "post"]{ featuredImage{ asset->{url} } }',
      },
    ]);
  });

  it('reads a fragment from a file that holds no query itself', () => {
    const result = findQueries([
      file('lib/fields.ts', 'export const IMAGE = `asset->{url}`;'),
      file(
        'lib/q.ts',
        'import { IMAGE } from \'./fields\';\nconst q = groq`*[_type == "x"]{ ${IMAGE} }`;',
      ),
    ]);

    expect(result.queries[0]?.query).toBe('*[_type == "x"]{ asset->{url} }');
  });

  it('reads a default export, by name or written inline', () => {
    const result = findQueries([
      file('seo/index.ts', 'const SEO = `seo{title}`;\nexport default SEO;'),
      file('image.ts', 'export default `asset->{url}`;'),
      file(
        'q.ts',
        "import SEO from './seo';\nimport IMAGE from './image';\nconst q = groq`*[_type == \"x\"]{ ${SEO}, ${IMAGE} }`;",
      ),
    ]);

    expect(result.queries.map((query) => query.query)).toEqual([
      '*[_type == "x"]{ seo{title}, asset->{url} }',
    ]);
  });

  it('follows a path alias such as @/ to the scanned file', () => {
    const result = findQueries(
      [
        file('web/src/sanity/fragments.ts', 'export const SEO = `seo{title}`;'),
        file(
          'web/src/app/page.tsx',
          [
            "import { SEO } from '@/sanity/fragments';",
            'const q = defineQuery(`*[_type == "page"]{ ${SEO} }`);',
          ].join('\n'),
        ),
      ],
      { aliases: [{ prefix: '@/', target: 'web/src/' }] },
    );

    expect(result.queries.map((query) => query.query)).toEqual([
      '*[_type == "page"]{ seo{title} }',
    ]);
  });

  it('follows an ESM-style .js import to the .ts file', () => {
    const result = findQueries([
      file('lib/f.ts', 'export const F = `title`;'),
      file('lib/q.ts', 'import { F } from \'./f.js\';\nconst q = groq`*[_type == "x"]{ ${F} }`;'),
    ]);

    expect(result.queries[0]?.query).toBe('*[_type == "x"]{ title }');
  });

  it('skips a query that interpolates something it cannot read, and says why', () => {
    const result = findQueries([
      file(
        'lib/q.ts',
        'export const listQuery = groq`*[_type == "post"][0...${pageSize()}]{ title }`;',
      ),
    ]);

    expect(result.queries).toEqual([]);
    expect(result.skipped).toEqual([
      {
        name: 'listQuery',
        file: 'lib/q.ts',
        line: 1,
        reason: '`pageSize()` is not a constant',
      },
    ]);
  });

  it('skips a query whose fragment comes from a module outside the scanned folders', () => {
    const result = findQueries([
      file(
        'lib/q.ts',
        'import { fields } from \'shared-fragments\';\nconst q = groq`*[_type == "x"]{ ${fields} }`;',
      ),
    ]);

    expect(result.skipped[0]?.reason).toBe(
      '`fields` comes from shared-fragments, which is not in the scanned folders',
    );
  });

  it('reads number constants and `as const` strings', () => {
    const result = findQueries([
      file(
        'lib/q.ts',
        [
          'const LIMIT = 10;',
          "const TYPE = 'post' as const;",
          "const q = groq`*[_type == '${TYPE}'][0...${LIMIT}]`;",
        ].join('\n'),
      ),
    ]);

    expect(result.queries[0]?.query).toBe("*[_type == 'post'][0...10]");
  });

  it('counts a defineQuery wrapped around a groq tag once', () => {
    const result = findQueries([
      file('lib/q.ts', 'export const q = defineQuery(groq`*[_type == "post"]`);'),
    ]);

    expect(result.queries).toHaveLength(1);
    expect(result.queries[0]?.name).toBe('q');
  });

  it('ignores strings that only look a little like queries', () => {
    const result = findQueries([
      file(
        'lib/q.ts',
        [
          "const note = 'Use *[ ] in the docs';",
          "const glob = '**/*.ts';",
          "import x from '*[weird]';",
        ].join('\n'),
      ),
    ]);

    expect(result.queries).toEqual([]);
  });

  it("ignores property names, such as the query keys in TypeGen's output", () => {
    const result = findQueries([
      file(
        'sanity.types.ts',
        [
          'declare global {',
          '  interface SanityQueries {',
          '    \'*[_type == "post"]{ title }\': PostQueryResult;',
          '  }',
          '}',
          'const map = { \'*[_type == "a"]\': 1 };',
        ].join('\n'),
      ),
    ]);

    expect(result.queries).toEqual([]);
  });

  it('parses JSX in .js files and TypeScript in .ts files', () => {
    const result = findQueries([
      file('a.jsx', 'const q = groq`*[_type == "a"]`;\nexport const C = () => <div>{q}</div>;'),
      file('b.ts', 'const q = <string>groq`*[_type == "b"]`;'),
    ]);

    expect(result.queries.map((query) => query.file)).toEqual(['a.jsx', 'b.ts']);
  });

  it('lists a file it cannot parse instead of failing', () => {
    const result = findQueries([file('broken.ts', 'const = groq`*[`;;; {{{')]);

    expect(result.unparsed).toEqual(['broken.ts']);
    expect(result.queries).toEqual([]);
  });

  it('stops on constants that refer to each other', () => {
    const result = findQueries([
      file(
        'lib/q.ts',
        'const A = `${B}`;\nconst B = `${A}`;\nconst q = groq`*[_type == "x"]{ ${A} }`;',
      ),
    ]);

    expect(result.skipped[0]?.reason).toBe('`A` refers to itself');
  });
});
