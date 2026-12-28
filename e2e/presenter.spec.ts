import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { waitForSettledPage } from './support/accessibility';
import { qrCode } from './support/bigscreen';
import { control } from './support/editor';
import { DESKTOP, PHONE } from './support/layout';
import {
  hostSession,
  joinThroughUi,
  tapLiveSocket,
  watchCommandAcks,
  type HostedSession,
} from './support/live';
import {
  expectAccessibleState,
  LONG_NICKNAME,
  LONG_SLIDE_TITLE,
  LONG_TITLE,
} from './support/phone';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';
import { announcer, presenterHeading } from './support/sessions';
import { sendJson } from './support/workspace-mocks';
import { addMember } from './support/workspaces';

const NOTES = 'Say hello.\n<b>Then</b> the agenda.';
const NOT_CONNECTED = 'Not connected, so nothing was sent.';
const NARROW = 'The presenter view works best on a screen at least 1024 pixels wide.';
const DISPLAY_PATH = /\/display\/[A-Za-z0-9_-]+$/;

const main = (page: Page) => page.getByRole('main');
const slideNumber = (page: Page, text: string) => main(page).getByText(text, { exact: true });
// Not the announcer, which can hold the same text.
const phaseText = (page: Page, value: string) =>
  page.locator('main p:not([role="status"])').getByText(value, { exact: true });
const reconnecting = (page: Page) =>
  page.locator('.live-banner').filter({ hasText: 'Reconnecting...' });
const disabled = (page: Page, name: string) =>
  expect(control(page, name)).toHaveAttribute('aria-disabled', 'true');

/** Opens the presenter view; below 1024 px through "Show presenter view anyway". */
async function openPresenter(page: Page, path: string): Promise<void> {
  await page.goto(path);
  if ((page.viewportSize()?.width ?? 0) < 1024) {
    await control(page, 'Show presenter view anyway').click();
  }
}

/** A replacing screen: its heading has the focus, and there is a way back. */
async function expectScreen(page: Page, heading: string): Promise<void> {
  await expect(presenterHeading(page, heading)).toBeFocused();
  await expect(page.getByRole('link', { name: 'Back to library' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toHaveCount(0);
  await expectAccessibleState(page);
}

for (const [label, viewport] of [
  ['1280 px', DESKTOP],
  ['320 px', PHONE],
] as const) {
  test.describe(`Presenter view states at ${label} @TEST`, () => {
    test.use({ viewport });

    let session: HostedSession;

    test.beforeEach(async ({ page, request, baseURL }) => {
      session = await hostSession({
        context: page.context(),
        request,
        baseURL,
        title: LONG_TITLE,
        slides: [
          { title: LONG_SLIDE_TITLE, notes: NOTES },
          { title: 'Agenda' },
          { title: 'Questions' },
        ],
        image: { path: SQUARE_IMAGE, alt: 'A red square' },
      });
    });

    test.afterEach(() => session.close());

    test('host moves through the slides and uses the big screen controls', async ({ page }) => {
      // Given
      const commands = await watchCommandAcks(page);
      await openPresenter(page, session.presentPath);
      await commands.ready();

      // Then: the lobby
      await expect(page).toHaveTitle(`Presenter view: ${LONG_TITLE} - Synapse`);
      await expect(slideNumber(page, 'Waiting to start')).toBeVisible();
      await expect(
        slideNumber(page, `${session.code.slice(0, 3)} ${session.code.slice(3)}`),
      ).toHaveCount(2);
      await expect(page.getByRole('img', { name: 'QR code to join this session' })).toBeVisible();
      await expect(slideNumber(page, LONG_SLIDE_TITLE)).toBeVisible();
      await expect(slideNumber(page, 'Nobody has joined yet.')).toBeVisible();
      await expect(slideNumber(page, 'Participants: 0')).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Workspace' })).toHaveCount(0);
      await expectAccessibleState(page);

      // When
      await control(page, 'Start').click();

      // Then: a slide that takes no answers, with its long title, notes and image
      await expect(slideNumber(page, 'Slide 1 of 3')).toBeVisible();
      await expect(announcer(page)).toHaveText(`Slide 1 of 3: ${LONG_SLIDE_TITLE}`);
      await expectImageLoaded(page.getByRole('img', { name: 'A red square' }));
      await expect(main(page).getByText(NOTES, { exact: false })).toContainText('<b>Then</b>');
      await expect(slideNumber(page, 'This slide takes no answers')).toBeVisible();
      await expect(main(page).getByText(/^Answers: /)).toHaveCount(0);
      await disabled(page, 'Previous');
      await disabled(page, 'Close answers');
      await disabled(page, 'Reveal results');
      await expectAccessibleState(page);
      await commands.acknowledged(1);

      // When
      await control(page, 'Next').click();

      // Then
      await expect(slideNumber(page, 'Slide 2 of 3')).toBeVisible();
      await expect(announcer(page)).toHaveText('Slide 2 of 3: Agenda');
      await commands.acknowledged(2);

      // When
      await control(page, 'Previous').click();

      // Then
      await expect(slideNumber(page, 'Slide 1 of 3')).toBeVisible();
      await commands.acknowledged(3);

      // When
      await page.getByLabel('Go to slide').selectOption({ label: '3' });
      await control(page, 'Go').click();

      // Then: the last slide
      await expect(slideNumber(page, 'Slide 3 of 3')).toBeVisible();
      await expect(slideNumber(page, 'This is the last slide.')).toBeVisible();
      await expect(slideNumber(page, 'No notes for this slide.')).toBeVisible();
      await disabled(page, 'Next');
      await expectAccessibleState(page);

      // When
      await control(page, 'Lock joining').click();
      await control(page, 'Hide join banner').click();
      await control(page, 'Blank big screen').click();

      // Then
      await expect(control(page, 'Unlock joining')).toBeVisible();
      await expect(control(page, 'Show join banner')).toBeVisible();
      await expect(control(page, 'Show big screen')).toBeVisible();
      await expect(slideNumber(page, 'Joining is locked')).toBeVisible();
      await expect(slideNumber(page, 'The big screen is blank')).toBeVisible();
      await expectAccessibleState(page);
    });

    test('host removes and restores a participant', async ({ page, newClientContext }) => {
      // Given
      await openPresenter(page, session.presentPath);
      await expect(slideNumber(page, 'Nobody has joined yet.')).toBeVisible();
      for (const nickname of [LONG_NICKNAME, 'Grace']) {
        await joinThroughUi(await (await newClientContext()).newPage(), session.code, nickname);
        await expect(control(page, `Remove ${nickname}`)).toBeVisible();
      }
      await expect(slideNumber(page, 'Participants: 2')).toBeVisible();

      // When
      await control(page, `Remove ${LONG_NICKNAME}`).click();

      // Then
      await expect(page.getByRole('heading', { name: 'Removed (1)' })).toBeVisible();
      await expect(control(page, 'Remove Grace')).toBeFocused();
      await expect(
        page.getByRole('status').filter({ hasText: `${LONG_NICKNAME} was removed.` }),
      ).toHaveCount(1);
      await expectAccessibleState(page);

      // When
      await control(page, `Restore ${LONG_NICKNAME}`).click();

      // Then
      await expect(control(page, `Remove ${LONG_NICKNAME}`)).toBeVisible();
      await expect(page.getByRole('heading', { name: /^Removed/ })).toHaveCount(0);
      await expect(
        page.getByRole('status').filter({ hasText: `${LONG_NICKNAME} was restored.` }),
      ).toHaveCount(1);
    });

    test('host sees the answer states, a lost connection and an outdated page', async ({
      page,
    }) => {
      // Given the content type takes no answers, so these states are made from a real one
      const socket = await tapLiveSocket(page);
      await openPresenter(page, session.presentPath);
      await socket.upgraded();
      await session.command({ cmd: 'start' });
      await socket.received({ status: 'live' });

      // When
      socket.deliver(({ serverNow }) => ({ phase: 'open', deadline: serverNow + 65_000 }));

      // Then
      await expect(phaseText(page, 'Answers are open')).toBeVisible();
      await expect(page.getByText(/^1:0\d$/)).toBeVisible();
      await expect(slideNumber(page, 'Answers: 0')).toBeVisible();
      await expect(control(page, 'Close answers')).not.toHaveAttribute('aria-disabled');
      await expectAccessibleState(page);

      // When
      socket.deliver(() => ({ phase: 'closed' }));

      // Then
      await expect(phaseText(page, 'Answers are closed')).toBeVisible();
      await disabled(page, 'Close answers');
      await expect(control(page, 'Reveal results')).not.toHaveAttribute('aria-disabled');
      await expectAccessibleState(page);

      // When
      socket.deliver(() => ({ phase: 'results' }));

      // Then
      await expect(phaseText(page, 'Results are in')).toBeVisible();
      await disabled(page, 'Reveal results');
      await expectAccessibleState(page);

      // When
      socket.deliver(() => ({ addedByANewerServer: true }));

      // Then
      await expect(
        page.getByRole('alert').filter({ hasText: 'This page is out of date.' }),
      ).toBeVisible();
      await expectAccessibleState(page);

      // When
      await socket.drop();
      await expect(reconnecting(page)).toBeVisible();
      await control(page, 'Next').click();

      // Then
      await expect(page.getByRole('alert').filter({ hasText: NOT_CONNECTED })).toBeVisible();
      await expect(slideNumber(page, 'Slide 1 of 3')).toBeVisible();
      await expectAccessibleState(page);

      // When the session moves on and the network returns
      await session.command({ cmd: 'next' });
      await socket.restore();

      // Then
      await expect(slideNumber(page, 'Slide 2 of 3')).toBeVisible();
      await expect(reconnecting(page)).toHaveCount(0);
    });

    test('host copies a new display link and ends the session', async ({ page, context }) => {
      // Given
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await openPresenter(page, session.presentPath);
      const linkDialog = page.getByRole('dialog', { name: 'Create a new display link?' });

      // When
      await control(page, 'Copy display link').click();

      // Then
      await expect(linkDialog).toBeVisible();
      await expectAccessibleState(page);

      // When
      await linkDialog.getByRole('button', { name: 'Create and copy' }).click();

      // Then
      await expect(linkDialog).toBeHidden();
      await expect(
        page.getByRole('status').filter({ hasText: 'Display link copied.' }),
      ).toBeVisible();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied.startsWith(new URL(page.url()).origin)).toBe(true);
      expect(copied).toMatch(DISPLAY_PATH);

      // When the browser refuses the clipboard
      await page.evaluate(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error('Refused.'));
      });
      await control(page, 'Copy display link').click();
      await linkDialog.getByRole('button', { name: 'Create and copy' }).click();

      // Then
      await expect(linkDialog.getByRole('textbox', { name: 'Copy this link.' })).toHaveValue(
        DISPLAY_PATH,
      );
      await expect(linkDialog.getByRole('button')).toHaveText(['Copy', 'Close']);
      await expectAccessibleState(page);

      // When
      await linkDialog.getByRole('button', { name: 'Close' }).click();
      await control(page, 'End session').click();
      const endDialog = page.getByRole('dialog', { name: 'End this session?' });

      // Then
      await expect(endDialog).toBeVisible();
      await expectAccessibleState(page);

      // When
      await endDialog.getByRole('button', { name: 'End session' }).click();

      // Then
      await expect(endDialog).toHaveCount(0);
      await expectScreen(page, 'This session has ended');

      // When
      await page.reload();

      // Then: an ended session never gets the narrow notice
      await expectScreen(page, 'This session has ended');
      await expect(page.getByRole('link', { name: 'Open remote' })).toHaveCount(0);
    });

    test('host is told why a session ended by itself', async ({ page }) => {
      // Given
      const socket = await tapLiveSocket(page);
      await openPresenter(page, session.presentPath);
      await socket.upgraded();
      await session.command({ cmd: 'start' });
      await socket.received({ status: 'live' });

      // When
      socket.emit('ended', { reason: 'host_absent' });

      // Then
      await expectScreen(page, 'This session has ended');
      await expect(main(page).getByText('No host was connected for 30 minutes.')).toBeVisible();
    });

    test('host sees that the page is connecting', async ({ page }) => {
      // Given the handshake gets no answer
      await page.route(/\/socket\.io\//, () => {});

      // When
      await openPresenter(page, session.presentPath);

      // Then
      await expect(slideNumber(page, 'Connecting to the session...')).toBeVisible();
      await expectAccessibleState(page);
    });
  });

  test.describe(`Presenter view that cannot be opened at ${label} @TEST`, () => {
    test.use({ viewport });

    let session: HostedSession;

    test.beforeEach(async ({ page, request, baseURL }) => {
      session = await hostSession({
        context: page.context(),
        request,
        baseURL,
        title: 'Team quiz',
        slideTitles: ['Alpha'],
        organization: true,
      });
    });

    test.afterEach(() => session.close());

    test('host sees why the session cannot be shown', async ({ page }) => {
      // Given
      const sessions = `/w/${session.workspace.id}/s`;

      // When the session does not exist
      await page.goto(`${sessions}/${randomUUID()}/present`);

      // Then
      await expectScreen(page, 'Session not found');

      // When the read fails
      const read = `**/api/workspaces/${session.workspace.id}/sessions/${session.sessionId}`;
      await page.route(read, (route) =>
        sendJson(route, 500, { error: { code: 'internal_error', message: 'Mocked answer.' } }),
      );
      await page.goto(session.presentPath);

      // Then
      await expectScreen(page, 'We could not load this session.');
      await expect(control(page, 'Try again')).toBeVisible();

      // When the read succeeds but the handshake is refused
      const unknownId = randomUUID();
      await page.route(`**/api/workspaces/${session.workspace.id}/sessions/${unknownId}`, (route) =>
        sendJson(route, 200, {
          session: {
            id: unknownId,
            title: 'Team quiz',
            startedAt: new Date().toISOString(),
            status: 'lobby',
            joinCode: '482913',
          },
        }),
      );
      await openPresenter(page, `${sessions}/${unknownId}/present`);

      // Then
      await expectScreen(page, 'We could not connect to this session.');
      await expect(control(page, 'Try again')).toBeVisible();
    });

    test('another editor cannot control the session', async ({
      page,
      request,
      newClientContext,
    }) => {
      // Given
      const editor = await addMember(
        {
          api: session.api,
          workspace: session.workspace,
          outbox: request,
          newClientContext,
        },
        'editor',
      );
      await editor.page.setViewportSize(page.viewportSize() ?? DESKTOP);

      // When
      await editor.page.goto(session.presentPath);

      // Then
      await expectScreen(editor.page, 'You cannot control this session');
      await expect(editor.page.getByText(NARROW)).toHaveCount(0);
      await expect(editor.page.getByRole('link', { name: 'Open remote' })).toHaveCount(0);
    });
  });
}

test.describe('Presenter view and the screen width @TEST', () => {
  let session: HostedSession;

  test.beforeEach(async ({ page, request, baseURL }) => {
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: 'Quiz',
      slideTitles: ['Alpha', 'Beta'],
    });
  });

  test.afterEach(() => session.close());

  for (const width of [320, 1023]) {
    test(`offers the remote at ${width} px without connecting`, async ({ page }) => {
      // Given
      await page.setViewportSize({ width, height: 800 });
      const sockets: string[] = [];
      page.on('request', (sent) => {
        if (sent.url().includes('/socket.io/')) sockets.push(sent.url());
      });

      // When
      await page.goto(session.presentPath);

      // Then
      await expect(page.getByText(NARROW)).toBeVisible();
      await expect(control(page, 'Show presenter view anyway')).toBeVisible();
      await expectAccessibleState(page);
      expect(sockets).toEqual([]);

      // When
      await page.getByRole('link', { name: 'Open remote' }).click();

      // Then
      await expect(page).toHaveURL(new RegExp(`${session.remotePath}$`));
      await expect(control(page, 'Start')).toBeVisible();
    });
  }

  test('shows at 1024 px and stays connected when the window narrows', async ({ page }) => {
    // Given
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto(session.presentPath);
    await expect(control(page, 'Start')).toBeVisible();
    await expect(page.getByText(NARROW)).toHaveCount(0);
    await expectAccessibleState(page);

    // When
    await page.setViewportSize({ width: 800, height: 800 });
    await session.command({ cmd: 'start' });

    // Then
    await expect(slideNumber(page, 'Slide 1 of 2')).toBeVisible();
    await expect(page.getByText(NARROW)).toHaveCount(0);
    await expect(reconnecting(page)).toHaveCount(0);
  });

  test('keys that move slides do not scroll the page', async ({ page }) => {
    // Given a window so low that the page scrolls
    await page.setViewportSize({ width: 1280, height: 320 });
    const commands = await watchCommandAcks(page);
    await page.goto(session.presentPath);
    await commands.ready();
    await control(page, 'Start').click();
    await expect(slideNumber(page, 'Slide 1 of 2')).toBeVisible();
    await commands.acknowledged(1);
    await waitForSettledPage(page);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.scrollTo(0, 0);
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 100),
    ).toBe(true);

    for (const [key, slide, sent] of [
      ['PageDown', 'Slide 2 of 2', 2],
      ['ArrowLeft', 'Slide 1 of 2', 3],
      ['ArrowRight', 'Slide 2 of 2', 4],
      ['PageUp', 'Slide 1 of 2', 5],
    ] as const) {
      // When
      await page.keyboard.press(key);

      // Then
      await expect(slideNumber(page, slide)).toBeVisible();
      await commands.acknowledged(sent);
      await waitForSettledPage(page);
      expect(await page.evaluate(() => [window.scrollX, window.scrollY]), key).toEqual([0, 0]);
    }

    // When there is no slide to go back to, from further down the page
    await page.evaluate(() => window.scrollTo(0, 100));
    await page.keyboard.press('PageUp');
    await page.keyboard.press('ArrowLeft');

    // Then
    await waitForSettledPage(page);
    expect(await page.evaluate(() => window.scrollY)).toBe(100);
  });

  test('big screen opens in a second window that is used again', async ({ page, context }) => {
    // Given
    await page.goto(session.presentPath);
    const screenPath = session.presentPath.replace(/present$/, 'screen');

    // When
    const opened = context.waitForEvent('page');
    await control(page, 'Open big screen (new window)').click();
    const screen = await opened;

    // Then
    await expect(screen).toHaveURL(new RegExp(`${screenPath}$`));
    await expect(screen.getByRole('heading', { level: 1, name: 'Quiz' })).toBeVisible();
    await expect(qrCode(screen)).toBeVisible();

    // When the window shows something else and the host chooses it again
    const pages = context.pages().length;
    await screen.evaluate(() => history.replaceState(null, '', '/elsewhere'));
    await control(page, 'Open big screen (new window)').click();

    // Then
    await expect(screen).toHaveURL(new RegExp(`${screenPath}$`));
    expect(context.pages()).toHaveLength(pages);
  });

  test('host signs in once and keeps the choice about shortcuts', async ({
    page,
    request,
    newClientContext,
  }) => {
    // Given a second device of another account
    const stranger = await (await newClientContext()).newPage();
    await createSignedInHost(stranger, request);
    await page.goto(session.presentPath);
    const use = page.getByRole('checkbox', { name: 'Use keyboard shortcuts' });
    await expect(use).toBeChecked();

    // When
    await use.uncheck();
    await page.reload();

    // Then
    await expect(use).not.toBeChecked();

    // When somebody who is no member opens the page
    await stranger.goto(session.presentPath);

    // Then
    await expect(
      stranger.getByRole('heading', { level: 1, name: 'Workspace not found' }),
    ).toBeVisible();
  });
});
