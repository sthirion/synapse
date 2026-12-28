import type { BrowserContext, Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  allAxeRules,
  expectNoViolationsInBothSchemes,
  focusedContrast,
} from './support/accessibility';
import {
  expectBigScreenState,
  expectNoScroll,
  expectNoSideOverflow,
  expectTextSizes,
  expectUncut,
  FULL_HD,
  prepareVenue,
  qrCode,
} from './support/bigscreen';
import { watchForProblems } from './support/console';
import { tabTo } from './support/keyboard';
import { hasHorizontalOverflow, MIN_TAP_TARGET, PHONE } from './support/layout';
import { hostSession, joinThroughUi, type HostedSession } from './support/live';
import { expectAccessibleState } from './support/phone';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';
import { seedQuizDeck, type QuizSeed } from './support/quiz';

const PRESENTER = { width: 1024, height: 768 };
const SCHEMES = ['light', 'dark'] as const;
const SHAPES = ['circle', 'triangle', 'square', 'diamond', 'star', 'hexagon'];
const ALT = 'A red square';
const RECEIVED = 'Answer received';
const NOT_SENT = 'Your answer was not sent. Try again.';
const SELECT_ONE = 'Select at least one option.';
const MIN_NON_TEXT_CONTRAST = 3;

const PLANET: QuizSeed = {
  question: 'Which planet is the largest?',
  options: ['Jupiter', 'Mars', 'Venus'],
  image: { path: SQUARE_IMAGE, alt: ALT },
};
const COLOURS: QuizSeed = {
  question: 'Which colours are on the flag?',
  options: ['Red', 'Green', 'Blue'],
  correct: [0, 2],
};
const labelsOf = ({ options }: QuizSeed) =>
  options.map((text, index) => `${'ABCDEF'.charAt(index)}: ${text}`);

interface Start {
  readonly context: BrowserContext;
  readonly request: Parameters<typeof hostSession>[0]['request'];
  readonly baseURL: string | undefined;
  readonly quizzes: readonly QuizSeed[];
}

const startQuiz = ({ quizzes, ...options }: Start) =>
  hostSession({
    ...options,
    title: 'Quiz round',
    seedDeck: (api, workspaceId, title) => seedQuizDeck(api, workspaceId, quizzes, title),
  });

/** From the lobby over the intro slide to the first quiz slide. */
async function openFirstQuestion(session: HostedSession): Promise<void> {
  await session.command({ cmd: 'start' });
  await session.command({ cmd: 'next' });
}

async function joinPhone(
  session: HostedSession,
  newClientContext: () => Promise<BrowserContext>,
  nickname: string,
) {
  const context = await newClientContext();
  const page = await context.newPage();
  await page.setViewportSize(PHONE);
  const problems = await watchForProblems(page);
  await joinThroughUi(page, session.code, nickname);
  return { context, page, problems };
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const submit = (page: Page) => button(page, 'Submit answer');
const received = (page: Page) => page.getByRole('status').filter({ hasText: RECEIVED });
const result = (page: Page) => page.locator('.quiz-result p');
const alert = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text });
const hostOption = (page: Page, label: string) =>
  page.locator('.quiz-option').filter({ hasText: label });

/** AC-9: the same letters, in config order, and shapes on every view. */
async function expectLettersAndShapes(page: Page, quiz: QuizSeed): Promise<void> {
  const options = page.locator('.quiz-options');
  await expect(options.locator('.quiz-option__label')).toHaveText(labelsOf(quiz));
  const shapes = await options
    .locator('.quiz-shape')
    .evaluateAll((all) => all.map((shape) => shape.getAttribute('data-shape')));
  expect(shapes).toEqual(SHAPES.slice(0, quiz.options.length));
}

/** Before the reveal the big screen holds no bar, count or correct mark, also not hidden. */
async function expectNothingGivenAway(page: Page): Promise<void> {
  await expect(page.locator('.quiz-answered')).toBeVisible();
  const markup = await page.getByRole('main').innerHTML();
  expect(markup).not.toMatch(/correct|chosen|quiz-bar|quiz-mark/i);
}

async function expectBars(page: Page, widths: readonly string[]): Promise<void> {
  const bars = page.locator('.quiz-bar__fill');
  await expect(bars).toHaveCount(widths.length);
  for (const [index, width] of widths.entries()) {
    await expect(bars.nth(index)).toHaveAttribute('width', width);
  }
}

/** AC-9: the named colour of each element against what is behind it, at least 3:1. */
async function expectNonTextContrast(
  locator: Locator,
  property: 'borderTopColor' | 'fill',
): Promise<void> {
  await expect(locator.first()).toBeAttached();
  const weak = await locator.evaluateAll(
    (elements, [name, minimum]) => {
      const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
      const luminance = (color: string) => {
        const [red = 0, green = 0, blue = 0] = channels(color)
          .slice(0, 3)
          .map((value) => value / 255)
          .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      return elements.flatMap((element) => {
        let behind = element.parentElement;
        while (behind && channels(getComputedStyle(behind).backgroundColor)[3] === 0) {
          behind = behind.parentElement;
        }
        const background = behind ? getComputedStyle(behind).backgroundColor : 'rgb(255,255,255)';
        const color = getComputedStyle(element)[name];
        const [light = 0, dark = 0] = [luminance(color), luminance(background)].sort(
          (a, b) => b - a,
        );
        const ratio = (light + 0.05) / (dark + 0.05);
        return ratio >= minimum ? [] : [`${color} on ${background} is ${ratio.toFixed(2)}`];
      });
    },
    [property, MIN_NON_TEXT_CONTRAST] as const,
  );
  expect(weak).toEqual([]);
}

/** Option borders, shapes and the focus indicator of the focused control, in both themes. */
async function expectPhoneContrast(page: Page): Promise<void> {
  for (const colorScheme of SCHEMES) {
    await page.emulateMedia({ colorScheme });
    await expectNonTextContrast(page.locator('.quiz-choice'), 'borderTopColor');
    await expectNonTextContrast(page.locator('.quiz-shape'), 'fill');
    const focus = await focusedContrast(page);
    expect(focus.visible, `${colorScheme}: ${focus.control}`).toBe(true);
    expect(focus.outline, `${colorScheme}: ${focus.control}`).toBeGreaterThanOrEqual(
      MIN_NON_TEXT_CONTRAST,
    );
  }
}

/** AC-9 at 320 px: nothing sideways or cut off, targets of 44 px, no axe violation. */
async function expectFitsPhone(page: Page): Promise<void> {
  await expectAccessibleState(page);
  await expectNoSideOverflow(
    page.locator('main h2, .quiz-choice, .quiz-option__label, .live-dock p'),
  );
  // A single answer is tapped on its button, several answers on the whole label.
  const targets = page.locator('label.quiz-choice, .quiz-choice__control, .quiz-submit');
  for (const target of await targets.all()) {
    const box = await target.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
  }
}

/** The element is wholly in the viewport and nothing of the status area or alert lies over it. */
async function expectUncovered(target: Locator, cover: Locator): Promise<void> {
  await expect(target).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(async () => {
      const under = await target.boundingBox();
      const over = await cover.boundingBox();
      if (!under || !over) return 'missing';
      const overlaps =
        under.y + under.height > over.y + 0.5 && under.y < over.y + over.height - 0.5;
      return overlaps ? `covered: ${JSON.stringify({ under, over })}` : 'uncovered';
    })
    .toBe('uncovered');
}

const scrollTo = (page: Page, where: 'top' | 'bottom') =>
  page.evaluate(
    (end) => window.scrollTo(0, end === 'top' ? 0 : document.documentElement.scrollHeight),
    where,
  );

async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect(page.locator('.live-banner').filter({ hasText: 'Reconnecting...' })).toBeVisible();
}

async function goOnline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(false);
  await expect(page.locator('.live-banner').filter({ hasText: 'Reconnecting...' })).toHaveCount(0);
}

/** Words of at most 9 letters, cut to exactly `length` characters that do not end in a space. */
function ordinaryText(length: number, seed: number): string {
  const words = ['which', 'wonderful', 'planet', 'of', 'mountain', 'system', 'the', 'largest'];
  let text = '';
  for (let n = seed; text.length < length; n += 1) text += `${words[n % words.length]} `;
  const cut = text.slice(0, length);
  return cut.endsWith(' ') ? `${cut.slice(0, -1)}s` : cut;
}

test.describe('Live quiz round @TEST', () => {
  test('participants answer by keyboard and every view follows to the reveal', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given a session with a single and a several-answer question, on every view
    const session = await startQuiz({ context, request, baseURL, quizzes: [PLANET, COLOURS] });
    const presenter = await context.newPage();
    await presenter.setViewportSize(PRESENTER);
    const presenterProblems = await watchForProblems(presenter);
    await presenter.goto(session.presentPath);
    const remote = await context.newPage();
    await remote.setViewportSize(PHONE);
    const remoteProblems = await watchForProblems(remote);
    await remote.goto(session.remotePath);
    const hostScreen = await context.newPage();
    await hostScreen.setViewportSize(FULL_HD);
    const hostScreenProblems = await watchForProblems(hostScreen);
    await hostScreen.goto(session.screenPath);
    const venue = await prepareVenue(session, () => newClientContext({ viewport: FULL_HD }));
    const venueProblems = await watchForProblems(venue.page);
    await venue.page.goto(venue.path);
    const screens = [hostScreen, venue.page];
    const hostViews = [presenter, remote];
    const ada = await joinPhone(session, newClientContext, 'Ada');
    const ben = await joinPhone(session, newClientContext, 'Ben');
    const phones = [ada.page, ben.page];
    const [jupiter, mars] = ['A: Jupiter', 'B: Mars'];

    // When the first question opens
    await openFirstQuestion(session);

    // Then every view shows it with the time left, and only the host sees what is correct
    for (const view of [...phones, ...screens, ...hostViews]) {
      await expectLettersAndShapes(view, PLANET);
      await expect(view.locator('.live-countdown')).toBeVisible();
    }
    for (const phone of phones) {
      await expect(phone.getByRole('list', { name: PLANET.question })).toBeVisible();
      await expect(button(phone, jupiter)).toBeVisible();
      await expect(submit(phone)).toHaveCount(0);
      await expect(phone.getByRole('main').getByText('Correct')).toHaveCount(0);
    }
    for (const screen of screens) {
      await expect(screen.locator('.quiz-answered')).toHaveText('Answered: 0');
      await expectImageLoaded(screen.getByRole('img', { name: ALT }));
      await expectNothingGivenAway(screen);
      await expect(screen.getByTestId('countdown-announcer')).toHaveText('');
    }
    for (const view of hostViews) {
      await expect(hostOption(view, jupiter)).toContainText('Correct');
      await expect(hostOption(view, mars)).not.toContainText('Correct');
      await expect(view.locator('.quiz-option__count')).toHaveText(Array(3).fill('Chosen: 0'));
    }
    // The options are one line each here, the lowest a tap target gets.
    await expectFitsPhone(ada.page);

    // When Ada answers with only the keyboard and Ben taps a wrong option
    await tabTo(ada.page, button(ada.page, jupiter));
    await ada.page.keyboard.press('Enter');
    await button(ben.page, mars).click();

    // Then the answer is confirmed and final, with the focus where it was
    await expect(received(ada.page)).toHaveText(RECEIVED);
    await expect(button(ada.page, jupiter)).toBeFocused();
    await expect(button(ada.page, jupiter)).toHaveAccessibleDescription('Your answer');
    await expect(button(ada.page, jupiter)).toHaveAttribute('aria-disabled', 'true');
    await expect(button(ada.page, mars)).toHaveAttribute('aria-disabled', 'true');
    await expect(received(ben.page)).toHaveText(RECEIVED);
    await tabTo(ada.page, button(ada.page, mars));
    await ada.page.keyboard.press('Enter');
    await expect(button(ada.page, mars)).toHaveAccessibleDescription('');
    await expectPhoneContrast(ada.page);
    await expectAccessibleState(ada.page);

    // Then the counts follow on the screens and the host views
    for (const screen of screens) {
      await expect(screen.locator('.quiz-answered')).toHaveText('Answered: 2');
      await expectNothingGivenAway(screen);
    }
    for (const view of hostViews) {
      await expect(view.locator('.quiz-option__count')).toHaveText([
        'Chosen: 1',
        'Chosen: 1',
        'Chosen: 0',
      ]);
    }

    // When the answers close
    await session.command({ cmd: 'closeAnswers' });

    // Then the focus stays, no view counts down and nothing is given away
    for (const phone of phones) {
      await expect(phone.locator('.live-dock').getByText('Answers are closed')).toBeVisible();
      await expect(phone.locator('.quiz-result p')).toHaveCount(0);
      await expect(phone.getByRole('main').getByText('Correct')).toHaveCount(0);
    }
    await expect(button(ada.page, mars)).toBeFocused();
    for (const view of [...phones, ...screens, ...hostViews]) {
      await expect(view.locator('.live-countdown')).toHaveCount(0);
    }
    for (const screen of screens) await expectNothingGivenAway(screen);

    // When Ada reloads
    await ada.page.reload();

    // Then her answer is shown again
    await expect(received(ada.page)).toHaveText(RECEIVED);
    await expect(button(ada.page, jupiter)).toHaveAccessibleDescription('Your answer');
    await expect(button(ada.page, jupiter)).toHaveAttribute('aria-disabled', 'true');

    // When the results are revealed while a locked option has the focus
    await tabTo(ada.page, button(ada.page, jupiter));
    await session.command({ cmd: 'revealResults' });

    // Then each phone shows its own result
    await expect(result(ada.page)).toHaveText(['Correct', /^[1-9][\d,]* points?$/]);
    await expect(button(ada.page, jupiter)).toBeFocused();
    await expect(button(ada.page, jupiter)).toHaveAccessibleDescription(/^Your answer\s*Correct$/);
    await expect(result(ben.page)).toHaveText(['Not correct', '0 points']);
    await expect(button(ben.page, jupiter)).toHaveAccessibleDescription('Correct');
    await expect(button(ben.page, mars)).toHaveAccessibleDescription('Your answer');
    await expectAccessibleState(ada.page);
    await expectAccessibleState(ben.page);
    const points = await result(ada.page).allTextContents();

    // Then the screens show counts, bars and the correct mark
    for (const screen of screens) {
      await expect(screen.locator('.quiz-answered')).toHaveText('Answered: 2');
      await expect(screen.locator('.quiz-option__count')).toHaveText([
        'Chosen: 1',
        'Chosen: 1',
        'Chosen: 0',
      ]);
      await expectBars(screen, ['50%', '50%', '0%']);
      await expect(hostOption(screen, jupiter)).toContainText('Correct');
      await expect(screen.locator('.quiz-mark')).toHaveCount(1);
      await expectBigScreenState(screen);
      for (const colorScheme of SCHEMES) {
        await screen.emulateMedia({ colorScheme });
        await expectNonTextContrast(screen.locator('.quiz-bar'), 'borderTopColor');
        await expectNonTextContrast(screen.locator('.quiz-bar__fill'), 'fill');
        await expectNonTextContrast(screen.locator('.quiz-shape'), 'fill');
      }
    }
    for (const view of hostViews) await expectAccessibleState(view);

    // When Ada reloads again
    await ada.page.reload();

    // Then the same result shows
    await expect(result(ada.page)).toHaveText(points);

    // When the host shows the second question
    await session.command({ cmd: 'next' });

    // Then it takes several answers
    for (const phone of phones) {
      await expect(phone.getByText('Select one or more options, then submit.')).toBeVisible();
      await expect(checkbox(phone, 'A: Red')).toBeEnabled();
      await expect(result(phone)).toHaveCount(0);
    }

    // When Ada submits nothing, with only the keyboard
    await tabTo(ada.page, submit(ada.page));
    await ada.page.keyboard.press('Enter');

    // Then she is asked to select
    await expect(alert(ada.page, SELECT_ONE)).toBeVisible();
    await expect(submit(ada.page)).toBeFocused();
    await expectAccessibleState(ada.page);

    // When she selects two options, and Ben selects one without submitting
    await tabTo(ada.page, checkbox(ada.page, 'A: Red'), 'Shift+Tab');
    await ada.page.keyboard.press('Space');
    await expect(alert(ada.page, SELECT_ONE)).toHaveCount(0);
    await tabTo(ada.page, checkbox(ada.page, 'C: Blue'));
    await ada.page.keyboard.press('Space');
    await checkbox(ben.page, 'B: Green').check();

    // Then nothing is sent yet
    await expect(checkbox(ada.page, 'C: Blue')).toBeChecked();
    for (const screen of screens) {
      await expect(screen.locator('.quiz-answered')).toHaveText('Answered: 0');
    }

    // When she submits
    await tabTo(ada.page, submit(ada.page));
    await ada.page.keyboard.press('Enter');

    // Then both options are hers and the focus is still on the button
    await expect(received(ada.page)).toHaveText(RECEIVED);
    await expect(submit(ada.page)).toBeFocused();
    await expect(submit(ada.page)).toHaveAttribute('aria-disabled', 'true');
    for (const name of ['A: Red', 'C: Blue']) {
      await expect(checkbox(ada.page, name)).toBeChecked();
      await expect(checkbox(ada.page, name)).toHaveAccessibleDescription('Your answer');
    }
    await expect(checkbox(ada.page, 'B: Green')).not.toBeChecked();
    await expectPhoneContrast(ada.page);
    for (const view of hostViews) {
      await expect(view.locator('.quiz-option__count')).toHaveText([
        'Chosen: 1',
        'Chosen: 0',
        'Chosen: 1',
      ]);
    }

    // When the answers close
    await session.command({ cmd: 'closeAnswers' });

    // Then Ben's selection does not count
    await expect(submit(ben.page)).toHaveAttribute('aria-disabled', 'true');
    await expect(checkbox(ben.page, 'B: Green')).not.toBeChecked();
    await expect(checkbox(ben.page, 'B: Green')).toHaveAccessibleDescription('');
    await expect(received(ben.page)).toHaveCount(0);
    await expect(submit(ada.page)).toBeFocused();

    // When the results are revealed
    await session.command({ cmd: 'revealResults' });

    // Then
    await expect(result(ada.page)).toHaveText(['Correct', /^[1-9][\d,]* points?$/]);
    await expect(submit(ada.page)).toBeFocused();
    await expect(result(ben.page)).toHaveText(['You did not answer', '0 points']);
    await expect(checkbox(ben.page, 'A: Red')).toHaveAccessibleDescription('Correct');
    await expectAccessibleState(ada.page);
    for (const screen of screens) {
      await expectBars(screen, ['100%', '0%', '100%']);
      await expect(screen.locator('.quiz-mark')).toHaveCount(2);
    }
    for (const { consoleErrors, pageErrors } of [
      ada.problems,
      ben.problems,
      presenterProblems,
      remoteProblems,
      hostScreenProblems,
      venueProblems,
    ]) {
      expect([...consoleErrors, ...pageErrors]).toEqual([]);
    }
    session.close();
  });

  test('a 320 px phone and remote keep the longest texts, alerts and time in view', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given questions of 200 and options of 100 characters without spaces
    const long: QuizSeed = {
      question: 'W'.repeat(200),
      options: [1, 2, 3, 4, 5, 6].map((n) => `${'W'.repeat(99)}${n}`),
    };
    const several: QuizSeed = { ...long, correct: [0, 5] };
    const session = await startQuiz({ context, request, baseURL, quizzes: [long, several] });
    const remote = await context.newPage();
    await remote.setViewportSize(PHONE);
    await remote.goto(session.remotePath);
    const presenter = await context.newPage();
    await presenter.setViewportSize(PRESENTER);
    await presenter.goto(session.presentPath);
    const { context: phoneContext, page: phone } = await joinPhone(
      session,
      newClientContext,
      'Ada',
    );
    const labels = labelsOf(long);
    const last = button(phone, labels[5] ?? '');
    const time = phone.locator('.live-countdown');
    const dock = phone.locator('.live-dock');

    // When the question opens
    await openFirstQuestion(session);

    // Then it fits, with the time in view at either end of the page
    await expect(last).toBeVisible();
    await expectFitsPhone(phone);
    for (const end of ['top', 'bottom'] as const) {
      await scrollTo(phone, end);
      await expect(time).toBeInViewport({ ratio: 1 });
    }
    await expectLettersAndShapes(remote, long);
    await expectAccessibleState(remote);
    await expectNoSideOverflow(remote.locator('main h2, .quiz-option, .quiz-option__label'));
    for (const option of await remote.locator('.quiz-option').all()) {
      expect((await option.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
    }
    await expectLettersAndShapes(presenter, long);
    expect(await hasHorizontalOverflow(presenter)).toBe(false);

    // When Ada taps the last option while disconnected
    await goOffline(phoneContext, phone);
    await last.scrollIntoViewIfNeeded();
    await last.click();

    // Then the alert and the time are in view and the option is not covered
    await expect(alert(phone, NOT_SENT)).toBeInViewport({ ratio: 1 });
    await expect(time).toBeInViewport({ ratio: 1 });
    await expect(last).toBeFocused();
    await expectUncovered(last, dock);
    await scrollTo(phone, 'top');
    await expect(alert(phone, NOT_SENT)).toBeInViewport({ ratio: 1 });
    await expectFitsPhone(phone);

    // When she is back and taps it again
    await goOnline(phoneContext, phone);
    await last.click();

    // Then the confirmation is in view, wherever she scrolls to
    await expect(received(phone)).toHaveText(RECEIVED);
    for (const end of ['top', 'bottom'] as const) {
      await scrollTo(phone, end);
      await expect(received(phone)).toBeInViewport({ ratio: 1 });
      await expect(time).toBeInViewport({ ratio: 1 });
    }
    await expectFitsPhone(phone);

    // When the results are revealed
    await session.command({ cmd: 'revealResults' });

    // Then the result and the marks fit
    await expect(result(phone)).toHaveText(['Not correct', '0 points']);
    await expect(last).toHaveAccessibleDescription('Your answer');
    await expectFitsPhone(phone);
    await expectAccessibleState(remote);
    await expectNoSideOverflow(remote.locator('.quiz-option, .quiz-option__label'));

    // When the several-answer question opens and Ada submits nothing
    await session.command({ cmd: 'next' });
    await expect(submit(phone)).toBeVisible();
    await submit(phone).click();

    // Then the alert is in view and the button is not covered
    await expect(alert(phone, SELECT_ONE)).toBeInViewport({ ratio: 1 });
    await expect(submit(phone)).toBeFocused();
    await expectUncovered(submit(phone), dock);
    await expectUncovered(alert(phone, SELECT_ONE), dock);
    await expectFitsPhone(phone);

    // When she selects the last option and submits while disconnected
    const choice = checkbox(phone, labels[5] ?? '');
    await choice.check();
    await goOffline(phoneContext, phone);
    await submit(phone).click();

    // Then the alert is in view, the button is not covered and the selection is kept
    await expect(alert(phone, NOT_SENT)).toBeInViewport({ ratio: 1 });
    await expectUncovered(submit(phone), dock);
    await expect(choice).toBeChecked();
    await expectFitsPhone(phone);

    // When she is back and submits
    await goOnline(phoneContext, phone);
    await submit(phone).click();

    // Then
    await expect(received(phone)).toHaveText(RECEIVED);
    await expect(received(phone)).toBeInViewport({ ratio: 1 });
    await expectFitsPhone(phone);

    // When the results are revealed
    await session.command({ cmd: 'revealResults' });

    // Then an option that carries both marks fits
    await expect(result(phone)).toHaveText(['Not correct', '0 points']);
    await expect(choice).toHaveAccessibleDescription(/^Your answer\s*Correct$/);
    await expectFitsPhone(phone);
    session.close();
  });

  test('the big screens show the longest texts uncut in every phase', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given 200 and 100 characters in ordinary words, every option correct, and an image
    const quiz: QuizSeed = {
      question: ordinaryText(200, 0),
      options: [1, 2, 3, 4, 5, 6].map((n) => ordinaryText(100, n)),
      correct: [0, 1, 2, 3, 4, 5],
      image: { path: SQUARE_IMAGE, alt: ALT },
    };
    const session = await startQuiz({ context, request, baseURL, quizzes: [quiz] });
    const hostScreen = await context.newPage();
    await hostScreen.setViewportSize(FULL_HD);
    await hostScreen.goto(session.screenPath);
    const venue = await prepareVenue(session, () => newClientContext({ viewport: FULL_HD }));
    await venue.page.goto(venue.path);
    const screens = [hostScreen, venue.page];
    const expectAllUncut = async (screen: Page) => {
      await expect(qrCode(screen)).toBeVisible();
      await expectUncut(
        screen.locator(
          '.live-slide--quiz h2, .quiz-option, .quiz-option__label, .quiz-option__marks, ' +
            '.quiz-mark, .quiz-answered',
        ),
      );
      await expectNoSideOverflow(screen.locator('.live-slide--quiz h2, .quiz-option'));
      await expectTextSizes(screen);
      await expectNoScroll(screen);
    };

    // When the question opens, and when the answers close
    await openFirstQuestion(session);
    for (const screen of screens) {
      await expectLettersAndShapes(screen, quiz);
      await expectAllUncut(screen);
      await expectNothingGivenAway(screen);
    }
    await session.command({ cmd: 'closeAnswers' });
    for (const screen of screens) {
      await expect(screen.locator('.live-countdown')).toHaveCount(0);
      await expectAllUncut(screen);
      await expectNothingGivenAway(screen);
    }

    // When the results are revealed without any answer
    await session.command({ cmd: 'revealResults' });

    // Then every option shows 0, an empty bar and its mark, all uncut
    for (const screen of screens) {
      await expect(screen.locator('.quiz-option__count')).toHaveText(Array(6).fill('Chosen: 0'));
      await expectBars(screen, Array<string>(6).fill('0%'));
      await expect(screen.locator('.quiz-mark')).toHaveCount(6);
      await expectAllUncut(screen);
      await expectNoViolationsInBothSchemes(screen, { rules: allAxeRules });
    }
    session.close();
  });
});
