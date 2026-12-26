import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { blockingAxeRules } from './support/accessibility';
import { bigScreenHeading } from './support/bigscreen';
import { control } from './support/editor';
import { expectVisibleFocus, tabTo, walkTo } from './support/keyboard';
import { PHONE } from './support/layout';
import { hostSession, joinThroughUi, presentThroughUi, type HostedSession } from './support/live';
import { uniquePresentationTitle } from './support/presentations';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './support/theme';

const SCHEMES = [
  { scheme: 'light', background: LIGHT_BACKGROUND },
  { scheme: 'dark', background: DARK_BACKGROUND },
] as const;
const BODY = 'Only for the big screen.';
const NOTES = 'Say hello, then walk through the agenda.';

const level1 = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });

/** AC-9: no serious or critical violation in the light and in the dark theme. */
async function expectNoViolations(page: Page): Promise<void> {
  for (const { scheme, background } of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('body')).toHaveCSS('background-color', background);
    expect(await blockingAxeRules(page), `${scheme} theme`).toEqual([]);
  }
}

let session: HostedSession | undefined;

test.afterEach(() => session?.close());

test.describe('Live pages have no serious or critical violations @TEST', () => {
  // axe runs twice on each of many states.
  test.slow();

  test('join pages and every state of the phone', async ({
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    session = await hostSession({
      context: await newClientContext(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slideTitles: ['Alpha'],
    });
    const context = await newClientContext({ viewport: PHONE });
    const phone = await context.newPage();

    // When and then: the empty form
    await phone.goto('/join');
    await expect(phone.getByLabel('Session code')).toBeVisible();
    await expectNoViolations(phone);

    // The nickname form of a real session
    await phone.goto(`/j/${session.code}`);
    await expect(phone.getByLabel('Nickname')).toBeVisible();
    await expectNoViolations(phone);

    // Lobby
    const participantId = await joinThroughUi(phone, session.code, 'Ada');
    await expect(phone.getByText("You're in")).toBeVisible();
    await expectNoViolations(phone);

    // Slide
    await session.command({ cmd: 'start' });
    await expect(phone.getByRole('heading', { level: 2, name: 'Alpha' })).toBeVisible();
    await expectNoViolations(phone);

    // Reconnecting
    const banner = phone.locator('.live-banner').filter({ hasText: 'Reconnecting...' });
    await context.setOffline(true);
    await expect(banner).toBeVisible();
    await expectNoViolations(phone);
    await context.setOffline(false);
    await expect(banner).toHaveCount(0);

    // Removed
    await session.command({ cmd: 'removeParticipant', participantId });
    await expect(level1(phone, 'You were removed from this session')).toBeVisible();
    await expectNoViolations(phone);

    // Ended
    await session.command({ cmd: 'restoreParticipant', participantId });
    await phone.reload();
    await expect(phone.getByRole('heading', { level: 2, name: 'Alpha' })).toBeVisible();
    await session.command({ cmd: 'end' });
    await expect(level1(phone, 'This session has ended')).toBeVisible();
    await expectNoViolations(phone);

    // Not joined
    await phone.goto(`/live/${randomUUID()}`);
    await expect(level1(phone, 'You have not joined this session')).toBeVisible();
    await expectNoViolations(phone);
  });

  test('presenter view with its dialogs, and the remote', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: [{ title: 'Alpha', notes: NOTES }, { title: 'Beta' }],
    });
    await page.goto(session.presentPath);
    const remote = await page.context().newPage();
    await remote.setViewportSize(PHONE);
    await remote.goto(session.remotePath);

    // When and then: the lobbies
    await expect(control(page, 'Start')).toBeVisible();
    await expectNoViolations(page);
    await expect(control(remote, 'Start')).toBeVisible();
    await expectNoViolations(remote);

    // A slide with notes and a removed participant
    const phone = await (await newClientContext()).newPage();
    await joinThroughUi(phone, session.code, 'Ada');
    await control(page, 'Start').click();
    await control(page, 'Remove Ada').click();
    await expect(page.getByRole('heading', { name: 'Removed (1)' })).toBeVisible();
    await expect(page.getByText(NOTES, { exact: true })).toBeVisible();
    await expectNoViolations(page);
    await expect(remote.getByRole('heading', { level: 2, name: 'Alpha' })).toBeVisible();
    await expectNoViolations(remote);

    // The display link dialog
    const linkDialog = page.getByRole('dialog', { name: 'Create a new display link?' });
    await control(page, 'Copy display link').click();
    await expect(linkDialog).toBeVisible();
    await expectNoViolations(page);

    // The same dialog with the link field
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('Refused.'));
    });
    await linkDialog.getByRole('button', { name: 'Create and copy' }).click();
    await expect(linkDialog.getByRole('textbox', { name: 'Copy this link.' })).toBeVisible();
    await expectNoViolations(page);
    await linkDialog.getByRole('button', { name: 'Close' }).click();

    // The end dialog
    const endDialog = page.getByRole('dialog', { name: 'End this session?' });
    await control(page, 'End session').click();
    await expect(endDialog).toBeVisible();
    await expectNoViolations(page);

    // Ended
    await endDialog.getByRole('button', { name: 'End session' }).click();
    await expect(level1(page, 'This session has ended')).toBeVisible();
    await expectNoViolations(page);
  });
});

test.describe('Run and join a session with the keyboard only @TEST', () => {
  test.slow();

  test('host runs the session and ends it', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given a phone and a big screen in the lobby
    const hosted = await presentThroughUi({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: ['Alpha', 'Beta', 'Gamma'].map((title) => ({ title, body: BODY })),
    });
    const { page: presenter, commands, code } = hosted;
    // Not through the presenter view's button: a click would leave the focus on it.
    const screen = await presenter.context().newPage();
    await screen.goto(hosted.screenPath);
    const phone = await (await newClientContext({ viewport: PHONE })).newPage();
    await joinThroughUi(phone, code, 'Ada');
    await expect(presenter.getByText('Participants: 1', { exact: true })).toBeVisible();
    await presenter.bringToFront();
    const slideOnPhone = (name: string) => phone.getByRole('heading', { level: 2, name });

    // When
    await presenter.keyboard.press('ArrowRight');

    // Then
    await expect(slideOnPhone('Alpha')).toBeVisible();
    await expectVisibleFocus(control(presenter, 'Next'));
    await commands.acknowledged(1);

    // When
    await presenter.keyboard.press('PageDown');

    // Then
    await expect(slideOnPhone('Beta')).toBeVisible();
    await expectVisibleFocus(control(presenter, 'Next'));
    await commands.acknowledged(2);

    // When
    await presenter.keyboard.press('PageUp');

    // Then
    await expect(slideOnPhone('Alpha')).toBeVisible();
    await expectVisibleFocus(control(presenter, 'Next'));
    await commands.acknowledged(3);

    // When
    await presenter.keyboard.press('b');

    // Then
    await expect(bigScreenHeading(screen)).toHaveText('The host has blanked the screen');

    // When the dialog is opened and confirmed
    await walkTo(presenter, control(presenter, 'End session'));
    await presenter.keyboard.press('Enter');
    const dialog = presenter.getByRole('dialog', { name: 'End this session?' });
    await expect(dialog).toBeVisible();
    await tabTo(presenter, dialog.getByRole('button', { name: 'End session' }));
    await presenter.keyboard.press('Enter');

    // Then
    await expect(level1(phone, 'This session has ended')).toBeVisible();
    await expect(level1(presenter, 'This session has ended')).toBeFocused();
    await presenter.keyboard.press('Tab');
    await expectVisibleFocus(presenter.getByRole('link', { name: 'Back to library' }));
  });

  test('participant joins from the join page', async ({ request, baseURL, newClientContext }) => {
    // Given
    session = await hostSession({
      context: await newClientContext(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slideTitles: ['Alpha'],
    });
    const phone = await (await newClientContext({ viewport: PHONE })).newPage();
    await phone.goto('/join');

    // When
    await tabTo(phone, phone.getByLabel('Session code'));
    await phone.keyboard.type(session.code);
    await phone.keyboard.press('Enter');
    await tabTo(phone, phone.getByLabel('Nickname'));
    await phone.keyboard.type('Ada');
    await phone.keyboard.press('Enter');

    // Then
    await expect(phone.getByText("You're in")).toBeVisible();
  });

  test('keys do nothing behind the end dialog', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given slide 1 and the open dialog
    const hosted = await presentThroughUi({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: ['Alpha', 'Beta', 'Gamma'].map((title) => ({ title, body: BODY })),
    });
    const { page: presenter, commands, code } = hosted;
    const phone = await (await newClientContext({ viewport: PHONE })).newPage();
    await joinThroughUi(phone, code, 'Ada');
    const slideOnPhone = (name: string) => phone.getByRole('heading', { level: 2, name });
    await control(presenter, 'Start').click();
    await expect(slideOnPhone('Alpha')).toBeVisible();
    await commands.acknowledged(1);
    const dialog = presenter.getByRole('dialog', { name: 'End this session?' });
    await control(presenter, 'End session').click();
    await expect(dialog).toBeVisible();

    // When
    await presenter.keyboard.press('PageDown');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    // A command that is not a move: a leaked "next" would be handled before it.
    await control(presenter, 'Hide join banner').click();
    await expect(control(presenter, 'Show join banner')).toBeVisible();
    await expect(presenter.getByText('Slide 1 of 3', { exact: true })).toBeVisible();
    await expect(slideOnPhone('Alpha')).toBeVisible();
    await control(presenter, 'Next').click();

    // Then
    await expect(presenter.getByText('Slide 2 of 3', { exact: true })).toBeVisible();
    await expect(slideOnPhone('Beta')).toBeVisible();
    await commands.acknowledged(3);
    await expect(slideOnPhone('Gamma')).toHaveCount(0);
  });
});
