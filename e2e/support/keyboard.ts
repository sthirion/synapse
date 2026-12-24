import { expect, type Locator, type Page } from '@playwright/test';
import { collectTabStops } from './accessibility';

const MAX_TABS = 30;

/** The focused element draws an outline. */
export async function expectVisibleFocus(target: Locator): Promise<void> {
  await expect(target).toBeFocused();
  const outline = await target.evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
  });
  expect(outline.style).not.toBe('none');
  expect(outline.width).toBeGreaterThan(0);
}

/** Presses Tab (or Shift+Tab) until `target` has the focus, which must be visible there. */
export async function tabTo(
  page: Page,
  target: Locator,
  key: 'Tab' | 'Shift+Tab' = 'Tab',
): Promise<void> {
  await expect(target).toBeVisible();
  for (let index = 0; index < MAX_TABS; index += 1) {
    await page.keyboard.press(key);
    if (await target.evaluate((element) => element === document.activeElement)) {
      await expectVisibleFocus(target);
      return;
    }
  }
  throw new Error(`${key} did not reach the target within ${MAX_TABS} presses.`);
}

interface Walk {
  readonly key?: 'Tab' | 'Shift+Tab';
  readonly maxStops?: number;
  /** Runs at every stop, the target included. */
  readonly atEachStop?: () => Promise<void>;
}

/**
 * Like `tabTo`, but every stop on the way must be a control that is neither hidden nor inert and
 * that draws a focus indicator.
 */
export async function walkTo(page: Page, target: Locator, walk: Walk = {}): Promise<void> {
  const { key = 'Tab', maxStops = MAX_TABS, atEachStop } = walk;
  await expect(target).toBeVisible();
  for (let index = 0; index < maxStops; index += 1) {
    const [stop] = await collectTabStops(page, 1, key);
    expect(stop?.hasVisibleFocus, `focus indicator on "${stop?.name}"`).toBe(true);
    const reachable = await page.evaluate(() => {
      const element = document.activeElement;
      return (
        element !== null &&
        element !== document.body &&
        element.closest('[inert], [hidden], [aria-hidden="true"]') === null &&
        element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      );
    });
    expect(reachable, `"${stop?.name}" is a reachable control`).toBe(true);
    await atEachStop?.();
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`${key} did not reach the target within ${maxStops} presses.`);
}
