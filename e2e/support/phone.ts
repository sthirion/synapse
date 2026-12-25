import { expect, type Page } from '@playwright/test';
import { allAxeRules } from './accessibility';
import { hasHorizontalOverflow, MIN_TAP_TARGET } from './layout';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './theme';

/** The longest names AC-14 allows, without spaces and in a wide letter. */
export const LONG_NICKNAME = 'W'.repeat(24);
export const LONG_TITLE = 'W'.repeat(120);
export const LONG_SLIDE_TITLE = 'W'.repeat(150);

const SCHEMES = [
  { scheme: 'light', background: LIGHT_BACKGROUND },
  { scheme: 'dark', background: DARK_BACKGROUND },
] as const;

/** A phone follows: it shows the slide's title, and never the body text. */
export async function expectPhoneSlide(page: Page, title: string, body: string): Promise<void> {
  await expect(page.getByText('Look at the screen')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(body);
}

/** Every visible link, button and field of the page is at least 44 by 44 CSS px. */
export async function expectTapTargets(page: Page): Promise<void> {
  const small: string[] = [];
  for (const control of await page.locator('a[href], button, input').all()) {
    if (!(await control.isVisible())) continue;
    const box = await control.boundingBox();
    if (!box || box.width < MIN_TAP_TARGET || box.height < MIN_TAP_TARGET) {
      const markup = await control.evaluate((element) => element.outerHTML.slice(0, 80));
      small.push(`${markup} is ${box?.width} by ${box?.height}`);
    }
  }
  expect(small).toEqual([]);
}

/**
 * The state the page is in has one `h1`, no axe violation in the light and the dark theme and no
 * horizontal scroll. The pages follow the system theme, so no reload is needed and a passing state
 * (connecting, joining) is checked as it is.
 */
export async function expectAccessibleState(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  for (const { scheme, background } of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('body')).toHaveCSS('background-color', background);
    expect(await allAxeRules(page), `${scheme} theme`).toEqual([]);
  }
  expect(await hasHorizontalOverflow(page)).toBe(false);
}

/** AC-14: `expectAccessibleState`, with 44 px targets. */
export async function expectPhoneReady(page: Page): Promise<void> {
  await expectAccessibleState(page);
  await expectTapTargets(page);
}
