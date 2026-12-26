import { expect, test } from './helpers/fixtures';
import { control } from './support/editor';
import { PHONE } from './support/layout';
import { joinThroughUi, presentThroughUi } from './support/live';
import { expectPhoneSlide } from './support/phone';
import { uniquePresentationTitle } from './support/presentations';

const OFFLINE_MS = 60_000;
const BODY = 'Only for the big screen.';
const TAKEN = 'Someone in this session already uses this nickname. Choose another.';

interface ReloadWatch extends Window {
  notReloaded?: boolean;
}

test.describe('A participant drops out for a minute @TEST', () => {
  test('participant returns to the same seat and the current slide', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // The 60 seconds offline, and the setup around them.
    test.setTimeout(150_000);

    // Given two participants on slide 1
    const session = await presentThroughUi({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: ['Alpha', 'Beta'].map((title) => ({ title, body: BODY })),
    });
    const { page: presenter, code } = session;
    const adaContext = await newClientContext({ viewport: PHONE });
    const ada = await adaContext.newPage();
    await joinThroughUi(ada, code, 'Ada');
    await joinThroughUi(await (await newClientContext()).newPage(), code, 'Bob');
    await control(presenter, 'Start').click();
    await expectPhoneSlide(ada, 'Alpha', BODY);
    await session.commands.acknowledged(1);
    await expect(presenter.getByText('Participants: 2', { exact: true })).toBeVisible();
    await ada.evaluate(() => void ((window as ReloadWatch).notReloaded = true));
    const banner = ada.locator('.live-banner').filter({ hasText: 'Reconnecting...' });

    // When the browser is offline, counted from the moment the page says so
    await adaContext.setOffline(true);
    await expect(banner).toBeVisible();
    const offlineSince = Date.now();
    await control(presenter, 'Next').click();
    await expect(presenter.getByText('Slide 2 of 2', { exact: true })).toBeVisible();
    const other = await (await newClientContext()).newPage();
    await other.goto(`/j/${code}`);
    await other.getByLabel('Nickname').fill('Ada');
    await other.getByRole('button', { name: 'Join', exact: true }).click();

    // Then the nickname stays taken
    await expect(other.getByText(TAKEN)).toBeVisible();

    // When the rest of the minute has passed: the one fixed wait of these journeys (AC-3)
    await ada.waitForTimeout(Math.max(0, OFFLINE_MS - (Date.now() - offlineSince)));
    expect(Date.now() - offlineSince).toBeGreaterThanOrEqual(OFFLINE_MS);
    await expect(banner).toBeVisible();
    await expect(ada.getByRole('heading', { level: 2, name: 'Alpha' })).toBeVisible();
    await adaContext.setOffline(false);

    // Then, without a reload
    await expect(ada.getByRole('heading', { level: 2, name: 'Beta' })).toBeVisible({
      timeout: 15_000,
    });
    await expectPhoneSlide(ada, 'Beta', BODY);
    await expect(banner).toHaveCount(0);
    expect(await ada.evaluate(() => (window as ReloadWatch).notReloaded)).toBe(true);
    const listed = presenter.getByRole('region', { name: 'Participants' }).getByRole('listitem');
    await expect(listed.locator('bdi').getByText('Ada', { exact: true })).toHaveCount(1);
    await expect(listed).toHaveCount(2);
    await expect(presenter.getByText('Participants: 2', { exact: true })).toBeVisible();

    // When
    await control(presenter, 'Remove Ada').click();

    // Then it was the same seat
    await expect(
      ada.getByRole('heading', { level: 1, name: 'You were removed from this session' }),
    ).toBeVisible();
  });
});
