import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  coveredBy,
  expectBigScreenState,
  expectNoScroll,
  expectNoSideOverflow,
  expectTextSizes,
  expectUncut,
  FULL_HD,
  fullScreenButton,
  groupedCode,
  joinMany,
  prepareScreen,
  qrCode,
  reconnectingBanner,
  scaleOf,
  SCREEN_KINDS,
} from './support/bigscreen';
import { hostSession, tapLiveSocket, type HostedSession } from './support/live';
import { FONTS, LONG_SLIDE_TITLE, LONG_TITLE, setFont } from './support/phone';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';

const VIEWPORTS = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  FULL_HD,
  { width: 3840, height: 2160 },
] as const;
const PORTRAIT = { width: 1080, height: 1920 };
const LONG_BODY = 'W'.repeat(1000);
const SHORT_TITLE = 'Too much text';
/** 120 characters, as long as a title can be, in words. */
const WORDY_TITLE =
  'Quarterly planning workshop for the whole group: what we learned, what we will change next and who owns every open point';
const ALT = 'A red square';
/** AC-10, at 1920 by 1080. */
const LOBBY_QR = 320;
const SLIDE_QR = 160;
/** AC-11: the space kept for the image, at 1920 by 1080. */
const IMAGE_SPACE = 240;

const join = (page: Page) => page.locator('.bigscreen__join > *');
const joinTexts = (page: Page) => page.locator('.bigscreen__join > p');
const names = (page: Page) => page.locator('.bigscreen__names li');

async function expectCodeOnOneLine(page: Page, code: string) {
  const element = page.locator('.bigscreen__code');
  await expect(element).toHaveText(groupedCode(code));
  await expectUncut(element);
  await expectNoSideOverflow(joinTexts(page));
  const lines = await element.evaluate(
    (node) =>
      node.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(node).lineHeight),
  );
  expect(Math.round(lines)).toBe(1);
}

async function expectQrWidth(page: Page, atFullHd: number) {
  const box = await qrCode(page).boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(atFullHd * scaleOf(page));
  expect(box?.height).toBe(box?.width);
}

/**
 * The lobby with 41 people fits: nothing scrolls and no box is cut off. A title of 120 wide letters
 * is clamped at three lines, and long names end in "...".
 */
async function expectFittingLobby(page: Page, code: string) {
  await expect(page.getByText('41 participants', { exact: true })).toBeVisible();
  await expect(names(page)).toHaveCount(40);
  await expectNoScroll(page);
  await expectTextSizes(page);
  await expectQrWidth(page, LOBBY_QR);
  await expectCodeOnOneLine(page, code);
  await expectUncut(page.locator('.bigscreen__title'));
  await expectNoSideOverflow(page.locator('.bigscreen__title'));
  await expectUncut(join(page));
  await expectUncut(names(page));
  await expectUncut(page.locator('.bigscreen__people > p'));
  await expectUncut(fullScreenButton(page));
}

/** Nothing scrolls, the title, image and join area are whole, and the image keeps its space. */
async function expectFittingSlide(page: Page, code: string) {
  await expectImageLoaded(page.getByRole('img', { name: ALT }));
  await expectNoScroll(page);
  await expectTextSizes(page);
  await expectQrWidth(page, SLIDE_QR);
  await expectCodeOnOneLine(page, code);
  await expectUncut(page.locator('.live-slide__title'));
  await expectNoSideOverflow(page.locator('.live-slide__title'));
  await expectUncut(join(page));
  await expectUncut(page.locator('.live-slide__image'));

  const image = await page.locator('.live-slide__image').boundingBox();
  expect(image?.height ?? 0).toBeGreaterThanOrEqual(IMAGE_SPACE * scaleOf(page) - 0.5);
  const view = await page.locator('.bigscreen__view').boundingBox();
  const aside = await page.locator('.bigscreen__aside').boundingBox();
  expect((view?.x ?? 0) + (view?.width ?? 0)).toBeLessThanOrEqual(aside?.x ?? 0);
}

/**
 * Under a short title the body is cut off, not squeezed away. A title of 150 wide letters can leave
 * it no room at all, depending on the font.
 */
async function expectCutOffBody(page: Page) {
  await expectUncut(page.locator('.live-slide__body'));
  const body = await page.locator('.live-slide__body').evaluate((node) => ({
    height: node.clientHeight,
    full: node.scrollHeight,
    line: Number.parseFloat(getComputedStyle(node).lineHeight),
    width: node.scrollWidth - node.clientWidth,
  }));
  expect(body.height).toBeGreaterThanOrEqual(body.line);
  expect(body.full).toBeGreaterThan(body.height);
  expect(body.width).toBe(0);
}

async function longSession(
  page: Page,
  request: Parameters<typeof hostSession>[0]['request'],
  baseURL: string | undefined,
): Promise<HostedSession> {
  return hostSession({
    context: page.context(),
    request,
    baseURL,
    title: LONG_TITLE,
    slides: [
      { title: LONG_SLIDE_TITLE, body: LONG_BODY },
      { title: SHORT_TITLE, body: LONG_BODY },
    ],
    image: { path: SQUARE_IMAGE, alt: ALT, everySlide: true },
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`Big screen at ${viewport.width}x${viewport.height} @TEST`, () => {
    test.use({ viewport });

    let session: HostedSession;

    test.beforeEach(async ({ page, request, baseURL }) => {
      session = await longSession(page, request, baseURL);
      await joinMany(baseURL, session.code, 41);
    });

    test.afterEach(() => session.close());

    for (const kind of SCREEN_KINDS) {
      test(`${kind} screen shows the full lobby and a full slide without scrolling`, async ({
        page: host,
        newClientContext,
      }) => {
        // Given
        const { page, path } = await prepareScreen(kind, session, host, newClientContext);

        // When
        await page.goto(path);

        // Then
        await expectFittingLobby(page, session.code);
        if (viewport === FULL_HD) await expectBigScreenState(page);

        // When
        await session.command({ cmd: 'setJoinLocked', locked: true });

        // Then
        await expect(page.getByText('Joining is locked')).toBeVisible();
        await expectFittingLobby(page, session.code);

        // When
        await session.command({ cmd: 'start' });

        // Then
        await expectFittingSlide(page, session.code);
        if (viewport === FULL_HD) await expectBigScreenState(page);

        // When
        await session.command({ cmd: 'next' });

        // Then
        await expect(page.getByText(SHORT_TITLE, { exact: true })).toBeVisible();
        await expectFittingSlide(page, session.code);
        await expectCutOffBody(page);
        for (const font of FONTS) {
          await setFont(page, font);
          await expectCodeOnOneLine(page, session.code);
          await expectUncut(join(page));
        }
      });
    }

    test('"Reconnecting..." covers nothing where full screen is not supported', async ({
      page,
    }) => {
      // Given
      await page.addInitScript(() => {
        Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false });
      });
      const socket = await tapLiveSocket(page);
      await page.goto(session.screenPath);
      await socket.upgraded();
      await expect(names(page)).toHaveCount(40);
      await expect(fullScreenButton(page)).toHaveCount(0);

      // When the connection drops over the lobby
      await socket.drop();

      // Then
      await expect(reconnectingBanner(page)).toBeVisible();
      await expectUncut(reconnectingBanner(page));
      await expectTextSizes(page);
      expect(await coveredBy(page, '.bigscreen__reconnecting')).toEqual([]);

      // When it drops over a full slide
      await socket.restore();
      await expect(reconnectingBanner(page)).toHaveCount(0);
      // Only an upgraded connection can be dropped again.
      await socket.upgraded();
      await session.command({ cmd: 'start' });
      await expectImageLoaded(page.getByRole('img', { name: ALT }));
      await socket.drop();

      // Then
      await expect(reconnectingBanner(page)).toBeVisible();
      await expectUncut(reconnectingBanner(page));
      await expectNoScroll(page);
      expect(await coveredBy(page, '.bigscreen__reconnecting')).toEqual([]);
    });
  });
}

test.describe('Big screen with a long title in words @TEST', () => {
  let session: HostedSession;

  test.afterEach(() => session.close());

  test('lobby shows the whole title at every size', async ({ page, request, baseURL }) => {
    // Given
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: WORDY_TITLE,
      slideTitles: ['Welcome'],
    });
    await page.goto(session.screenPath);
    const title = page.locator('.bigscreen__title');
    await expect(title).toHaveText(WORDY_TITLE);

    for (const viewport of VIEWPORTS) {
      // When
      await page.setViewportSize(viewport);

      // Then
      await expectUncut(title);
      const { hidden, line } = await title.evaluate((node) => ({
        hidden: node.scrollHeight - node.clientHeight,
        line: Number.parseFloat(getComputedStyle(node).lineHeight),
      }));
      // A clamped line hides a whole line; a pixel or two is rounding of the glyphs.
      expect(hidden, `${viewport.width}x${viewport.height}`).toBeLessThan(line / 2);
    }
  });
});

test.describe('Big screen in a portrait window @TEST', () => {
  test.use({ viewport: PORTRAIT });

  let session: HostedSession;

  test.beforeEach(async ({ page, request, baseURL }) => {
    session = await longSession(page, request, baseURL);
  });

  test.afterEach(() => session.close());

  test('code stays on one line and nothing scrolls sideways', async ({ page }) => {
    // Given
    await joinMany(session.api.baseURL, session.code, 41);

    // When
    await page.goto(session.screenPath);

    // Then
    await expect(names(page)).toHaveCount(40);
    await expectCodeOnOneLine(page, session.code);
    await expectTextSizes(page);
    await expectNoScroll(page);
    await expectUncut(join(page));

    // When
    await session.command({ cmd: 'start' });

    // Then
    await expectImageLoaded(page.getByRole('img', { name: ALT }));
    await expectCodeOnOneLine(page, session.code);
    await expectTextSizes(page);
    await expectNoScroll(page);
  });
});
