import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests import the shared source, not its `dist`, so `vitest related` can follow a shared change.
    alias: {
      '@synapse/shared': resolve(import.meta.dirname, '../../packages/shared/src/index.ts'),
    },
    include: ['src/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/*.spec.ts'],
    },
  },
});
