import { randomBytes, randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import {
  bigScreenHeading,
  expectBigScreenState,
  FULL_HD,
  groupedCode,
  prepareScreen,
  prepareVenue,
  qrCode,
  SCREEN_KINDS,
} from './support/bigscreen';
import { hostSession, joinByApi, type HostedSession } from './support/live';
import { sendJson } from './support/workspace-mocks';

const EXCHANGE = '**/api/live/display';
const SOCKET_IO = /\/socket\.io\//;
const BROKEN = 'This display link does not work';
const BROKEN_TEXT =
  'The session has ended or the host made a new link. Ask the host for the current link.';
const LIMITED = 'Too many attempts. Wait a minute and try again.';
const FAILED = 'We could not open the big screen.';
const REFUSED = 'You cannot open this big screen';
const ENDED = 'This session has ended';
/** Far beyond the longest wait between two reconnection attempts. */
const RECONNECT_WINDOW_MS = 120_000;

/** A token of the right shape that the server never issued. */
const unknownToken = () => randomBytes(32).toString('base64url');

const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const text = (page: Page, value: string) => page.getByText(value, { exact: true });

/** Holds the answers of a route until `release` is called. */
async function hold(page: Page, url: string | RegExp) {
  const held: Route[] = [];
  const keep = (route: Route) => void held.push(route);
  await page.route(url, keep);
  return {
    release: async (answer: (route: Route) => Promise<void> = (route) => route.continue()) => {
      await expect.poll(() => held.length).toBeGreaterThan(0);
      for (const route of held.splice(0)) await answer(route);
      // Only after the answers: removing the handler first would let the held requests through.
      await page.unroute(url, keep);
    },
  };
}

function countRequests(page: Page, part: string): () => number {
  let count = 0;
  page.on('request', (sent) => {
    if (sent.url().includes(part)) count += 1;
  });
  return () => count;
}

/** AC-3: nothing of the session is left on a final screen. */
async function expectNothingOfTheSession(page: Page, session: HostedSession, nickname: string) {
  const main = page.getByRole('main');
  await expect(main).not.toContainText(groupedCode(session.code));
  await expect(main).not.toContainText(session.code);
  await expect(main).not.toContainText(nickname);
  await expect(main).not.toContainText('Reconnecting...');
  await expect(qrCode(page)).toHaveCount(0);
  await expect(page.locator('.live-slide, .bigscreen__lobby, .bigscreen__blank')).toHaveCount(0);
}

test.use({ viewport: FULL_HD });

test.describe('Opening the big screen @TEST', () => {
  let session: HostedSession;

  test.beforeEach(async ({ page, request, baseURL }) => {
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: 'Team quiz',
      slideTitles: ['Welcome'],
    });
  });

  test.afterEach(() => session.close());

  test('host opens the big screen without header, navigation or a workspace request', async ({
    page,
  }) => {
    // Given
    const workspaceRequests = countRequests(page, '/api/workspaces');

    // When the workspace id in the address is not even one
    await page.goto(session.screenPath.replace(session.workspace.id, 'not-a-workspace'));

    // Then
    await expect(heading(page, 'Team quiz')).toBeVisible();
    await expect(text(page, groupedCode(session.code))).toBeVisible();
    await expect(page).toHaveTitle('Team quiz - Big screen - Synapse');
    await expect(page.getByRole('banner')).toHaveCount(0);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    expect(workspaceRequests()).toBe(0);
    await expectBigScreenState(page);
  });

  test('signed-out host signs in and returns to the big screen', async ({ newClientContext }) => {
    // Given
    const page = await (await newClientContext()).newPage();

    // When
    await page.goto(session.screenPath);

    // Then
    await expect(page).toHaveURL(
      (url) => url.pathname === '/signin' && url.searchParams.get('next') === session.screenPath,
    );

    // When
    await page.getByLabel('Email').fill(session.host.email);
    await page.getByLabel('Password', { exact: true }).fill(session.host.password);
    await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();

    // Then
    await expect(page).toHaveURL(new RegExp(`${session.screenPath}$`));
    await expect(heading(page, 'Team quiz')).toBeVisible();
  });

  test('another host cannot open the big screen', async ({ request, newClientContext }) => {
    // Given
    const stranger = await (await newClientContext()).newPage();
    await createSignedInHost(stranger, request);

    // When
    await stranger.goto(session.screenPath);

    // Then
    await expect(heading(stranger, REFUSED)).toBeFocused();
    await expect(
      text(
        stranger,
        'Only the host who started this session can open it here. On another PC, use a display link.',
      ),
    ).toBeVisible();
    await expect(stranger.getByRole('link', { name: 'Go to your workspaces' })).toHaveAttribute(
      'href',
      '/w',
    );
    await expectNothingOfTheSession(stranger, session, 'Team quiz');
    await expectBigScreenState(stranger);
  });

  test('session id that is no UUID is refused without a connection', async ({ page }) => {
    // Given
    const sockets = countRequests(page, '/socket.io/');

    // When
    await page.goto(`/w/${session.workspace.id}/s/not-a-session/screen`);

    // Then
    await expect(heading(page, REFUSED)).toBeVisible();
    await expectBigScreenState(page);
    expect(sockets()).toBe(0);
  });

  test('host page shows its sign-in check while it runs and when it fails', async ({ page }) => {
    // Given
    const check = await hold(page, '**/api/me');

    // When
    await page.goto(session.screenPath);

    // Then
    await expect(heading(page, 'Loading...')).toBeVisible();
    await expectBigScreenState(page);

    // When the check keeps failing
    await page.route('**/api/me', (route) =>
      sendJson(route, 500, { error: { code: 'internal_error', message: 'Mocked answer.' } }),
    );
    await check.release((route) =>
      sendJson(route, 500, { error: { code: 'internal_error', message: 'Mocked answer.' } }),
    );

    // Then
    await expect(bigScreenHeading(page)).toHaveText('We could not check your session.');
    await expectBigScreenState(page);
  });

  test('venue PC opens a display link without an account and can reload it', async ({
    newClientContext,
  }) => {
    // Given
    const { page, path } = await prepareVenue(session, newClientContext);
    const token = path.split('/').at(-1) ?? '';
    const exchanges = countRequests(page, '/api/live/display');
    const exchange = await hold(page, EXCHANGE);

    // When
    await page.goto(path);

    // Then
    await expect(heading(page, 'Opening the big screen...')).toBeVisible();
    await expectBigScreenState(page);

    // When
    await exchange.release();

    // Then
    await expect(heading(page, 'Team quiz')).toBeVisible();
    await expect(text(page, groupedCode(session.code))).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page).toHaveTitle('Team quiz - Big screen - Synapse');
    expect(await page.content()).not.toContain(token);
    expect(
      await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])),
    ).not.toContain(token);
    expect(exchanges()).toBe(1);

    // When
    await page.reload();

    // Then
    await expect(heading(page, 'Team quiz')).toBeVisible();
    expect(exchanges()).toBe(2);
  });

  test('replaced link takes over the open screen for good', async ({ newClientContext }) => {
    // Given
    const { page, path } = await prepareVenue(session, newClientContext);
    await joinByApi(session.api.baseURL, session.code, 'Ada');
    await page.clock.install();
    await page.goto(path);
    await expect(text(page, 'Ada')).toBeVisible();
    const sockets = countRequests(page, '/socket.io/');

    // When
    await session.createDisplayLink();

    // Then
    await expect(heading(page, BROKEN)).toBeFocused();
    await expect(text(page, BROKEN_TEXT)).toBeVisible();
    await expectNothingOfTheSession(page, session, 'Ada');
    const tried = sockets();
    await page.clock.runFor(RECONNECT_WINDOW_MS);
    await expectBigScreenState(page);
    expect(sockets()).toBe(tried);

    // When the replaced link is opened again
    await page.goto(path);

    // Then
    await expect(heading(page, BROKEN)).toBeVisible();
  });

  test('link that was never issued or has no token does not work', async ({ newClientContext }) => {
    // Given
    const page = await (await newClientContext()).newPage();
    const exchanges = countRequests(page, '/api/live/display');

    // When
    await page.goto('/display/abc');

    // Then
    await expect(heading(page, BROKEN)).toBeVisible();
    await expectBigScreenState(page);
    expect(exchanges()).toBe(0);

    // When
    await page.goto(`/display/${unknownToken()}`);

    // Then
    await expect(heading(page, BROKEN)).toBeVisible();
    await expect(text(page, BROKEN_TEXT)).toBeVisible();
    expect(exchanges()).toBe(1);
  });

  for (const [label, message, fail] of [
    [
      'too many attempts',
      LIMITED,
      (route: Route) =>
        sendJson(route, 429, { error: { code: 'rate_limited', message: 'Mocked answer.' } }),
    ],
    ['a network failure', FAILED, (route: Route) => route.abort()],
    [
      'a server error',
      FAILED,
      (route: Route) =>
        sendJson(route, 500, { error: { code: 'internal_error', message: 'Mocked answer.' } }),
    ],
  ] as const) {
    test(`display page after ${label} tries again only when asked`, async ({
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareVenue(session, newClientContext);
      const exchanges = countRequests(page, '/api/live/display');
      await page.route(EXCHANGE, fail);
      await page.goto(path);
      await expect(page.getByRole('alert')).toHaveText(message);
      await expectBigScreenState(page);

      // When the window gets the focus again
      await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('visibilitychange'));
        // A request sent by either event is reported before this frame's answer.
        return new Promise(requestAnimationFrame);
      });

      // Then
      expect(exchanges()).toBe(1);

      // When
      await page.unroute(EXCHANGE);
      await page.getByRole('button', { name: 'Try again' }).click();

      // Then
      await expect(heading(page, 'Team quiz')).toBeVisible();
      expect(exchanges()).toBe(2);
    });
  }

  for (const kind of SCREEN_KINDS) {
    test(`${kind} screen says when the session ends, also while blank`, async ({
      page: hostPage,
      newClientContext,
    }) => {
      // Given
      const { page, path } = await prepareScreen(kind, session, hostPage, newClientContext);
      await joinByApi(session.api.baseURL, session.code, 'Ada');
      await page.clock.install();
      await page.goto(path);
      await expect(text(page, 'Ada')).toBeVisible();
      await session.command({ cmd: 'setBlank', blank: true });
      await expect(bigScreenHeading(page)).toHaveText('The host has blanked the screen');
      const sockets = countRequests(page, '/socket.io/');

      // When
      await session.command({ cmd: 'end' });

      // Then
      await expect(heading(page, ENDED)).toBeFocused();
      await expectNothingOfTheSession(page, session, 'Ada');
      const tried = sockets();
      await page.clock.runFor(RECONNECT_WINDOW_MS);
      await expectBigScreenState(page);
      expect(sockets()).toBe(tried);
    });
  }

  test('screens opened after the end say so', async ({ page, newClientContext }) => {
    // Given
    const venue = await prepareVenue(session, newClientContext);
    await session.command({ cmd: 'end' });

    // When
    await page.goto(session.screenPath);
    await venue.page.goto(venue.path);

    // Then the handshake answers the host, and the exchange no longer knows the link
    await expect(heading(page, ENDED)).toBeVisible();
    await expect(heading(venue.page, BROKEN)).toBeVisible();
  });

  for (const kind of SCREEN_KINDS) {
    test(`${kind} screen says that it is connecting`, async ({
      page: hostPage,
      newClientContext,
    }) => {
      // Given the handshake gets no answer
      const { page, path } = await prepareScreen(kind, session, hostPage, newClientContext);
      await page.route(SOCKET_IO, () => {});

      // When
      await page.goto(path);

      // Then
      await expect(heading(page, 'Connecting to the session...')).toBeVisible();
      await expectBigScreenState(page);
    });
  }

  test('unknown session id is refused by the handshake', async ({ page }) => {
    // When
    await page.goto(`/w/${session.workspace.id}/s/${randomUUID()}/screen`);

    // Then
    await expect(heading(page, REFUSED)).toBeVisible();
  });
});
