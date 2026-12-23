import { expect, test } from '@playwright/test';
import { blockingAxeRules, collectTabStops, documentProblems } from './support/accessibility';
import { openShellPage, SHELL_PAGES, SIGNED_OUT_HEADER_STOPS } from './support/pages';
import { THEME_STATES, applyThemeState } from './support/theme';

const BROKEN_FIXTURE = `<!doctype html>
<html lang="en">
  <head>
    <title>Broken</title>
    <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no" />
  </head>
  <body><main><h1>Broken</h1><button></button></main></body>
</html>`;

/** The skip link, the brand link, the theme toggle and the "Sign in" link come before the heading. */
const HEADER_STOPS = SIGNED_OUT_HEADER_STOPS.length;

test.describe('Accessibility of the shell @TEST', () => {
  for (const shellPage of SHELL_PAGES) {
    test(`${shellPage.name} page has no serious or critical axe violation`, async ({ page }) => {
      // Given
      await openShellPage(page, shellPage);

      // When
      const rules = await blockingAxeRules(page);

      // Then
      expect(rules).toEqual([]);
    });

    test(`${shellPage.name} page declares lang en and a zoom-friendly viewport`, async ({
      page,
    }) => {
      // Given
      await openShellPage(page, shellPage);

      // When
      const problems = await documentProblems(page);

      // Then
      expect(problems).toEqual([]);
    });
  }

  for (const shellPage of SHELL_PAGES) {
    test(`${shellPage.name} page has a logical Tab order with visible focus`, async ({ page }) => {
      // Given
      await openShellPage(page, shellPage);
      // A prepared page already moved focus, so continue from the heading, after the shared header stops.
      const skipped = shellPage.prepare === undefined ? 0 : HEADER_STOPS;
      if (skipped > 0) await page.getByRole('heading', { level: 1 }).click();

      // When
      const stops = await collectTabStops(page, shellPage.tabStops.length - skipped);

      // Then
      expect(stops.map((stop) => stop.name)).toEqual(shellPage.tabStops.slice(skipped));
      expect(stops.filter((stop) => !stop.hasVisibleFocus)).toEqual([]);
    });
  }

  for (const state of THEME_STATES) {
    for (const shellPage of SHELL_PAGES) {
      test(`${shellPage.name} page has no serious or critical axe violation in ${state.name}`, async ({
        page,
      }) => {
        // Given
        await applyThemeState(page, state);
        await openShellPage(page, shellPage);

        // When
        const rules = await blockingAxeRules(page);

        // Then
        expect(rules).toEqual([]);
      });
    }
  }

  test('the same checks fail on a broken fixture with an unnamed button and no zoom', async ({
    page,
  }) => {
    // Given
    await page.setContent(BROKEN_FIXTURE);

    // When
    const rules = await blockingAxeRules(page);
    const problems = await documentProblems(page);

    // Then
    expect(rules).toContain('button-name: button');
    expect(problems).toContain('viewport sets user-scalable=no');
  });
});
