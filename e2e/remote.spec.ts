import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { control } from './support/editor';
import { PHONE } from './support/layout';
import { hostSession, tapLiveSocket, type HostedSession } from './support/live';
import { expectPhoneReady, LONG_SLIDE_TITLE, LONG_TITLE } from './support/phone';
import { announcer } from './support/sessions';

const MIN_REMOTE_BUTTON = 64;
const SLIDE_BUTTONS = ['Next', 'Previous', 'Close answers', 'Reveal results'];
const NOT_CONNECTED = 'Not connected, so nothing was sent.';

test.use({ viewport: PHONE });

// Not the announcer, which can hold the same text.
const text = (page: Page, value: string) =>
  page.locator('main p:not([role="status"])').getByText(value, { exact: true });
const slideTitle = (page: Page, name: string) =>
  page.getByRole('heading', { level: 2, name, exact: true });

/** The state has the layout of a phone page, and its control buttons are at least 64 px high. */
async function expectRemoteReady(page: Page, buttons: readonly string[]): Promise<void> {
  await expectPhoneReady(page);
  for (const name of buttons) {
    const box = await control(page, name).boundingBox();
    expect(box?.height ?? 0, name).toBeGreaterThanOrEqual(MIN_REMOTE_BUTTON);
  }
}

/** Visible as the page stands, without scrolling to it. */
async function expectAboveTheFold(page: Page, name: string): Promise<void> {
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const box = await control(page, name).boundingBox();
  expect((box?.y ?? PHONE.height) + (box?.height ?? 0), name).toBeLessThanOrEqual(PHONE.height);
}

let session: HostedSession;

test.beforeEach(async ({ page, request, baseURL }) => {
  session = await hostSession({
    context: page.context(),
    request,
    baseURL,
    title: LONG_TITLE,
    slides: [
      { title: LONG_SLIDE_TITLE, notes: 'Only for the presenter view.' },
      { title: '', body: 'A slide with only a body.' },
      { title: 'Last one' },
    ],
  });
});

test.afterEach(() => session.close());

test.describe('Phone remote at 320 by 568 px @TEST', () => {
  test('host runs the session from the lobby to the last slide', async ({ page }) => {
    // Given
    await page.goto(session.remotePath);

    // Then: the lobby
    await expect(page).toHaveTitle(`Remote: ${LONG_TITLE} - Synapse`);
    await expect(text(page, 'Waiting to start')).toBeVisible();
    await expect(text(page, 'Participants: 0')).toBeVisible();
    await expect(control(page, 'Next')).toHaveCount(0);
    await expectRemoteReady(page, ['Start']);

    // When
    await control(page, 'Start').click();

    // Then
    await expect(text(page, 'Slide 1 of 3')).toBeVisible();
    await expect(announcer(page)).toHaveText(`Slide 1 of 3: ${LONG_SLIDE_TITLE}`);

    // When the remote is opened on a slide (pressing "Start" may have scrolled the lobby)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.reload();

    // Then: the first slide, with the buttons above its long title
    await expect(slideTitle(page, LONG_SLIDE_TITLE)).toBeVisible();
    await expect(control(page, 'Previous')).toHaveAttribute('aria-disabled', 'true');
    await expectAboveTheFold(page, 'Next');
    await expectAboveTheFold(page, 'Previous');
    await expectRemoteReady(page, SLIDE_BUTTONS);
    await expect(page.getByText('Only for the presenter view.')).toHaveCount(0);
    for (const name of ['End session', 'Copy display link']) {
      await expect(control(page, name)).toHaveCount(0);
    }
    await expect(page.getByRole('heading', { name: 'Participants' })).toHaveCount(0);

    // When
    await control(page, 'Next').click();

    // Then
    await expect(text(page, 'Slide 2 of 3')).toBeVisible();
    await expect(slideTitle(page, 'Untitled slide')).toBeVisible();
    await expectRemoteReady(page, SLIDE_BUTTONS);

    // When
    await control(page, 'Next').click();

    // Then: the last slide
    await expect(text(page, 'Slide 3 of 3')).toBeVisible();
    await expect(control(page, 'Next')).toHaveAttribute('aria-disabled', 'true');
    await expectRemoteReady(page, SLIDE_BUTTONS);

    // When
    await control(page, 'Previous').click();

    // Then
    await expect(text(page, 'Slide 2 of 3')).toBeVisible();
  });

  test('host follows the answer states, a lost connection and the end', async ({ page }) => {
    // Given the content type takes no answers, so these states are made from a real one
    const socket = await tapLiveSocket(page);
    await page.goto(session.remotePath);
    await socket.upgraded();
    await session.command({ cmd: 'start' });
    await socket.received({ status: 'live' });

    for (const [phase, label] of [
      ['open', 'Answers are open'],
      ['closed', 'Answers are closed'],
      ['results', 'Results are in'],
    ] as const) {
      // When
      socket.deliver(() => ({ phase }));

      // Then
      await expect(page.locator('p:not([role="status"])', { hasText: label })).toBeVisible();
      await expect(text(page, 'Answers: 0')).toBeVisible();
      await expectRemoteReady(page, SLIDE_BUTTONS);
    }

    // When
    await socket.drop();
    const banner = page.locator('.live-banner').filter({ hasText: 'Reconnecting...' });
    await expect(banner).toBeVisible();
    await control(page, 'Next').click();

    // Then
    await expect(page.getByRole('alert').filter({ hasText: NOT_CONNECTED })).toBeVisible();
    await expect(text(page, 'Slide 1 of 3')).toBeVisible();
    await expectRemoteReady(page, SLIDE_BUTTONS);

    // When the network returns and the session is ended from the host's other device
    await socket.restore();
    await expect(banner).toHaveCount(0);
    await session.command({ cmd: 'end' });

    // Then
    await expect(
      page.getByRole('heading', { level: 1, name: 'This session has ended' }),
    ).toBeFocused();
    await expectPhoneReady(page);
  });

  test('host sees that the remote is connecting', async ({ page }) => {
    // Given the handshake gets no answer
    await page.route(/\/socket\.io\//, () => {});

    // When
    await page.goto(session.remotePath);

    // Then
    await expect(text(page, 'Connecting to the session...')).toBeVisible();
    await expectPhoneReady(page);
  });
});
