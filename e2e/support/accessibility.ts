import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

const WCAG_22_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const BLOCKING_IMPACTS = new Set(['serious', 'critical']);
const MIN_ZOOM_LIMIT = 2;

/** Rule ids of serious or critical axe violations under the WCAG 2.2 AA tags. */
export async function blockingAxeRules(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  return results.violations
    .filter((violation) => violation.impact && BLOCKING_IMPACTS.has(violation.impact))
    .map((violation) => violation.id);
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
