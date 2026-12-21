import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { HealthResponse } from '@synapse/shared';
import { blockingAxeRules } from './support/accessibility';
import { JOIN, LANDING, openShellPage, SIGN_IN } from './support/pages';
import { saveRawTheme, savedTheme } from './support/theme';

const SERVER_PACKAGE = fileURLToPath(new URL('../apps/server/package.json', import.meta.url));
const serverVersion = (JSON.parse(readFileSync(SERVER_PACKAGE, 'utf8')) as { version: string })
  .version;

const SMOKE_PAGES = [LANDING, JOIN, SIGN_IN] as const;
const THEMES = ['light', 'dark'] as const;

// Pointer clicks only: Playwright's WebKit does not move Tab focus to links by default.
test.describe('Smoke: shell navigation @TEST', () => {
  test('landing shows its heading and the header links lead to join, home and sign-in', async ({
    page,
  }) => {
    // Given
    await page.goto('/');

    // When
    await expect(
      page.getByRole('heading', { level: 1, name: 'Interactive presentations, live' }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Join a session' }).click();

    // Then
    await expect(page).toHaveURL(/\/join$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Join a session' })).toBeVisible();

    // When
    await page.getByRole('link', { name: 'Synapse' }).click();

    // Then
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Interactive presentations, live' }),
    ).toBeVisible();

    // When
    await page.getByRole('banner').getByRole('link', { name: 'Sign in' }).click();

    // Then
    await expect(page).toHaveURL(/\/signin$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  });
});

test.describe('Smoke: theme toggle @TEST', () => {
  test('the toggle moves from System to Light to Dark and saves the choice', async ({ page }) => {
    // Given
    await page.goto('/');
    const html = page.locator('html');

    // When
    await page.getByRole('button', { name: 'Theme: System' }).click();

    // Then
    await expect(page.getByRole('button', { name: 'Theme: Light' })).toBeVisible();
    await expect(html).toHaveAttribute('data-theme', 'light');
    expect(await savedTheme(page)).toBe('light');

    // When
    await page.getByRole('button', { name: 'Theme: Light' }).click();

    // Then
    await expect(page.getByRole('button', { name: 'Theme: Dark' })).toBeVisible();
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });
});

test.describe('Smoke: API @TEST', () => {
  test('GET /api/health returns the shared contract with the server version', async ({
    request,
  }) => {
    // Given
    const expectedVersion = serverVersion;

    // When
    const response = await request.get('/api/health');

    // Then
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/json');
    const body = HealthResponse.parse(await response.json());
    expect(body).toEqual({ status: 'ok', version: expectedVersion });
  });

  test('GET /api/does-not-exist returns a JSON not_found error, not the SPA', async ({
    request,
  }) => {
    // Given
    const path = '/api/does-not-exist';

    // When
    const response = await request.get(path);

    // Then
    expect(response.status()).toBe(404);
    expect(response.headers()['content-type']).toContain('application/json');
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('not_found');
  });
});

test.describe('Smoke: accessibility in light and dark @TEST', () => {
  for (const theme of THEMES) {
    for (const shellPage of SMOKE_PAGES) {
      test(`${shellPage.name} page has no serious or critical axe violation in ${theme}`, async ({
        page,
      }) => {
        // Given
        await saveRawTheme(page, theme);
        await openShellPage(page, shellPage);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

        // When
        const rules = await blockingAxeRules(page);

        // Then
        expect(rules).toEqual([]);
      });
    }
  }
});
