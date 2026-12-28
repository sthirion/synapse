/** A poll across a server restart, on a server of the test's own. */
import { expect, test } from './helpers/fixtures';
import { FULL_HD, openBigScreenWindow, prepareVenue } from './support/bigscreen';
import { PHONE } from './support/layout';
import { presentThroughUi } from './support/live';
import { RECONNECT_MS } from './support/own-server';
import { seedPollDeck } from './support/poll';
import {
  choice,
  expectMarked,
  expectRows,
  joinVoter,
  voteReceived,
  votes,
} from './support/poll-views';
import { uniquePresentationTitle } from './support/presentations';
import { button, reconnecting } from './support/quiz-views';
import { watchForText } from './support/watch';

const QUESTION = 'Where should we meet next year?';
const OPTIONS = ['Sea', 'Mountains'] as const;

test.describe('A poll across a server restart @TEST', () => {
  test('a stored vote on an open poll survives a restart and can be changed', async ({
    ownServer,
    newClientContext,
  }) => {
    // A sign-up, four pages and two server starts, with reconnect tries 5 s apart.
    test.setTimeout(120_000);
    const [sea, mountains] = OPTIONS;

    // Given an open poll on a server of its own, with Ada's vote stored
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
        seedPollDeck(api, workspaceId, { question: QUESTION, options: OPTIONS }, title),
    });
    const { page: presenter, commands } = session;
    const hostScreen = await openBigScreenWindow(presenter);
    await hostScreen.setViewportSize(FULL_HD);
    const venue = await prepareVenue(session, () => client());
    await venue.page.setViewportSize(FULL_HD);
    await venue.page.goto(venue.path);
    const screens = [hostScreen, venue.page];
    const ada = (await joinVoter(session.code, () => client(PHONE), 'Ada')).page;
    const pages = [presenter, ...screens, ada];

    let sent = 0;
    const press = async (name: string) => {
      await button(presenter, name).click();
      await commands.acknowledged(++sent);
    };
    const expectVote = async (vote: string, counts: readonly number[]) => {
      await expect(voteReceived(ada)).toHaveText('Vote received');
      await expectMarked(ada, [choice(ada, vote)]);
      for (const view of [presenter, ...screens]) {
        await expectRows(view, QUESTION, OPTIONS, counts, 1);
      }
      for (const screen of screens) await expect(votes(screen)).toHaveText('Votes: 1');
    };

    await press('Start');
    await press('Next');
    await choice(ada, sea).click();
    await expectVote(sea, [1, 0]);
    const sameDocuments = await Promise.all(pages.map((page) => watchForText(page, QUESTION)));

    // When the server restarts
    await ownServer.stop();
    for (const page of pages) await expect(reconnecting(page)).toBeVisible();
    await ownServer.start();
    for (const page of pages) {
      await expect(reconnecting(page)).toHaveCount(0, { timeout: RECONNECT_MS });
    }

    // Then, without a reload, the vote is still marked and counted once
    for (const sameDocument of sameDocuments) expect(await sameDocument()).toBe(true);
    await expectVote(sea, [1, 0]);

    // When Ada changes it
    await choice(ada, mountains).click();

    // Then
    await expectVote(mountains, [0, 1]);
  });
});
