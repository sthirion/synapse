import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { control } from './support/editor';
import { tabTo } from './support/keyboard';
import { hasHorizontalOverflow, PHONE } from './support/layout';
import { hostSession, joinByApi, joinThroughUi, type HostedSession } from './support/live';
import { expectTapTargets, LONG_NICKNAME, LONG_SLIDE_TITLE, LONG_TITLE } from './support/phone';

const MIN_REMOTE_BUTTON = 64;
const NOTES = 'Say hello, then walk through the agenda.';
/** Three nicknames of 24 characters without spaces, and one more to remove. */
const NICKNAMES = ['1', '2', '3', '4'].map((n) => `${'W'.repeat(23)}${n}`);

const level1 = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const slideTitle = (page: Page) =>
  page.getByRole('heading', { level: 2, name: LONG_SLIDE_TITLE, exact: true });

/**
 * AC-7: no horizontal scroll, the header's and the main area's targets are large enough, and the
 * main area has exactly `links` links and no button.
 */
async function expectPhoneLayout(page: Page, links: 0 | 1): Promise<void> {
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Synapse' })).toBeVisible();
  await expect(banner.getByRole('button')).toHaveCount(1);
  await expect(banner.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link')).toHaveCount(links);
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
  await expectTapTargets(page);
  expect(await hasHorizontalOverflow(page)).toBe(false);
}

async function boxOf(target: Locator) {
  await target.page().evaluate(() => window.scrollTo(0, 0));
  const box = await target.boundingBox();
  if (!box) throw new Error('The element has no box.');
  return box;
}

async function expectRemoteButtons(page: Page, names: readonly string[]): Promise<void> {
  expect(await hasHorizontalOverflow(page)).toBe(false);
  for (const name of names) {
    expect((await boxOf(control(page, name))).height, name).toBeGreaterThanOrEqual(
      MIN_REMOTE_BUTTON,
    );
  }
}

/** Nothing scrolls sideways, and every button of the dialog can be reached with Tab and seen. */
async function expectDialogFits(page: Page, dialog: Locator, buttons: readonly string[]) {
  await expect(dialog).toBeVisible();
  expect(await hasHorizontalOverflow(page)).toBe(false);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expect(dialog.getByRole('button')).toHaveText([...buttons]);
  for (const name of buttons) {
    const button = dialog.getByRole('button', { name, exact: true });
    await tabTo(page, button);
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
  }
}

let session: HostedSession | undefined;

test.afterEach(() => session?.close());

test.describe('Phone layout of a live session at 320 by 568 px @TEST', () => {
  // Several browser contexts and many states.
  test.slow();

  test('every state fits and has large enough targets', async ({
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given the longest names
    session = await hostSession({
      context: await newClientContext(),
      request,
      baseURL,
      title: LONG_TITLE,
      slideTitles: [LONG_SLIDE_TITLE],
    });
    const context = await newClientContext({ viewport: PHONE });
    const phone = await context.newPage();

    // When
    const participantId = await joinThroughUi(phone, session.code, LONG_NICKNAME);

    // Then: the lobby
    await expect(phone.getByText("You're in")).toBeVisible();
    await expectPhoneLayout(phone, 0);

    // When
    await session.command({ cmd: 'start' });

    // Then: the slide
    await expect(slideTitle(phone)).toBeVisible();
    await expectPhoneLayout(phone, 0);

    // When
    await context.setOffline(true);

    // Then: reconnecting
    await expect(
      phone.locator('.live-banner').filter({ hasText: 'Reconnecting...' }),
    ).toBeVisible();
    await expectPhoneLayout(phone, 0);

    // When
    await context.setOffline(false);
    await expect(phone.locator('.live-banner').filter({ hasText: 'Reconnecting' })).toHaveCount(0);
    await session.command({ cmd: 'removeParticipant', participantId });

    // Then: removed
    await expect(level1(phone, 'You were removed from this session')).toBeVisible();
    await expectPhoneLayout(phone, 0);

    // When
    await session.command({ cmd: 'restoreParticipant', participantId });
    await phone.reload();
    await expect(slideTitle(phone)).toBeVisible();
    await session.command({ cmd: 'end' });

    // Then: ended
    await expect(level1(phone, 'This session has ended')).toBeVisible();
    await expect(phone.getByRole('link', { name: 'Join another session' })).toBeVisible();
    await expectPhoneLayout(phone, 1);

    // When somebody who never joined opens a session page
    const stranger = await (await newClientContext({ viewport: PHONE })).newPage();
    await stranger.goto(`/live/${randomUUID()}`);

    // Then: not joined
    await expect(level1(stranger, 'You have not joined this session')).toBeVisible();
    await expect(stranger.getByRole('link', { name: 'Enter a code' })).toBeVisible();
    await expectPhoneLayout(stranger, 1);
  });
});

test.describe('Layout of the remote, presenter view and dialogs @TEST', () => {
  // Several slides, viewports and reloads.
  test.slow();

  test('remote keeps large buttons in view, also when one is disabled', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await page.setViewportSize(PHONE);
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: LONG_TITLE,
      slideTitles: [LONG_SLIDE_TITLE, LONG_SLIDE_TITLE, LONG_SLIDE_TITLE],
    });
    await page.goto(session.remotePath);
    await expect(control(page, 'Start')).toBeVisible();
    await expectRemoteButtons(page, ['Start']);
    const boxes = new Map<number, { previous: unknown; next: unknown }>();

    // When the host is on each slide in turn, as the page opens it
    await session.command({ cmd: 'start' });
    for (const n of [1, 2, 3]) {
      if (n > 1) await session.command({ cmd: 'next' });
      await expect(page.getByText(`Slide ${n} of 3`, { exact: true })).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.reload();

      // Then
      await expect(slideTitle(page)).toBeVisible();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      for (const name of ['Next', 'Previous']) {
        await expect(control(page, name)).toBeInViewport({ ratio: 1 });
      }
      await expectRemoteButtons(page, ['Next', 'Previous', 'Close answers', 'Reveal results']);
      boxes.set(n, {
        previous: await boxOf(control(page, 'Previous')),
        next: await boxOf(control(page, 'Next')),
      });
      if (n === 1) {
        await expect(control(page, 'Previous')).toHaveAttribute('aria-disabled', 'true');
      }
      if (n === 3) await expect(control(page, 'Next')).toHaveAttribute('aria-disabled', 'true');
    }

    // Then a disabled button has the size and place it has on the middle slide
    expect(boxes.get(1)?.previous).toEqual(boxes.get(2)?.previous);
    expect(boxes.get(3)?.next).toEqual(boxes.get(2)?.next);
  });

  test('presenter view and its dialogs do not scroll sideways', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given the long title, notes, three active participants and a removed one, at 1024 px
    await page.setViewportSize({ width: 1024, height: 768 });
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: LONG_TITLE,
      slides: [{ title: LONG_SLIDE_TITLE, notes: NOTES }, { title: LONG_SLIDE_TITLE }],
    });
    const ids: string[] = [];
    for (const nickname of NICKNAMES) {
      ids.push(await joinByApi(baseURL, session.code, nickname));
    }
    await session.command({ cmd: 'start' });
    await session.command({ cmd: 'removeParticipant', participantId: ids[3] ?? '' });
    const expectPresenter = async () => {
      await expect(page.getByText(NOTES, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Remove W/ })).toHaveCount(3);
      await expect(page.getByRole('heading', { name: 'Removed (1)' })).toBeVisible();
      expect(await hasHorizontalOverflow(page)).toBe(false);
    };

    // When
    await page.goto(session.presentPath);

    // Then
    await expectPresenter();

    // When the screen is 320 px wide
    await page.setViewportSize(PHONE);
    await page.reload();
    await control(page, 'Show presenter view anyway').click();

    // Then
    await expectPresenter();

    // When
    const linkDialog = page.getByRole('dialog', { name: 'Create a new display link?' });
    await control(page, 'Copy display link').click();

    // Then
    await expectDialogFits(page, linkDialog, ['Create and copy', 'Cancel']);

    // When the browser refuses the clipboard
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('Refused.'));
    });
    await linkDialog.getByRole('button', { name: 'Create and copy' }).click();

    // Then
    await expect(linkDialog.getByRole('textbox', { name: 'Copy this link.' })).toBeVisible();
    await expectDialogFits(page, linkDialog, ['Copy', 'Close']);

    // When
    await linkDialog.getByRole('button', { name: 'Close' }).click();
    await control(page, 'End session').click();

    // Then
    await expectDialogFits(page, page.getByRole('dialog', { name: 'End this session?' }), [
      'End session',
      'Cancel',
    ]);
  });
});
