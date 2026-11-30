import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    cli: 'src/cli.ts',
    index: 'src/index.ts',
    'deployed-convert': 'src/deployed/convert-child.ts',
  },
  format: ['esm'],
  dts: true,
  clean: true,
  target: 'node22',
  platform: 'node',
  sourcemap: true,
});
