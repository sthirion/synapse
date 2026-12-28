import type { ConfigIssue } from '@synapse/shared';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en, type Translation } from '../i18n/en';
import { i18n } from '../i18n';
import {
  SLIDE_A,
  SLIDE_B,
  fakeEditorApi,
  image,
  presentation,
  slide,
} from '../test/editorFixtures';
import { apiErrorResponse } from '../test/fetchMock';
import { QUIZ_ID } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import { ACME_ID } from '../test/workspaceFixtures';
// Loaded up front: a lazy route can outlast `findBy` in a full run.
import './EditorPage';

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: query === '(min-width: 768px)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.useRealTimers();
});

const optionId = (n: number) => `99999999-9999-4999-8999-99999999999${n}`;

function quizConfig(texts: readonly string[] = ['Red', 'Green', 'Blue'], title = 'Which colour?') {
  return {
    title,
    options: texts.map((text, index) => ({ id: optionId(index), text, correct: index === 0 })),
    timeLimitSeconds: 20,
  };
}

const quizSlide = (
  id: string,
  config: Record<string, unknown> = quizConfig(),
  issues: ConfigIssue[] = [],
) => slide(id, { type: 'quiz', config, issues, ready: issues.length === 0 });

async function open(
  slides = [quizSlide(SLIDE_A)],
  options: Parameters<typeof fakeEditorApi>[1] = {},
) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = fakeEditorApi(presentation(slides), options);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  renderApp(`/w/${ACME_ID}/p/${QUIZ_ID}`);
  await screen.findByRole('link', { name: 'Back to library' });
  return { api, user };
}

const wait = (ms = 800) => act(() => vi.advanceTimersByTimeAsync(ms));
const field = (name: string) => screen.getByRole('textbox', { name });
const button = (name: string) => screen.getByRole('button', { name });
const mark = (n: number) => screen.getByRole('checkbox', { name: `Correct, option ${n}` });
const timeLimit = () => field('Time limit in seconds');
const preview = () => document.querySelector('.preview-frame') as HTMLElement;
const optionTexts = () =>
  screen
    .getAllByRole('textbox', { name: /^Option \d$/ })
    .map((input) => (input as HTMLInputElement).value);
const sentConfigs = (api: Awaited<ReturnType<typeof open>>['api']) =>
  api.calls.map((call) => (call.body as { config: ReturnType<typeof quizConfig> }).config);
const invalidLimit = (n: number) =>
  `Enter a whole number from 5 to 120. The limit is still ${n} seconds.`;

describe('adding a quiz slide (AC-1)', () => {
  it('lists "Content" first and "Quiz question" second, and adds that type', async () => {
    const { api, user } = await open([slide(SLIDE_A)]);

    await user.click(button('Add slide'));
    const menu = document.querySelector('.slide-add__types') as HTMLElement;

    expect(
      within(menu)
        .getAllByRole('button')
        .map((item) => item.textContent.trim()),
    ).toEqual(['Content', 'Quiz question', 'Poll']);
    await user.click(within(menu).getByRole('button', { name: 'Quiz question' }));
    expect(api.calls[0]?.body).toEqual({ type: 'quiz', position: 1 });
  });
});

describe('option rows (AC-3)', () => {
  it('adds an empty option with a new id last, focuses it and announces it', async () => {
    const { api, user } = await open();

    await user.click(button('Add option'));

    expect(field('Option 4')).toHaveFocus();
    expect(screen.getByText('Option 4 added.')).toBeInTheDocument();
    await wait();
    const options = sentConfigs(api)[0]!.options;
    expect(options[3]).toMatchObject({ text: '', correct: false });
    expect(new Set(options.map(({ id }) => id)).size).toBe(4);
  });

  it('disables "Add option" at 6 and says the maximum', async () => {
    await open([quizSlide(SLIDE_A, quizConfig(['1', '2', '3', '4', '5', '6']))]);

    expect(button('Add option')).toBeDisabled();
    expect(button('Add option')).toHaveAccessibleDescription('A slide can have at most 6 options.');
  });

  it.each([
    [2, ['Red', 'Blue'], 'Option 2'],
    [3, ['Red', 'Green'], 'Option 2'],
  ])('removes option %i, keeps the others and focuses a neighbour', async (n, left, focused) => {
    const { api, user } = await open();

    await user.click(button(`Remove option ${n}`));

    expect(optionTexts()).toEqual(left);
    expect(field(focused)).toHaveFocus();
    expect(screen.getByText(`Option ${n} removed.`)).toBeInTheDocument();
    await wait();
    expect(sentConfigs(api)[0]!.options).toEqual(quizConfig().options.toSpliced(n - 1, 1));
  });

  it('disables "Remove" on both of 2 options', async () => {
    await open([quizSlide(SLIDE_A, quizConfig(['Red', 'Green']))]);

    expect(button('Remove option 1')).toBeDisabled();
    expect(button('Remove option 2')).toBeDisabled();
  });

  it('moves an option with its mark by keyboard and keeps focus on the button', async () => {
    const { api, user } = await open();
    await user.click(mark(3));
    button('Move option 3 up').focus();

    await user.keyboard('{Enter}');

    expect(optionTexts()).toEqual(['Red', 'Blue', 'Green']);
    expect(mark(2)).toBeChecked();
    expect(button('Move option 2 up')).toHaveFocus();
    expect(screen.getByText('Option 3 moved to position 2 of 3.')).toBeInTheDocument();
    await wait();
    const [red, green, blue] = quizConfig().options;
    expect(sentConfigs(api).at(-1)!.options).toEqual([red, { ...blue, correct: true }, green]);
  });

  it.each([
    ['Move option 2 up', 'Move option 1 down'],
    ['Move option 2 down', 'Move option 3 up'],
  ])('puts focus on the opposite button after "%s"', async (pressed, focused) => {
    const { user } = await open();

    await user.click(button(pressed));

    expect(button(focused)).toHaveFocus();
  });

  it('disables "Move up" on the first and "Move down" on the last option', async () => {
    await open();

    expect(button('Move option 1 up')).toBeDisabled();
    expect(button('Move option 3 down')).toBeDisabled();
  });

  it('lets none, or several, options be correct', async () => {
    const { api, user } = await open();

    await user.click(mark(1));
    await wait();
    await user.click(mark(2));
    await user.click(mark(3));
    await wait();

    const marks = sentConfigs(api).map(({ options }) => options.map(({ correct }) => correct));
    expect(marks).toEqual([
      [false, false, false],
      [false, true, true],
    ]);
  });
});

describe('texts over their limit (AC-3)', () => {
  it.each([
    ['Question', 201, 'The question can be at most 200 characters.'],
    ['Option 2', 101, 'An option can be at most 100 characters.'],
  ])('says so at %s and holds the config', async (name, length, message) => {
    const { api } = await open();

    fireEvent.change(field(name), { target: { value: 'x'.repeat(length) } });
    await wait();

    expect(field(name)).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(api.calls).toHaveLength(0);
  });
});

describe('time limit (AC-3)', () => {
  it.each(['5', '120'])('saves %s after the pause', async (entry) => {
    const { api, user } = await open();

    await user.clear(timeLimit());
    await user.type(timeLimit(), entry);
    await wait();

    expect(sentConfigs(api).at(-1)!.timeLimitSeconds).toBe(Number(entry));
  });

  it.each(['', '4', '121', '12.5'])(
    'never sends "%s" and says on leaving which limit stays',
    async (entry) => {
      const { api, user } = await open();

      await user.clear(timeLimit());
      if (entry) await user.type(timeLimit(), entry);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await user.tab();
      await wait();

      expect(timeLimit()).toHaveValue(entry);
      expect(screen.getByRole('alert')).toHaveTextContent(invalidLimit(20));
      expect(timeLimit()).toHaveAccessibleDescription(invalidLimit(20));
      expect(timeLimit()).toBeInvalid();
      expect(sentConfigs(api).every((config) => config.timeLimitSeconds === 20)).toBe(true);
    },
  );

  it('keeps a limit that was saved when a longer entry turns invalid', async () => {
    const { api, user } = await open();
    await user.clear(timeLimit());
    await user.type(timeLimit(), '60');
    await wait();

    await user.type(timeLimit(), '0');
    await user.tab();
    await wait();

    expect(screen.getByRole('alert')).toHaveTextContent(invalidLimit(60));
    expect(sentConfigs(api).at(-1)!.timeLimitSeconds).toBe(60);
  });

  it('drops the message when the value is valid and still saves other changes', async () => {
    const { api, user } = await open();
    await user.clear(timeLimit());
    await user.tab();

    await user.type(field('Question'), '!');
    await wait();

    expect(sentConfigs(api).at(-1)).toMatchObject({
      title: 'Which colour?!',
      timeLimitSeconds: 20,
    });
    await user.type(timeLimit(), '30');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  async function enterInvalid(user: ReturnType<typeof userEvent.setup>) {
    await user.clear(timeLimit());
    await user.type(timeLimit(), '4');
    await user.tab();
  }

  it('shows the config again after selecting another slide and returning', async () => {
    const { user } = await open([quizSlide(SLIDE_A), slide(SLIDE_B)]);
    await enterInvalid(user);

    await user.click(screen.getByRole('button', { name: /^2 Slide B/ }));
    await user.click(screen.getByRole('button', { name: /^1 Which colour/ }));

    expect(timeLimit()).toHaveValue('20');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    [409, 'version_conflict'],
    [400, 'validation_failed'],
  ])('shows the config again after a reload following %i', async (status, code) => {
    const { api, user } = await open();
    api.next(() => apiErrorResponse(status, code));
    await enterInvalid(user);
    await user.type(field('Question'), '!');
    await wait();

    await user.click(button('Reload'));
    await wait();

    expect(timeLimit()).toHaveValue('20');
    expect(screen.queryByText(invalidLimit(20))).not.toBeInTheDocument();
  });
});

describe('unsaved texts (AC-3)', () => {
  it('lists the question and the option of the slide after a conflict', async () => {
    const { api, user } = await open();
    api.next(() => apiErrorResponse(409, 'version_conflict'));

    await user.type(field('Question'), '!');
    await user.type(field('Option 2'), '!');
    await wait();

    expect(field('Unsaved question of slide 1')).toHaveValue('Which colour?!');
    expect(field('Unsaved text of option 2 of slide 1')).toHaveValue('Green!');
    expect(screen.queryByRole('textbox', { name: /Unsaved title/ })).not.toBeInTheDocument();
  });

  it('lists only the option when only an option changed', async () => {
    const { api, user } = await open();
    api.next(() => apiErrorResponse(409, 'version_conflict'));

    await user.type(field('Option 2'), '!');
    await wait();

    expect(field('Unsaved text of option 2 of slide 1')).toHaveValue('Green!');
    expect(screen.queryByRole('textbox', { name: /Unsaved question/ })).not.toBeInTheDocument();
  });

  it('lists the title of a content slide as its title', async () => {
    const { api, user } = await open([slide(SLIDE_A)]);
    api.next(() => apiErrorResponse(409, 'version_conflict'));

    await user.type(field('Title'), '!');
    await wait();

    expect(field('Unsaved title of slide 1')).toHaveValue('Slide A!');
  });

  it('says that the question belongs to a deleted slide', async () => {
    const { api, user } = await open([quizSlide(SLIDE_A), slide(SLIDE_B)]);
    api.next(() => apiErrorResponse(409, 'version_conflict'));
    await user.type(field('Question'), '!');

    await user.click(button('Delete slide 1'));
    await user.click(button('Delete'));

    expect(
      await screen.findByRole('textbox', { name: 'Unsaved question of deleted slide 1' }),
    ).toHaveValue('Which colour?!');
  });
});

describe('readiness messages (AC-4)', () => {
  it.each([
    ['title', 'question_required', 'Question', 'Enter a question.'],
    [
      'options.1.text',
      'option_text_required',
      'Option 2',
      'Enter text for this option, or remove it.',
    ],
  ])('shows the issue at %s once, at its field', async (path, code, name, message) => {
    await open([quizSlide(SLIDE_A, quizConfig(), [{ path, code }])]);

    expect(field(name)).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(screen.getAllByText(message)).toHaveLength(1);
  });

  it.each([
    ['too_few_options', 'Add at least 2 options.'],
    ['correct_option_required', 'Mark at least one option as correct.'],
  ])('shows %s once, at the options group', async (code, message) => {
    await open([quizSlide(SLIDE_A, quizConfig(), [{ path: 'options', code }])]);

    expect(screen.getByRole('group', { name: 'Options' })).toHaveAccessibleDescription(message);
    expect(screen.getAllByText(message)).toHaveLength(1);
  });
});

describe('preview (AC-6)', () => {
  it.each(['Big screen', 'Phone'])(
    'shows question, options and placeholders without marks in the %s variant',
    async (tab) => {
      const { user } = await open([quizSlide(SLIDE_A, quizConfig(['<b>Red</b>', '  ']))]);

      await user.click(screen.getByRole('tab', { name: tab }));

      expect(within(preview()).getByText('Which colour?')).toBeInTheDocument();
      expect(
        within(preview())
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['<b>Red</b>', 'Option 2']);
      expect(preview().querySelector('input, b, h2')).toBeNull();
    },
  );

  it('leaves a blank question out and shows edits at once', async () => {
    const { user } = await open([quizSlide(SLIDE_A, quizConfig(['Red', 'Green'], ' '))]);

    await user.type(field('Option 2'), 'ish');

    expect(preview().querySelector('.preview-frame__title')).toBeNull();
    expect(within(preview()).getByText('Greenish')).toBeInTheDocument();
  });

  it('shows "Empty slide" with no question, option text or image', async () => {
    await open([quizSlide(SLIDE_A, quizConfig(['', ''], ''))]);

    expect(preview()).toHaveTextContent(/^Empty slide$/);
  });

  it('shows the image and the placeholders when only an image is there', async () => {
    await open([
      slide(SLIDE_A, { type: 'quiz', config: quizConfig(['', ''], ''), image: image() }),
    ]);

    expect(preview().querySelector('img')).not.toBeNull();
    expect(within(preview()).getByText('Option 1')).toBeInTheDocument();
    expect(preview()).not.toHaveTextContent('Empty slide');
  });

  it('shows a text over its limit in full', async () => {
    await open();

    fireEvent.change(field('Option 1'), { target: { value: 'x'.repeat(150) } });

    expect(within(preview()).getByText('x'.repeat(150))).toBeInTheDocument();
  });

  it('tolerates options that are not a list', async () => {
    await open([quizSlide(SLIDE_A, { title: 'Broken', options: 'x' })]);

    expect(within(preview()).getByText('Broken')).toBeInTheDocument();
    expect(within(preview()).queryByRole('list')).not.toBeInTheDocument();
  });
});

describe('read-only editor (AC-3)', () => {
  it('shows the preview and no panel to a viewer', async () => {
    await open([quizSlide(SLIDE_A)], { role: 'viewer' });

    expect(within(preview()).getByText('Red')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Options' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('accessibility and translations', () => {
  it('has no axe violations in the panel with messages', async () => {
    const { user } = await open([
      quizSlide(SLIDE_A, quizConfig(['1', '2', '3', '4', '5', '6']), [
        { path: 'options', code: 'correct_option_required' },
        { path: 'options.1.text', code: 'option_text_required' },
      ]),
    ]);
    await user.clear(timeLimit());
    await user.tab();

    const results = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(results.violations).toEqual([]);
  });

  it('takes every text of the panel from the translations', async () => {
    const wrap = (node: object): object =>
      Object.fromEntries(
        Object.entries(node).map(([key, value]) => [
          key,
          typeof value === 'string' ? `\u27e6${value}\u27e7` : wrap(value as object),
        ]),
      );
    i18n.addResourceBundle('pseudo', 'translation', wrap(en) as Translation, true, true);
    await i18n.changeLanguage('pseudo');
    try {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const texted = quizConfig(['', '\u27e6mine\u27e7', '', '', '', ''], '');
      const issues = [
        { path: 'title', code: 'question_required' },
        { path: 'options', code: 'correct_option_required' },
        { path: 'options.0.text', code: 'option_text_required' },
      ];
      fakeEditorApi(presentation([quizSlide(SLIDE_A, texted, issues)]));
      renderApp(`/w/${ACME_ID}/p/${QUIZ_ID}`);
      await screen.findByRole('group', { name: `\u27e6${en.editor.options.legend}\u27e7` });
      const panel = document.querySelector('.slide-editor') as HTMLElement;
      await user.clear(field(i18n.t('editor.quiz.timeLimit')));
      await user.tab();
      const issueTexts = [...panel.querySelectorAll('.editor-field__issue')].map(
        (node) => node.textContent,
      );
      expect(issueTexts).toHaveLength(3);
      // Moving hides the message of a changed path, so the messages are read first.
      await user.click(button(i18n.t('editor.options.moveDown', { n: 1 })));
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(panel).toHaveTextContent(i18n.t('editor.options.moved', { from: 1, to: 2, count: 6 }));
      expect(preview()).toHaveTextContent(i18n.t('editor.preview.option', { n: 3 }));
      const texts = [
        ...issueTexts,
        ...[...panel.querySelectorAll('label, legend, button, p')].map((node) => node.textContent),
        ...[...panel.querySelectorAll('[aria-label]')].map((node) =>
          node.getAttribute('aria-label'),
        ),
        ...[...preview().querySelectorAll('li, p')].map((node) => node.textContent),
      ];

      expect(texts.filter((text) => text?.trim() && !text.includes('\u27e6'))).toEqual([]);
    } finally {
      await i18n.changeLanguage('en');
      i18n.removeResourceBundle('pseudo', 'translation');
    }
  });
});
