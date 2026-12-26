import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { allAxeRules } from './accessibility';
import { joinByApi, type HostedSession } from './live';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './theme';

export const FULL_HD = { width: 1920, height: 1080 };
export const BLACK = 'rgb(0, 0, 0)';
export const QR_NAME = 'QR code to join this session';
export const SCREEN_KINDS = ['host', 'display'] as const;

export type ScreenKind = (typeof SCREEN_KINDS)[number];

/** AC-10: the button, its alert and "Reconnecting..." never go below this. */
const MIN_CONTROL_TEXT = 16;

/** A venue PC with a new display link: a context of its own, without the host's cookies. */
export async function prepareVenue(
  session: Pick<HostedSession, 'createDisplayLink'>,
  newClientContext: () => Promise<BrowserContext>,
): Promise<{ readonly page: Page; readonly path: string }> {
  const context = await newClientContext();
  return { page: await context.newPage(), path: await session.createDisplayLink() };
}

/**
 * A page for one of the two big screens, not yet opened, so that routes and init scripts can be
 * installed first.
 */
export async function prepareScreen(
  kind: ScreenKind,
  session: HostedSession,
  hostPage: Page,
  newClientContext: () => Promise<BrowserContext>,
): Promise<{ readonly page: Page; readonly path: string }> {
  if (kind === 'host') return { page: hostPage, path: session.screenPath };
  return prepareVenue(session, newClientContext);
}

/** 24 characters without spaces in a wide letter, unique by the number. */
export const wideNickname = (n: number) => `${'W'.repeat(22)}${String(n).padStart(2, '0')}`;

/** Joins `count` people one after another, so that the order of the names is known. */
export async function joinMany(
  baseURL: string | undefined,
  code: string,
  count: number,
): Promise<void> {
  for (let n = 1; n <= count; n += 1) await joinByApi(baseURL, code, wideNickname(n));
}

export const bigScreenHeading = (page: Page) => page.getByRole('heading', { level: 1 });
export const screenTitle = (page: Page, title: string) =>
  page.locator('.live-slide__title').getByText(title, { exact: true });
export const reconnectingBanner = (page: Page) =>
  page.locator('.bigscreen__reconnecting').filter({ hasText: 'Reconnecting...' });
/** A big screen follows: it shows the slide's title and body text. */
export async function expectScreenSlide(page: Page, title: string, body: string): Promise<void> {
  await expect(screenTitle(page, title)).toBeVisible();
  await expect(page.getByRole('main').getByText(body, { exact: true })).toBeVisible();
}

/** The host's big-screen window, opened from the presenter view as a host does. */
export async function openBigScreenWindow(presenter: Page): Promise<Page> {
  const opened = presenter.context().waitForEvent('page');
  await presenter
    .getByRole('button', { name: 'Open big screen (new window)', exact: true })
    .click();
  return opened;
}

export const fullScreenButton = (page: Page) =>
  page.getByRole('button', { name: /^(Exit full screen|Full screen)$/ });
export const qrCode = (page: Page) => page.getByRole('img', { name: QR_NAME });
export const groupedCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export const isFullScreen = (page: Page) =>
  page.evaluate(() => document.fullscreenElement === document.documentElement);

/** The factor AC-10 scales the sizes with: the smaller ratio to 1920 by 1080. */
export function scaleOf(page: Page): number {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('The page has no viewport.');
  return Math.min(viewport.width / 1920, viewport.height / 1080);
}

interface VisibleText {
  readonly text: string;
  readonly size: number;
  readonly kind: 'code' | 'control' | 'text';
}

/** Every text that can be seen, with its computed font size. */
async function visibleTexts(page: Page): Promise<VisibleText[]> {
  return page.evaluate(() => {
    const found: { text: string; size: number; kind: 'code' | 'control' | 'text' }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement;
      const text = (node.textContent ?? '').trim();
      if (!element || !text || element.closest('.visually-hidden, script, style, noscript')) {
        continue;
      }
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      found.push({
        text: text.slice(0, 40),
        size: Number.parseFloat(getComputedStyle(element).fontSize),
        kind: element.closest('.bigscreen__code')
          ? 'code'
          : element.closest('.bigscreen__controls, .bigscreen__reconnecting')
            ? 'control'
            : 'text',
      });
    }
    return found;
  });
}

/** AC-10: the code at least 96 units, the controls 16 px, all other text 32 units. */
export async function expectTextSizes(page: Page): Promise<void> {
  const scale = scaleOf(page);
  const minimum = { code: 96 * scale, control: MIN_CONTROL_TEXT, text: 32 * scale };
  await expect
    .poll(async () => {
      const texts = await visibleTexts(page);
      if (texts.length === 0) return ['no visible text'];
      return texts
        .filter(({ kind, size }) => size < minimum[kind])
        .map(({ text, size }) => `"${text}" is ${size} px`);
    })
    .toEqual([]);
}

export async function expectNoScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight];
  });
  expect(overflow, 'horizontal and vertical overflow').toEqual([0, 0]);
}

/**
 * Every element the locator finds lies inside the viewport and inside each ancestor that clips. The
 * big screen hides its overflow, so a page without a scroll bar alone proves nothing.
 */
export async function expectUncut(locator: Locator): Promise<void> {
  await expect(locator.first()).toBeVisible();
  const cut = await locator.evaluateAll((elements) =>
    elements.flatMap((element) => {
      const box = element.getBoundingClientRect();
      const limits = [
        { name: 'viewport', left: 0, top: 0, right: innerWidth, bottom: innerHeight },
      ];
      for (let up = element.parentElement; up; up = up.parentElement) {
        if (up === document.body || up === document.documentElement) break;
        if (getComputedStyle(up).overflow === 'visible') continue;
        const { left, top, right, bottom } = up.getBoundingClientRect();
        limits.push({ name: up.className, left, top, right, bottom });
      }
      const slack = 0.5;
      return limits.flatMap((limit) => {
        const out = Math.max(
          limit.left - box.left,
          limit.top - box.top,
          box.right - limit.right,
          box.bottom - limit.bottom,
        );
        const name = element.className.toString() || element.tagName;
        return out > slack ? [`${name} is ${out.toFixed(1)} px outside ${limit.name}`] : [];
      });
    }),
  );
  expect(cut).toEqual([]);
}

/** No element the locator finds holds more than its width, such as a line that cannot wrap. */
export async function expectNoSideOverflow(locator: Locator): Promise<void> {
  await expect(locator.first()).toBeVisible();
  const wider = await locator.evaluateAll((elements) =>
    elements
      .filter((element) => element.scrollWidth > element.clientWidth)
      .map((element) => `${element.textContent}: ${element.scrollWidth - element.clientWidth} px`),
  );
  expect(wider).toEqual([]);
}

/** What the element that matches `selector` covers of the slide, the join area and the names. */
export async function coveredBy(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((cover) => {
    const over = document.querySelector(cover)?.getBoundingClientRect();
    if (!over) return [`${cover} is missing`];
    const covered: string[] = [];
    const parts =
      '.live-slide__title, .live-slide__image, .live-slide__body, .bigscreen__join > *, ' +
      '.bigscreen__names li, .bigscreen__people p';
    for (const element of document.querySelectorAll(parts)) {
      const box = element.getBoundingClientRect();
      const x = Math.min(box.right, over.right) - Math.max(box.left, over.left);
      const y = Math.min(box.bottom, over.bottom) - Math.max(box.top, over.top);
      if (x > 0.5 && y > 0.5) {
        covered.push(`${element.className || element.tagName} by ${x.toFixed(1)}x${y.toFixed(1)}`);
      }
    }
    return covered;
  }, selector);
}

const SCHEMES = [
  { scheme: 'light', background: LIGHT_BACKGROUND },
  { scheme: 'dark', background: DARK_BACKGROUND },
] as const;

/**
 * AC-13: the state has one `h1`, no axe violation in either theme and no scrolling; AC-10: its texts
 * are large enough. A blank screen is black in both themes.
 */
export async function expectBigScreenState(
  page: Page,
  { blank = false }: { readonly blank?: boolean } = {},
): Promise<void> {
  await expect(bigScreenHeading(page)).toHaveCount(1);
  for (const { scheme, background } of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('body')).toHaveCSS('background-color', blank ? BLACK : background);
    expect(await allAxeRules(page), `${scheme} theme`).toEqual([]);
  }
  await expectTextSizes(page);
  await expectNoScroll(page);
}
