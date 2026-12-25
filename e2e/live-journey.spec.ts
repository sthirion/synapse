import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { submitSignIn, userMenuButton } from './helpers/host';
import { expectScreenSlide, openBigScreenWindow, prepareVenue } from './support/bigscreen';
import { control } from './support/editor';
import { PHONE } from './support/layout';
import { hostSession, presentThroughUi } from './support/live';
import { expectPhoneSlide } from './support/phone';
import { expectImageLoaded, SQUARE_IMAGE, uniquePresentationTitle } from './support/presentations';
import { presenterHeading } from './support/sessions';
import { addMember } from './support/workspaces';

const ALT = 'A red square';
const SLIDES = [
  { title: 'Welcome', body: 'Three questions, one after another.' },
  { title: 'Agenda', body: 'First the quiz, then the poll.' },
  { title: 'Questions', body: 'Ask us anything at the end.' },
];

const slide = (n: number) => {
  const found = SLIDES[n - 1];
  if (!found) throw new Error(`There is no slide ${n}.`);
  return found;
};

interface Clients {
  readonly presenter: Page;
  readonly phones: readonly Page[];
  readonly screens: readonly Page[];
}

/** Every client shows slide `n`, each in its own way. */
async function expectEveryoneOn(clients: Clients, n: number): Promise<void> {
  const { title, body } = slide(n);
  await expect(
    clients.presenter.getByText(`Slide ${n} of ${SLIDES.length}`, { exact: true }),
  ).toBeVisible();
  for (const phone of clients.phones) await expectPhoneSlide(phone, title, body);
  for (const screen of clients.screens) await expectScreenSlide(screen, title, body);
}

test.describe('Everyone follows the host @TEST', () => {
  // Seven browser contexts and two signed-in devices in one journey.
  test.slow();

  test('participants join three ways and every client follows each step', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given a host who chose "Present", with both big screens open
    const session = await presentThroughUi({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: SLIDES,
      image: { path: SQUARE_IMAGE, alt: ALT },
    });
    const { page: presenter, commands } = session;
    const hostScreen = await openBigScreenWindow(presenter);
    const venue = await prepareVenue(session, newClientContext);
    await venue.page.goto(venue.path);
    const screens = [hostScreen, venue.page];
    const openPhone = async () => (await newClientContext({ viewport: PHONE })).newPage();
    const [byCode, byLink, byQr] = [await openPhone(), await openPhone(), await openPhone()];

    // When they join by the typed code, by the link and by the QR link
    await byCode.goto('/join');
    await byCode
      .getByLabel('Session code')
      .fill(`${session.code.slice(0, 3)} ${session.code.slice(3)}`);
    await byCode.getByLabel('Session code').press('Enter');
    await byCode.getByLabel('Nickname').fill('Ada');
    await byCode.getByRole('button', { name: 'Join', exact: true }).click();

    await byLink.goto(`/j/${session.code}`);
    await byLink.getByLabel('Nickname').fill('Grace');
    await byLink.getByRole('button', { name: 'Join', exact: true }).click();

    const linkText = await hostScreen
      .locator('.bigscreen__join p')
      .filter({ hasText: `/j/${session.code}` })
      .innerText();
    await byQr.goto(`${new URL(session.api.baseURL).protocol}//${linkText}`);
    await byQr.getByLabel('Nickname').fill('Linus');
    await byQr.getByRole('button', { name: 'Join', exact: true }).click();

    // Then each is in, and the host's views count three
    for (const [phone, nickname] of [
      [byCode, 'Ada'],
      [byLink, 'Grace'],
      [byQr, 'Linus'],
    ] as const) {
      await expect(phone.getByText("You're in")).toBeVisible();
      await expect(phone.getByText(nickname, { exact: true })).toBeVisible();
    }
    await expect(presenter.getByText('Participants: 3', { exact: true })).toBeVisible();
    for (const screen of screens) {
      await expect(screen.getByText('3 participants', { exact: true })).toBeVisible();
    }
    const clients = { presenter, phones: [byCode, byLink, byQr], screens };

    // When, and then after each step and before the next one
    await control(presenter, 'Start').click();
    await expectEveryoneOn(clients, 1);
    for (const screen of screens) {
      await expectImageLoaded(screen.getByRole('img', { name: ALT }));
    }
    await commands.acknowledged(1);
    await control(presenter, 'Next').click();
    await expectEveryoneOn(clients, 2);
    await commands.acknowledged(2);
    await control(presenter, 'Next').click();
    await expectEveryoneOn(clients, 3);
    await commands.acknowledged(3);
    await control(presenter, 'Previous').click();
    await expectEveryoneOn(clients, 2);

    // When the same host moves on from the remote on a second device
    const remote = await (await newClientContext({ viewport: PHONE })).newPage();
    await submitSignIn(remote, session.host);
    await expect(userMenuButton(remote, session.host.displayName)).toBeVisible();
    await remote.goto(session.remotePath);
    await control(remote, 'Next').click();

    // Then
    await expect(remote.getByText('Slide 3 of 3', { exact: true })).toBeVisible();
    await expectEveryoneOn(clients, 3);
  });

  test('member who is not the host and a signed-out person cannot control it', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slideTitles: ['Alpha'],
      organization: true,
    });
    session.close();
    const editor = await addMember(
      { api: session.api, workspace: session.workspace, outbox: request, newClientContext },
      'editor',
    );
    const stranger = await (await newClientContext()).newPage();

    // When
    await editor.page.goto(session.presentPath);
    await stranger.goto(session.presentPath);

    // Then
    await expect(presenterHeading(editor.page, 'You cannot control this session')).toBeVisible();
    await expect(stranger).toHaveURL(/\/signin/);
  });

  test('person with a code that no session uses is told so', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given the code of a session that has ended, which no session uses any more
    const session = await hostSession({
      context: page.context(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slideTitles: ['Alpha'],
    });
    await session.command({ cmd: 'end' });
    session.close();
    const visitor = await (await newClientContext({ viewport: PHONE })).newPage();

    // When
    await visitor.goto(`/j/${session.code}`);

    // Then
    await expect(
      visitor.getByRole('heading', { level: 1, name: 'No session with this code' }),
    ).toBeVisible();
  });
});
