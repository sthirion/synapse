import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  BLACK,
  bigScreenHeading,
  expectBigScreenState,
  expectUncut,
  FULL_HD,
  groupedCode,
  joinMany,
  prepareScreen,
  qrCode,
  reconnectingBanner,
  SCREEN_KINDS,
  screenTitle,
  wideNickname,
} from './support/bigscreen';
import { hostSession, joinByApi, tapLiveSocket, type HostedSession } from './support/live';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';

const ALT = 'A red square';
const IMAGE_ROUTE = '**/api/live/sessions/*/images/*';
const BODY = 'Three questions, one after another.';
const OUT_OF_DATE = 'This page is out of date. Reload it to continue.';
const BLANKED = 'The host has blanked the screen';

const main = (page: Page) => page.getByRole('main');
const text = (page: Page, value: string) => main(page).getByText(value, { exact: true });

async function expectJoinArea(page: Page, code: string, baseURL: string) {
  await expect(text(page, 'Join code')).toBeVisible();
  await expect(text(page, groupedCode(code))).toBeVisible();
  await expect(text(page, 'Join at')).toBeVisible();
  await expect(text(page, `${new URL(baseURL).host}/j/${code}`)).toBeVisible();
  await expect(qrCode(page)).toBeVisible();
}

async function expectNoJoinArea(page: Page, code: string) {
  await expect(main(page)).not.toContainText(groupedCode(code));
  await expect(main(page)).not.toContainText(`/j/${code}`);
  await expect(main(page)).not.toContainText('Joining is locked');
  await expect(qrCode(page)).toHaveCount(0);
}

test.use({ viewport: FULL_HD });

for (const kind of SCREEN_KINDS) {
  test.describe(`Following the session on the ${kind} screen @TEST`, () => {
    let session: HostedSession;

    test.beforeEach(async ({ page, request, baseURL }) => {
      session = await hostSession({
        context: page.context(),
        request,
        baseURL,
        title: 'Team quiz',
        slides: [
          { title: 'Welcome', body: BODY, notes: 'Only for the host.' },
          { title: 'Agenda' },
        ],
        image: { path: SQUARE_IMAGE, alt: ALT },
      });
    });

    test.afterEach(() => session.close());

    test('room sees how to join and who has joined', async ({ page: host, newClientContext }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      const { baseURL } = session.api;

      // When
      await page.goto(path);

      // Then: the empty lobby
      await expect(bigScreenHeading(page)).toHaveText('Team quiz');
      await expectJoinArea(page, session.code, baseURL);
      await expect(text(page, 'Waiting for people to join')).toBeVisible();
      await expect(qrCode(page).locator('rect')).toHaveAttribute('fill', '#ffffff');
      await expect(qrCode(page).locator('path')).toHaveAttribute('fill', '#000000');
      // The finder pattern starts after the quiet zone of 4 modules.
      await expect(qrCode(page).locator('path')).toHaveAttribute('d', /^M4 4h1v1h-1z/);
      await expectBigScreenState(page);

      // When
      const bob = await joinByApi(baseURL, session.code, 'Bob');
      await joinByApi(baseURL, session.code, '<b>Ada</b>');

      // Then: newest first, markup as text
      await expect(text(page, '2 participants')).toBeVisible();
      await expect(main(page).getByRole('listitem')).toHaveText(['<b>Ada</b>', 'Bob']);
      await expect(main(page).locator('li b')).toHaveCount(0);

      // When
      await session.command({ cmd: 'removeParticipant', participantId: bob });

      // Then
      await expect(text(page, '1 participant')).toBeVisible();
      await expect(main(page).getByRole('listitem')).toHaveText(['<b>Ada</b>']);

      // When
      await session.command({ cmd: 'setJoinLocked', locked: true });

      // Then
      await expect(text(page, 'Joining is locked')).toBeVisible();
      await expectJoinArea(page, session.code, baseURL);
      await expectBigScreenState(page);

      // When
      await session.command({ cmd: 'setBanner', visible: false });

      // Then
      await expectNoJoinArea(page, session.code);
      await expect(text(page, '1 participant')).toBeVisible();
      await expectBigScreenState(page);
    });

    test('room sees more than forty people as forty names and a count', async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      await page.goto(path);
      await expect(text(page, 'Waiting for people to join')).toBeVisible();

      // When
      await joinMany(session.api.baseURL, session.code, 41);

      // Then
      await expect(text(page, '41 participants')).toBeVisible();
      await expect(main(page).getByRole('listitem')).toHaveCount(40);
      await expect(main(page).getByRole('listitem').first()).toHaveText(wideNickname(41));
      await expect(text(page, wideNickname(1))).toHaveCount(0);
      await expect(text(page, 'and 1 more')).toBeVisible();
      await expect(main(page).getByRole('listitem').first()).toHaveCSS('text-overflow', 'ellipsis');
      await expect(main(page).getByRole('listitem').first()).toHaveCSS('white-space', 'nowrap');
      await expectBigScreenState(page);
    });

    test('room follows the slides, with and without the join banner', async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      await page.goto(path);
      await expect(bigScreenHeading(page)).toHaveText('Team quiz');

      // When
      await session.command({ cmd: 'start' });

      // Then
      await expect(screenTitle(page, 'Welcome')).toBeVisible();
      await expect(text(page, BODY)).toBeVisible();
      await expectImageLoaded(page.getByRole('img', { name: ALT }));
      await expect(page.getByRole('img', { name: ALT })).toHaveCSS('object-fit', 'contain');
      await expectJoinArea(page, session.code, session.api.baseURL);
      await expect(page.locator('.bigscreen__lobby')).toHaveCount(0);
      await expect(main(page)).not.toContainText('Only for the host.');
      await expect(main(page)).not.toContainText('Agenda');
      await expect(bigScreenHeading(page)).toHaveText('Team quiz');
      await expectBigScreenState(page);

      // When
      await session.command({ cmd: 'setBanner', visible: false });

      // Then
      await expectNoJoinArea(page, session.code);
      await expect(screenTitle(page, 'Welcome')).toBeVisible();
      await expectBigScreenState(page);

      // When
      await session.command({ cmd: 'next' });

      // Then
      await expect(screenTitle(page, 'Agenda')).toBeVisible();
      await expect(main(page)).not.toContainText(BODY);
    });

    test('image that fails shows its text and is asked for again', async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      const socket = await tapLiveSocket(page);
      await page.route(IMAGE_ROUTE, (route) => route.abort());
      await page.goto(path);
      await socket.upgraded();

      // When
      await session.command({ cmd: 'start' });

      // Then
      await expect(text(page, ALT)).toBeVisible();
      await expect(page.locator('.live-slide img')).toHaveCount(0);
      await expect(screenTitle(page, 'Welcome')).toBeVisible();
      await expect(text(page, BODY)).toBeVisible();
      await expectBigScreenState(page);

      // When the connection drops and returns
      await socket.drop();
      await expect(reconnectingBanner(page)).toBeVisible();
      await page.unroute(IMAGE_ROUTE);
      await socket.restore();

      // Then
      await expectImageLoaded(page.getByRole('img', { name: ALT }));
    });

    test('room sees the countdown until the time is up', async ({
      page: host,
      newClientContext,
    }) => {
      // Given the content type takes no answers, so the state is made from a real one
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      const socket = await tapLiveSocket(page);
      await page.goto(path);
      await socket.upgraded();
      await session.command({ cmd: 'start' });
      await socket.received({ status: 'live' });
      await expect(screenTitle(page, 'Welcome')).toBeVisible();
      await session.command({ cmd: 'setJoinLocked', locked: true });
      await socket.received({ joinLocked: true });

      // When
      socket.deliver(({ serverNow }) => ({ phase: 'open', deadline: serverNow + 65_000 }));

      // Then
      await expect(main(page).getByText(/^1:0\d$/)).toBeVisible();
      await expect(page.getByTestId('countdown-announcer')).toHaveText('');
      await expectBigScreenState(page);

      // When
      socket.deliver(({ serverNow }) => ({ phase: 'open', deadline: serverNow - 1000 }));

      // Then
      await expect(text(page, '0:00')).toBeVisible();
      await expect(text(page, 'Time is up')).toBeVisible();
      await expect(text(page, 'Joining is locked')).toBeVisible();
      await expectUncut(page.locator('.live-countdown'));
      await expectUncut(page.locator('.bigscreen__join > *'));
      await expect(page.getByTestId('countdown-announcer')).toHaveText('');
      await expectBigScreenState(page);

      // When the display is smaller
      await page.setViewportSize({ width: 1280, height: 720 });

      // Then
      await expectUncut(page.locator('.live-countdown'));
      await expectUncut(page.locator('.bigscreen__join > *'));

      // When
      socket.deliver(() => ({ phase: 'closed', deadline: null }));

      // Then
      await expect(page.locator('.live-countdown')).toHaveCount(0);
    });

    test('room keeps the last slide while the connection is lost', async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      const socket = await tapLiveSocket(page);
      await page.goto(path);
      await socket.upgraded();
      await session.command({ cmd: 'start' });
      await expect(screenTitle(page, 'Welcome')).toBeVisible();

      // When
      await socket.drop();

      // Then
      await expect(reconnectingBanner(page)).toBeVisible();
      await expect(screenTitle(page, 'Welcome')).toBeVisible();
      await expectBigScreenState(page);

      // When
      await session.command({ cmd: 'next' });
      await socket.restore();

      // Then
      await expect(screenTitle(page, 'Agenda')).toBeVisible();
      await expect(reconnectingBanner(page)).toHaveCount(0);
    });

    test('blank screen stays black through a lost connection', async ({
      page: host,
      newClientContext,
    }) => {
      // Given a blank lobby
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      const socket = await tapLiveSocket(page);
      await page.goto(path);
      await socket.upgraded();
      await session.command({ cmd: 'setBlank', blank: true });
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);
      await expect(page.locator('body')).toHaveCSS('background-color', BLACK);
      await expectNoJoinArea(page, session.code);
      await session.command({ cmd: 'start' });
      await socket.received({ status: 'live', blank: true });

      // When: the new attempt to connect shows that the page has noticed
      const retried = page.waitForRequest(/\/socket\.io\//);
      await socket.drop();
      await retried;

      // Then
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);
      await expect(main(page)).not.toContainText('Reconnecting...');
      await expect(page.locator('.live-slide')).toHaveCount(0);

      // When the host moves on and the network returns
      await session.command({ cmd: 'next' });
      await socket.restore();
      // The reconnect's first `state` may come by polling; a later one comes over the WebSocket.
      await socket.upgraded();
      await session.command({ cmd: 'setJoinLocked', locked: true });
      await socket.received({ blank: true, joinLocked: true, slide: { id: session.slideIds[1] } });

      // Then
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);
      await expect(page.locator('.live-slide')).toHaveCount(0);

      // When
      await session.command({ cmd: 'setBlank', blank: false });

      // Then
      await expect(screenTitle(page, 'Agenda')).toBeVisible();
    });

    test('slide type the app does not know asks for a reload, also while blank', async ({
      page: host,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, host, newClientContext);
      const socket = await tapLiveSocket(page);
      await page.goto(path);
      await socket.upgraded();
      await session.command({ cmd: 'start' });
      await session.command({ cmd: 'setBlank', blank: true });
      await socket.received({ status: 'live', blank: true });
      await expect(bigScreenHeading(page)).toHaveText(BLANKED);

      // When
      socket.deliver((state) => ({
        slide: { ...(state.slide as Record<string, unknown>), type: 'from-a-newer-server' },
      }));

      // Then
      await expect(page.getByRole('alert')).toHaveText(OUT_OF_DATE);
      await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
      await expect(page.locator('.bigscreen__blank')).toHaveCount(0);
      await expectBigScreenState(page);
    });
  });
}
