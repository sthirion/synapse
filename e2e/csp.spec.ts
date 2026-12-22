import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { isExpectedSessionProbe } from './support/console';
import {
  CHECK_EMAIL,
  FORGOT_PASSWORD,
  JOIN,
  LANDING,
  NOT_FOUND,
  RESET_INVALID,
  RESET_NO_TOKEN,
  RESET_PASSWORD,
  SIGN_IN,
  SIGN_UP,
  triggerJoinError,
  VERIFY_EXPIRED,
  VERIFY_INVALID,
} from './support/pages';

const DIST_INDEX = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../apps/web/dist/index.html',
);

interface Problems {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly failedRequests: string[];
}

async function watchForProblems(page: Page): Promise<Problems> {
  const problems: Problems = { consoleErrors: [], pageErrors: [], failedRequests: [] };
  page.on('console', (message) => {
    if (message.type() === 'error' && !isExpectedSessionProbe(message)) {
      problems.consoleErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => problems.pageErrors.push(error.message));
  page.on('requestfailed', (request) => problems.failedRequests.push(request.url()));
  await page.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { cspViolations: string[] }).cspViolations = violations;
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return problems;
}

async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations);
}

test.describe('Built app under the server Content Security Policy @TEST', () => {
  test('server sends a restrictive Content-Security-Policy with the page', async ({ page }) => {
    // Given
    const response = await page.goto('/');

    // Then
    const policy = response?.headers()['content-security-policy'] ?? '';
    expect(policy).toContain("default-src 'self'");
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).not.toContain('unsafe-eval');
  });

  const journeys = [
    { name: 'landing page', run: async (page: Page) => page.goto(LANDING.path) },
    {
      name: 'join page with the validation error',
      run: async (page: Page) => {
        await page.goto(JOIN.path);
        await triggerJoinError(page);
      },
    },
    { name: 'sign-in page', run: async (page: Page) => page.goto(SIGN_IN.path) },
    { name: 'sign-up page', run: async (page: Page) => page.goto(SIGN_UP.path) },
    { name: 'check-email page', run: async (page: Page) => page.goto(CHECK_EMAIL.path) },
    {
      name: 'expired verification page',
      run: async (page: Page) => page.goto(VERIFY_EXPIRED.path),
    },
    {
      name: 'invalid verification page',
      run: async (page: Page) => page.goto(VERIFY_INVALID.path),
    },
    { name: 'forgot-password page', run: async (page: Page) => page.goto(FORGOT_PASSWORD.path) },
    { name: 'reset-password form', run: async (page: Page) => page.goto(RESET_PASSWORD.path) },
    { name: 'invalid reset link page', run: async (page: Page) => page.goto(RESET_INVALID.path) },
    { name: 'missing reset token page', run: async (page: Page) => page.goto(RESET_NO_TOKEN.path) },
    { name: 'not-found page', run: async (page: Page) => page.goto(NOT_FOUND.path) },
    {
      name: 'account page redirect for a visitor',
      run: async (page: Page) => page.goto('/account'),
    },
  ];

  for (const journey of journeys) {
    test(`${journey.name} raises no CSP violation or console error`, async ({ page }) => {
      // Given
      const problems = await watchForProblems(page);

      // When
      await journey.run(page);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('load');

      // Then
      expect(await cspViolations(page)).toEqual([]);
      expect(problems.consoleErrors).toEqual([]);
      expect(problems.pageErrors).toEqual([]);
      expect(problems.failedRequests).toEqual([]);
    });
  }

  test('built index.html has no inline script or style and no external origin', () => {
    // Given
    const html = readFileSync(DIST_INDEX, 'utf8');

    // Then
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
  });
});
