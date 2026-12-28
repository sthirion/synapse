/** Whole quiz rounds over the real server: from both host views, and across a lost connection. */
import type { Page } from '@playwright/test';
import { sessionResponse } from '@synapse/shared';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import {
  expectNoSideOverflow,
  FULL_HD,
  openBigScreenWindow,
  prepareVenue,
  screenTitle,
} from './support/bigscreen';
import {
  control,
  expectSaved,
  field,
  responseTo,
  seedPresentation,
  SLIDE_PATH,
  slideEntries,
} from './support/editor';
import { tabTo } from './support/keyboard';
import { PHONE } from './support/layout';
import { hostSession, newDisplayLink, watchCommandAcks } from './support/live';
import { expectPhoneReady, FONTS, setFont } from './support/phone';
import { seedQuizDeck } from './support/quiz';
import {
  alert,
  answered,
  button,
  checkbox,
  correctPoints,
  entryText,
  goOffline,
  goOnline,
  heading,
  joinPhone,
  NOT_SENT,
  ownStanding,
  received,
  RECEIVED,
  result,
  standingEntries,
  standingTexts,
} from './support/quiz-views';
import { PRESENTER_URL } from './support/sessions';
import { apiActorOf, callApi, personalWorkspaceId } from './support/workspaces';
import { watchForText } from './support/watch';

interface Authored {
  readonly question: string;
  readonly options: readonly string[];
  /** Numbers of the correct options, from 1. */
  readonly correct: readonly number[];
}

const PLANET: Authored = {
  question: 'Which planet is the largest?',
  options: ['Jupiter', 'Mars'],
  correct: [1],
};
const COLOURS: Authored = {
  question: 'Which colours are on the flag?',
  options: ['Red', 'Green', 'Blue'],
  correct: [1, 3],
};

/** Adds a quiz slide in the editor and resolves once the server has stored all of it. */
async function authorQuiz(page: Page, quiz: Authored, slides: number): Promise<void> {
  await control(page, 'Add slide').click();
  const added = responseTo(page, 'POST', /\/slides$/);
  await control(page, 'Quiz question').click();
  expect((await added).status()).toBe(201);
  await expect(slideEntries(page)).toHaveCount(slides);
  // Empty only once the panel shows the new slide.
  await expect(field(page, 'Question')).toHaveValue('');
  await field(page, 'Question').fill(quiz.question);
  for (const [index, text] of quiz.options.entries()) {
    if (index >= 2) await control(page, 'Add option').click();
    await field(page, `Option ${index + 1}`).fill(text);
  }
  for (const n of quiz.correct) await checkbox(page, `Correct, option ${n}`).check();

  const saved = page.waitForResponse((response) => {
    const sent = response.request();
    if (sent.method() !== 'PATCH' || !SLIDE_PATH.test(new URL(sent.url()).pathname)) return false;
    const { config } = sent.postDataJSON() as {
      config?: {
        title?: string;
        options?: { text: string; correct: boolean }[];
        timeLimitSeconds?: number;
      };
    };
    return (
      response.ok() &&
      config?.timeLimitSeconds === 120 &&
      config.title === quiz.question &&
      config.options?.map(({ text }) => text).join() === quiz.options.join() &&
      config.options.filter(({ correct }) => correct).length === quiz.correct.length
    );
  });
  // Last, and long enough that a slow run cannot use it up.
  await field(page, 'Time limit in seconds').fill('120');
  await saved;
  await expectSaved(page);
}

test.describe('Quiz journeys @TEST', () => {
  test('a host authors a quiz and runs it from the presenter view', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Authoring two slides in the editor, then three phones and four host pages for a whole round.
    test.slow();

    // Given a quiz authored in the editor, presented, with three phones and both big screens
    const commands = await watchCommandAcks(page);
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await seedPresentation(api, workspaceId, [{ title: 'Intro' }]);
    await page.goto(deck.path);
    await expect(field(page, 'Title')).toHaveValue('Intro');
    await authorQuiz(page, PLANET, 2);
    await authorQuiz(page, COLOURS, 3);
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
    const remote = await page.context().newPage();
    await remote.setViewportSize(PHONE);
    await remote.goto(`/w/${workspaceId}/s/${sessionId}/remote`);
    const hostViews = [page, remote];
    const join = (name: string) => joinPhone(session.joinCode, newClientContext, name);
    const ada = (await join('Ada')).page;
    const grace = (await join('Grace')).page;
    const linus = (await join('Linus')).page;
    const phones = [ada, grace, linus];

    let sent = 0;
    const press = async (name: string) => {
      await button(page, name).click();
      await commands.acknowledged(++sent);
    };

    // When question 1 opens
    await press('Start');
    await press('Next');

    // Then no podium is offered before the reveal
    for (const view of hostViews) {
      await expect(heading(view, PLANET.question)).toBeVisible();
      await expect(view.getByText('Answers are open', { exact: true })).toBeVisible();
      await expect(button(view, 'Show podium')).toHaveCount(0);
    }

    // When Ada and Grace answer right and Linus wrong
    await button(ada, 'A: Jupiter').click();
    await button(grace, 'A: Jupiter').click();
    await button(linus, 'B: Mars').click();

    // Then
    for (const phone of phones) await expect(received(phone)).toHaveText(RECEIVED);
    for (const screen of screens) await expect(answered(screen)).toHaveText('Answered: 3');

    // When question 1 is revealed
    await press('Reveal results');

    // Then each phone shows its result, and still no podium is offered
    const adaFirst = await correctPoints(ada);
    const graceFirst = await correctPoints(grace);
    await expect(result(linus)).toHaveText(['Not correct', '0 points']);
    for (const view of hostViews) {
      await expect(button(view, 'Show leaderboard')).toBeVisible();
      await expect(button(view, 'Show podium')).toHaveCount(0);
    }

    // When the leaderboard is shown
    await press('Show leaderboard');

    // Then both big screens show the same three entries, Linus last
    for (const screen of screens) {
      await expect(heading(screen, 'Leaderboard')).toBeVisible();
      await expect(standingEntries(screen)).toHaveCount(3);
    }
    const listed = await standingEntries(hostScreen).allInnerTexts();
    const normalized = listed.map((text) => text.replace(/\s+/g, ' ').trim());
    await expect(standingEntries(venue.page)).toHaveText(normalized);
    // Equal points share rank 1, so who of Ada and Grace is first depends on the taps.
    const graceRank = graceFirst >= adaFirst ? 1 : 2;
    const adaRank = adaFirst >= graceFirst ? 1 : 2;
    const adaEntry = entryText(adaRank, 'Ada', adaFirst);
    const graceEntry = entryText(graceRank, 'Grace', graceFirst);
    const tied = adaFirst === graceFirst;
    const leaders = normalized.slice(0, 2);
    expect(tied ? leaders.sort() : leaders).toEqual(
      graceFirst > adaFirst ? [graceEntry, adaEntry] : [adaEntry, graceEntry],
    );
    expect(normalized[2]).toBe(entryText(3, 'Linus', 0));

    // When question 2 opens, Ada answers right, Grace picks one of the two and Linus nothing
    await press('Next');
    for (const screen of screens) {
      await expect(heading(screen, COLOURS.question)).toBeVisible();
      await expect(standingEntries(screen)).toHaveCount(0);
    }
    await checkbox(ada, 'A: Red').check();
    await checkbox(ada, 'C: Blue').check();
    await button(ada, 'Submit answer').click();
    await checkbox(grace, 'A: Red').check();
    await button(grace, 'Submit answer').click();

    // Then
    await expect(received(ada)).toHaveText(RECEIVED);
    await expect(received(grace)).toHaveText(RECEIVED);
    for (const screen of screens) await expect(answered(screen)).toHaveText('Answered: 2');

    // When question 2 is revealed
    await press('Reveal results');

    // Then each total is the sum of the points shown, with its rank
    const adaTotal = adaFirst + (await correctPoints(ada));
    await expect(result(grace)).toHaveText(['Not correct', '0 points']);
    await expect(result(linus)).toHaveText(['You did not answer', '0 points']);
    await expect(ownStanding(ada)).toHaveText(standingTexts(adaTotal, 1, 3));
    await expect(ownStanding(grace)).toHaveText(standingTexts(graceFirst, 2, 3));
    await expect(ownStanding(linus)).toHaveText(standingTexts(0, 3, 3));

    // When the host shows the podium with the keyboard
    await tabTo(page, button(page, 'Show podium'));
    await page.keyboard.press('Enter');
    await commands.acknowledged(++sent);

    // Then both big screens show it with the same totals and ranks
    for (const screen of screens) {
      await expect(heading(screen, 'Podium')).toBeVisible();
      await expect(standingEntries(screen)).toHaveText([
        entryText(1, 'Ada', adaTotal),
        entryText(2, 'Grace', graceFirst),
        entryText(3, 'Linus', 0),
      ]);
    }

    // When the host hides it with the keyboard
    await expect(button(page, 'Hide podium')).toBeFocused();
    await page.keyboard.press('Enter');
    await commands.acknowledged(++sent);

    // Then the question is back
    for (const screen of screens) {
      await expect(heading(screen, COLOURS.question)).toBeVisible();
      await expect(standingEntries(screen)).toHaveCount(0);
    }
  });

  test('a host runs a quiz from a 320 px remote and a phone and the big screen follow', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    // A whole round, with axe in both themes and two fonts while the podium is shown.
    test.slow();

    // Given a quiz made through the API, with the remote on a small phone
    const second = 'Which planet is red?';
    const session = await hostSession({
      context,
      request,
      baseURL,
      title: 'Quiz round',
      seedDeck: (api, workspaceId, title) =>
        seedQuizDeck(
          api,
          workspaceId,
          [
            { question: PLANET.question, options: PLANET.options },
            { question: second, options: ['Mars', 'Venus'] },
          ],
          title,
        ),
    });
    const screen = await context.newPage();
    await screen.setViewportSize(FULL_HD);
    await screen.goto(session.screenPath);
    const phone = (await joinPhone(session.code, newClientContext, 'Ada')).page;
    const remote = await context.newPage();
    await remote.setViewportSize(PHONE);
    const commands = await watchCommandAcks(remote);
    await remote.goto(session.remotePath);
    await commands.ready();
    let sent = 0;
    const press = async (name: string) => {
      await button(remote, name).click();
      await commands.acknowledged(++sent);
    };

    // When
    await press('Start');

    // Then
    await expect(heading(phone, 'Intro')).toBeVisible();
    await expect(screenTitle(screen, 'Intro')).toBeVisible();

    // When
    await press('Next');

    // Then the first question is open, without a podium
    await expect(heading(phone, PLANET.question)).toBeVisible();
    await expect(heading(screen, PLANET.question)).toBeVisible();
    await expect(heading(remote, PLANET.question)).toBeVisible();
    await expect(button(remote, 'Show podium')).toHaveCount(0);

    // When
    await button(phone, 'A: Jupiter').click();

    // Then
    await expect(received(phone)).toHaveText(RECEIVED);
    await expect(answered(screen)).toHaveText('Answered: 1');

    // When
    await press('Reveal results');

    // Then
    const first = await correctPoints(phone);
    await expect(screen.locator('.quiz-mark')).toHaveCount(1);
    await expect(button(remote, 'Show leaderboard')).toBeVisible();
    await expect(button(remote, 'Show podium')).toHaveCount(0);

    // When
    await press('Show leaderboard');

    // Then
    await expect(heading(screen, 'Leaderboard')).toBeVisible();
    await expect(standingEntries(screen)).toHaveText([entryText(1, 'Ada', first)]);
    await expect(ownStanding(phone)).toHaveText(standingTexts(first, 1, 1));

    // When
    await press('Next');

    // Then
    await expect(heading(phone, second)).toBeVisible();
    await expect(heading(screen, second)).toBeVisible();
    await expect(standingEntries(screen)).toHaveCount(0);

    // When
    await button(phone, 'A: Mars').click();
    await expect(answered(screen)).toHaveText('Answered: 1');
    await press('Reveal results');
    const total = first + (await correctPoints(phone));
    await press('Show podium');

    // Then
    await expect(heading(screen, 'Podium')).toBeVisible();
    await expect(standingEntries(screen)).toHaveText([entryText(1, 'Ada', total)]);
    await expect(ownStanding(phone)).toHaveText(standingTexts(total, 1, 1));

    // Then the remote fits, with no axe violation in either theme, while the podium is shown
    await expect(button(remote, 'Hide podium')).toBeVisible();
    await expect(remote.getByText('Showing the podium')).toBeVisible();
    for (const font of FONTS) {
      await setFont(remote, font);
      await expectPhoneReady(remote);
      await expectNoSideOverflow(
        remote.locator('[data-standings], main p:not(.visually-hidden):visible'),
      );
    }
    await setFont(remote, null);

    // When
    await press('Hide podium');

    // Then
    await expect(heading(screen, second)).toBeVisible();
    await expect(standingEntries(screen)).toHaveCount(0);
    await expect(ownStanding(phone)).toHaveText(standingTexts(total, 1, 1));
    session.close();
  });

  test('an answer and its result survive a reload and a lost connection', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Two phones joined through the pages, two reloads and two reconnections after being offline.
    test.slow();

    // Given an open question, with Ada's answer confirmed
    const session = await hostSession({
      context,
      request,
      baseURL,
      title: 'Quiz round',
      seedDeck: (api, workspaceId, title) =>
        seedQuizDeck(
          api,
          workspaceId,
          { question: PLANET.question, options: PLANET.options },
          title,
        ),
    });
    const screen = await context.newPage();
    await screen.setViewportSize(FULL_HD);
    await screen.goto(session.screenPath);
    const ada = await joinPhone(session.code, newClientContext, 'Ada');
    const grace = await joinPhone(session.code, newClientContext, 'Grace');
    await session.command({ cmd: 'start' });
    await session.command({ cmd: 'next' });
    await button(ada.page, 'A: Jupiter').click();
    await expect(received(ada.page)).toHaveText(RECEIVED);
    await expect(answered(screen)).toHaveText('Answered: 1');

    // When she reloads
    await ada.page.reload();

    // Then her answer is confirmed and marked
    await expect(received(ada.page)).toHaveText(RECEIVED);
    await expect(button(ada.page, 'A: Jupiter')).toHaveAccessibleDescription('Your answer');

    // When Grace taps an option while disconnected
    await goOffline(grace.context, grace.page);
    await button(grace.page, 'B: Mars').click();

    // Then it is not sent
    await expect(alert(grace.page, NOT_SENT)).toBeVisible();
    await expect(answered(screen)).toHaveText('Answered: 1');

    // When she is back and answers
    await goOnline(grace.context, grace.page);
    await expect(answered(screen)).toHaveText('Answered: 1');
    await expect(received(grace.page)).toHaveCount(0);
    await button(grace.page, 'B: Mars').click();

    // Then
    await expect(received(grace.page)).toHaveText(RECEIVED);
    await expect(answered(screen)).toHaveText('Answered: 2');

    // When the host reveals while Ada is disconnected
    const reloaded = await watchForText(ada.page, 'Results are in');
    await goOffline(ada.context, ada.page);
    await session.command({ cmd: 'revealResults' });
    await expect(screen.locator('.quiz-mark')).toHaveCount(1);
    await expect(result(ada.page)).toHaveCount(0);
    await goOnline(ada.context, ada.page);

    // Then her phone shows the result without a reload
    const points = await correctPoints(ada.page);
    // `true`, and not `undefined`: seen on the same document.
    expect(await reloaded()).toBe(true);
    await expect(ownStanding(ada.page)).toHaveText(standingTexts(points, 1, 2));

    // Then her total equals her leaderboard entry
    await session.command({ cmd: 'showStandings', view: 'leaderboard' });
    await expect(standingEntries(screen)).toHaveText([
      entryText(1, 'Ada', points),
      entryText(2, 'Grace', 0),
    ]);

    // When she reloads after the reveal
    await ada.page.reload();

    // Then points, total and rank are the same
    expect(await correctPoints(ada.page)).toBe(points);
    await expect(ownStanding(ada.page)).toHaveText(standingTexts(points, 1, 2));
    session.close();
  });
});
