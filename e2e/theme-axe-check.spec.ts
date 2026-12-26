import { expect, test } from './helpers/fixtures';
import { blockingAxeRules, expectNoViolationsInBothSchemes } from './support/accessibility';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './support/theme';

/** A page that follows the system theme, with text that is too faint in the dark one only. */
const FAINT_IN_DARK = `<!doctype html>
<html lang="en">
  <head>
    <title>Faint in the dark theme</title>
    <style>
      body { background: ${LIGHT_BACKGROUND}; color: #000; }
      @media (prefers-color-scheme: dark) {
        body { background: ${DARK_BACKGROUND}; color: #fff; }
        p { color: #333; }
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Contrast</h1>
      <p>Hard to read in the dark theme.</p>
    </main>
  </body>
</html>`;

test.describe('The shared theme and axe check @TEST', () => {
  test('names the theme and the rule that fail', async ({ page }) => {
    // Given
    await page.setContent(FAINT_IN_DARK);

    // When
    const checked = expectNoViolationsInBothSchemes(page, { rules: blockingAxeRules });

    // Then
    await expect(checked).rejects.toThrow(/dark theme[\s\S]*color-contrast/);
  });
});
