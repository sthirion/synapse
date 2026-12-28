import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { blockingAxeRules, expectNamedAndLargeControls } from './support/accessibility';
import { watchForProblems } from './support/console';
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
import { hasHorizontalOverflow, TABLET } from './support/layout';
import { FONTS, setFont } from './support/phone';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';
import { seedPollDeck } from './support/poll';
import { apiActorOf, personalWorkspaceId } from './support/workspaces';

const QUESTION = 'Where should we meet next year?';
const ALT = 'A red square';
const NOTES = 'Ask for a show of hands first.';
const HIDE_HINT = 'The big screen shows only the number of votes until you reveal the results.';
const MAX_HINT = 'A slide can have at most 8 options.';
const QUESTION_REQUIRED = 'Enter a question.';
const OPTION_REQUIRED = 'Enter text for this option, or remove it.';
const VARIANTS = ['Big screen', 'Phone'] as const;

const option = (page: Page, n: number) => field(page, `Option ${n}`);
const several = (page: Page) =>
  page.getByRole('checkbox', { name: 'Allow several choices', exact: true });
const hide = (page: Page) =>
  page.getByRole('checkbox', { name: 'Hide results until revealed', exact: true });
const preview = (page: Page) => page.getByRole('region', { name: 'Preview' });
const announced = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

/** Tabs to the control; eight option rows have more stops than the default limit allows. */
async function reach(
  page: Page,
  target: ReturnType<typeof control>,
  key: 'Tab' | 'Shift+Tab' = 'Tab',
): Promise<void> {
  await walkTo(page, target, { key, maxStops: 60 });
}

/** Resolves once the server has stored a slide whose config has these settings. */
function savedSettings(page: Page, multiple: boolean, hideResults: boolean) {
  return page.waitForResponse((response) => {
    const sent = response.request();
    if (sent.method() !== 'PATCH' || !SLIDE_PATH.test(new URL(sent.url()).pathname)) return false;
    const { config } = sent.postDataJSON() as {
      config?: { multiple?: boolean; hideResults?: boolean };
    };
    return response.ok() && config?.multiple === multiple && config.hideResults === hideResults;
  });
}

async function expectPanel(page: Page, options: readonly string[], settings: boolean) {
  await expect(field(page, 'Question')).toHaveValue(QUESTION);
  for (const [index, text] of options.entries()) {
    await expect(option(page, index + 1)).toHaveValue(text);
  }
  await expect(option(page, options.length + 1)).toHaveCount(0);
  await expect(several(page)).toBeChecked({ checked: settings });
  await expect(hide(page)).toBeChecked({ checked: settings });
}

test.describe('Poll slide authoring @TEST', () => {
  test('a host authors a poll with only the keyboard at 768 px and it survives reloads', async ({
    page,
    request,
    baseURL,
  }) => {
    // A long keyboard walk through the panel.
    test.slow();

    // Given a host with one ready content slide, at 768 px
    const problems = await watchForProblems(page);
    await page.setViewportSize(TABLET);
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await seedPresentation(api, workspaceId, [{ title: 'Intro' }]);
    await page.goto(deck.path);
    await expect(field(page, 'Title')).toHaveValue('Intro');

    // When the host adds a poll from the menu
    await reach(page, control(page, 'Add slide'));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /^(Content|Quiz question|Poll)$/ })).toHaveText([
      'Content',
      'Quiz question',
      'Poll',
    ]);
    await reach(page, control(page, 'Poll'));
    const added = responseTo(page, 'POST', /\/slides$/);
    await page.keyboard.press('Enter');
    expect((await added).status()).toBe(201);

    // Then the panel has the poll's defaults and only the poll's controls
    await expect(slideEntries(page)).toHaveCount(2);
    await expect(slideEntries(page).nth(1)).toContainText('Not ready');
    await expect(field(page, 'Question')).toHaveValue('');
    await expect(option(page, 1)).toHaveValue('');
    await expect(option(page, 2)).toHaveValue('');
    await expect(option(page, 3)).toHaveCount(0);
    await expect(several(page)).not.toBeChecked();
    await expect(hide(page)).not.toBeChecked();
    await expect(hide(page)).toHaveAccessibleDescription(HIDE_HINT);
    await expect(control(page, 'Remove option 1')).toBeDisabled();
    await expect(control(page, 'Remove option 2')).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: /Correct/ })).toHaveCount(0);
    await expect(field(page, 'Time limit in seconds')).toHaveCount(0);
    await expect(page.getByText(QUESTION_REQUIRED)).toHaveCount(1);
    await expect(page.getByText(OPTION_REQUIRED)).toHaveCount(2);
    expect(await blockingAxeRules(page)).toEqual([]);

    // When the question and three options are typed
    await reach(page, field(page, 'Question'));
    await page.keyboard.type(QUESTION);
    await reach(page, option(page, 1));
    await page.keyboard.type('By the sea');
    await reach(page, option(page, 2));
    await page.keyboard.type('In the mountains');
    await reach(page, control(page, 'Add option'));
    await page.keyboard.press('Enter');
    await expect(option(page, 3)).toBeFocused();
    await expect(announced(page, 'Option 3 added.')).toBeAttached();
    await page.keyboard.type('In the city');

    // When the options are filled up to eight
    for (const n of [4, 5, 6, 7, 8]) {
      await reach(page, control(page, 'Add option'));
      await page.keyboard.press('Enter');
      await expect(option(page, n)).toBeFocused();
    }

    // Then no more can be added, and the hint says why
    await expect(control(page, 'Add option')).toBeDisabled();
    await expect(control(page, 'Add option')).toHaveAccessibleDescription(MAX_HINT);
    await expect(page.getByText(MAX_HINT)).toBeVisible();
    expect(await blockingAxeRules(page)).toEqual([]);
    await expectNamedAndLargeControls(page);
    for (const font of FONTS) {
      await setFont(page, font);
      expect(await hasHorizontalOverflow(page), font ?? 'system-ui').toBe(false);
    }
    await setFont(page, null);

    // When the empty ones are removed, last first
    for (const n of [8, 7, 6, 5, 4]) {
      await reach(page, control(page, `Remove option ${n}`));
      await page.keyboard.press('Enter');
      await expect(option(page, n - 1)).toBeFocused();
    }
    await expect(announced(page, 'Option 4 removed.')).toBeAttached();

    // When the third option moves up
    await reach(page, control(page, 'Move option 3 up'));
    await page.keyboard.press('Enter');

    // Then the focus stays on the button and the move is announced
    await expect(control(page, 'Move option 2 up')).toBeFocused();
    await expect(announced(page, 'Option 3 moved to position 2 of 3.')).toBeAttached();

    // When both settings are turned on, and an image and notes are added
    const ordered = ['By the sea', 'In the city', 'In the mountains'];
    const turnedOn = savedSettings(page, true, true);
    await reach(page, several(page));
    await page.keyboard.press('Space');
    await reach(page, hide(page));
    await page.keyboard.press('Space');
    await turnedOn;
    const attached = responseTo(page, 'PATCH', SLIDE_PATH);
    await page.getByLabel('Add image').setInputFiles(SQUARE_IMAGE);
    expect((await attached).status()).toBe(200);
    const altSaved = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Alt text').fill(ALT);
    expect((await altSaved).status()).toBe(200);
    const notesSaved = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Speaker notes').fill(NOTES);
    expect((await notesSaved).status()).toBe(200);
    await expectSaved(page);
    await expect(slideEntries(page).nth(1)).not.toContainText('Not ready');
    await page.reload();
    await reach(page, slideButton(page, 2, 'Where should'));
    await page.keyboard.press('Enter');

    // Then the panel shows the same question, options, order, settings, image and notes
    await expectPanel(page, ordered, true);
    await expect(field(page, 'Speaker notes')).toHaveValue(NOTES);
    await expect(preview(page).getByRole('img', { name: ALT })).toBeVisible();

    // When both settings are turned off again
    const turnedOff = savedSettings(page, false, false);
    await reach(page, several(page));
    await page.keyboard.press('Space');
    await reach(page, hide(page));
    await page.keyboard.press('Space');
    await turnedOff;
    await expectSaved(page);
    await page.reload();
    await reach(page, slideButton(page, 2, 'Where should'));
    await page.keyboard.press('Enter');

    // Then they stay off
    await expectPanel(page, ordered, false);
    await expect(slideEntries(page).nth(1)).not.toContainText('Not ready');
    expect([...problems.consoleErrors, ...problems.pageErrors]).toEqual([]);
  });

  test('both previews show the poll as plain text, whatever the settings', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given a poll with markup and an image, and an empty one without an image
    const problems = await watchForProblems(page);
    await page.setViewportSize(TABLET);
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const options = ['<b>Red</b>', 'Green', 'Blue'];
    const deck = await seedPollDeck(api, workspaceId, [
      { question: QUESTION, options, image: { path: SQUARE_IMAGE, alt: ALT } },
      { question: '', options: ['', ''] },
    ]);
    await page.goto(deck.path);

    // When the host selects the poll
    await slideButton(page, 2, 'Where should').click();

    // Then each preview shows question, options in order and image, without results
    const markup: string[] = [];
    for (const variant of VARIANTS) {
      await page.getByRole('tab', { name: variant }).click();
      await expect(preview(page).getByText(QUESTION, { exact: true })).toBeVisible();
      await expect(preview(page).getByRole('listitem')).toHaveText(options);
      await expectImageLoaded(preview(page).getByRole('img', { name: ALT }));
      await expect(
        preview(page).getByRole('tabpanel').locator('b, progress, meter, input, button'),
      ).toHaveCount(0);
      await expect(preview(page)).not.toContainText(/votes|answered|%/i);
      expect(await blockingAxeRules(page)).toEqual([]);
      markup.push(await preview(page).getByRole('tabpanel').innerHTML());
    }

    // When both settings are turned on
    const turnedOn = savedSettings(page, true, true);
    await several(page).check();
    await hide(page).check();
    await turnedOn;

    // Then the previews look the same
    for (const [index, variant] of VARIANTS.entries()) {
      await page.getByRole('tab', { name: variant }).click();
      expect(await preview(page).getByRole('tabpanel').innerHTML()).toBe(markup[index]);
    }

    // When the host clears the question and the second option
    await field(page, 'Question').fill('');
    await option(page, 2).fill('');

    // Then the preview follows at once, with a placeholder for the option
    await expect(preview(page).getByText(QUESTION)).toHaveCount(0);
    await expect(preview(page).getByRole('listitem')).toHaveText([
      '<b>Red</b>',
      'Option 2',
      'Blue',
    ]);

    // When the texts are at their maximum length without spaces
    await field(page, 'Question').fill('W'.repeat(200));
    for (const n of [1, 2, 3]) await option(page, n).fill('W'.repeat(100));

    // Then nothing scrolls the page sideways, also in a wide font
    for (const variant of VARIANTS) {
      await page.getByRole('tab', { name: variant }).click();
      await expect(preview(page).getByRole('listitem')).toHaveText(
        Array<string>(3).fill('W'.repeat(100)),
      );
      for (const font of FONTS) {
        await setFont(page, font);
        expect(await hasHorizontalOverflow(page), `${variant} ${font}`).toBe(false);
      }
      await setFont(page, null);
    }

    // When the poll without any text or image is selected
    await slideEntries(page).nth(2).getByRole('button', { name: /^3 / }).click();

    // Then both previews say that it is empty
    for (const variant of VARIANTS) {
      await page.getByRole('tab', { name: variant }).click();
      await expect(preview(page).getByText('Empty slide')).toBeVisible();
    }
    expect([...problems.consoleErrors, ...problems.pageErrors]).toEqual([]);
  });
});
