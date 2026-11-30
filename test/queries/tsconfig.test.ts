import { describe, expect, it } from 'vitest';
import { aliasesFromTsconfig, parseJsonc } from '../../src/queries/tsconfig.js';

describe('parseJsonc', () => {
  it('reads comments and trailing commas, and keeps // inside strings', () => {
    const text = `{
      // a comment
      "compilerOptions": {
        /* block */ "baseUrl": ".",
        "url": "https://example.com/a",
        "list": [1, 2,],
      },
    }`;

    expect(parseJsonc(text)).toEqual({
      compilerOptions: { baseUrl: '.', url: 'https://example.com/a', list: [1, 2] },
    });
  });

  it('returns undefined for text that is not JSON', () => {
    expect(parseJsonc('{ nope')).toBeUndefined();
  });
});

describe('aliasesFromTsconfig', () => {
  it('turns wildcard paths into folder aliases relative to the repository', () => {
    const text = JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } });

    expect(aliasesFromTsconfig(text, 'apps/web')).toEqual([
      { prefix: '@/', target: 'apps/web/src/' },
    ]);
  });

  it('resolves paths from baseUrl when there is one', () => {
    const text = JSON.stringify({
      compilerOptions: { baseUrl: 'src', paths: { '~/*': ['*'], '@lib/*': ['lib/*'] } },
    });

    expect(aliasesFromTsconfig(text, 'web')).toEqual([
      { prefix: '~/', target: 'web/src/' },
      { prefix: '@lib/', target: 'web/src/lib/' },
    ]);
  });

  it('keeps the Next.js default that maps @/ to the project root', () => {
    const text = JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } });

    expect(aliasesFromTsconfig(text, '.')).toEqual([{ prefix: '@/', target: '' }]);
  });

  it('skips exact-match paths and anything outside the repository', () => {
    const text = JSON.stringify({
      compilerOptions: { paths: { config: ['./config.ts'], '@up/*': ['../../../*'] } },
    });

    expect(aliasesFromTsconfig(text, 'web')).toEqual([]);
  });

  it('returns nothing for a config without paths, or one that is not JSON', () => {
    expect(aliasesFromTsconfig('{}', 'web')).toEqual([]);
    expect(aliasesFromTsconfig('nope', 'web')).toEqual([]);
  });
});
