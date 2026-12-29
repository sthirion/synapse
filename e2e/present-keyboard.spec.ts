import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { control, seedPresentation, slideButton } from './support/editor';
import { expectVisibleFocus, tabTo, walkTo } from './support/keyboard';
import { PHONE } from './support/layout';
import {
  hostSession,
  joinThroughUi,
  startSessionByApi,
  watchCommandAcks,
  type HostedSession,
} from './support/live';
import { presenterHeading, PRESENTER_URL, signedInHost } from './support/sessions';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

/** Tabs and Shift+Tabs around the open dialog without leaving it. */
async function expectFocusKeptInside(page: Page): Promise<void> {
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement?.closest('dialog') != null)).toBe(true);
  }
}

test.describe('Present and run a session with the keyboard only @TEST', () => {
  test('host starts from the library and works every control and dialog', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }, { title: 'Beta' }]);
    const commands = await watchCommandAcks(page);
    await page.goto(host.library);

    // When
    await tabTo(page, control(page, 'Present Quiz'));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(PRESENTER_URL);
    await commands.ready();
    await walkTo(page, control(page, 'Start'));
    await page.keyboard.press('Enter');

    // Then: the focus is not lost with the lobby
    await expectVisibleFocus(control(page, 'Next'));
    await commands.acknowledged(1);

    // When
    await page.keyboard.press('Enter');

    // Then: "Next" keeps the focus on the last slide
    await expect(page.getByText('Slide 2 of 2', { exact: true })).toBeVisible();
    await expect(control(page, 'Next')).toHaveAttribute('aria-disabled', 'true');
    await expectVisibleFocus(control(page, 'Next'));
    await commands.acknowledged(2);

    // When
    await walkTo(page, control(page, 'Previous'), { key: 'Shift+Tab' });
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByText('Slide 1 of 2', { exact: true })).toBeVisible();
    await commands.acknowledged(3);

    // When
    await walkTo(page, page.getByLabel('Go to slide'));
    await page.keyboard.press('ArrowDown');
    await walkTo(page, control(page, 'Go'));
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByText('Slide 2 of 2', { exact: true })).toBeVisible();

    // When
    await walkTo(page, control(page, 'Blank big screen'));
    await page.keyboard.press('Enter');

    // Then
    await expectVisibleFocus(control(page, 'Show big screen'));

    // When
    const copyLink = control(page, 'Copy display link');
    await walkTo(page, copyLink, { key: 'Shift+Tab' });
    await page.keyboard.press('Enter');

    // Then
    await expect(dialog(page, 'Create a new display link?')).toBeVisible();
    await expectFocusKeptInside(page);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expectVisibleFocus(copyLink);

    // When
    await walkTo(page, page.getByRole('checkbox', { name: 'Use keyboard shortcuts' }));
    const end = control(page, 'End session');
    await walkTo(page, end, { key: 'Shift+Tab' });
    await page.keyboard.press('Enter');
    const confirm = dialog(page, 'End this session?');

    // Then
    await expect(confirm).toBeVisible();
    await expectFocusKeptInside(page);

    // When
    await tabTo(page, confirm.getByRole('button', { name: 'Cancel' }));
    await page.keyboard.press('Enter');

    // Then
    await expectVisibleFocus(end);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, confirm.getByRole('button', { name: 'End session' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(presenterHeading(page, 'This session has ended')).toBeFocused();
    await page.keyboard.press('Tab');
    await expectVisibleFocus(page.getByRole('link', { name: 'Back to library' }));
  });

  test('host answers the running-session dialog and returns from the strip', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }]);
    const session = await startSessionByApi(host.api, host.workspaceId, deck.id);
    const presenting = new RegExp(`/s/${session.id}/present$`);
    await page.goto(host.library);
    const present = control(page, 'Present Quiz');
    const running = dialog(page, 'This presentation is already running');

    // When
    await tabTo(page, present);
    await page.keyboard.press('Enter');

    // Then
    await expect(running).toBeVisible();
    await expectFocusKeptInside(page);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expectVisibleFocus(present);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, running.getByRole('button', { name: 'Return to session' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(presenting);

    // When
    await page.goto(host.library);
    await tabTo(page, page.getByRole('link', { name: 'Return to session Quiz' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(presenting);
  });

  test('host follows a not-ready link in the editor', async ({ page, request, baseURL }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(host.api, host.workspaceId, [
      { title: 'Alpha' },
      { title: '' },
    ]);
    await page.goto(deck.path);
    const present = control(page, 'Present');
    const notReady = dialog(page, 'Some slides are not ready');

    // When
    await tabTo(page, present);
    await page.keyboard.press('Enter');

    // Then
    await expectVisibleFocus(notReady.getByRole('link', { name: 'Slide 2' }));
    await expectFocusKeptInside(page);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expectVisibleFocus(present);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, notReady.getByRole('link', { name: 'Slide 2' }));
    await page.keyboard.press('Enter');

    // Then
    await expectVisibleFocus(slideButton(page, 2, 'Untitled slide'));
  });
});

test.describe('Participant list with the keyboard only @TEST', () => {
  let session: HostedSession | undefined;

  test.afterEach(() => session?.close());

  test('host removes and restores a participant', async ({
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
      title: 'Quiz',
      slideTitles: ['Alpha'],
    });
    await page.goto(session.presentPath);
    await expect(control(page, 'Start')).toBeVisible();
    await joinThroughUi(await (await newClientContext()).newPage(), session.code, 'Ada');
    const remove = control(page, 'Remove Ada');
    const restore = control(page, 'Restore Ada');

    // When
    await tabTo(page, remove);
    await page.keyboard.press('Enter');

    // Then: nobody follows in the list, so its heading takes the focus
    await expect(page.getByRole('heading', { level: 2, name: 'Participants' })).toBeFocused();

    // When
    await tabTo(page, restore);
    await page.keyboard.press('Enter');

    // Then
    await expectVisibleFocus(remove);
  });
});

test.describe('Phone remote with the keyboard only @TEST', () => {
  test.use({ viewport: PHONE });

  let session: HostedSession | undefined;

  test.afterEach(() => session?.close());

  test('host starts and moves from the remote', async ({ page, request, baseURL }) => {
    // Given
    session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: 'Quiz',
      slideTitles: ['Alpha', 'Beta'],
    });
    const commands = await watchCommandAcks(page);
    await page.goto(session.remotePath);
    await commands.ready();

    // When
    await tabTo(page, control(page, 'Start'));
    await page.keyboard.press('Enter');

    // Then
    await expectVisibleFocus(control(page, 'Next'));
    await commands.acknowledged(1);

    // When
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByText('Slide 2 of 2', { exact: true })).toBeVisible();
    await expectVisibleFocus(control(page, 'Next'));
  });
});
