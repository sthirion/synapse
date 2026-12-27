import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import {
  allAxeRules,
  blockingAxeRules,
  expectNamedAndLargeControls,
  expectNoViolationsInBothSchemes,
} from './support/accessibility';
import {
  expectBigScreenState,
  expectNoSideOverflow,
  expectUncut,
  openBigScreenWindow,
  prepareVenue,
} from './support/bigscreen';
import { isExpectedSessionProbe, watchForProblems } from './support/console';
import {
  control,
  expectSaved,
  field,
  responseTo,
  seedPresentation,
  SLIDE_PATH,
  slideButton,
  slideEntries,
} from './support/editor';
import { walkTo } from './support/keyboard';
import { DESKTOP, hasHorizontalOverflow, PHONE, TABLET } from './support/layout';
import { joinThroughUi, watchCommandAcks } from './support/live';
import { expectAccessibleState, expectPhoneReady } from './support/phone';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';
import { seedQuizDeck } from './support/quiz';
import { PRESENTER_URL } from './support/sessions';
import { apiActorOf, callApi, personalWorkspaceId } from './support/workspaces';

const QUESTION = 'Which planet is the largest?';
const OPTIONS = ['Mars', 'Jupiter', 'Venus'];
const ALT = 'A red square';
const QUESTION_REQUIRED = 'Enter a question.';
const OPTION_REQUIRED = 'Enter text for this option, or remove it.';
const CORRECT_REQUIRED = 'Mark at least one option as correct.';
const TOO_FEW = 'Add at least 2 options.';
const INVALID_LIMIT = 'Enter a whole number from 5 to 120. The limit is still 20 seconds.';
const NARROW_NOTICE = 'Editing needs a screen at least 768 pixels wide.';

const checkbox = (page: Page, n: number) =>
  page.getByRole('checkbox', { name: `Correct, option ${n}`, exact: true });
const option = (page: Page, n: number) => field(page, `Option ${n}`);
const timeLimit = (page: Page) => field(page, 'Time limit in seconds');
const preview = (page: Page) => page.getByRole('region', { name: 'Preview' });

/** Tabs to the control; the quiz panel has more stops than the default limit allows. */
async function reach(
  page: Page,
  target: ReturnType<typeof control>,
  key: 'Tab' | 'Shift+Tab' = 'Tab',
): Promise<void> {
  await walkTo(page, target, { key, maxStops: 60 });
}

/** Resolves once the server has stored a slide whose config matches. */
function savedConfig(page: Page, matches: (config: Record<string, unknown>) => boolean) {
  return page.waitForResponse((response) => {
    const sent = response.request();
    if (sent.method() !== 'PATCH' || !SLIDE_PATH.test(new URL(sent.url()).pathname)) return false;
    const { config } = sent.postDataJSON() as { config?: Record<string, unknown> };
    return response.ok() && config !== undefined && matches(config);
  });
}

/** Collects console and page errors of every page of the context, popups included. */
function watchContext(context: BrowserContext): string[] {
  const errors: string[] = [];
  context.on('console', (message) => {
    if (message.type() === 'error' && !isExpectedSessionProbe(message)) errors.push(message.text());
  });
  context.on('weberror', (error) => errors.push(error.error().message));
  return errors;
}

/** The question and the options in order, with no way to answer and no correct mark. */
async function expectQuizView(page: Page): Promise<void> {
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 2, name: QUESTION, exact: true })).toBeVisible();
  await expect(main.locator('.live-options > li')).toHaveText(OPTIONS);
  const list = main.locator('.live-options');
  await expect(list.locator('button, input, a, [role]')).toHaveCount(0);
  for (const text of OPTIONS) {
    await expect(main.getByRole('button', { name: text })).toHaveCount(0);
  }
  await expect(list).not.toContainText(/correct/i);
}

/** A phone page has no form control at all, so no way to answer. */
async function expectNoAnswerControls(phone: Page): Promise<void> {
  const main = phone.getByRole('main');
  for (const role of ['checkbox', 'radio', 'textbox'] as const) {
    await expect(main.getByRole(role)).toHaveCount(0);
  }
}

test.describe('Quiz question slide @TEST', () => {
  test('a host authors a quiz slide with the keyboard and presents it to every view', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // A keyboard walk through the panel and then five live views in three phases.
    test.slow();

    // Given a host with one ready content slide, at 768 px
    const hostErrors = watchContext(page.context());
    const commands = await watchCommandAcks(page);
    await page.setViewportSize(TABLET);
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await seedPresentation(api, workspaceId, [{ title: 'Intro' }]);
    const sentLimits: unknown[] = [];
    page.on('request', (sent) => {
      if (sent.method() !== 'PATCH' || !SLIDE_PATH.test(new URL(sent.url()).pathname)) return;
      const { config } = sent.postDataJSON() as { config?: { timeLimitSeconds?: unknown } };
      if (config) sentLimits.push(config.timeLimitSeconds);
    });
    await page.goto(deck.path);
    await expect(field(page, 'Title')).toHaveValue('Intro');

    // When the host adds a quiz slide from the menu
    await reach(page, control(page, 'Add slide'));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /^(Content|Quiz question)$/ })).toHaveText([
      'Content',
      'Quiz question',
    ]);
    await reach(page, control(page, 'Quiz question'));
    const added = responseTo(page, 'POST', /\/slides$/);
    await page.keyboard.press('Enter');
    expect((await added).status()).toBe(201);

    // Then the new slide has its defaults and says why it is not ready
    await expect(slideEntries(page)).toHaveCount(2);
    await expect(slideEntries(page).nth(1)).toContainText('Not ready');
    await expect(field(page, 'Question')).toHaveValue('');
    await expect(option(page, 1)).toHaveValue('');
    await expect(option(page, 2)).toHaveValue('');
    await expect(option(page, 3)).toHaveCount(0);
    await expect(checkbox(page, 1)).not.toBeChecked();
    await expect(checkbox(page, 2)).not.toBeChecked();
    await expect(timeLimit(page)).toHaveValue('20');
    await expect(control(page, 'Remove option 1')).toBeDisabled();
    await expect(control(page, 'Remove option 2')).toBeDisabled();
    await expect(page.getByText(QUESTION_REQUIRED)).toHaveCount(1);
    await expect(page.getByText(OPTION_REQUIRED)).toHaveCount(2);
    await expect(page.getByText(CORRECT_REQUIRED)).toHaveCount(1);
    await expect(preview(page)).toContainText('Empty slide');
    expect(await blockingAxeRules(page)).toEqual([]);

    // When the question and the options are typed and a third option is added and marked
    await reach(page, field(page, 'Question'));
    await page.keyboard.type(QUESTION);
    await reach(page, option(page, 1));
    await page.keyboard.type('Mars');
    await reach(page, option(page, 2));
    await page.keyboard.type('Venus');
    await reach(page, control(page, 'Add option'));
    await page.keyboard.press('Enter');
    await expect(option(page, 3)).toBeFocused();
    await expect(page.getByRole('status').filter({ hasText: 'Option 3 added.' })).toBeAttached();
    await page.keyboard.type('Jupiter');
    await reach(page, checkbox(page, 3));
    await page.keyboard.press('Space');
    await reach(page, control(page, 'Move option 3 up'));
    await page.keyboard.press('Enter');

    // Then the option moved with its mark and the focus stayed on the button
    await expect(control(page, 'Move option 2 up')).toBeFocused();
    await expect(option(page, 2)).toHaveValue('Jupiter');
    await expect(checkbox(page, 2)).toBeChecked();
    await expect(
      page.getByRole('status').filter({ hasText: 'Option 3 moved to position 2 of 3.' }),
    ).toBeAttached();

    // When it moves to the top, where "Move up" is disabled, and back down
    await page.keyboard.press('Enter');
    await expect(control(page, 'Move option 1 up')).toBeDisabled();
    await expect(control(page, 'Move option 1 down')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(control(page, 'Move option 2 down')).toBeFocused();

    // When the options are filled up to six
    for (const n of [4, 5, 6]) {
      await reach(page, control(page, 'Add option'));
      await page.keyboard.press('Enter');
      await expect(option(page, n)).toBeFocused();
    }

    // Then no more can be added
    await expect(control(page, 'Add option')).toBeDisabled();
    await expect(page.getByText('A slide can have at most 6 options.')).toBeVisible();

    // When the three empty ones are removed, last first
    for (const n of [6, 5, 4]) {
      await reach(page, control(page, `Remove option ${n}`));
      await page.keyboard.press('Enter');
      await expect(option(page, n - 1)).toBeFocused();
    }

    // Then
    await expect(option(page, 4)).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Option 4 removed.' })).toBeAttached();

    // When an invalid time limit is entered and the field is left
    await reach(page, timeLimit(page));
    for (const entry of ['', '4', '121', '12.5']) {
      await timeLimit(page).fill(entry);
      await page.keyboard.press('Tab');

      // Then the entry stays, with the message
      await expect(timeLimit(page)).toHaveValue(entry);
      await expect(page.getByRole('alert').filter({ hasText: INVALID_LIMIT })).toBeVisible();
      await expect(timeLimit(page)).toHaveAccessibleDescription(INVALID_LIMIT);
      await page.keyboard.press('Shift+Tab');
    }
    expect(await blockingAxeRules(page)).toEqual([]);

    // When another field changes while the entry is invalid
    const otherSave = savedConfig(page, (config) => config.title === `${QUESTION} `);
    await reach(page, field(page, 'Question'), 'Shift+Tab');
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await otherSave;

    // Then it is saved with the last valid limit, and no other limit was ever sent
    await expectSaved(page);
    expect(new Set(sentLimits)).toEqual(new Set([20]));

    // When the host selects another slide and returns
    await slideButton(page, 1, 'Intro').click();
    await slideButton(page, 2, QUESTION.slice(0, -1)).click();

    // Then the field shows the limit of the config
    await expect(timeLimit(page)).toHaveValue('20');
    await expect(page.getByText(INVALID_LIMIT)).toHaveCount(0);

    // When a valid limit is typed
    const limitSave = savedConfig(page, (config) => config.timeLimitSeconds === 90);
    await timeLimit(page).fill('90');
    await limitSave;
    await expectSaved(page);

    // Then the slide is ready, and both previews show it without correct marks
    await expect(slideEntries(page).nth(1)).not.toContainText('Not ready');
    for (const message of [QUESTION_REQUIRED, OPTION_REQUIRED, CORRECT_REQUIRED]) {
      await expect(page.getByText(message)).toHaveCount(0);
    }
    for (const variant of ['Big screen', 'Phone']) {
      await page.getByRole('tab', { name: variant }).click();
      await expect(preview(page)).toContainText(QUESTION);
      await expect(preview(page).getByRole('listitem')).toHaveText(OPTIONS);
      await expect(preview(page)).not.toContainText(/correct/i);
      await expect(preview(page).getByRole('checkbox')).toHaveCount(0);
      expect(await blockingAxeRules(page)).toEqual([]);
    }
    await expectNamedAndLargeControls(page);
    expect(await hasHorizontalOverflow(page)).toBe(false);

    // When an image is added and the page is reloaded
    const attached = responseTo(page, 'PATCH', SLIDE_PATH);
    await page.getByLabel('Add image').setInputFiles(SQUARE_IMAGE);
    expect((await attached).status()).toBe(200);
    const altSave = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Alt text').fill(ALT);
    expect((await altSave).status()).toBe(200);
    await expectSaved(page);
    await page.reload();
    await slideButton(page, 2, QUESTION.slice(0, -1)).click();

    // Then everything is unchanged
    await expect(field(page, 'Question')).toHaveValue(`${QUESTION} `);
    for (const [index, text] of OPTIONS.entries()) {
      await expect(option(page, index + 1)).toHaveValue(text);
      await expect(checkbox(page, index + 1)).toBeChecked({ checked: text === 'Jupiter' });
    }
    await expect(timeLimit(page)).toHaveValue('90');
    await expect(preview(page).getByRole('img', { name: ALT })).toBeVisible();

    // When the host presents it, with a phone, both big screens and the remote
    await page.setViewportSize(DESKTOP);
    await control(page, 'Present').click();
    await expect(page).toHaveURL(PRESENTER_URL);
    await commands.ready();
    const sessionId = new URL(page.url()).pathname.split('/').at(-2) ?? '';
    const sessionRoute = `/api/workspaces/${workspaceId}/sessions/${sessionId}`;
    const { session } = (await callApi(api, 'GET', sessionRoute)) as {
      session: { joinCode: string };
    };

    const phone = await (await newClientContext({ viewport: PHONE })).newPage();
    const phoneProblems = await watchForProblems(phone);
    await joinThroughUi(phone, session.joinCode, 'Ada');
    const hostScreen = await openBigScreenWindow(page);
    const venue = await prepareVenue(
      {
        createDisplayLink: async () => {
          const link = await callApi(api, 'POST', `${sessionRoute}/display-link`, {});
          return (link as { url: string }).url;
        },
      },
      newClientContext,
    );
    const venueProblems = await watchForProblems(venue.page);
    await venue.page.goto(venue.path);
    const remote = await page.context().newPage();
    await remote.setViewportSize(PHONE);
    await remote.goto(`/w/${workspaceId}/s/${sessionId}/remote`);

    await control(page, 'Start').click();
    await commands.acknowledged(1);
    await control(page, 'Next').click();
    await commands.acknowledged(2);

    // Then every view shows the question and the options, in each phase
    const phases = [
      { button: null, text: 'Answers are open' },
      { button: 'Close answers', text: null },
      { button: 'Reveal results', text: null },
    ];
    let acks = 2;
    for (const { button, text } of phases) {
      if (button) {
        await control(page, button).click();
        acks += 1;
        await commands.acknowledged(acks);
      }
      for (const view of [page, phone, hostScreen, venue.page]) await expectQuizView(view);
      await expectNoAnswerControls(phone);
      for (const screen of [hostScreen, venue.page]) {
        await expectImageLoaded(screen.getByRole('main').getByRole('img', { name: ALT }));
        await expectUncut(screen.locator('.live-options > li'));
      }
      await expect(
        remote.getByRole('heading', { level: 2, name: QUESTION, exact: true }),
      ).toBeVisible();
      if (text) {
        await expect(phone.getByRole('main').getByText(text).first()).toBeVisible();
        await expect(phone.locator('.live-countdown')).toBeVisible();
        await expectPhoneReady(phone);
        await expectBigScreenState(hostScreen);
        await expectBigScreenState(venue.page);
        await expectNoViolationsInBothSchemes(page, { rules: allAxeRules });
        await expectAccessibleState(remote);
      }
    }
    await expectPhoneReady(phone);
    await expectBigScreenState(venue.page);
    expect(hostErrors).toEqual([]);
    for (const { consoleErrors, pageErrors } of [phoneProblems, venueProblems]) {
      expect([...consoleErrors, ...pageErrors]).toEqual([]);
    }
  });

  test('a 320 px phone shows the longest texts without sideways scroll', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given a quiz slide with 200 and 100 characters without spaces
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const question = 'W'.repeat(200);
    const options = [1, 2, 3, 4, 5, 6].map((n) => `${'W'.repeat(99)}${n}`);
    const deck = await seedQuizDeck(api, workspaceId, { question, options });
    const commands = await watchCommandAcks(page);
    await page.goto(deck.path);
    await control(page, 'Present').click();
    await expect(page).toHaveURL(PRESENTER_URL);
    await commands.ready();
    const sessionId = new URL(page.url()).pathname.split('/').at(-2) ?? '';
    const { session } = (await callApi(
      api,
      'GET',
      `/api/workspaces/${workspaceId}/sessions/${sessionId}`,
    )) as { session: { joinCode: string } };
    const phone = await (await newClientContext({ viewport: PHONE })).newPage();
    const problems = await watchForProblems(phone);
    await joinThroughUi(phone, session.joinCode, 'Ada');

    // When
    await control(page, 'Start').click();
    await commands.acknowledged(1);
    await control(page, 'Next').click();
    await commands.acknowledged(2);

    // Then
    const main = phone.getByRole('main');
    await expect(main.getByRole('heading', { level: 2, name: question })).toBeVisible();
    await expect(main.locator('.live-options > li')).toHaveText(options);
    await expectNoSideOverflow(main.locator('h2, .live-options > li'));
    expect(await hasHorizontalOverflow(phone)).toBe(false);
    await expectPhoneReady(phone);
    expect(problems.consoleErrors).toEqual([]);
    expect(problems.pageErrors).toEqual([]);
  });

  test('a quiz slide with one option asks for two, and is read-only below 768 px', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await page.setViewportSize(TABLET);
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await seedQuizDeck(api, workspaceId, {
      question: QUESTION,
      options: ['<b>Red</b>'],
    });

    // When
    await page.goto(deck.path);
    await slideButton(page, 2, 'Which planet').click();

    // Then
    await expect(page.getByText(TOO_FEW)).toHaveCount(1);
    await expect(page.getByRole('group', { name: 'Options' })).toHaveAccessibleDescription(TOO_FEW);
    await expect(control(page, 'Remove option 1')).toBeDisabled();
    await expect(slideEntries(page).nth(1)).toContainText('Not ready');
    expect(await blockingAxeRules(page)).toEqual([]);

    // When the window is too narrow to edit
    await page.setViewportSize({ width: 767, height: 1024 });

    // Then no panel is offered and the preview shows markup as plain text
    await expect(page.getByText(NARROW_NOTICE)).toBeVisible();
    await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
    await expect(control(page, 'Add option')).toHaveCount(0);
    await expect(preview(page)).toContainText(QUESTION);
    await expect(preview(page).getByRole('listitem')).toHaveText(['<b>Red</b>']);
  });

  test('the app works without crypto.randomUUID, as on a plain http origin', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given a browser without crypto.randomUUID
    await page.addInitScript(() => {
      Object.defineProperty(Crypto.prototype, 'randomUUID', {
        configurable: true,
        value: undefined,
      });
    });
    const problems = await watchForProblems(page);

    // When the join page loads
    await page.goto('/join');

    // Then
    await expect(page.getByLabel('Session code')).toBeVisible();
    expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe('undefined');

    // When a host adds a quiz slide
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await seedPresentation(api, workspaceId, [{ title: 'Intro' }]);
    await page.goto(deck.path);
    await control(page, 'Add slide').click();
    const added = responseTo(page, 'POST', /\/slides$/);
    await control(page, 'Quiz question').click();
    expect((await added).status()).toBe(201);
    await control(page, 'Add option').click();

    // Then
    await expect(option(page, 3)).toBeFocused();
    expect(problems.pageErrors).toEqual([]);
    expect(problems.consoleErrors).toEqual([]);
  });
});
