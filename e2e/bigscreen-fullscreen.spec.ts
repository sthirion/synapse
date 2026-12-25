import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  BLACK,
  bigScreenHeading,
  expectBigScreenState,
  expectTextSizes,
  FULL_HD,
  fullScreenButton,
  isFullScreen,
  prepareScreen,
  reconnectingBanner,
  SCREEN_KINDS,
  screenTitle,
} from './support/bigscreen';
import { focusedContrast } from './support/accessibility';
import { hostSession, tapLiveSocket, type HostedSession } from './support/live';

const REFUSAL = "Full screen is not available. Use your browser's own full-screen mode.";
const BLANKED = 'The host has blanked the screen';
const HIDE_MS = 3000;
/** Small enough that a size which only scaled would fall under 16 px. */
const SMALL = { width: 640, height: 360 };

const button = (page: Page, name: 'Full screen' | 'Exit full screen') =>
  page.getByRole('button', { name, exact: true });

/** The next `requestFullscreen` calls are rejected while `window.refuseFullScreen` is set. */
async function refuseFullScreen(page: Page) {
  await page.addInitScript(() => {
    const seen = window as Window & { refuseFullScreen?: boolean };
    seen.refuseFullScreen = true;
    const request = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (options) {
      return seen.refuseFullScreen
        ? Promise.reject(new TypeError('Refused.'))
        : request.call(this, options);
    };
  });
}

/** Tab reaches the only control of the blank screen; its outline and text stand out from black. */
async function expectVisibleOnBlack(page: Page) {
  // A click at the top left drops the focus and makes the next Tab start from there.
  await page.mouse.click(5, 5);
  await page.keyboard.press('Tab');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('body')).toHaveCSS('background-color', BLACK);
    await expect(page.getByRole('main')).toHaveCSS('background-color', BLACK);
    await expect(fullScreenButton(page)).toBeFocused();
    const focus = await focusedContrast(page);
    expect(focus.visible, scheme).toBe(true);
    expect(focus.outline, `${scheme} outline`).toBeGreaterThanOrEqual(3);
    expect(focus.text, `${scheme} text`).toBeGreaterThanOrEqual(4.5);
  }
}

test.describe('Full screen on the big screen @TEST', () => {
  test.use({ viewport: FULL_HD });

  let session: HostedSession;

  test.beforeEach(async ({ page, request, baseURL }) => {
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: 'Team quiz',
      slideTitles: ['Welcome', 'Agenda'],
    });
  });

  test.afterEach(() => session.close());

  for (const kind of SCREEN_KINDS) {
    test(`${kind} screen enters and leaves full screen by keyboard and mouse`, async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      await page.goto(path);
      await expect(bigScreenHeading(page)).toHaveText('Team quiz');
      await page.keyboard.press('Tab');
      await expect(button(page, 'Full screen')).toBeFocused();

      // When
      await page.keyboard.press('Enter');

      // Then
      await expect(button(page, 'Exit full screen')).toBeVisible();
      expect(await isFullScreen(page)).toBe(true);

      // When
      await page.keyboard.press('Space');

      // Then
      await expect(button(page, 'Full screen')).toBeVisible();
      expect(await isFullScreen(page)).toBe(false);

      // When the browser leaves full screen itself, as Escape does
      await button(page, 'Full screen').click();
      await expect(button(page, 'Exit full screen')).toBeVisible();
      await page.evaluate(() => document.exitFullscreen());

      // Then
      await expect(button(page, 'Full screen')).toBeVisible();
      expect(await isFullScreen(page)).toBe(false);
    });

    test(`${kind} screen stays full screen through moves, blank and a lost connection`, async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      const socket = await tapLiveSocket(page);
      await page.goto(path);
      await socket.upgraded();
      await button(page, 'Full screen').click();
      await expect(button(page, 'Exit full screen')).toBeVisible();
      expect(await isFullScreen(page)).toBe(true);

      for (const [command, heading] of [
        [{ cmd: 'start' }, 'Welcome'],
        [{ cmd: 'next' }, 'Agenda'],
      ] as const) {
        // When
        await session.command(command);

        // Then
        await expect(screenTitle(page, heading)).toBeVisible();
        expect(await isFullScreen(page)).toBe(true);
      }

      // When
      await session.command({ cmd: 'setBlank', blank: true });

      // Then
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);
      expect(await isFullScreen(page)).toBe(true);

      // When
      await session.command({ cmd: 'setBlank', blank: false });
      await expect(screenTitle(page, 'Agenda')).toBeVisible();
      await socket.drop();

      // Then
      await expect(reconnectingBanner(page)).toBeVisible();
      expect(await isFullScreen(page)).toBe(true);

      // When
      await socket.restore();

      // Then
      await expect(reconnectingBanner(page)).toHaveCount(0);
      expect(await isFullScreen(page)).toBe(true);
    });

    test(`${kind} screen hides the button and the pointer after 3 seconds`, async ({
      page: host,
      newClientContext,
    }) => {
      // Given a blank screen in full screen, with the clock in the test's hand
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      await page.clock.install();
      await page.goto(path);
      await expect(bigScreenHeading(page)).toHaveText('Team quiz');
      await session.command({ cmd: 'setBlank', blank: true });
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);
      await button(page, 'Full screen').click();
      // The label, not `fullscreenElement`: the page starts counting at `fullscreenchange`, which the
      // browser sends later.
      await expect(button(page, 'Exit full screen')).toBeVisible();
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 10_000);
      await page.keyboard.press('Shift');

      // When
      await page.clock.runFor(HIDE_MS - 1);

      // Then
      await expect(button(page, 'Exit full screen')).toBeVisible();

      // When
      await page.clock.runFor(1);

      // Then: nothing but black, for the eye and for a screen reader
      await expect(fullScreenButton(page)).toHaveCount(0);
      await expect(page.getByRole('main')).toHaveCSS('cursor', 'none');

      // When
      await page.mouse.move(200, 200);

      // Then
      await expect(button(page, 'Exit full screen')).toBeVisible();
      await expect(page.getByRole('main')).not.toHaveCSS('cursor', 'none');

      // When
      await page.clock.runFor(HIDE_MS);
      await expect(fullScreenButton(page)).toHaveCount(0);
      await page.keyboard.press('Shift');

      // Then
      await expect(button(page, 'Exit full screen')).toBeVisible();
    });

    test(`${kind} screen keeps the button visible and focusable on the black screen`, async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      await page.goto(path);
      await expect(bigScreenHeading(page)).toHaveText('Team quiz');

      // When
      await session.command({ cmd: 'setBlank', blank: true });

      // Then
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);
      await expectVisibleOnBlack(page);
      await expectBigScreenState(page, { blank: true });
    });

    test(`${kind} screen says when the browser refuses full screen`, async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      await refuseFullScreen(page);
      await page.goto(path);
      await expect(bigScreenHeading(page)).toHaveText('Team quiz');

      // When
      await button(page, 'Full screen').click();

      // Then
      await expect(page.getByRole('alert')).toHaveText(REFUSAL);
      await expectBigScreenState(page);

      // When
      await session.command({ cmd: 'setBlank', blank: true });

      // Then
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);
      await expect(page.getByRole('alert')).toHaveText(REFUSAL);
      await expectVisibleOnBlack(page);
      await expectBigScreenState(page, { blank: true });

      // When the next attempt succeeds
      await page.evaluate(() => {
        (window as Window & { refuseFullScreen?: boolean }).refuseFullScreen = false;
      });
      await button(page, 'Full screen').click();

      // Then
      await expect(button(page, 'Exit full screen')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }

  test('button, alert and "Reconnecting..." stay at 16 px in a small window', async ({ page }) => {
    // Given
    await page.setViewportSize(SMALL);
    await refuseFullScreen(page);
    const socket = await tapLiveSocket(page);
    await page.goto(session.screenPath);
    await socket.upgraded();
    await expect(bigScreenHeading(page)).toHaveText('Team quiz');

    // When
    await button(page, 'Full screen').click();
    await socket.drop();

    // Then
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(reconnectingBanner(page)).toBeVisible();
    for (const element of [
      button(page, 'Full screen'),
      page.getByRole('alert'),
      reconnectingBanner(page),
    ]) {
      await expect(element).toHaveCSS('font-size', '16px');
    }
    await expectTextSizes(page);
  });

  test('browser without full screen shows no button', async ({ page }) => {
    // Given
    await page.addInitScript(() => {
      Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false });
    });

    // When
    await page.goto(session.screenPath);

    // Then
    await expect(bigScreenHeading(page)).toHaveText('Team quiz');
    await expect(fullScreenButton(page)).toHaveCount(0);
  });
});
