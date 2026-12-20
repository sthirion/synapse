import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { collectTabStops } from './support/accessibility';
import { LANDING, SHELL_PAGES, openShellPage } from './support/pages';
import {
  DARK_BACKGROUND,
  LIGHT_BACKGROUND,
  blockStorage,
  saveRawTheme,
  savedTheme,
} from './support/theme';

const DIST_INDEX = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../apps/web/dist/index.html',
);

const PHONE = { width: 320, height: 568 };
const DESKTOP = { width: 1280, height: 800 };

const html = (page: Page) => page.locator('html');
const toggle = (page: Page, name: string) => page.getByRole('button', { name });

/** Holds the application bundle (`/assets/*.js`) until the returned function is called. */
async function holdBundle(page: Page): Promise<() => void> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/assets/*.js', async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

test.describe('First paint before the application bundle @TEST', () => {
  for (const [scheme, background] of [
    ['dark', DARK_BACKGROUND],
    ['light', LIGHT_BACKGROUND],
  ] as const) {
    test(`system ${scheme} scheme paints ${scheme} with no data-theme`, async ({ page }) => {
      // Given
      await page.emulateMedia({ colorScheme: scheme });
      const release = await holdBundle(page);

      try {
        // When
        await page.goto('/', { waitUntil: 'commit' });
        await page.locator('body').waitFor({ state: 'attached' });

        // Then
        await expect
          .poll(() => page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor))
          .toBe(background);
        await expect(html(page)).not.toHaveAttribute('data-theme');
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
      } finally {
        release();
      }
    });
  }

  test('saved dark theme on a light system sets data-theme before the bundle runs', async ({
    page,
  }) => {
    // Given
    await page.emulateMedia({ colorScheme: 'light' });
    await saveRawTheme(page, 'dark');
    const release = await holdBundle(page);

    try {
      // When
      await page.goto('/', { waitUntil: 'commit' });
      await page.locator('body').waitFor({ state: 'attached' });

      // Then
      await expect(html(page)).toHaveAttribute('data-theme', 'dark');
      await expect
        .poll(() => page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe(DARK_BACKGROUND);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
    } finally {
      release();
    }
  });

  test('system scheme change is followed without a reload', async ({ page }) => {
    // Given
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');

    // When
    await page.emulateMedia({ colorScheme: 'dark' });

    // Then
    await expect
      .poll(() => page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor))
      .toBe(DARK_BACKGROUND);
  });
});

test.describe('Early theme script under the Content Security Policy @TEST', () => {
  test('built index.html loads /theme-init.js before the stylesheet and the module script', () => {
    // Given
    const built = readFileSync(DIST_INDEX, 'utf8');

    // When
    const script = built.search(/<script\s+src="\/theme-init\.js"\s*><\/script>/i);
    const stylesheet = built.search(/<link[^>]*rel="stylesheet"/i);
    const moduleScript = built.search(/<script[^>]*type="module"/i);

    // Then
    expect(script).toBeGreaterThan(-1);
    expect(script).toBeLessThan(stylesheet);
    expect(script).toBeLessThan(moduleScript);
    expect(built.match(/<script\s+src="\/theme-init\.js"[^>]*>/i)?.[0]).not.toMatch(
      /async|defer|module/i,
    );
  });

  test('server serves /theme-init.js as JavaScript that is never cached blindly', async ({
    request,
  }) => {
    // When
    const response = await request.get('/theme-init.js');

    // Then
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/javascript');
    expect(response.headers()['cache-control']).toBe('no-cache');
  });

  test('saved dark theme raises no console error on any shell page', async ({ page }) => {
    // Given
    const errors = collectErrors(page);
    await saveRawTheme(page, 'dark');

    // When
    for (const shellPage of SHELL_PAGES) await openShellPage(page, shellPage);

    // Then
    expect(errors).toEqual([]);
  });
});

test.describe('Theme toggle @TEST', () => {
  test('cycles System, Light, Dark and back, saving each choice', async ({ page }) => {
    // Given
    await page.goto('/');

    // When
    await toggle(page, 'Theme: System').click();

    // Then
    await expect(toggle(page, 'Theme: Light')).toBeVisible();
    await expect(html(page)).toHaveAttribute('data-theme', 'light');
    expect(await savedTheme(page)).toBe('light');

    // When
    await toggle(page, 'Theme: Light').click();

    // Then
    await expect(toggle(page, 'Theme: Dark')).toBeVisible();
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    expect(await savedTheme(page)).toBe('dark');

    // When
    await toggle(page, 'Theme: Dark').click();

    // Then
    await expect(toggle(page, 'Theme: System')).toBeVisible();
    await expect(html(page)).not.toHaveAttribute('data-theme');
    expect(await savedTheme(page)).toBe('system');
  });

  for (const key of ['Enter', 'Space']) {
    test(`works from the keyboard with ${key} and keeps the focus`, async ({ page }) => {
      // Given
      await page.goto('/join');
      const stops = await collectTabStops(page, 3);
      expect(stops[2]?.name).toBe('Theme: System');

      // When
      await page.keyboard.press(key);

      // Then
      const light = toggle(page, 'Theme: Light');
      await expect(light).toBeFocused();
      await expect(html(page)).toHaveAttribute('data-theme', 'light');
      await expect(light).not.toHaveAttribute('aria-pressed');
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`shows a visible focus indicator in the ${theme} theme`, async ({ page }) => {
      // Given
      await saveRawTheme(page, theme);
      await page.goto('/');

      // When
      const stops = await collectTabStops(page, LANDING.tabStops.indexOf('Theme: System') + 1);

      // Then
      expect(stops.at(-1)).toEqual({
        name: `Theme: ${theme === 'light' ? 'Light' : 'Dark'}`,
        hasVisibleFocus: true,
      });
    });
  }

  for (const [label, viewport] of [
    ['320 px', PHONE],
    ['1280 px', DESKTOP],
  ] as const) {
    test(`header stays on one row without horizontal overflow at ${label}`, async ({ page }) => {
      // Given
      await page.setViewportSize(viewport);
      await page.goto('/');

      // When
      const brand = await page.getByRole('link', { name: 'Synapse' }).boundingBox();
      const button = await toggle(page, 'Theme: System').boundingBox();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );

      // Then
      expect(brand).not.toBeNull();
      expect(button).not.toBeNull();
      expect(button!.y).toBeLessThan(brand!.y + brand!.height);
      expect(brand!.y).toBeLessThan(button!.y + button!.height);
      expect(button!.x + button!.width).toBeLessThanOrEqual(viewport.width);
      expect(overflow).toBe(false);
    });
  }
});

test.describe('Theme persistence @TEST', () => {
  test('a chosen Dark theme survives a reload', async ({ page }) => {
    // Given
    await page.goto('/');
    await toggle(page, 'Theme: System').click();
    await toggle(page, 'Theme: Light').click();
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');

    // When
    await page.reload();

    // Then
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await expect(toggle(page, 'Theme: Dark')).toBeVisible();
  });

  test('a saved value of system follows the system scheme again', async ({ page }) => {
    // Given
    await page.emulateMedia({ colorScheme: 'dark' });
    await saveRawTheme(page, 'system');

    // When
    await page.goto('/');

    // Then
    await expect(toggle(page, 'Theme: System')).toBeVisible();
    await expect(html(page)).not.toHaveAttribute('data-theme');
  });

  for (const invalid of ['blue', '']) {
    test(`an invalid saved value "${invalid}" falls back to System and the next press saves a valid one`, async ({
      page,
    }) => {
      // Given
      const errors = collectErrors(page);
      await saveRawTheme(page, invalid);

      // When
      await page.goto('/');

      // Then
      await expect(toggle(page, 'Theme: System')).toBeVisible();
      await expect(html(page)).not.toHaveAttribute('data-theme');

      // When
      await toggle(page, 'Theme: System').click();

      // Then
      await expect(toggle(page, 'Theme: Light')).toBeVisible();
      expect(await savedTheme(page)).toBe('light');
      expect(errors).toEqual([]);
    });
  }

  test('blocked storage falls back to System, logs no error and the toggle still works', async ({
    page,
  }) => {
    // Given
    const errors = collectErrors(page);
    await blockStorage(page);

    // When
    await page.goto('/');

    // Then
    await expect(toggle(page, 'Theme: System')).toBeVisible();
    await expect(html(page)).not.toHaveAttribute('data-theme');

    // When
    await toggle(page, 'Theme: System').click();

    // Then
    await expect(toggle(page, 'Theme: Light')).toBeVisible();
    await expect(html(page)).toHaveAttribute('data-theme', 'light');
    expect(errors).toEqual([]);
  });
});

test.describe('Language @TEST', () => {
  test.describe('with a French (Belgium) browser', () => {
    test.use({ locale: 'fr-BE' });

    test('shows English with lang en', async ({ page }) => {
      // When
      await page.goto('/');

      // Then
      await expect(
        page.getByRole('heading', { level: 1, name: 'Interactive presentations, live' }),
      ).toBeVisible();
      await expect(html(page)).toHaveAttribute('lang', 'en');
      await expect(toggle(page, 'Theme: System')).toBeVisible();
    });
  });
});
