import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { tabTo, expectVisibleFocus } from './support/keyboard';
import { PHONE } from './support/layout';
import { hostSession, joinThroughUi, tapLiveSocket, type HostedSession } from './support/live';
import { expectPhoneReady, LONG_NICKNAME, LONG_SLIDE_TITLE, LONG_TITLE } from './support/phone';

test.use({ viewport: PHONE });

const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const banner = (page: Page) => page.locator('.live-banner');
const announcer = (page: Page) => page.getByTestId('announcer');

let session: HostedSession;

test.beforeEach(async ({ newClientContext, request, baseURL }) => {
  session = await hostSession({
    context: await newClientContext(),
    request,
    baseURL,
    title: LONG_TITLE,
    slideTitles: [LONG_SLIDE_TITLE, 'Second slide'],
  });
});

test.afterEach(() => session.close());

test.describe('Follow a session on a 320 px phone @TEST', () => {
  test('participant sees the lobby and then the slide the host shows', async ({ page }) => {
    // Given
    await joinThroughUi(page, session.code, LONG_NICKNAME);

    // Then
    await expect(page.getByText("You're in")).toBeVisible();
    await expect(page.getByText(LONG_NICKNAME, { exact: true })).toBeVisible();
    await expect(page.getByText('Waiting for the host to start.')).toBeVisible();
    await expect(heading(page, LONG_TITLE)).toBeVisible();
    await expect(page).toHaveTitle(`${LONG_TITLE} - Synapse`);
    await expectPhoneReady(page);

    // When
    await session.command({ cmd: 'start' });

    // Then
    await expect(page.getByText('Look at the screen')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: LONG_SLIDE_TITLE })).toBeVisible();
    await expect(announcer(page)).toHaveText(`Slide 1 of 2: ${LONG_SLIDE_TITLE}`);
    await expectPhoneReady(page);

    // When the participant opens the link again
    await page.goto(`/j/${session.code}`);

    // Then
    await expect(page).toHaveURL(new RegExp(`/live/${session.sessionId}$`));
    await expect(page.getByRole('heading', { level: 2, name: LONG_SLIDE_TITLE })).toBeVisible();
  });

  test('participant sees the countdown and answer states of a slide', async ({ page }) => {
    // Given the content type takes no answers, so these states are made from a real one
    const socket = await tapLiveSocket(page);
    await joinThroughUi(page, session.code, LONG_NICKNAME);
    await socket.upgraded();
    await session.command({ cmd: 'start' });
    await socket.received({ status: 'live' });
    const answered = { response: { choice: 1 } };

    // When
    socket.deliver(({ serverNow }) => ({ phase: 'open', deadline: serverNow + 65_000 }));

    // Then
    await expect(page.getByText('Time left')).toBeVisible();
    await expect(page.getByText(/^1:0\d$/)).toBeVisible();
    await expectPhoneReady(page);

    // When
    socket.deliver(({ me }) => ({ phase: 'open', me: { ...me, ...answered } }));

    // Then
    await expect(page.getByText('Answer received')).toBeVisible();
    await expectPhoneReady(page);

    // When
    socket.deliver(({ serverNow }) => ({ phase: 'open', deadline: serverNow }));

    // Then
    await expect(page.getByText('0:00')).toBeVisible();
    await expect(page.locator('.live-countdown').getByText('Time is up')).toBeVisible();
    await expect(page.getByTestId('countdown-announcer')).toHaveText('Time is up');
    await expectPhoneReady(page);

    // When
    socket.deliver(({ me }) => ({ phase: 'closed', me: { ...me, ...answered } }));

    // Then
    await expect(
      page.locator('p:not([role="status"])', { hasText: 'Answers are closed' }),
    ).toBeVisible();
    await expect(page.getByText('Answer received')).toBeVisible();
    await expect(page.getByText('Time left')).toHaveCount(0);
    await expectPhoneReady(page);

    // When
    socket.deliver(() => ({ phase: 'results' }));

    // Then
    await expect(
      page.locator('p:not([role="status"])', { hasText: 'Results are in' }),
    ).toBeVisible();
    await expectPhoneReady(page);
  });

  test('participant keeps the slide while reconnecting and gets the current one back', async ({
    page,
  }) => {
    // Given
    const socket = await tapLiveSocket(page);
    await joinThroughUi(page, session.code, LONG_NICKNAME);
    await socket.upgraded();
    await session.command({ cmd: 'start' });
    await socket.received({ status: 'live' });

    // When
    await socket.drop();

    // Then
    await expect(banner(page)).toHaveText('Reconnecting...');
    await expect(announcer(page)).toHaveText('Reconnecting...');
    await expect(page.getByRole('heading', { level: 2, name: LONG_SLIDE_TITLE })).toBeVisible();
    await expectPhoneReady(page);

    // When the host moves on and the network returns
    await session.command({ cmd: 'next' });
    await socket.restore();

    // Then
    await expect(page.getByRole('heading', { level: 2, name: 'Second slide' })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await expect(announcer(page)).toHaveText('Connected again. Slide 2 of 2: Second slide');
  });

  test('participant is told the page is out of date and can reload with the keyboard', async ({
    page,
  }) => {
    // Given
    const socket = await tapLiveSocket(page);
    await joinThroughUi(page, session.code, LONG_NICKNAME);
    await socket.upgraded();
    await session.command({ cmd: 'start' });
    await socket.received({ status: 'live' });

    // When
    socket.deliver(() => ({ addedByANewerServer: true }));

    // Then
    await expect(banner(page).getByRole('alert')).toHaveText(
      'This page is out of date. Reload it to continue.',
    );
    await expect(page.getByRole('heading', { level: 2, name: LONG_SLIDE_TITLE })).toBeVisible();
    await expectPhoneReady(page);

    // When
    await tabTo(page, page.getByRole('button', { name: 'Reload' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByRole('heading', { level: 2, name: LONG_SLIDE_TITLE })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('participant removed by the host sees only that and stays removed', async ({ page }) => {
    // Given
    const participantId = await joinThroughUi(page, session.code, LONG_NICKNAME);
    await expect(page.getByText("You're in")).toBeVisible();

    // When
    await session.command({ cmd: 'removeParticipant', participantId });

    // Then
    await expect(heading(page, 'You were removed from this session')).toBeFocused();
    await expect(page.getByText("You're in")).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    await expectPhoneReady(page);

    // When the host restores the participant, who reloads
    await session.command({ cmd: 'restoreParticipant', participantId });
    await page.reload();

    // Then
    await expect(page.getByText("You're in")).toBeVisible();
  });

  test('participant of an ended session can join another with the keyboard', async ({ page }) => {
    // Given
    await joinThroughUi(page, session.code, LONG_NICKNAME);
    await expect(page.getByText("You're in")).toBeVisible();

    // When
    await session.command({ cmd: 'end' });

    // Then
    const ended = heading(page, 'This session has ended');
    await expect(ended).toBeFocused();
    await expect(banner(page)).toHaveCount(0);
    await expectPhoneReady(page);

    // When
    const another = page.getByRole('link', { name: 'Join another session' });
    await page.keyboard.press('Tab');

    // Then
    await expectVisibleFocus(another);

    // When
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(/\/join$/);
  });
});

test.describe('Open a session page without a connection @TEST', () => {
  test('visitor sees connecting, then reconnecting after a failed attempt', async ({ page }) => {
    // Given the handshake gets no answer
    await page.route(/\/socket\.io\//, () => {});

    // When
    await page.goto(`/live/${session.sessionId}`);

    // Then
    await expect(page.getByText('Connecting to the session...')).toBeVisible();
    await expect(heading(page, 'Live session')).toBeVisible();
    await expectPhoneReady(page);

    // When the next attempt fails
    await page.unrouteAll();
    await page.route(/\/socket\.io\//, (route) => route.abort());
    await page.reload();

    // Then
    await expect(banner(page)).toHaveText('Reconnecting...');
    await expect(page.getByText('Connecting to the session...')).toBeVisible();
    await expectPhoneReady(page);
  });

  test('visitor who never joined is offered to enter a code', async ({ page }) => {
    // When
    await page.goto(`/live/${randomUUID()}`);

    // Then
    await expect(heading(page, 'You have not joined this session')).toBeVisible();
    await expectPhoneReady(page);

    // When
    await tabTo(page, page.getByRole('link', { name: 'Enter a code' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(/\/join$/);
  });
});
