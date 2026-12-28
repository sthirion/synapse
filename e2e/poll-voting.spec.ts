import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { expectBigScreenState } from './support/bigscreen';
import { watchForProblems } from './support/console';
import { tabTo } from './support/keyboard';
import { PHONE } from './support/layout';
import { expectAccessibleState, expectPhoneReady } from './support/phone';
import {
  announcer,
  choice,
  expectHidden,
  expectRows,
  joinVoter,
  nameAndDescription,
  openPoll,
  PRESENTER,
  resultRows,
  startPoll,
  voteReceived,
  votes,
  YOUR_VOTE,
} from './support/poll-views';

const QUESTION = 'Where should we meet next year?';
const HINT = 'You can choose more than one.';
const PRESSED = 'aria-pressed';
const DISABLED = 'aria-disabled';

const optionsGroup = (page: Page) => page.getByRole('group', { name: QUESTION, exact: true });
const closedText = (page: Page) => page.locator('.live-dock').getByText('Voting is closed');
const statusTexts = (page: Page) => page.getByRole('status').allTextContents();
/** The visible phase text, not the screen reader announcement of the same words. */
const phaseText = (page: Page, text: string) =>
  page.locator('p:not([data-testid])', { hasText: text });

async function expectChosen(
  page: Page,
  options: readonly string[],
  chosen: readonly string[],
): Promise<void> {
  for (const option of options) {
    await expect(choice(page, option), option).toHaveAttribute(
      PRESSED,
      String(chosen.includes(option)),
    );
  }
}

async function expectMarked(page: Page, marked: readonly Locator[]): Promise<void> {
  await expect(page.getByRole('main').getByText(YOUR_VOTE, { exact: true })).toHaveCount(
    marked.length,
  );
  for (const option of marked) {
    await expect.poll(() => nameAndDescription(option)).toContain(YOUR_VOTE);
  }
}

test.describe('Live poll voting @TEST', () => {
  test('a single-choice vote is cast, changed by keyboard, locked and revealed', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();
    const options = ['Sea', 'Mountains', '<b>City</b>'] as const;
    const [sea, mountains, city] = options;

    // Given an open poll with shown results on two phones and every other view
    const { session, screens } = await startPoll({
      context,
      request,
      baseURL,
      newClientContext,
      polls: [{ question: QUESTION, options }],
    });
    const presenter = await context.newPage();
    await presenter.setViewportSize(PRESENTER);
    const presenterProblems = await watchForProblems(presenter);
    await presenter.goto(session.presentPath);
    const remote = await context.newPage();
    await remote.setViewportSize(PHONE);
    await remote.goto(session.remotePath);
    const ada = await joinVoter(session.code, newClientContext, 'Ada');
    const grace = await joinVoter(session.code, newClientContext, 'Grace');
    await openPoll(session);

    await expect(announcer(ada.page)).toContainText('Voting is open');
    await expectChosen(ada.page, options, []);
    await expectMarked(ada.page, []);
    await expect(optionsGroup(ada.page).getByRole('button')).toHaveText([...options]);
    for (const screen of screens) {
      await expectRows(screen, QUESTION, options, [0, 0, 0], 0);
      await expect(votes(screen)).toHaveText('Votes: 0');
    }
    const screenStatus = await Promise.all(screens.map(statusTexts));

    // When Ada votes by pointer
    await choice(ada.page, sea).click();

    // Then the vote is confirmed, marked and counted
    await expect(voteReceived(ada.page)).toHaveText('Vote received');
    await expectChosen(ada.page, options, [sea]);
    await expectMarked(ada.page, [choice(ada.page, sea)]);
    await expect(choice(ada.page, sea)).toBeFocused();
    await expect(ada.page.getByText('Answer received')).toHaveCount(0);
    for (const screen of screens) await expectRows(screen, QUESTION, options, [1, 0, 0], 1);

    // When she activates her stored vote again and presses the arrow keys
    await choice(ada.page, sea).click();
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft']) {
      await ada.page.keyboard.press(key);
    }

    // Then nothing else is sent
    await expect(choice(ada.page, sea)).toBeFocused();
    expect(ada.sent).toHaveLength(1);

    // When she changes the vote with only the keyboard
    await tabTo(ada.page, choice(ada.page, mountains));
    await ada.page.keyboard.press('Space');

    // Then only the new option is hers and the focus stays on it
    await expectMarked(ada.page, [choice(ada.page, mountains)]);
    await expectChosen(ada.page, options, [mountains]);
    await expect(voteReceived(ada.page)).toHaveText('Vote received');
    await expect(choice(ada.page, mountains)).toBeFocused();
    expect(ada.sent).toHaveLength(2);
    await expectPhoneReady(ada.page);

    // When Grace votes by pointer
    await choice(grace.page, mountains).click();
    await expect(voteReceived(grace.page)).toHaveText('Vote received');

    // Then every view follows, the big screens announce nothing and the remote shows no options
    for (const view of [presenter, ...screens]) {
      await expectRows(view, QUESTION, options, [0, 2, 0], 2);
    }
    for (const screen of screens) await expect(votes(screen)).toHaveText('Votes: 2');
    expect(await Promise.all(screens.map(statusTexts))).toEqual(screenStatus);
    for (const view of [ada.page, presenter, ...screens]) {
      await expect(view.getByText(city, { exact: true })).toBeVisible();
      await expect(view.locator('main b')).toHaveCount(0);
    }
    await expect(remote.locator('h2.remote__title')).toHaveText(QUESTION);
    await expect(remote.getByText('Answers: 2')).toBeVisible();
    await expect(remote.locator('.quiz-options, .poll-options, .quiz-bar')).toHaveCount(0);
    await expect(remote.getByText(mountains)).toHaveCount(0);
    await expectAccessibleState(presenter);
    await expectAccessibleState(remote);

    // When Ada reloads
    await ada.page.reload();

    // Then her vote is shown again
    await expect(voteReceived(ada.page)).toHaveText('Vote received');
    await expectMarked(ada.page, [choice(ada.page, mountains)]);

    // When voting closes while an option has the focus
    await tabTo(ada.page, choice(ada.page, mountains));
    await session.command({ cmd: 'closeAnswers' });

    // Then the options are locked, the focus stays and every view says so
    await expect(closedText(ada.page)).toBeVisible();
    await expect(announcer(ada.page)).toHaveText('Voting is closed');
    await expect(ada.page.getByText('Answers are closed')).toHaveCount(0);
    for (const option of options) {
      await expect(choice(ada.page, option)).toHaveAttribute(DISABLED, 'true');
    }
    await expect(choice(ada.page, mountains)).toBeFocused();
    await expectMarked(ada.page, [choice(ada.page, mountains)]);
    await tabTo(ada.page, choice(ada.page, sea), 'Shift+Tab');
    await ada.page.keyboard.press('Enter');
    await expectChosen(ada.page, options, [mountains]);
    for (const view of [presenter, remote]) {
      await expect(phaseText(view, 'Voting is closed')).toBeVisible();
      await expect(view.getByText('Answers are closed')).toHaveCount(0);
    }
    for (const view of [presenter, ...screens]) {
      await expectRows(view, QUESTION, options, [0, 2, 0], 2);
    }
    await expectPhoneReady(ada.page);

    // When the results are revealed while an option has the focus
    await session.command({ cmd: 'revealResults' });

    // Then the phones show the results with their own marks, and the focus is on them
    await expect(announcer(ada.page)).toHaveText('Results are in');
    await expectRows(ada.page, QUESTION, options, [0, 2, 0], 2);
    await expect(votes(ada.page)).toHaveText('Votes: 2');
    await expect(ada.page.getByRole('main').getByRole('button')).toHaveCount(0);
    await expect(optionsGroup(ada.page)).toBeFocused();
    await expect(resultRows(ada.page, QUESTION).filter({ hasText: YOUR_VOTE })).toContainText(
      mountains,
    );
    await expect(grace.page.getByText(YOUR_VOTE, { exact: true })).toHaveCount(1);
    for (const view of [presenter, remote]) {
      await expect(phaseText(view, 'Results are in')).toBeVisible();
    }
    for (const view of [presenter, ...screens]) {
      await expectRows(view, QUESTION, options, [0, 2, 0], 2);
    }
    expect(ada.sent).toHaveLength(2);
    await expectPhoneReady(ada.page);
    await expectAccessibleState(presenter);

    // When Ada reloads after the reveal
    await ada.page.reload();

    // Then the same results and mark show
    await expectRows(ada.page, QUESTION, options, [0, 2, 0], 2);
    await expect(ada.page.getByText(YOUR_VOTE, { exact: true })).toHaveCount(1);
    expect([...presenterProblems.consoleErrors, ...presenterProblems.pageErrors]).toEqual([]);
    session.close();
  });

  test('a multiple-choice vote works by keyboard and stays hidden on the big screens', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();
    const options = ['Sea', 'Mountains', 'City'] as const;
    const [sea, mountains, city] = options;

    // Given an open multiple-choice poll with hidden results
    const { session, screens } = await startPoll({
      context,
      request,
      baseURL,
      newClientContext,
      polls: [{ question: QUESTION, options, multiple: true, hideResults: true }],
    });
    const presenter = await context.newPage();
    await presenter.setViewportSize(PRESENTER);
    await presenter.goto(session.presentPath);
    const ada = await joinVoter(session.code, newClientContext, 'Ada');
    const grace = await joinVoter(session.code, newClientContext, 'Grace');
    await openPoll(session);
    const vote = ada.page.getByRole('button', { name: 'Vote', exact: true });
    const change = ada.page.getByRole('button', { name: 'Change vote', exact: true });

    await expect(ada.page.getByText(HINT)).toBeVisible();
    await expect(vote).toHaveAttribute(DISABLED, 'true');
    for (const screen of screens) await expectHidden(screen, QUESTION, options, 0);

    // When Ada selects two options with the keyboard, the later one first
    await tabTo(ada.page, choice(ada.page, mountains));
    await ada.page.keyboard.press('Space');
    await tabTo(ada.page, choice(ada.page, sea), 'Shift+Tab');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.press('ArrowDown');

    // Then nothing is sent yet
    await expectChosen(ada.page, options, [sea, mountains]);
    await expectMarked(ada.page, []);
    expect(ada.sent).toEqual([]);

    // When she votes
    await tabTo(ada.page, vote);
    await ada.page.keyboard.press('Enter');

    // Then both are sent once, in config order, and the focus stays on the button
    await expect(voteReceived(ada.page)).toHaveText('Vote received');
    await expect(change).toBeFocused();
    await expect(change).toHaveAttribute(DISABLED, 'true');
    await expectMarked(ada.page, [choice(ada.page, sea), choice(ada.page, mountains)]);
    expect(ada.sent).toHaveLength(1);
    const first = ada.sent[0] ?? [];
    expect(first).toHaveLength(2);
    await expectPhoneReady(ada.page);

    // When Grace votes for one option by pointer
    await choice(grace.page, mountains).click();
    await grace.page.getByRole('button', { name: 'Vote', exact: true }).click();
    await expect(voteReceived(grace.page)).toHaveText('Vote received');

    // Then the big screens show only the number of votes, the presenter view the results
    for (const screen of screens) {
      await expectHidden(screen, QUESTION, options, 2);
      await expectBigScreenState(screen);
    }
    await expectRows(presenter, QUESTION, options, [1, 2, 0], 2);
    await expectAccessibleState(presenter);

    // When Ada changes her vote with the keyboard
    await tabTo(ada.page, choice(ada.page, city), 'Shift+Tab');
    await ada.page.keyboard.press('Space');
    await tabTo(ada.page, choice(ada.page, mountains), 'Shift+Tab');
    await ada.page.keyboard.press('Space');
    await tabTo(ada.page, change);
    await ada.page.keyboard.press('Space');

    // Then the new vote counts and the sent ids are in config order
    await expectMarked(ada.page, [choice(ada.page, sea), choice(ada.page, city)]);
    await expect(change).toBeFocused();
    expect(ada.sent).toHaveLength(2);
    expect(ada.sent[1]?.[0]).toBe(first[0]);
    expect(first).not.toContain(ada.sent[1]?.[1]);
    await expectRows(presenter, QUESTION, options, [1, 1, 1], 2);

    // When voting closes on an unsent selection while the vote button has the focus
    await tabTo(ada.page, choice(ada.page, mountains), 'Shift+Tab');
    await ada.page.keyboard.press('Space');
    await tabTo(ada.page, change);
    await session.command({ cmd: 'closeAnswers' });

    // Then only the stored vote is selected and the focus is on the options
    await expect(closedText(ada.page)).toBeVisible();
    await expect(announcer(ada.page)).toHaveText('Voting is closed');
    await expect(change).toHaveCount(0);
    await expect(ada.page.getByText(HINT)).toHaveCount(0);
    await expect(optionsGroup(ada.page)).toBeFocused();
    await expectChosen(ada.page, options, [sea, city]);
    expect(ada.sent).toHaveLength(2);
    await expectPhoneReady(ada.page);

    // When the big screens are reloaded
    for (const screen of screens) await screen.reload();

    // Then the results stay hidden
    for (const screen of screens) await expectHidden(screen, QUESTION, options, 2);

    // When the results are revealed
    await session.command({ cmd: 'revealResults' });

    // Then every view shows them
    for (const view of [...screens, presenter, ada.page, grace.page]) {
      await expectRows(view, QUESTION, options, [1, 1, 1], 2);
    }
    for (const screen of screens) {
      await expect(votes(screen)).toHaveText('Votes: 2');
      await expectBigScreenState(screen);
    }
    await expect(ada.page.getByText(YOUR_VOTE, { exact: true })).toHaveCount(2);
    await expect(grace.page.getByText(YOUR_VOTE, { exact: true })).toHaveCount(1);
    session.close();
  });
});
