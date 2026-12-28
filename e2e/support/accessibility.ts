import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './theme';

const SCHEMES = [
  { scheme: 'light', background: LIGHT_BACKGROUND },
  { scheme: 'dark', background: DARK_BACKGROUND },
] as const;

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
  return axeRules(page, exclude, (impact) => BLOCKING_IMPACTS.has(impact ?? ''));
}

/** Like `blockingAxeRules`, but every violation counts, whatever its impact. */
export async function allAxeRules(page: Page): Promise<string[]> {
  return axeRules(page, [], () => true);
}

/**
 * Paints the glow of `shell.css` in one colour: its peak is the hardest ground for the text on it. An
 * empty colour brings the glow back.
 */
async function paintGlow(page: Page, colour: string): Promise<void> {
  await page.evaluate((value) => {
    const root = document.querySelector<HTMLElement>(
      '#root:has(.app-header), .bigscreen:not(:has(.bigscreen__blank))',
    );
    if (root) root.style.background = value;
  }, colour);
}

async function axeRules(
  page: Page,
  exclude: readonly string[],
  counts: (impact: string | null | undefined) => boolean,
): Promise<string[]> {
  await waitForSettledPage(page);
  const builder = new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS);
  for (const selector of exclude) builder.exclude(selector);
  // Axe leaves text on a gradient undecided, which would hide a contrast problem on the glow.
  await paintGlow(page, 'var(--glow-peak)');
  const results = await builder.analyze().finally(() => paintGlow(page, ''));
  return results.violations
    .filter((violation) => counts(violation.impact))
    .map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
    );
}

interface SchemeCheck {
  /** `allAxeRules` or `blockingAxeRules`: which violations fail the check. */
  readonly rules: (page: Page) => Promise<string[]>;
  /** The background expected in both themes; default: the theme's own. */
  readonly background?: string;
  /** Runs in each theme, after the switch and before axe. */
  readonly beforeAxe?: () => Promise<void>;
}

/**
 * No axe violation in the light and in the dark system theme. For pages that follow the system
 * theme: no reload is needed, so a passing state is checked as it is.
 */
export async function expectNoViolationsInBothSchemes(
  page: Page,
  { rules, background, beforeAxe }: SchemeCheck,
): Promise<void> {
  for (const theme of SCHEMES) {
    await page.emulateMedia({ colorScheme: theme.scheme });
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      background ?? theme.background,
    );
    await beforeAxe?.();
    expect(await rules(page), `${theme.scheme} theme`).toEqual([]);
  }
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

/** Presses Tab (or Shift+Tab) `count` times from where the focus is and describes each stop. */
export async function collectTabStops(
  page: Page,
  count: number,
  key: 'Tab' | 'Shift+Tab' = 'Tab',
): Promise<TabStop[]> {
  const stops: TabStop[] = [];
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press(key);
    const hasVisibleFocus = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement as HTMLElement);
      return style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
    });
    stops.push({ name: await activeElementName(page), hasVisibleFocus });
  }
  return stops;
}

/** WCAG 1.4.11: borders, shapes and focus outlines. */
const MIN_NON_TEXT_CONTRAST = 3;

/**
 * The focused control: whether it draws an outline, and the contrast of that outline and of its
 * text against what is behind them.
 */
export async function focusedContrast(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const luminance = (color: string) => {
      const [red = 0, green = 0, blue = 0] = channels(color)
        .slice(0, 3)
        .map((value) => value / 255)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const ratio = (one: string, other: string) => {
      const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [
        number,
        number,
      ];
      return (light + 0.05) / (dark + 0.05);
    };
    const backgroundFrom = (start: Element | null) => {
      let behind = start;
      while (behind && channels(getComputedStyle(behind).backgroundColor)[3] === 0) {
        behind = behind.parentElement;
      }
      return behind ? getComputedStyle(behind).backgroundColor : 'rgb(255, 255, 255)';
    };
    const style = getComputedStyle(element);
    return {
      control: element.outerHTML.slice(0, 80),
      visible: style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0,
      // The outline is drawn outside the control, so on what is behind it.
      outline: ratio(style.outlineColor, backgroundFrom(element.parentElement)),
      text: ratio(style.color, backgroundFrom(element)),
    };
  });
}

/** The named colour of each element against what is behind it, at least 3:1 (WCAG 1.4.11). */
export async function expectNonTextContrast(
  locator: Locator,
  property: 'borderTopColor' | 'fill' | 'stroke',
): Promise<void> {
  await expect(locator.first()).toBeAttached();
  const weak = await locator.evaluateAll(
    (elements, [name, minimum]) => {
      const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
      const luminance = (color: string) => {
        const [red = 0, green = 0, blue = 0] = channels(color)
          .slice(0, 3)
          .map((value) => value / 255)
          .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      return elements.flatMap((element) => {
        let behind = element.parentElement;
        while (behind && channels(getComputedStyle(behind).backgroundColor)[3] === 0) {
          behind = behind.parentElement;
        }
        const background = behind ? getComputedStyle(behind).backgroundColor : 'rgb(255,255,255)';
        const color = getComputedStyle(element)[name];
        const [light = 0, dark = 0] = [luminance(color), luminance(background)].sort(
          (a, b) => b - a,
        );
        const ratio = (light + 0.05) / (dark + 0.05);
        return ratio >= minimum ? [] : [`${color} on ${background} is ${ratio.toFixed(2)}`];
      });
    },
    [property, MIN_NON_TEXT_CONTRAST] as const,
  );
  expect(weak).toEqual([]);
}

/**
 * Tabs through `count` stops and checks that each draws an outline with a contrast of at least 3:1
 * against the background behind the control (WCAG 1.4.11).
 */
export async function expectContrastingFocus(page: Page, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press('Tab');
    const focus = await focusedContrast(page);
    expect(focus.visible, focus.control).toBe(true);
    expect(focus.outline, focus.control).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST);
  }
}

/** The focused control draws an outline of at least 3:1 in both system themes. */
export async function expectFocusContrastInBothSchemes(page: Page): Promise<void> {
  for (const { scheme } of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    const focus = await focusedContrast(page);
    expect(focus.visible, `${scheme}: ${focus.control}`).toBe(true);
    expect(focus.outline, `${scheme}: ${focus.control}`).toBeGreaterThanOrEqual(
      MIN_NON_TEXT_CONTRAST,
    );
  }
}
