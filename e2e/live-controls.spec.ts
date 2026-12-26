import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  bigScreenHeading,
  expectScreenSlide,
  groupedCode,
  openBigScreenWindow,
  prepareVenue,
  qrCode,
  reconnectingBanner,
} from './support/bigscreen';
import { control } from './support/editor';
import { PHONE } from './support/layout';
import { hostSession, joinThroughUi, presentThroughUi, tapLiveSocket } from './support/live';
import { expectPhoneSlide } from './support/phone';
import { uniquePresentationTitle } from './support/presentations';
import { watchForText } from './support/watch';

const SLIDES = [
  { title: 'Welcome', body: 'Three questions, one after another.' },
  { title: 'Agenda', body: 'First the quiz, then the poll.' },
] as const;
const [FIRST, SECOND] = SLIDES;

const LOCKED = 'The host has locked joining. Ask the host to unlock it, then try again.';
const ENDED = 'This session has ended';
const REMOVED = 'You were removed from this session';
const TAKEN = 'Someone in this session already uses this nickname. Choose another.';
const BROKEN = 'This display link does not work';
const BLANKED = 'The host has blanked the screen';
const RECONNECTING = 'Reconnecting...';

const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const names = (screen: Page) => screen.getByRole('main').getByRole('listitem');

type NewClient = (options?: { viewport: typeof PHONE }) => Promise<BrowserContext>;

const newPhone = async (newClientContext: NewClient) =>
  (await newClientContext({ viewport: PHONE })).newPage();

/** The join area with its code and link is on the screen, or nowhere on it. */
async function expectJoinArea(screen: Page, code: string, shown: boolean): Promise<void> {
  const count = shown ? 1 : 0;
  await expect(screen.getByText(groupedCode(code), { exact: true })).toHaveCount(count);
  await expect(screen.getByText(`/j/${code}`)).toHaveCount(count);
  await expect(qrCode(screen)).toHaveCount(count);
}

/** A signed-in host who chose "Present", with the host's big-screen window and a venue PC. */
async function presentWithScreens(
  options: Parameters<typeof presentThroughUi>[0],
  newClientContext: NewClient,
) {
  const session = await presentThroughUi(options);
  const hostScreen = await openBigScreenWindow(session.page);
  const venue = await prepareVenue(session, newClientContext);
  await venue.page.goto(venue.path);
  return { ...session, presenter: session.page, hostScreen, venue };
}

test.describe('Host controls a session that others follow @TEST', () => {
  // Several browser contexts in each journey.
  test.slow();

  test('host locks joining, hides the banner, blanks and ends', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given joined phones and both big screens on the first slide
    const session = await presentWithScreens(
      {
        context: page.context(),
        request,
        baseURL,
        title: uniquePresentationTitle(),
        slides: SLIDES,
      },
      newClientContext,
    );
    const { presenter, hostScreen, venue, code } = session;
    const screens = [hostScreen, venue.page];
    const phones = [await newPhone(newClientContext), await newPhone(newClientContext)];
    for (const [index, phone] of phones.entries()) {
      await joinThroughUi(phone, code, `Guest ${index + 1}`);
    }
    await control(presenter, 'Start').click();
    for (const phone of phones) await expectPhoneSlide(phone, FIRST.title, FIRST.body);
    for (const screen of screens) await expectScreenSlide(screen, FIRST.title, FIRST.body);

    // When
    await control(presenter, 'Lock joining').click();
    await expect(control(presenter, 'Unlock joining')).toBeVisible();
    const newcomer = await newPhone(newClientContext);
    await newcomer.goto(`/j/${code}`);

    // Then
    await expect(newcomer.getByText(LOCKED)).toBeVisible();

    // When
    await control(presenter, 'Unlock joining').click();
    await expect(control(presenter, 'Lock joining')).toBeVisible();
    await newcomer.getByRole('button', { name: 'Try again' }).click();

    // Then
    await expect(newcomer.getByLabel('Nickname')).toBeVisible();

    // When
    for (const screen of screens) await expectJoinArea(screen, code, true);
    await control(presenter, 'Hide join banner').click();

    // Then
    for (const screen of screens) {
      await expectJoinArea(screen, code, false);
      await expectScreenSlide(screen, FIRST.title, FIRST.body);
    }

    // When
    const before = await Promise.all(phones.map((phone) => phone.getByRole('main').innerText()));
    await control(presenter, 'Blank big screen').click();

    // Then
    for (const screen of screens) {
      await expect(bigScreenHeading(screen)).toHaveText(BLANKED);
      await expect(screen.locator('.live-slide')).toHaveCount(0);
    }
    for (const [index, phone] of phones.entries()) {
      await expect(phone.getByRole('main')).toHaveText(before[index] ?? '', { useInnerText: true });
    }

    // When a phone reloads while the big screen is blank
    const [reloaded] = phones;
    if (!reloaded) throw new Error('There is no phone.');
    await reloaded.reload();

    // Then it shows the current slide, and the big screens stay blank
    await expectPhoneSlide(reloaded, FIRST.title, FIRST.body);
    await expect(reloaded.getByText(BLANKED)).toHaveCount(0);
    await expect(reloaded.getByLabel('Nickname')).toHaveCount(0);
    for (const screen of screens) {
      await expect(bigScreenHeading(screen)).toHaveText(BLANKED);
      await expect(screen.locator('.live-slide')).toHaveCount(0);
    }

    // When
    await control(presenter, 'End session').click();
    await presenter
      .getByRole('dialog', { name: 'End this session?' })
      .getByRole('button', { name: 'End session' })
      .click();

    // Then
    for (const client of [...phones, ...screens, presenter]) {
      await expect(heading(client, ENDED)).toBeVisible();
    }

    // When a new person opens the link, and a phone reloads
    await newcomer.goto(`/j/${code}`);
    const [phone] = phones;
    if (!phone) throw new Error('There is no phone.');
    await expect(phone).toHaveURL(new RegExp(`/live/${session.sessionId}$`));
    await phone.reload();

    // Then
    await expect(heading(newcomer, 'No session with this code')).toBeVisible();
    await expect(heading(phone, ENDED)).toBeVisible();
  });

  test('host removes people, who stay out until restored', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given two participants in the lobby of both big screens
    const session = await presentWithScreens(
      {
        context: page.context(),
        request,
        baseURL,
        title: uniquePresentationTitle(),
        slides: SLIDES,
      },
      newClientContext,
    );
    const { presenter, hostScreen, venue, code, sessionId } = session;
    const screens = [hostScreen, venue.page];
    const ada = await newPhone(newClientContext);
    const bea = await newPhone(newClientContext);
    await joinThroughUi(ada, code, 'Ada');
    await joinThroughUi(bea, code, 'Bea');
    for (const screen of screens) await expect(names(screen)).toHaveText(['Bea', 'Ada']);

    // When
    await control(presenter, 'Remove Ada').click();

    // Then
    await expect(heading(ada, REMOVED)).toBeVisible();
    for (const screen of screens) await expect(names(screen)).toHaveText(['Bea']);

    // When the same browser opens the link again
    await ada.goto(`/j/${code}`);

    // Then
    await expect(heading(ada, REMOVED)).toBeVisible();

    // When another browser takes the removed nickname
    const other = await newPhone(newClientContext);
    await other.goto(`/j/${code}`);
    await other.getByLabel('Nickname').fill('Ada');
    await other.getByRole('button', { name: 'Join', exact: true }).click();

    // Then
    await expect(other.getByText(TAKEN)).toBeVisible();

    // When a second removed browser deletes the page's marker and submits a new nickname
    await control(presenter, 'Remove Bea').click();
    await expect(heading(bea, REMOVED)).toBeVisible();
    await bea.evaluate((key) => localStorage.removeItem(key), `synapse.join.${sessionId}`);
    await bea.goto(`/j/${code}`);
    await bea.getByLabel('Nickname').fill('Beatrix');
    await bea.getByRole('button', { name: 'Join', exact: true }).click();

    // Then the server refuses
    await expect(heading(bea, REMOVED)).toBeVisible();
    for (const screen of screens) await expect(names(screen)).toHaveCount(0);

    // When
    await control(presenter, 'Restore Ada').click();
    await expect(control(presenter, 'Remove Ada')).toBeVisible();
    await ada.goto(`/j/${code}`);

    // Then
    await expect(ada.getByText("You're in")).toBeVisible();
    await expect(ada.getByText('Ada', { exact: true })).toBeVisible();

    // When
    await control(presenter, 'Start').click();

    // Then
    await expectPhoneSlide(ada, FIRST.title, FIRST.body);
  });

  test('host replaces the display link', async ({
    page,
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given an open display link, a phone and the host's big-screen window
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const session = await presentWithScreens(
      { context, request, baseURL, title: uniquePresentationTitle(), slides: SLIDES },
      newClientContext,
    );
    const { presenter, hostScreen, venue, code, commands } = session;
    expect(presenter.context()).toBe(page.context());
    const phone = await newPhone(newClientContext);
    await joinThroughUi(phone, code, 'Ada');
    const dialog = presenter.getByRole('dialog', { name: 'Create a new display link?' });

    // When the host cancels
    await control(presenter, 'Copy display link').click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await control(presenter, 'Start').click();

    // Then the open display keeps following
    await expectScreenSlide(venue.page, FIRST.title, FIRST.body);
    await commands.acknowledged(1);
    await expectPhoneSlide(phone, FIRST.title, FIRST.body);
    await expectScreenSlide(hostScreen, FIRST.title, FIRST.body);
    const reconnections = [
      await watchForText(phone, RECONNECTING),
      await watchForText(hostScreen, RECONNECTING),
    ];

    // When
    await control(presenter, 'Copy display link').click();
    await dialog.getByRole('button', { name: 'Create and copy' }).click();

    // Then the old display stops, without a reload
    await expect(heading(venue.page, BROKEN)).toBeVisible();
    await expect(venue.page.getByRole('main')).not.toContainText(groupedCode(code));
    await expect(venue.page.getByRole('main')).not.toContainText(`/j/${code}`);
    await expect(qrCode(venue.page)).toHaveCount(0);

    // When the copied link is opened elsewhere
    await expect(
      presenter.getByRole('status').filter({ hasText: 'Display link copied.' }),
    ).toBeVisible();
    const copied = await presenter.evaluate(() => navigator.clipboard.readText());
    const replacement = await (await newClientContext()).newPage();
    await replacement.goto(copied);

    // Then
    await expectScreenSlide(replacement, FIRST.title, FIRST.body);

    // When
    await control(presenter, 'Next').click();

    // Then the phone and the host's window stayed connected
    await expectPhoneSlide(phone, SECOND.title, SECOND.body);
    await expectScreenSlide(hostScreen, SECOND.title, SECOND.body);
    await expectScreenSlide(replacement, SECOND.title, SECOND.body);
    await expect(reconnectingBanner(hostScreen)).toHaveCount(0);
    for (const sawReconnecting of reconnections) {
      // `false`: never disconnected, and still the same document.
      expect(await sawReconnecting()).toBe(false);
    }

    // When the old link is opened again
    const late = await (await newClientContext()).newPage();
    await late.goto(venue.path);

    // Then
    await expect(heading(late, BROKEN)).toBeVisible();
  });

  test('a connection drop that has recovered is still noticed', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given a watched phone and host big-screen window
    const session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: SLIDES,
    });
    try {
      const hostScreen = await page.context().newPage();
      const phone = await newPhone(newClientContext);
      const taps = [await tapLiveSocket(hostScreen), await tapLiveSocket(phone)];
      await hostScreen.goto(session.screenPath);
      await joinThroughUi(phone, session.code, 'Ada');
      await session.command({ cmd: 'start' });
      await expectScreenSlide(hostScreen, FIRST.title, FIRST.body);
      await expectPhoneSlide(phone, FIRST.title, FIRST.body);
      for (const tap of taps) await tap.upgraded();
      const reconnections = [
        await watchForText(hostScreen, RECONNECTING),
        await watchForText(phone, RECONNECTING),
      ];
      const banners = [
        reconnectingBanner(hostScreen),
        phone.locator('.live-banner').filter({ hasText: RECONNECTING }),
      ];

      // When each connection is dropped and restored
      for (const [index, tap] of taps.entries()) {
        await tap.drop();
        await expect(banners[index]!).toBeVisible();
        await tap.restore();
        await expect(banners[index]!).toHaveCount(0);
      }

      // Then
      for (const sawReconnecting of reconnections) {
        expect(await sawReconnecting()).toBe(true);
      }
    } finally {
      session.close();
    }
  });
});
