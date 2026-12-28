/** A quiz across server restarts, on a server of the test's own. */
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { FULL_HD, openBigScreenWindow, prepareVenue } from './support/bigscreen';
import { PHONE } from './support/layout';
import { presentThroughUi } from './support/live';
import { RECONNECT_MS } from './support/own-server';
import { uniquePresentationTitle } from './support/presentations';
import { seedQuizDeck } from './support/quiz';
import {
  alert,
  answered,
  button,
  correctPoints,
  entryText,
  heading,
  joinPhone,
  NOT_SENT,
  ownStanding,
  received,
  RECEIVED,
  reconnecting,
  result,
  standingEntries,
  standingTexts,
} from './support/quiz-views';
import { watchForText } from './support/watch';

const QUESTION = 'Which planet is the largest?';

async function expectReconnecting(pages: readonly Page[]): Promise<void> {
  for (const page of pages) await expect(reconnecting(page)).toBeVisible();
}

async function expectReconnected(pages: readonly Page[]): Promise<void> {
  for (const page of pages) {
    await expect(reconnecting(page)).toHaveCount(0, { timeout: RECONNECT_MS });
  }
}

test.describe('A quiz across server restarts @TEST', () => {
  test('an open question and a shown leaderboard survive a restart', async ({
    ownServer,
    newClientContext,
  }) => {
    // A sign-up, five pages and three server starts, each restart with reconnect tries 5 s apart.
    test.setTimeout(150_000);

    // Given an open question of 120 seconds on a server of its own, answered by Ada only
    await ownServer.start();
    const { baseURL } = ownServer;
    const client = (viewport?: typeof PHONE) =>
      newClientContext({ baseURL, ...(viewport ? { viewport } : {}) });
    const hostContext = await client();
    const session = await presentThroughUi({
      context: hostContext,
      request: hostContext.request,
      baseURL,
      title: uniquePresentationTitle(),
      seedDeck: (api, workspaceId, title) =>
        seedQuizDeck(api, workspaceId, { question: QUESTION, options: ['Jupiter', 'Mars'] }, title),
    });
    const { page: presenter, commands } = session;
    const hostScreen = await openBigScreenWindow(presenter);
    await hostScreen.setViewportSize(FULL_HD);
    const venue = await prepareVenue(session, () => client());
    await venue.page.setViewportSize(FULL_HD);
    await venue.page.goto(venue.path);
    const screens = [hostScreen, venue.page];
    const phoneClient = () => client(PHONE);
    const ada = (await joinPhone(session.code, phoneClient, 'Ada')).page;
    const grace = (await joinPhone(session.code, phoneClient, 'Grace')).page;
    const pages = [presenter, ...screens, ada, grace];

    let sent = 0;
    const press = async (name: string) => {
      await button(presenter, name).click();
      await commands.acknowledged(++sent);
    };
    const stop = async () => {
      await ownServer.stop();
      await expectReconnecting(pages);
      await commands.connectionLost();
    };
    const start = async () => {
      await ownServer.start();
      await expectReconnected(pages);
      await commands.ready();
    };
    const expectOpenQuestion = async (count: number) => {
      for (const view of pages) await expect(heading(view, QUESTION)).toBeVisible();
      for (const screen of screens) {
        await expect(answered(screen)).toHaveText(`Answered: ${count}`);
      }
      await expect(presenter.getByText(`Answers: ${count}`, { exact: true })).toBeVisible();
    };

    await press('Start');
    await press('Next');
    await button(ada, 'A: Jupiter').click();
    await expect(received(ada)).toHaveText(RECEIVED);
    await expectOpenQuestion(1);
    const sameDocuments = await Promise.all(pages.map((page) => watchForText(page, QUESTION)));

    // When the server stops and Grace taps an option
    await stop();
    await button(grace, 'B: Mars').click();

    // Then it is not sent
    await expect(alert(grace, NOT_SENT)).toBeVisible();

    // When the server starts again
    await start();

    // Then, without a reload, the question is open again with Ada's answer only
    for (const sameDocument of sameDocuments) expect(await sameDocument()).toBe(true);
    await expectOpenQuestion(1);
    await expect(received(ada)).toHaveText(RECEIVED);
    await expect(received(grace)).toHaveCount(0);

    // When Grace answers
    await button(grace, 'B: Mars').click();

    // Then
    await expect(received(grace)).toHaveText(RECEIVED);
    await expectOpenQuestion(2);

    // When the results are revealed and the leaderboard is shown
    await press('Reveal results');
    const points = await correctPoints(ada);
    await expect(result(grace)).toHaveText(['Not correct', '0 points']);
    await press('Show leaderboard');

    // Then the totals on the phones equal the entries
    const entries = [entryText(1, 'Ada', points), entryText(2, 'Grace', 0)];
    const expectStandings = async () => {
      for (const screen of screens) {
        await expect(heading(screen, 'Leaderboard')).toBeVisible();
        await expect(standingEntries(screen)).toHaveText(entries);
      }
      await expect(ownStanding(ada)).toHaveText(standingTexts(points, 1, 2));
      await expect(ownStanding(grace)).toHaveText(standingTexts(0, 2, 2));
    };
    await expectStandings();

    // When the server restarts with the leaderboard shown
    await stop();
    await start();

    // Then entries, ranks and totals are the same
    for (const sameDocument of sameDocuments) expect(await sameDocument()).toBe(true);
    await expectStandings();

    // When the host hides the leaderboard
    await press('Hide leaderboard');

    // Then
    for (const screen of screens) {
      await expect(heading(screen, QUESTION)).toBeVisible();
      await expect(standingEntries(screen)).toHaveCount(0);
    }

    // When the host shows it again, so that the restarted server has to send the standings
    await press('Show leaderboard');

    // Then they are the ones from before the restart
    await expectStandings();

    // When both phones reload
    for (const phone of [ada, grace]) await phone.reload();

    // Then totals and ranks are the same
    await expect(ownStanding(ada)).toHaveText(standingTexts(points, 1, 2));
    await expect(ownStanding(grace)).toHaveText(standingTexts(0, 2, 2));
  });
});
