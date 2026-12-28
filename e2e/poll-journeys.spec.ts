/** Whole poll rounds over the real server: authored and run by a host, hidden, and reconnected. */
import type { Page } from '@playwright/test';
import { sessionResponse } from '@synapse/shared';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { FULL_HD, openBigScreenWindow, prepareVenue } from './support/bigscreen';
import {
  control,
  expectSaved,
  field,
  responseTo,
  seedPresentation,
  SLIDE_PATH,
  slideEntries,
} from './support/editor';
import { newDisplayLink, watchCommandAcks } from './support/live';
import {
  choice,
  closedText,
  expectHidden,
  expectMarked,
  expectNoResults,
  expectOwnRows,
  expectPollContrast,
  expectRows,
  joinVoter,
  openPoll,
  PRESENTER,
  startPoll,
  voteReceived,
  votes,
} from './support/poll-views';
import {
  alert,
  button,
  checkbox,
  goOffline,
  goOnline,
  heading,
  NOT_SENT,
} from './support/quiz-views';
import { PRESENTER_URL } from './support/sessions';
import { watchForText } from './support/watch';
import { apiActorOf, callApi, personalWorkspaceId } from './support/workspaces';

interface Authored {
  readonly question: string;
  readonly options: readonly string[];
  readonly multiple: boolean;
}

// No digits in the texts: `expectNoResults` takes any digit on a phone for a count.
const PLACE: Authored = {
  question: 'Where should we meet next year?',
  options: ['A', 'B'],
  multiple: false,
};
const SNACKS: Authored = {
  question: 'Which snacks should we bring?',
  options: ['C', 'D'],
  multiple: true,
};

/** Adds a poll in the editor and resolves once the server has stored all of it. */
async function authorPoll(page: Page, poll: Authored, slides: number): Promise<void> {
  await control(page, 'Add slide').click();
  const added = responseTo(page, 'POST', /\/slides$/);
  await control(page, 'Poll').click();
  expect((await added).status()).toBe(201);
  await expect(slideEntries(page)).toHaveCount(slides);
  // Empty only once the panel shows the new slide.
  await expect(field(page, 'Question')).toHaveValue('');

  const saved = page.waitForResponse((response) => {
    const sent = response.request();
    if (sent.method() !== 'PATCH' || !SLIDE_PATH.test(new URL(sent.url()).pathname)) return false;
    const { config } = sent.postDataJSON() as {
      config?: { title?: string; options?: { text: string }[]; multiple?: boolean };
    };
    return (
      response.ok() &&
      config?.title === poll.question &&
      config.options?.map(({ text }) => text).join() === poll.options.join() &&
      config.multiple === poll.multiple
    );
  });
  await field(page, 'Question').fill(poll.question);
  for (const [index, text] of poll.options.entries()) {
    await field(page, `Option ${index + 1}`).fill(text);
  }
  if (poll.multiple) await checkbox(page, 'Allow several choices').check();
  await saved;
  await expectSaved(page);
}

/** Both big screens show these counts, their percentages and bars, and the number of voters. */
async function expectScreens(
  screens: readonly Page[],
  poll: Authored,
  counts: readonly number[],
  voters: number,
): Promise<void> {
  for (const screen of screens) {
    await expectRows(screen, poll.question, poll.options, counts, voters);
    await expect(votes(screen)).toHaveText(`Votes: ${voters}`);
  }
}

test.describe('Poll journeys @TEST', () => {
  test('a host authors two polls and runs them with three participants', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Two slides authored in the editor, then three phones and both big screens for two polls.
    test.slow();

    // Given two polls authored in the editor and presented, with three phones and both big screens
    const commands = await watchCommandAcks(page);
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await seedPresentation(api, workspaceId, [{ title: 'Intro' }]);
    await page.goto(deck.path);
    await expect(field(page, 'Title')).toHaveValue('Intro');
    await authorPoll(page, PLACE, 2);
    await authorPoll(page, SNACKS, 3);
    await control(page, 'Present').click();
    await expect(page).toHaveURL(PRESENTER_URL);
    await commands.ready();
    const sessionId = new URL(page.url()).pathname.split('/').at(-2) ?? '';
    const sessionRoute = `/api/workspaces/${workspaceId}/sessions/${sessionId}`;
    const { session } = sessionResponse.parse(await callApi(api, 'GET', sessionRoute));
    if (session.status === 'ended') throw new Error('The new session has already ended.');

    const hostScreen = await openBigScreenWindow(page);
    await hostScreen.setViewportSize(FULL_HD);
    const venue = await prepareVenue(
      { createDisplayLink: () => newDisplayLink(api, workspaceId, sessionId) },
      () => newClientContext({ viewport: FULL_HD }),
    );
    await venue.page.goto(venue.path);
    const screens = [hostScreen, venue.page];
    const ada = await joinVoter(session.joinCode, newClientContext, 'Ada');
    const grace = await joinVoter(session.joinCode, newClientContext, 'Grace');
    const linus = await joinVoter(session.joinCode, newClientContext, 'Linus');
    const phones = [ada.page, grace.page, linus.page];
    const [a, b] = PLACE.options as [string, string];
    const [c, d] = SNACKS.options as [string, string];

    let sent = 0;
    const press = async (name: string) => {
      await button(page, name).click();
      await commands.acknowledged(++sent);
    };

    // When poll 1 opens, Ada and Grace vote A and Linus votes B
    await press('Start');
    await press('Next');
    await choice(ada.page, a).click();
    await choice(grace.page, a).click();
    await choice(linus.page, b).click();

    // Then each phone confirms without results, and both big screens count them
    for (const phone of phones) await expect(voteReceived(phone)).toHaveText('Vote received');
    await expectScreens(screens, PLACE, [2, 1], 3);
    for (const phone of phones) await expectNoResults(phone);

    // When Ada changes her vote
    await choice(ada.page, b).click();

    // Then only B is hers, and she is still counted once
    await expectMarked(ada.page, [choice(ada.page, b)]);
    await expect(choice(ada.page, a)).toHaveAttribute('aria-pressed', 'false');
    await expectScreens(screens, PLACE, [1, 2], 3);

    // When the host closes voting
    await press('Close answers');

    // Then each phone says so and shows its own vote, without results
    const own = [
      { phone: ada.page, vote: b },
      { phone: grace.page, vote: a },
      { phone: linus.page, vote: b },
    ];
    for (const { phone, vote } of own) {
      await expect(closedText(phone)).toBeVisible();
      await expectMarked(phone, [choice(phone, vote)]);
      for (const option of PLACE.options) {
        await expect(choice(phone, option)).toHaveAttribute('aria-disabled', 'true');
      }
      await expectNoResults(phone);
    }

    // When Ada uses a locked option, by keyboard and by pointer
    const sentBefore = ada.sent.length;
    await choice(ada.page, a).press('Enter');
    await choice(ada.page, a).click({ force: true });

    // Then her mark and the numbers stay
    await expectMarked(ada.page, [choice(ada.page, b)]);
    await expectScreens(screens, PLACE, [1, 2], 3);

    // When poll 1 is revealed
    await press('Reveal results');

    // Then each phone shows the rows of the big screens with its own vote, and nothing was sent
    for (const { phone, vote } of own) {
      await expectRows(phone, PLACE.question, PLACE.options, [1, 2], 3);
      await expect(votes(phone)).toHaveText('Votes: 3');
      await expectOwnRows(phone, PLACE.question, [vote]);
    }
    await expectScreens(screens, PLACE, [1, 2], 3);
    // A frame the phone sent would have been recorded before the results reached it.
    expect(ada.sent).toHaveLength(sentBefore);

    // When poll 2 opens, Ada votes C and D, Grace votes D and Linus does not vote
    await press('Next');
    for (const phone of phones) await expect(heading(phone, SNACKS.question)).toBeVisible();
    await choice(ada.page, c).click();
    await choice(ada.page, d).click();
    await button(ada.page, 'Vote').click();
    await choice(grace.page, d).click();
    await button(grace.page, 'Vote').click();

    // Then the percentages are of the two voters, and no phone shows results
    await expect(voteReceived(ada.page)).toHaveText('Vote received');
    await expect(voteReceived(grace.page)).toHaveText('Vote received');
    await expectScreens(screens, SNACKS, [1, 2], 2);
    for (const phone of phones) await expectNoResults(phone);

    // When poll 2 is revealed
    await press('Reveal results');

    // Then each phone shows the rows, with its own vote only
    for (const phone of phones) {
      await expectRows(phone, SNACKS.question, SNACKS.options, [1, 2], 2);
      await expect(votes(phone)).toHaveText('Votes: 2');
    }
    await expectOwnRows(ada.page, SNACKS.question, [c, d]);
    await expectOwnRows(grace.page, SNACKS.question, [d]);
    await expectOwnRows(linus.page, SNACKS.question, []);
    await expectScreens(screens, SNACKS, [1, 2], 2);
  });

  test('hidden results stay off both big screens until the reveal', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();
    const { question, options } = PLACE;
    const [a, b] = options as [string, string];

    // Given an open poll with hidden results, the presenter view and three phones
    const { session, screens } = await startPoll({
      context,
      request,
      baseURL,
      newClientContext,
      polls: [{ question, options, hideResults: true }],
    });
    const presenter = await context.newPage();
    await presenter.setViewportSize(PRESENTER);
    await presenter.goto(session.presentPath);
    const ada = await joinVoter(session.code, newClientContext, 'Ada');
    const grace = await joinVoter(session.code, newClientContext, 'Grace');
    const linus = await joinVoter(session.code, newClientContext, 'Linus');
    const phones = [ada.page, grace.page, linus.page];
    await openPoll(session);
    const expectAllHidden = async (voters: number) => {
      for (const screen of screens) {
        await expect(heading(screen, question)).toBeVisible();
        await expectHidden(screen, question, options, voters);
      }
    };
    await expectAllHidden(0);

    // When Ada and Grace vote A and Linus votes B
    for (const [index, { phone, vote }] of [
      { phone: ada.page, vote: a },
      { phone: grace.page, vote: a },
      { phone: linus.page, vote: b },
    ].entries()) {
      await choice(phone, vote).click();
      await expect(voteReceived(phone)).toHaveText('Vote received');

      // Then the big screens show only the number of votes, after every vote
      await expectAllHidden(index + 1);
    }

    // When Ada changes her vote
    await choice(ada.page, b).click();
    await expectMarked(ada.page, [choice(ada.page, b)]);

    // Then the presenter view shows the change, and the big screens still only three votes
    await expectRows(presenter, question, options, [1, 2], 3);
    await expectPollContrast(presenter);
    await expectAllHidden(3);

    // When the host leaves the poll and returns before the reveal
    await session.command({ cmd: 'prev' });
    for (const screen of screens) await expect(heading(screen, question)).toHaveCount(0);
    await session.command({ cmd: 'next' });

    // Then the results are still hidden and the vote is still marked
    await expectAllHidden(3);
    await expectMarked(ada.page, [choice(ada.page, b)]);

    // When voting closes
    await session.command({ cmd: 'closeAnswers' });
    for (const phone of phones) await expect(closedText(phone)).toBeVisible();

    // Then nothing shows yet, except to the host
    await expectAllHidden(3);
    for (const phone of phones) await expectNoResults(phone);
    await expectRows(presenter, question, options, [1, 2], 3);

    // When the host reveals the results
    const views = [...screens, ...phones];
    const sameDocuments = await Promise.all(views.map((view) => watchForText(view, question)));
    await session.command({ cmd: 'revealResults' });

    // Then both big screens and all phones show them without a reload
    for (const view of views) {
      await expectRows(view, question, options, [1, 2], 3);
      await expect(votes(view)).toHaveText('Votes: 3');
    }
    for (const sameDocument of sameDocuments) expect(await sameDocument()).toBe(true);

    // When the host leaves the poll and returns after the reveal
    await session.command({ cmd: 'prev' });
    for (const phone of phones) await expect(heading(phone, question)).toHaveCount(0);
    await session.command({ cmd: 'next' });

    // Then the phones show the rows with their own votes again
    for (const [phone, vote] of [
      [ada.page, b],
      [grace.page, a],
      [linus.page, b],
    ] as const) {
      await expectRows(phone, question, options, [1, 2], 3);
      await expectOwnRows(phone, question, [vote]);
    }
    session.close();
  });

  test('a vote survives a reload and a lost connection', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    // One reload and three reconnections after being offline.
    test.slow();
    const { question, options } = PLACE;
    const [a, b] = options as [string, string];

    // Given an open poll with the votes of Ada and Grace for A stored
    const { session, screens } = await startPoll({
      context,
      request,
      baseURL,
      newClientContext,
      polls: [{ question, options }],
    });
    const ada = await joinVoter(session.code, newClientContext, 'Ada');
    const grace = await joinVoter(session.code, newClientContext, 'Grace');
    await openPoll(session);
    for (const { page } of [ada, grace]) {
      await choice(page, a).click();
      await expect(voteReceived(page)).toHaveText('Vote received');
    }
    await expectScreens(screens, PLACE, [2, 0], 2);
    const expectStored = async (page: Page, vote: string) => {
      await expect(voteReceived(page)).toHaveText('Vote received');
      await expectMarked(page, [choice(page, vote)]);
    };

    // When Ada's connection drops and returns
    const sameDocument = await watchForText(ada.page, question);
    await goOffline(ada.context, ada.page);
    await goOnline(ada.context, ada.page);

    // Then her vote shows without a reload and is not counted again
    await expectStored(ada.page, a);
    expect(await sameDocument()).toBe(true);
    await expectScreens(screens, PLACE, [2, 0], 2);

    // When she reloads
    await ada.page.reload();

    // Then her vote shows and the number of votes is the same
    await expectStored(ada.page, a);
    await expectScreens(screens, PLACE, [2, 0], 2);

    // When she changes it
    await choice(ada.page, b).click();

    // Then it is counted once
    await expectStored(ada.page, b);
    await expectScreens(screens, PLACE, [1, 1], 2);

    // When Grace taps B while disconnected
    const sentBeforeOffline = grace.sent.length;
    await goOffline(grace.context, grace.page);
    await choice(grace.page, b).click();

    // Then it is not sent, and A stays hers
    await expect(alert(grace.page, NOT_SENT)).toBeVisible();
    await expectMarked(grace.page, [choice(grace.page, a)]);
    await expectScreens(screens, PLACE, [1, 1], 2);

    // When she is back and taps B
    await goOnline(grace.context, grace.page);
    await expectMarked(grace.page, [choice(grace.page, a)]);
    await choice(grace.page, b).click();

    // Then the vote is changed and the number of votes is the same
    await expectStored(grace.page, b);
    await expectScreens(screens, PLACE, [0, 2], 2);
    // Only the retry was sent: the tap made offline was not kept for later.
    expect(grace.sent.slice(sentBeforeOffline)).toHaveLength(1);

    // When the host closes and reveals the poll while Ada is disconnected
    const stillSameDocument = await watchForText(ada.page, question);
    await goOffline(ada.context, ada.page);
    await session.command({ cmd: 'closeAnswers' });
    await session.command({ cmd: 'revealResults' });
    await expectScreens(screens, PLACE, [0, 2], 2);
    await expectNoResults(ada.page);
    await goOnline(ada.context, ada.page);

    // Then her phone shows the results with her vote, without a reload
    await expectRows(ada.page, question, options, [0, 2], 2);
    await expectOwnRows(ada.page, question, [b]);
    expect(await stillSameDocument()).toBe(true);
    session.close();
  });
});
