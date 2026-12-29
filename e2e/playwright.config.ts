import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('Could not determine a free port'));
      });
    });
  });
}

// Workers re-evaluate this file; the environment carries the values chosen by the main process.
process.env.E2E_PORT ??= String(await findFreePort());
process.env.E2E_DATA_DIR ??= mkdtempSync(path.join(tmpdir(), 'synapse-e2e-'));

const port = process.env.E2E_PORT;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [['list']],
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'phone-chromium',
      testMatch: ['journeys.spec.ts', 'smoke.spec.ts'],
      use: { ...devices['Pixel 5'], viewport: { width: 320, height: 568 } },
    },
    {
      name: 'desktop-webkit',
      testMatch: ['account.spec.ts', 'live-webkit.spec.ts', 'smoke.spec.ts'],
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: {
    command: 'npm start -w apps/server',
    cwd: REPO_ROOT,
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      // Playwright merges these over process.env and the server's --env-file-if-exists never
      // overrides a variable already set, so a developer's .env cannot switch on SMTP or HIBP.
      NODE_ENV: 'test',
      MAIL_TRANSPORT: 'outbox',
      HIBP_ENABLED: 'false',
      PUBLIC_ORIGIN: baseURL,
      PORT: port,
      DB_PATH: path.join(process.env.E2E_DATA_DIR, 'synapse.db'),
      DATA_DIR: process.env.E2E_DATA_DIR,
      // Empty means open sign-up, whatever a developer's shell or .env says.
      SIGNUP_CODE: '',
    },
  },
});
