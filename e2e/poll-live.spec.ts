import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  expectBigScreenState,
  expectNoSideOverflow,
  expectUncut,
  FULL_HD,
  prepareVenue,
} from './support/bigscreen';
import { watchForProblems } from './support/console';
import { hasHorizontalOverflow, PHONE } from './support/layout';
import { hostSession, type HostedSession } from './support/live';
import { expectAccessibleState, FONTS, setFont } from './support/phone';
import { seedPollDeck, type PollSeed } from './support/poll';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';
import { joinPhone } from './support/quiz-views';

const PRESENTER = { width: 1024, height: 768 };
const ALT = 'A red square';
const QUESTION = 'Where should we meet next year?';
const OPTIONS = ['Sea', 'Mountains', 'City', 'Forest', 'Lake', 'Desert', 'Island', '<i>Home</i>'];
/** What moves the session on to each phase, in order. */
const PHASES = [
  { phase: 'open', command: null },
  { phase: 'closed', command: 'closeAnswers' },
  { phase: 'results', command: 'revealResults' },
] as const;

interface Start {
  readonly context: BrowserContext;
  readonly request: Parameters<typeof hostSession>[0]['request'];
  readonly baseURL: string | undefined;
  readonly poll: PollSeed;
  readonly newClientContext: (options?: {
    viewport: { width: number; height: number };
  }) => Promise<BrowserContext>;
}

/** A session in the lobby with every view of it open, each watched for console errors. */
async function openEveryView({ poll, newClientContext, ...options }: Start) {
  const session = await hostSession({
    ...options,
    title: 'Poll round',
    seedDeck: (api, workspaceId, title) => seedPollDeck(api, workspaceId, poll, title),
  });
  const open = async (path: string, viewport: { width: number; height: number }) => {
    const page = await options.context.newPage();
    await page.setViewportSize(viewport);
    const problems = await watchForProblems(page);
    await page.goto(path);
    return { page, problems };
  };
  const presenter = await open(session.presentPath, PRESENTER);
  const remote = await open(session.remotePath, PHONE);
  const hostScreen = await open(session.screenPath, FULL_HD);
  const venue = await prepareVenue(session, () => newClientContext({ viewport: FULL_HD }));
  const venueProblems = await watchForProblems(venue.page);
  await venue.page.goto(venue.path);
  const phone = await joinPhone(session.code, newClientContext, 'Ada');
  return {
    session,
    phone: phone.page,
    presenter: presenter.page,
    remote: remote.page,
    screens: [hostScreen.page, venue.page],
    problems: [
      presenter.problems,
      remote.problems,
      hostScreen.problems,
      venueProblems,
      phone.problems,
    ],
  };
}

/** From the lobby over the intro slide to the poll. */
async function openPoll(session: HostedSession): Promise<void> {
  await session.command({ cmd: 'start' });
  await session.command({ cmd: 'next' });
}

const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 2, name, exact: true });
const optionItems = (page: Page, question: string) =>
  page.getByRole('list', { name: question, exact: true }).getByRole('listitem');
const voteButtons = (page: Page, question: string) =>
  page.getByRole('group', { name: question, exact: true }).getByRole('button');

/** Question and options in order, in result rows or, on a phone before the reveal, as buttons. */
async function expectPollTexts(
  page: Page,
  poll: PollSeed,
  options: typeof optionItems = optionItems,
): Promise<void> {
  await expect(heading(page, poll.question)).toBeVisible();
  await expect(options(page, poll.question)).toHaveCount(poll.options.length);
  await expect(options(page, poll.question)).toContainText([...poll.options]);
  await expect(page.locator('main i, .quiz-options button, .quiz-options a')).toHaveCount(0);
  await expect(page.locator('.live-countdown')).toHaveCount(0);
}

test.describe('Live poll views @TEST', () => {
  test('every view shows the question and eight options while open, closed and revealed', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given a session on a poll with 8 options and an image, on every view
    const poll: PollSeed = {
      question: QUESTION,
      options: OPTIONS,
      image: { path: SQUARE_IMAGE, alt: ALT },
    };
    const views = await openEveryView({ context, request, baseURL, newClientContext, poll });
    const { session, phone, presenter, remote, screens } = views;

    // When the poll opens
    await openPoll(session);

    for (const { phase, command } of PHASES) {
      // When the host moves on to the next phase
      if (command) await session.command({ cmd: command });

      // Then the phone offers the options until the reveal, and no image
      // The visible phase text, not the screen reader announcement of the same words.
      const closed = phone.locator('main p:not([data-testid])', { hasText: 'Voting is closed' });
      await expect(closed).toHaveCount(phase === 'closed' ? 1 : 0);
      const revealed = phase === 'results';
      await expectPollTexts(phone, poll, revealed ? optionItems : voteButtons);
      await expect(phone.getByRole('main').locator('button')).toHaveCount(
        revealed ? 0 : poll.options.length,
      );
      await expect(phone.getByRole('main').locator('input, img')).toHaveCount(0);
      await expectAccessibleState(phone);

      // Then both big screens show the texts and the image
      for (const screen of screens) {
        await expectPollTexts(screen, poll);
        await expectImageLoaded(screen.getByRole('img', { name: ALT }));
        await expectUncut(screen.locator('.live-slide--poll h2, .quiz-option'));
        await expectBigScreenState(screen);
      }

      // Then the presenter view shows them; its only image is the page's own one of the slide
      await expectPollTexts(presenter, poll);
      await expect(presenter.locator('img')).toHaveCount(1);
      await expect(presenter.locator('img.live-image')).toBeVisible();
      await expectAccessibleState(presenter);

      // Then the remote has the question as its title, and no options or image
      await expect(remote.locator('h2.remote__title')).toHaveText(poll.question);
      await expect(remote.locator('.quiz-options, img, .live-countdown')).toHaveCount(0);
      await expectAccessibleState(remote);

      // Then both host views name the phase in the poll's own words
      const phaseText = {
        open: 'Voting is open',
        closed: 'Voting is closed',
        results: 'Results are in',
      }[phase];
      for (const view of [presenter, remote]) {
        await expect(view.locator('p:not([data-testid])', { hasText: phaseText })).toBeVisible();
      }
    }

    for (const { consoleErrors, pageErrors } of views.problems) {
      expect([...consoleErrors, ...pageErrors]).toEqual([]);
    }
    session.close();
  });

  test('the longest texts without spaces never scroll sideways, also in a wide font', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given a question of 200 and 8 options of 100 characters without spaces
    const poll: PollSeed = {
      question: 'W'.repeat(200),
      options: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${'W'.repeat(99)}${n}`),
    };
    const views = await openEveryView({ context, request, baseURL, newClientContext, poll });
    const { session, phone, presenter, remote, screens } = views;

    // When the poll opens
    await openPoll(session);

    for (const { command } of PHASES) {
      // When the host moves on to the next phase
      if (command) await session.command({ cmd: command });

      // Then the 320 px phone and every other view hold the texts within their width
      for (const page of [presenter, ...screens]) await expectPollTexts(page, poll);
      const phoneOptions = command === 'revealResults' ? optionItems : voteButtons;
      await expectPollTexts(phone, poll, phoneOptions);
      await expect(remote.locator('h2.remote__title')).toHaveText(poll.question);
      for (const font of FONTS) {
        for (const page of [phone, remote, presenter, ...screens]) {
          await setFont(page, font);
          await expectNoSideOverflow(
            page.locator('main h2.quiz-question, h2.remote__title, h2.live-slide__title'),
          ).catch((error: unknown) => {
            throw new Error(`${page.url()} in ${font ?? 'system-ui'}: ${String(error)}`);
          });
          expect(await hasHorizontalOverflow(page), `${page.url()} ${font}`).toBe(false);
        }
        for (const page of [phone, presenter, ...screens]) {
          await expectNoSideOverflow(
            page.locator('.quiz-options, .poll-options, .quiz-option__label'),
          );
        }
      }
      // Still in the wide font.
      await expectAccessibleState(phone);
      await expectAccessibleState(remote);
    }

    for (const { consoleErrors, pageErrors } of views.problems) {
      expect([...consoleErrors, ...pageErrors]).toEqual([]);
    }
    session.close();
  });
});
