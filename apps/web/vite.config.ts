import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const DEFAULT_SERVER_PORT = '3300';

export function createViteConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  const port = env.PORT || DEFAULT_SERVER_PORT;
  return defineConfig({
    plugins: [react()],
    server: {
      proxy: {
        '/api': { target: `http://localhost:${port}` },
        '/socket.io': { target: `http://localhost:${port}`, ws: true },
      },
    },
    build: {
      // The server sends `default-src 'self'`: no inline polyfill script, no data: URIs.
      modulePreload: { polyfill: false },
      assetsInlineLimit: 0,
    },
    test: {
      // Tests import the shared source, not its `dist`, so `vitest related` can follow a shared change.
      // Only tests: the build keeps using the package.
      alias: {
        '@synapse/shared': resolve(import.meta.dirname, '../../packages/shared/src/index.ts'),
      },
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{ts,tsx}'],
        // The fixture is proven by `tsc -b`, not by running it.
        exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/**/*.fixture.ts', 'src/**/*.d.ts'],
      },
    },
  });
}

export default createViteConfig();
