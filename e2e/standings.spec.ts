/**
 * What a unit test cannot measure of the standings: sizes, positions, contrast, focus indicators and
 * one show and hide by keyboard over the real server. Full quiz journeys are not tested here.
 */
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  expectFocusContrastInBothSchemes,
  expectNonTextContrast,
  expectNoViolationsInBothSchemes,
  allAxeRules,
} from './support/accessibility';
import {
  expectBigScreenState,
  expectNoScroll,
  expectNoSideOverflow,
  expectTextSizes,
  expectUncut,
  FULL_HD,
  qrCode,
} from './support/bigscreen';
import { tabTo } from './support/keyboard';
import { PHONE } from './support/layout';
import {
  hostSession,
  joinByApi,
  joinThroughUi,
  tapLiveSocket,
  watchCommandAcks,
  type HostedSession,
} from './support/live';
import { expectAccessibleState, expectPhoneReady, LONG_NICKNAME } from './support/phone';
import { seedQuizDeck } from './support/quiz';

const PRESENTER = { width: 1024, height: 768 };
const SCHEMES = ['light', 'dark'] as const;
const VIEWS = ['leaderboard', 'podium'] as const;
/** CI renders `system-ui` wider than Windows does, so long texts are checked in a wide font too. */
const FONTS = [null, 'Verdana, sans-serif'] as const;
const WAITING = 'Waiting for the standings...';
const EMPTY = 'No participants to show.';
const QUESTION = 'Which planet is the largest?';

type View = (typeof VIEWS)[number];

interface Start {
  readonly context: BrowserContext;
  readonly request: Parameters<typeof hostSession>[0]['request'];
  readonly baseURL: string | undefined;
}

/** A started session on its only, and so last, quiz slide: both views are allowed at the reveal. */
async function startQuestion(options: Start): Promise<HostedSession> {
  const session = await hostSession({
    ...options,
    title: 'Quiz round',
    seedDeck: (api, workspaceId, title) =>
      seedQuizDeck(api, workspaceId, { question: QUESTION, options: ['Jupiter', 'Mars'] }, title),
  });
  await session.command({ cmd: 'start' });
  await session.command({ cmd: 'next' });
  return session;
}

/** The host's big screen on a revealed slide with one participant, with its socket tapped. */
async function openRevealedScreen(options: Start) {
  const session = await startQuestion(options);
  await joinByApi(options.baseURL, session.code, 'Ada');
  const page = await options.context.newPage();
  await page.setViewportSize(FULL_HD);
  const tap = await tapLiveSocket(page);
  await page.goto(session.screenPath);
  await tap.upgraded();
  // Revealed only now, so that this `state` comes over the tapped WebSocket and not by polling.
  await session.command({ cmd: 'revealResults' });
  await tap.received({ phase: 'results' });
  return { session, page, tap };
}

/**
 * One entry per rank. Five is more than the server sends for a podium, but as many as the contract
 * allows.
 */
const entries = (ranks: readonly number[], names: readonly string[] = []) =>
  ranks.map((rank, index) => ({
    rank,
    nickname: names[index] ?? LONG_NICKNAME,
    total: 20_000,
  }));

const items = (page: Page) => page.locator('.standings__entry');

async function setFont(page: Page, family: string | null): Promise<void> {
  // Through the CSSOM: the content security policy refuses an added style element.
  await page.evaluate((font) => {
    document.body.style.fontFamily = font ?? '';
  }, family);
}

async function boxOf(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error('The element has no box.');
  return box;
}

async function expectStandingsUncut(page: Page): Promise<void> {
  await expectUncut(
    page.locator(
      '.standings__heading, .standings__entry, .standings__rank, .standings__name, .standings__total',
    ),
  );
  await expectNoSideOverflow(
    page.locator('.standings__heading, .standings__entry, .standings__name, .standings__total'),
  );
  await expectTextSizes(page);
  await expectNoScroll(page);
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 2, name });

test.describe('Quiz standings @TEST', () => {
  test('the big screen shows five widest entries of both views uncut and readable', async ({
    context,
    request,
    baseURL,
  }) => {
    test.slow();

    // Given a revealed slide on the big screen with the join area
    const { session, page, tap } = await openRevealedScreen({ context, request, baseURL });
    await expect(qrCode(page)).toBeVisible();
    const shown: Record<View, { title: string; ranks: readonly number[] }> = {
      leaderboard: { title: 'Leaderboard', ranks: [1, 2, 3, 4, 5] },
      // Every entry in the largest style: the tallest and widest a podium can be.
      podium: { title: 'Podium', ranks: [1, 1, 1, 1, 1] },
    };

    for (const view of VIEWS) {
      const { title, ranks } = shown[view];

      // When the view is shown with 5 entries of 24 wide characters and totals of 20,000
      await session.command({ cmd: 'showStandings', view });
      await expect(items(page)).toContainText(['Ada']);
      tap.emit('standings', { view, entries: entries(ranks) });

      // Then nothing is cut off or too small, in the system font and in a wide one
      await expect(heading(page, title)).toBeVisible();
      await expect(page.locator('.standings__name')).toHaveText(Array(5).fill(LONG_NICKNAME));
      await expect(page.locator('.standings__total')).toHaveText(Array(5).fill('20,000 points'));
      await expect(qrCode(page)).toBeVisible();
      for (const font of FONTS) {
        await setFont(page, font);
        await expectStandingsUncut(page);
      }
      await setFont(page, null);

      // Then axe and the emphasis of the first place pass in both themes
      await expectBigScreenState(page);
      if (view === 'podium') {
        for (const colorScheme of SCHEMES) {
          await page.emulateMedia({ colorScheme });
          await expectNonTextContrast(page.locator('.standings__entry--first'), 'borderTopColor');
        }
      }
    }
    session.close();
  });

  test('the podium makes first place larger and equal ranks equally large', async ({
    context,
    request,
    baseURL,
  }) => {
    // Given the podium on the big screen
    const { session, page, tap } = await openRevealedScreen({ context, request, baseURL });
    await session.command({ cmd: 'showStandings', view: 'podium' });
    await expect(items(page)).toContainText(['Ada']);
    const show = async (ranks: readonly number[], names: readonly string[]) => {
      tap.emit('standings', { view: 'podium', entries: entries(ranks, names) });
      await expect(page.locator('.standings__name')).toHaveText([...names]);
      // Rounds repeat the names, so only the ranks show that this round has rendered.
      await expect(page.locator('.standings__rank')).toHaveText(ranks.map(String));
      return Promise.all((await items(page).all()).map(boxOf));
    };

    for (const font of FONTS) {
      await setFont(page, font);

      // When the ranks are 1, 2 and 3
      const [first, second, third] = await show([1, 2, 3], ['Ada', 'Grace', 'Linus']);

      // Then first place is larger than the others
      for (const other of [second, third]) {
        expect(first!.width).toBeGreaterThan(other!.width);
        expect(first!.height).toBeGreaterThan(other!.height);
      }

      // When two share first place, one with a short and one with the longest name
      const tied = await show([1, 1, 3], ['Ada', LONG_NICKNAME, 'Linus']);

      // Then both are the same size and larger than the third
      expect(tied[0]!.width).toBeCloseTo(tied[1]!.width, 0);
      expect(tied[0]!.height).toBeCloseTo(tied[1]!.height, 0);
      expect(tied[0]!.width).toBeGreaterThan(tied[2]!.width);
      expect(tied[0]!.height).toBeGreaterThan(tied[2]!.height);

      // When two share second and then third place
      for (const ranks of [
        [1, 2, 2],
        [1, 3, 3],
      ]) {
        const lower = await show(ranks, ['Ada', 'Grace', LONG_NICKNAME]);

        // Then those two are the same size too
        expect(lower[1]!.width).toBeCloseTo(lower[2]!.width, 0);
        expect(lower[1]!.height).toBeCloseTo(lower[2]!.height, 0);
      }
    }
    session.close();
  });

  test('the waiting and empty texts have contrast in both themes', async ({
    context,
    request,
    baseURL,
  }) => {
    test.slow();

    // Given a revealed slide on the big screen
    const { session, page, tap } = await openRevealedScreen({ context, request, baseURL });

    // When the leaderboard is on and no entries have come
    tap.deliver(() => ({ standings: 'leaderboard' }));

    // Then
    await expect(page.getByText(WAITING, { exact: true })).toBeVisible();
    await expectBigScreenState(page);

    // When an empty list arrives
    tap.emit('standings', { view: 'leaderboard', entries: [] });

    // Then
    await expect(page.getByText(EMPTY, { exact: true })).toBeVisible();
    await expectBigScreenState(page);
    session.close();
  });

  test('a 320 px remote and phone fit the standings buttons and result', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given a remote and a phone 320 px wide, on a question with closed answers
    const session = await startQuestion({ context, request, baseURL });
    const remote = await context.newPage();
    await remote.setViewportSize(PHONE);
    await remote.goto(session.remotePath);
    const phoneContext = await newClientContext({ viewport: PHONE });
    const phone = await phoneContext.newPage();
    const tap = await tapLiveSocket(phone);
    await joinThroughUi(phone, session.code, 'Ada');
    await tap.upgraded();
    await button(phone, 'A: Jupiter').click();
    await expect(phone.getByRole('status').filter({ hasText: 'Answer received' })).toBeVisible();
    await session.command({ cmd: 'closeAnswers' });
    await expect(button(remote, 'Reveal results')).toBeEnabled();
    await expect(remote.locator('.live-countdown')).toHaveCount(0);
    const moves = [button(remote, 'Next'), button(remote, 'Previous')];
    const before = await Promise.all(moves.map(boxOf));
    await expect(button(remote, 'Show leaderboard')).toHaveCount(0);

    // When the results are revealed
    await session.command({ cmd: 'revealResults' });

    // Then the standings buttons appear and the move buttons have not moved
    await expect(button(remote, 'Show leaderboard')).toBeVisible();
    await expect(button(remote, 'Show podium')).toBeVisible();
    expect(await Promise.all(moves.map(boxOf))).toEqual(before);

    // Then the remote fits with both buttons, and with a hide button
    const expectRemoteFits = async () => {
      for (const font of FONTS) {
        await setFont(remote, font);
        await expectPhoneReady(remote);
        await expectNoSideOverflow(
          remote.locator('[data-standings], main p:not(.visually-hidden):visible'),
        );
      }
      await setFont(remote, null);
    };
    await expectRemoteFits();
    await tabTo(remote, button(remote, 'Show leaderboard'));
    await expectFocusContrastInBothSchemes(remote);
    await session.command({ cmd: 'showStandings', view: 'leaderboard' });
    await expect(button(remote, 'Hide leaderboard')).toBeFocused();
    await expect(remote.getByText('Showing the leaderboard')).toBeVisible();
    await expectFocusContrastInBothSchemes(remote);
    await expectRemoteFits();

    // Then the phone's verdict and its real total and rank show
    await expect(phone.locator('.quiz-result').getByText('Correct', { exact: true })).toBeVisible();
    const standing = phone.locator('.own-standing p');
    await expect(standing).toHaveText([/^Total: [1-9][\d,]* points?$/, 'Rank 1 of 1']);

    // When they are as long as they get
    tap.emit('standings', { total: 20_000, rank: 500, players: 500 });

    // Then the phone fits in both themes
    await expect(standing).toHaveText(['Total: 20,000 points', 'Rank 500 of 500']);
    for (const font of FONTS) {
      await setFont(phone, font);
      await expectPhoneReady(phone);
      await expectNoSideOverflow(phone.locator('.own-standing, .own-standing p'));
    }
    session.close();
  });

  test('the host shows and hides the leaderboard by keyboard from the presenter view', async ({
    context,
    request,
    baseURL,
  }) => {
    test.slow();

    // Given a revealed slide on the presenter view and the big screen
    const session = await startQuestion({ context, request, baseURL });
    await joinByApi(baseURL, session.code, 'Ada');
    await session.command({ cmd: 'revealResults' });
    const screen = await context.newPage();
    await screen.setViewportSize(FULL_HD);
    await screen.goto(session.screenPath);
    const presenter = await context.newPage();
    await presenter.setViewportSize(PRESENTER);
    const commands = await watchCommandAcks(presenter);
    await presenter.goto(session.presentPath);
    await commands.ready();
    const show = button(presenter, 'Show leaderboard');
    const hide = button(presenter, 'Hide leaderboard');

    // When the host reaches "Show leaderboard" with Tab and presses Enter
    await tabTo(presenter, show);
    await expectNoViolationsInBothSchemes(presenter, { rules: allAxeRules });
    await expectFocusContrastInBothSchemes(presenter);
    await presenter.keyboard.press('Enter');

    // Then the big screen follows and the focus is on "Hide leaderboard"
    await expect(heading(screen, 'Leaderboard')).toBeVisible();
    await expect(items(screen)).toContainText(['Ada']);
    await expect(hide).toBeFocused();
    await commands.acknowledged(1);
    await expect(presenter.getByText('Showing the leaderboard')).toBeVisible();
    await expectAccessibleState(presenter);
    await expectFocusContrastInBothSchemes(presenter);

    // When the host presses Enter again
    await presenter.keyboard.press('Enter');

    // Then the big screen shows the slide and the focus is back
    await expect(screen.getByRole('heading', { level: 2, name: QUESTION })).toBeVisible();
    await expect(items(screen)).toHaveCount(0);
    await expect(show).toBeFocused();
    await commands.acknowledged(2);
    await expectAccessibleState(presenter);
    await expectFocusContrastInBothSchemes(presenter);
    session.close();
  });
});
