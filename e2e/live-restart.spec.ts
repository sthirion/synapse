import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { submitSignIn, userMenuButton } from './helpers/host';
import {
  expectScreenSlide,
  groupedCode,
  openBigScreenWindow,
  prepareVenue,
} from './support/bigscreen';
import { control } from './support/editor';
import { PHONE } from './support/layout';
import { joinThroughUi, presentThroughUi } from './support/live';
import { blockPort } from './support/own-server';
import { expectPhoneSlide } from './support/phone';
import { uniquePresentationTitle } from './support/presentations';
import { watchForText } from './support/watch';

/** Tries are up to 5 seconds apart, so a client may need longer than the default wait. */
const RECONNECT_MS = 20_000;
const SLIDES = [
  { title: 'Welcome', body: 'Three questions, one after another.' },
  { title: 'Agenda', body: 'First the quiz, then the poll.' },
  { title: 'Questions', body: 'Ask us anything at the end.' },
] as const;
const [, SECOND, THIRD] = SLIDES;
const REMOVED = 'You were removed from this session';

/** A TCP connection to the port, closed at once; rejects with the cause when there is none. */
async function connectTo(port: number): Promise<void> {
  const socket = connect(port, '127.0.0.1');
  try {
    await once(socket, 'connect');
  } finally {
    socket.destroy();
  }
}

const reconnecting = (page: Page) =>
  page.locator('.live-banner').filter({ hasText: 'Reconnecting...' });
const slideNumber = (page: Page, n: number) =>
  page.getByText(`Slide ${n} of ${SLIDES.length}`, { exact: true });

test.describe('The server restarts during a session @TEST', () => {
  test('every client returns to the session by itself', async ({ ownServer, newClientContext }) => {
    // Sign-ups, seven clients and two server starts.
    test.setTimeout(150_000);

    // Given a session on slide 2, on a server of its own
    await ownServer.start();
    const { baseURL } = ownServer;
    const client = async (viewport?: typeof PHONE) =>
      (await newClientContext({ baseURL, ...(viewport ? { viewport } : {}) })).newPage();
    const hostContext = await newClientContext({ baseURL });
    const session = await presentThroughUi({
      context: hostContext,
      request: hostContext.request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: SLIDES,
    });
    const { page: presenter, commands, code } = session;
    const hostScreen = await openBigScreenWindow(presenter);
    const venue = await prepareVenue(session, () => newClientContext({ baseURL }));
    await venue.page.goto(venue.path);
    const remote = await client(PHONE);
    await submitSignIn(remote, session.host);
    await expect(userMenuButton(remote, session.host.displayName)).toBeVisible();
    await remote.goto(session.remotePath);
    const phones = [await client(PHONE), await client(PHONE)];
    for (const [index, phone] of phones.entries()) {
      await joinThroughUi(phone, code, ['Ada', 'Grace'][index] ?? '');
    }
    const removed = await client(PHONE);
    await joinThroughUi(removed, code, 'Mallory');
    await control(presenter, 'Remove Mallory').click();
    await expect(removed.getByRole('heading', { level: 1, name: REMOVED })).toBeVisible();
    await control(presenter, 'Start').click();
    await expect(slideNumber(presenter, 1)).toBeVisible();
    await commands.acknowledged(2);
    await control(presenter, 'Next').click();

    const screens = [hostScreen, venue.page];
    const hostViews = [presenter, remote];
    const clients = [...hostViews, ...screens, ...phones];
    const expectOnSecondSlide = async () => {
      for (const view of hostViews) await expect(slideNumber(view, 2)).toBeVisible();
      for (const screen of screens) await expectScreenSlide(screen, SECOND.title, SECOND.body);
      for (const phone of phones) await expectPhoneSlide(phone, SECOND.title, SECOND.body);
    };
    await expectOnSecondSlide();
    const listed = presenter
      .getByRole('region', { name: 'Participants' })
      .getByRole('listitem')
      .locator('bdi');
    await expect(listed).toHaveText(['Ada', 'Grace', 'Mallory']);
    const endedWatches = [];
    for (const page of clients) {
      endedWatches.push(await watchForText(page, 'This session has ended'));
    }

    // When the server process stops
    await ownServer.stop();

    // Then each client says so and keeps its last screen
    for (const page of clients) await expect(reconnecting(page)).toBeVisible();
    await expectOnSecondSlide();

    // When it starts again with the same port, database and data folder
    await ownServer.start();

    // Then, without a reload or a new sign-in
    for (const page of clients) {
      await expect(reconnecting(page)).toHaveCount(0, { timeout: RECONNECT_MS });
    }
    await expectOnSecondSlide();
    await expect(hostScreen.locator('.bigscreen__join')).toContainText(groupedCode(code));
    await expect(listed).toHaveText(['Ada', 'Grace', 'Mallory']);
    await expect(presenter.getByText('Participants: 2', { exact: true })).toBeVisible();
    for (const sawEnded of endedWatches) {
      // `false`: never ended, and still the same document.
      expect(await sawEnded()).toBe(false);
    }

    // When
    await control(presenter, 'Next').click();

    // Then
    for (const view of hostViews) await expect(slideNumber(view, 3)).toBeVisible();
    for (const screen of screens) await expectScreenSlide(screen, THIRD.title, THIRD.body);
    for (const phone of phones) await expectPhoneSlide(phone, THIRD.title, THIRD.body);

    // When a new person joins with the same code, and the removed one opens the link
    const newcomer = await client(PHONE);
    await joinThroughUi(newcomer, code, 'Linus');
    await removed.goto(`/j/${code}`);

    // Then
    await expectPhoneSlide(newcomer, THIRD.title, THIRD.body);
    await expect(removed.getByRole('heading', { level: 1, name: REMOVED })).toBeVisible();
  });

  test('a server whose port is taken fails with the cause and leaves no process', async ({
    ownServer,
  }) => {
    // Given another process on the port
    const blocker = await blockPort(ownServer.port);

    try {
      // When
      const started = ownServer.start();

      // Then
      await expect(started).rejects.toThrow(
        new RegExp(`port ${ownServer.port} did not start[\\s\\S]*EADDRINUSE`),
      );
      expect(ownServer.running).toBe(false);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  test('a blocker that cannot listen fails with the port and the cause', async ({ ownServer }) => {
    // Given the port is already in use
    const holder = await blockPort(ownServer.port);

    try {
      // When
      const blocked = blockPort(ownServer.port);

      // Then
      await expect(blocked).rejects.toThrow(
        new RegExp(`could not listen on port ${ownServer.port}: .*EADDRINUSE`),
      );
      expect(ownServer.running).toBe(false);
    } finally {
      await new Promise((resolve) => holder.close(resolve));
    }
  });
});

test.describe('Disposing the restart server @TEST', () => {
  test('stops the process and removes the data folder', async ({ ownServer, request }) => {
    // Given a started server that answers
    await ownServer.start();
    expect((await request.get(ownServer.baseURL)).ok()).toBe(true);
    expect(existsSync(ownServer.dataDir)).toBe(true);

    // When
    await ownServer.dispose();

    // Then
    expect(ownServer.running).toBe(false);
    await expect(connectTo(ownServer.port)).rejects.toThrow(/ECONNREFUSED/);
    expect(existsSync(ownServer.dataDir)).toBe(false);
  });

  test('of a server that never started removes the data folder', async ({ ownServer }) => {
    // Given
    expect(ownServer.running).toBe(false);
    expect(existsSync(ownServer.dataDir)).toBe(true);

    // When
    const disposed = ownServer.dispose();

    // Then
    await expect(disposed).resolves.toBeUndefined();
    expect(existsSync(ownServer.dataDir)).toBe(false);
  });
});
