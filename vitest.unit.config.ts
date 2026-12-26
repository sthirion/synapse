import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'apps/server/src/**/*.test.ts',
      'packages/shared/src/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    coverage: {
      provider: 'v8',
      include: ['apps/server/src/**/*.ts', 'packages/shared/src/**/*.ts', 'scripts/**/*.mjs'],
      exclude: ['**/*.test.ts', '**/*.spec.ts'],
    },
  },
});
