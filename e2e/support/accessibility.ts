import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

const WCAG_22_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const BLOCKING_IMPACTS = new Set(['serious', 'critical']);
const MIN_ZOOM_LIMIT = 2;

/**
 * Waits until the page has stopped changing: fonts loaded, no running animation or transition,
 * and two animation frames in a row with the same document height. Axe reads computed colours and
 * positions, so a page that is still settling gives results that differ from run to run.
 */
export async function waitForSettledPage(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<string>((resolve) => {
            const height = () => String(document.documentElement.scrollHeight);
            const before = height();
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                resolve(`${document.getAnimations().length}:${before === height()}`),
              ),
            );
          }),
      ),
    )
    .toBe('0:true');
}

/**
 * Serious or critical axe violations under the WCAG 2.2 AA tags, each as the rule id followed by
 * the selectors of the failing nodes, so a failure names the element. `exclude` skips content that
 * an open popover deliberately covers: how much of it sticks out depends on font metrics, which
 * differ between machines, and axe's target-size rule flags a target that is only partly covered.
 */
export async function blockingAxeRules(
  page: Page,
  exclude: readonly string[] = [],
): Promise<string[]> {
  await waitForSettledPage(page);
  const builder = new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS);
  for (const selector of exclude) builder.exclude(selector);
  const results = await builder.analyze();
  return results.violations
    .filter((violation) => violation.impact && BLOCKING_IMPACTS.has(violation.impact))
    .map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
    );
}

const MIN_TARGET = 24;

/** Every visible control of the main area (dialogs included) has a name and a 24 by 24 target. */
export async function expectNamedAndLargeControls(page: Page): Promise<void> {
  const controls = page.locator('main').locator('a[href], button, input, select, textarea');
  let checked = 0;
  for (const control of await controls.all()) {
    if (!(await control.isVisible())) continue;
    await expect(control).toHaveAccessibleName(/\S/);
    const box = await control.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TARGET);
    checked += 1;
  }
  expect(checked).toBeGreaterThan(0);
}

/** Problems with the document language and the viewport meta that block zoom. */
export async function documentProblems(page: Page): Promise<string[]> {
  const { lang, viewport } = await page.evaluate(() => ({
    lang: document.documentElement.getAttribute('lang'),
    viewport: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '',
  }));
  const problems: string[] = [];
  if (lang !== 'en') problems.push(`lang is "${lang ?? ''}", expected "en"`);
  if (!/width=device-width/.test(viewport)) problems.push('viewport lacks width=device-width');
  if (/user-scalable\s*=\s*(no|0)/.test(viewport)) problems.push('viewport sets user-scalable=no');
  const maximumScale = /maximum-scale\s*=\s*([0-9.]+)/.exec(viewport);
  if (maximumScale && Number(maximumScale[1]) < MIN_ZOOM_LIMIT) {
    problems.push(`viewport limits maximum-scale to ${maximumScale[1]}`);
  }
  return problems;
}

export interface TabStop {
  readonly name: string;
  readonly hasVisibleFocus: boolean;
}

/** The visible text, or the label text for a field, of the focused element. */
export async function activeElementName(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLInputElement;
    return (element.textContent ?? '').trim() || (element.labels?.[0]?.textContent ?? '').trim();
  });
}

/** Presses Tab `count` times from the start of the document and describes each stop. */
export async function collectTabStops(page: Page, count: number): Promise<TabStop[]> {
  const stops: TabStop[] = [];
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press('Tab');
    const hasVisibleFocus = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement as HTMLElement);
      return style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
    });
    stops.push({ name: await activeElementName(page), hasVisibleFocus });
  }
  return stops;
}
