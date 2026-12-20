import { expect, test, type Page } from '@playwright/test';
import { openShellPage, SHELL_PAGES } from './support/pages';

const PHONE = { width: 320, height: 568 };
const DESKTOP = { width: 1280, height: 800 };
const MIN_TAP_TARGET = 44;
const MAX_COLUMN_WIDTH = 640;

async function hasHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
}

for (const [label, viewport] of [
  ['320 px', PHONE],
  ['1280 px', DESKTOP],
] as const) {
  test.describe(`Layout at ${label} @TEST`, () => {
    test.use({ viewport });

    for (const shellPage of SHELL_PAGES) {
      test(`${shellPage.name} page has no horizontal overflow`, async ({ page }) => {
        // Given
        await openShellPage(page, shellPage);

        // Then
        expect(await hasHorizontalOverflow(page)).toBe(false);
      });
    }
  });
}

test.describe('Tap targets at 320 px @TEST', () => {
  test.use({ viewport: PHONE });

  for (const shellPage of SHELL_PAGES) {
    test(`every control on the ${shellPage.name} page is at least 44 x 44 px`, async ({ page }) => {
      // Given
      await openShellPage(page, shellPage);
      const controls = page
        .getByRole('link')
        .or(page.getByRole('button'))
        .or(page.getByRole('textbox'))
        .filter({ hasNotText: 'Skip to main content' });

      // When
      const count = await controls.count();
      const sizes: { name: string; width: number; height: number }[] = [];
      for (let index = 0; index < count; index += 1) {
        const control = controls.nth(index);
        const box = await control.boundingBox();
        await expect(control).toBeVisible();
        expect(box).not.toBeNull();
        sizes.push({
          name: (await control.textContent())?.trim() || (await control.getAttribute('name')) || '',
          width: box?.width ?? 0,
          height: box?.height ?? 0,
        });
      }

      // Then
      expect(count).toBeGreaterThan(0);
      for (const size of sizes) {
        expect(size.width, `${size.name} width`).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
        expect(size.height, `${size.name} height`).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
      }
    });
  }
});

test.describe('Content column at 1280 px @TEST', () => {
  test.use({ viewport: DESKTOP });

  for (const shellPage of SHELL_PAGES) {
    test(`content column on the ${shellPage.name} page is at most 640 px wide`, async ({
      page,
    }) => {
      // Given
      await openShellPage(page, shellPage);

      // When
      const box = await page.getByTestId('content-column').boundingBox();

      // Then
      expect(box).not.toBeNull();
      expect(box?.width ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(MAX_COLUMN_WIDTH);
    });
  }
});
