import type { ConfigIssue } from '@synapse/shared';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en, type Translation } from '../i18n/en';
import { i18n } from '../i18n';
import { SLIDE_A, fakeEditorApi, image, presentation, slide } from '../test/editorFixtures';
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

function pollConfig(texts: readonly string[] = ['Sea', 'Hills'], title = 'Where?') {
  return {
    title,
    options: texts.map((text, index) => ({ id: optionId(index), text })),
    multiple: false,
    hideResults: false,
  };
}

const pollSlide = (config: Record<string, unknown> = pollConfig(), issues: ConfigIssue[] = []) =>
  slide(SLIDE_A, { type: 'poll', config, issues, ready: issues.length === 0 });

async function open(slides = [pollSlide()], options: Parameters<typeof fakeEditorApi>[1] = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = fakeEditorApi(presentation(slides), options);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  renderApp(`/w/${ACME_ID}/p/${QUIZ_ID}`);
  await screen.findByRole('link', { name: 'Back to library' });
  return { api, user };
}

const wait = () => act(() => vi.advanceTimersByTimeAsync(800));
const field = (name: string) => screen.getByRole('textbox', { name });
const button = (name: string) => screen.getByRole('button', { name });
const check = (name: string) => screen.getByRole('checkbox', { name });
const preview = () => document.querySelector('.preview-frame') as HTMLElement;
const previewItems = () =>
  within(preview())
    .getAllByRole('listitem')
    .map((item) => item.textContent);
const sentConfigs = (api: Awaited<ReturnType<typeof open>>['api']) =>
  api.calls.map((call) => (call.body as { config: ReturnType<typeof pollConfig> }).config);

describe('adding a poll slide (AC-1)', () => {
  it('lists "Poll" last and adds that type', async () => {
    const { api, user } = await open([slide(SLIDE_A)]);

    await user.click(button('Add slide'));
    const menu = document.querySelector('.slide-add__types') as HTMLElement;
    await user.click(within(menu).getByRole('button', { name: 'Poll' }));

    expect(api.calls[0]?.body).toEqual({ type: 'poll', position: 1 });
  });
});

describe('poll panel (AC-3)', () => {
  it('has the two settings with a linked hint, and no marks or time limit', async () => {
    await open();

    expect(field('Question')).toHaveValue('Where?');
    expect(check('Allow several choices')).not.toBeChecked();
    expect(check('Hide results until revealed')).toHaveAccessibleDescription(
      'The big screen shows only the number of votes until you reveal the results.',
    );
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.queryByRole('textbox', { name: /Time limit/ })).not.toBeInTheDocument();
  });

  it.each([
    ['Allow several choices', 'multiple'],
    ['Hide results until revealed', 'hideResults'],
  ])('saves "%s" from the keyboard', async (name, key) => {
    const { api, user } = await open();
    check(name).focus();

    await user.keyboard(' ');
    await wait();

    expect(check(name)).toBeChecked();
    expect(sentConfigs(api).at(-1)).toEqual({ ...pollConfig(), [key]: true });
  });

  it.each([
    ['Allow several choices', 'multiple'],
    ['Hide results until revealed', 'hideResults'],
  ])('turns "%s" off and saves false', async (name, key) => {
    const { api, user } = await open([pollSlide({ ...pollConfig(), [key]: true })]);
    expect(check(name)).toBeChecked();

    await user.click(check(name));
    await wait();

    expect(check(name)).not.toBeChecked();
    expect(sentConfigs(api).at(-1)).toEqual({ ...pollConfig(), [key]: false });
  });

  it('adds an eighth option without "correct" and then allows no more', async () => {
    const seven = ['1', '2', '3', '4', '5', '6', '7'];
    const { api, user } = await open([pollSlide(pollConfig(seven))]);

    await user.click(button('Add option'));
    await wait();

    expect(field('Option 8')).toHaveFocus();
    expect(button('Add option')).toBeDisabled();
    expect(button('Add option')).toHaveAccessibleDescription('A slide can have at most 8 options.');
    const { options } = sentConfigs(api).at(-1)!;
    expect(options).toHaveLength(8);
    // The server refuses an option with any other key, such as the quiz's `correct`.
    expect(options.map((option) => Object.keys(option))).toEqual(Array(8).fill(['id', 'text']));
  });

  it('disables "Remove" on both of 2 options', async () => {
    await open();

    expect(button('Remove option 1')).toBeDisabled();
    expect(button('Remove option 2')).toBeDisabled();
  });

  it.each([
    ['Question', 201, 'The question can be at most 200 characters.'],
    ['Option 2', 101, 'An option can be at most 100 characters.'],
  ])('says so at %s over its limit and holds the config', async (name, length, message) => {
    const { api } = await open();

    fireEvent.change(field(name), { target: { value: 'x'.repeat(length) } });
    await wait();

    expect(field(name)).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(api.calls).toHaveLength(0);
  });

  it('lists the unsaved question and option after a conflict', async () => {
    const { api, user } = await open();
    api.next(() => apiErrorResponse(409, 'version_conflict'));

    await user.type(field('Question'), '!');
    await user.type(field('Option 2'), '!');
    await wait();

    expect(field('Unsaved question of slide 1')).toHaveValue('Where?!');
    expect(field('Unsaved text of option 2 of slide 1')).toHaveValue('Hills!');
  });

  it('gives a viewer the preview and no panel', async () => {
    await open([pollSlide()], { role: 'viewer' });

    expect(previewItems()).toEqual(['Sea', 'Hills']);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('poll readiness messages (AC-4)', () => {
  it('shows several issues at once, each once at its place', async () => {
    await open([
      pollSlide(pollConfig([''], ''), [
        { path: 'title', code: 'question_required' },
        { path: 'options.0.text', code: 'option_text_required' },
        { path: 'options', code: 'too_few_options' },
      ]),
    ]);

    expect(field('Question')).toHaveAccessibleDescription(
      expect.stringContaining('Enter a question.'),
    );
    expect(field('Option 1')).toHaveAccessibleDescription(
      expect.stringContaining('Enter text for this option, or remove it.'),
    );
    expect(screen.getByRole('group', { name: 'Options' })).toHaveAccessibleDescription(
      'Add at least 2 options.',
    );
    for (const message of [
      'Enter a question.',
      'Enter text for this option, or remove it.',
      'Add at least 2 options.',
    ]) {
      expect(screen.getAllByText(message)).toHaveLength(1);
    }
  });
});

describe('poll preview (AC-6)', () => {
  it.each(['Big screen', 'Phone'])(
    'shows all options as plain text with placeholders in the %s variant',
    async (tab) => {
      const texts = ['<b>Red</b>', ' ', '3', '4', '5', '6', '7', '8'];
      const { user } = await open([
        pollSlide({ ...pollConfig(texts, '<i>Q</i>'), hideResults: true, multiple: true }),
      ]);

      await user.click(screen.getByRole('tab', { name: tab }));

      expect(within(preview()).getByText('<i>Q</i>')).toBeInTheDocument();
      expect(previewItems()).toEqual(['<b>Red</b>', 'Option 2', '3', '4', '5', '6', '7', '8']);
      expect(preview().querySelector('b, i, input, svg')).toBeNull();
    },
  );

  it('shows host edits at once, also a text over its limit, in full', async () => {
    const { user } = await open();

    await user.type(field('Question'), '!');
    fireEvent.change(field('Option 1'), { target: { value: 'x'.repeat(150) } });

    expect(within(preview()).getByText('Where?!')).toBeInTheDocument();
    expect(within(preview()).getByText('x'.repeat(150))).toBeInTheDocument();
  });

  it('shows the image', async () => {
    await open([slide(SLIDE_A, { type: 'poll', config: pollConfig(), image: image() })]);

    expect(preview().querySelector('img')).not.toBeNull();
  });

  it('shows "Empty slide" with no question, option text or image', async () => {
    await open([pollSlide(pollConfig(['', ''], ''))]);

    expect(preview()).toHaveTextContent(/^Empty slide$/);
  });
});

describe('poll accessibility and translations (AC-9)', () => {
  it('has no axe violations in the panel with messages', async () => {
    await open([
      pollSlide(pollConfig(), [{ path: 'options.1.text', code: 'option_text_required' }]),
    ]);

    const report = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(report.violations).toEqual([]);
  });

  it('takes every text of the panel and the menu from the translations', async () => {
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
      fakeEditorApi(presentation([pollSlide(pollConfig(['', ''], ''))]));
      renderApp(`/w/${ACME_ID}/p/${QUIZ_ID}`);
      await screen.findByRole('group', { name: `\u27e6${en.editor.options.legend}\u27e7` });
      const panel = document.querySelector('.slide-editor') as HTMLElement;
      fireEvent.change(field(i18n.t('editor.poll.question')), {
        target: { value: 'x'.repeat(201) },
      });
      await user.click(button(i18n.t('editor.list.add')));
      const texts = [
        ...[...panel.querySelectorAll('label, legend, button, p')].map((node) => node.textContent),
        // The icon leaves a space before the name of the type.
        ...[...document.querySelectorAll('.slide-add__types button')].map((node) =>
          node.textContent.trim(),
        ),
      ];

      expect(texts).toContain(i18n.t('editor.types.poll'));
      expect(panel).toHaveTextContent(i18n.t('editor.poll.questionTooLong', { max: 200 }));
      expect(texts.filter((text) => text?.trim() && !text.includes('\u27e6'))).toEqual([]);
    } finally {
      await i18n.changeLanguage('en');
      i18n.removeResourceBundle('pseudo', 'translation');
    }
  });
});
