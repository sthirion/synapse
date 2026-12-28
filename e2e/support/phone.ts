import { expect, type Locator, type Page } from '@playwright/test';
import { allAxeRules, expectNoViolationsInBothSchemes } from './accessibility';
import { hasHorizontalOverflow, MIN_TAP_TARGET } from './layout';

/** The longest names AC-14 allows, without spaces and in a wide letter. */
export const LONG_NICKNAME = 'W'.repeat(24);
export const LONG_TITLE = 'W'.repeat(120);
export const LONG_SLIDE_TITLE = 'W'.repeat(150);

/** CI renders `system-ui` wider than Windows does, so long texts are checked in a wide font too. */
export const FONTS = [null, 'Verdana, sans-serif'] as const;

export async function setFont(page: Page, family: string | null): Promise<void> {
  // Through the CSSOM: the content security policy refuses an added style element.
  await page.evaluate((font) => {
    document.body.style.fontFamily = font ?? '';
  }, family);
}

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

/** The element is wholly in the viewport and nothing of the status area or alert lies over it. */
export async function expectUncovered(target: Locator, cover: Locator): Promise<void> {
  await expect(target).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(async () => {
      const under = await target.boundingBox();
      const over = await cover.boundingBox();
      if (!under || !over) return 'missing';
      const overlaps =
        under.y + under.height > over.y + 0.5 && under.y < over.y + over.height - 0.5;
      return overlaps ? `covered: ${JSON.stringify({ under, over })}` : 'uncovered';
    })
    .toBe('uncovered');
}

export const scrollTo = (page: Page, where: 'top' | 'bottom') =>
  page.evaluate(
    (end) => window.scrollTo(0, end === 'top' ? 0 : document.documentElement.scrollHeight),
    where,
  );

/**
 * The state the page is in has one `h1`, no axe violation in the light and the dark theme and no
 * horizontal scroll. The pages follow the system theme, so no reload is needed and a passing state
 * (connecting, joining) is checked as it is.
 */
export async function expectAccessibleState(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expectNoViolationsInBothSchemes(page, { rules: allAxeRules });
  expect(await hasHorizontalOverflow(page)).toBe(false);
}

/** AC-14: `expectAccessibleState`, with 44 px targets. */
export async function expectPhoneReady(page: Page): Promise<void> {
  await expectAccessibleState(page);
  await expectTapTargets(page);
}
