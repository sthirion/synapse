import type { ConfigIssue } from '@synapse/shared';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SLIDE_A,
  SLIDE_B,
  deferred,
  fakeEditorApi,
  presentation,
  slide,
} from '../test/editorFixtures';
import { apiErrorResponse, jsonResponse } from '../test/fetchMock';
import { QUIZ_ID } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import { OPTION_TOO_LONG, testConfig } from '../test/testSlideType';
import { ACME_ID } from '../test/workspaceFixtures';
// Loaded up front: a lazy route can outlast `findBy` in a full run.
import './EditorPage';

vi.mock('../slides/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../slides/registry')>();
  const { content } = await import('../slides/content/contentEditor');
  const { testEditor } = await import('../test/testSlideType');
  return {
    ...actual,
    slideEditors: actual.createSlideEditorRegistry(
      [content, testEditor],
      [{ type: 'content' }, { type: 'test' }],
    ),
  };
});

const REFUSED = 'This value could not be saved.';
const READINESS = 'Add a title or body text.';
const NOT_READY = 'This slide is not ready to present.';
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

const testSlide = (id: string, issues: ConfigIssue[] = [], texts = ['Oslo', 'Rome', 'Bern']) =>
  slide(id, { type: 'test', config: testConfig(...texts), issues, ready: issues.length === 0 });
const issue = (path: string, code = 'known_code') => ({ path, code });

async function open(slides = [testSlide(SLIDE_A), testSlide(SLIDE_B)]) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = fakeEditorApi(presentation(slides));
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  renderApp(`/w/${ACME_ID}/p/${QUIZ_ID}`);
  await screen.findByRole('link', { name: 'Back to library' });
  return { api, user };
}

const wait = (ms = 800) => act(() => vi.advanceTimersByTimeAsync(ms));
const field = (name: string) => screen.getByRole('textbox', { name });
const button = (name: string) => screen.getByRole('button', { name });
const refusal =
  (...paths: string[]) =>
  () =>
    apiErrorResponse(
      400,
      'validation_failed',
      paths.map((path) => ({ path, message: 'server words' })),
    );

describe('structured values (AC-1)', () => {
  it('shows a changed list in the panel and preview before it is saved', async () => {
    const { api, user } = await open();

    await user.click(button('Move option 3 first'));

    expect(field('Option 1')).toHaveValue('Bern');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toContain('Bern');
    expect(api.calls).toHaveLength(0);
  });
});

describe('limits and readiness issues (AC-3, AC-4)', () => {
  it('shows the "too long" alert at the option instead of its issue', async () => {
    await open([testSlide(SLIDE_A, [issue('options.1.text')], ['Oslo', 'x'.repeat(11)])]);

    expect(screen.getByRole('alert')).toHaveTextContent(OPTION_TOO_LONG);
    expect(field('Option 2')).toHaveAccessibleDescription(expect.stringContaining(OPTION_TOO_LONG));
    expect(screen.queryByText(READINESS)).not.toBeInTheDocument();
  });

  it('shows an issue at its option only, linked to the text', async () => {
    await open([testSlide(SLIDE_A, [issue('options.1.text')])]);

    expect(field('Option 2')).toHaveAccessibleDescription(expect.stringContaining(READINESS));
    expect(screen.getAllByText(READINESS)).toHaveLength(1);
    expect(screen.queryByText(NOT_READY)).not.toBeInTheDocument();
  });

  it.each([
    ['options', 'list-issue'],
    ['timeLimitSeconds', 'time-issue'],
  ])('gives the panel the message under %s', async (path, testId) => {
    await open([testSlide(SLIDE_A, [issue(path)])]);

    expect(screen.getByTestId(testId)).toHaveTextContent(READINESS);
  });

  it.each([
    ['options.1.other', 'known_code'],
    ['options.x.text', 'known_code'],
    ['options.1.text', 'other_code'],
  ])('shows one note at the top for %s with %s', async (path, code) => {
    await open([testSlide(SLIDE_A, [issue(path, code), issue(path, code)])]);

    expect(screen.getAllByText(NOT_READY)).toHaveLength(1);
    expect(screen.queryByText(READINESS)).not.toBeInTheDocument();
  });

  it.each<[string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]>([
    ['moving the second option first', (user) => user.click(button('Move option 2 first'))],
    ['removing the first option', (user) => user.click(button('Remove option 1'))],
    ['making the first option too long', (user) => user.type(field('Option 1'), 'xxxxxxx')],
  ])('hides a nested issue, also at the top, after %s', async (_, change) => {
    const { user } = await open([
      testSlide(SLIDE_A, [issue('options.1.text'), issue('options.2.text', 'other_code')]),
    ]);

    await change(user);

    expect(screen.queryByText(READINESS)).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_READY)).not.toBeInTheDocument();
  });

  it('shows both the readiness issue and "too long" at a content title', async () => {
    await open([
      slide(SLIDE_A, {
        config: { title: '\u{1F600}'.repeat(151), body: '' },
        issues: [issue('title', 'title_or_body_required')],
        ready: false,
      }),
    ]);

    expect(field('Title')).toHaveAccessibleDescription(expect.stringContaining(READINESS));
    expect(screen.getByRole('alert')).toHaveTextContent('The title can be at most 150 characters.');
  });

  it('shows the nested issues of the answer to the save', async () => {
    const { api, user } = await open([testSlide(SLIDE_A, [issue('options.1.text')])]);
    const moved = testSlide(SLIDE_A, [issue('options.0.text')], ['Rome', 'Oslo', 'Bern']);
    const [oslo, rome, bern] = testConfig('Oslo', 'Rome', 'Bern').options;
    api.next(() =>
      jsonResponse(200, {
        slide: { ...moved, config: { ...moved.config, options: [rome, oslo, bern] } },
        version: 42,
      }),
    );

    await user.click(button('Move option 2 first'));
    await wait();

    expect(field('Option 1')).toHaveAccessibleDescription(expect.stringContaining(READINESS));
    expect(screen.getAllByText(READINESS)).toHaveLength(1);
  });

  it('keeps an issue on the list while the list has unsaved changes', async () => {
    const { user } = await open([testSlide(SLIDE_A, [issue('options')])]);

    await user.click(button('Move option 2 first'));

    expect(screen.getByTestId('list-issue')).toHaveTextContent(READINESS);
  });
});

describe('refused values (AC-5)', () => {
  it('shows the message at each named field instead of its issue, until the list changes', async () => {
    const { api, user } = await open([testSlide(SLIDE_A, [issue('options.1.text')])]);
    api.next(refusal('config.options.1.text', 'config.title', 'config.timeLimitSeconds'));

    await user.type(field('Question'), '?');
    await wait();

    for (const name of ['Question', 'Option 2']) {
      expect(field(name)).toHaveAccessibleDescription(expect.stringContaining(REFUSED));
    }
    expect(screen.getByTestId('time-issue')).toHaveTextContent(REFUSED);
    expect(screen.getAllByText(REFUSED)).toHaveLength(3);
    expect(screen.queryByText(READINESS)).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your changes could not be saved.');
    expect(screen.queryByText('server words')).not.toBeInTheDocument();

    await user.type(field('Option 1'), '!');
    await wait();

    expect(field('Option 2')).not.toHaveAccessibleDescription(expect.stringContaining(REFUSED));
    expect(api.calls).toHaveLength(1);
  });

  it.each([
    ['the whole config', ['config']],
    ['an undeclared path', ['config.options.1.other']],
    ['no details', []],
  ])('shows only the notice for a refusal naming %s', async (_, paths) => {
    const { api, user } = await open();
    api.next(refusal(...paths));

    await user.type(field('Question'), '?');
    await wait();

    expect(screen.getByRole('alert')).toHaveTextContent('Your changes could not be saved.');
    expect(screen.getByTestId('issue-paths')).toBeEmptyDOMElement();
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument();
    expect(screen.queryByText('server words')).not.toBeInTheDocument();
  });

  it('shows only the "too long" message once the refused text is too long', async () => {
    const { api, user } = await open();
    api.next(refusal('config.options.1.text'));
    await user.type(field('Option 2'), '!');
    await wait();

    await user.type(field('Option 2'), 'xxxxxxxxxx');

    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument();
    expect(screen.getByText(OPTION_TOO_LONG)).toBeInTheDocument();
  });

  it('keeps the message for a slide selected later', async () => {
    const { api, user } = await open();
    const first = deferred();
    api.next(first.reply);
    await user.type(field('Option 2'), '!');
    await wait();
    await user.click(screen.getByRole('button', { name: /^2 Capitals/ }));
    await act(async () => first.resolve(refusal('config.options.1.text')()));

    await user.click(screen.getByRole('button', { name: /^1 Capitals/ }));

    expect(field('Option 2')).toHaveAccessibleDescription(expect.stringContaining(REFUSED));
  });

  it('shows a refused title of a content slide at the title', async () => {
    const { api, user } = await open([slide(SLIDE_A)]);
    api.next(refusal('config.title'));

    await user.type(field('Title'), '!');
    await wait();

    expect(field('Title')).toHaveAccessibleDescription(expect.stringContaining(REFUSED));
    const results = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});

describe('conflict and failure (AC-6)', () => {
  it.each([
    [409, 'version_conflict'],
    [400, 'validation_failed'],
  ])('lists each unsaved option text after %i, also when Reload fails', async (status, code) => {
    const { api, user } = await open([testSlide(SLIDE_B), testSlide(SLIDE_A)]);
    api.next(() => apiErrorResponse(status, code));
    await user.click(screen.getByRole('button', { name: /^2 Capitals/ }));
    await user.type(field('Option 1'), '1');
    await user.type(field('Option 3'), '3');
    await wait();
    api.detail(() => apiErrorResponse(500, 'internal_error'));

    await user.click(button('Reload'));

    expect(await screen.findByText('We could not load this presentation.')).toBeInTheDocument();
    expect(field('Unsaved text of option 1 of slide 2')).toHaveValue('Oslo1');
    expect(field('Unsaved text of option 1 of slide 2')).toHaveAttribute('readonly');
    expect(field('Unsaved text of option 3 of slide 2')).toHaveValue('Bern3');
    expect(screen.queryByRole('textbox', { name: /option 2 of/ })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Other unsaved changes (added, moved or deleted slides, slide settings, images) will be lost.',
      ),
    ).toBeInTheDocument();
  });

  it('labels the text of a deleted slide', async () => {
    const { api, user } = await open();
    api.next(() => apiErrorResponse(409, 'version_conflict'));
    await user.type(field('Option 1'), '1');
    await user.click(button('Delete slide 1'));
    await user.click(button('Delete'));

    expect(
      await screen.findByRole('textbox', { name: 'Unsaved text of option 1 of deleted slide 1' }),
    ).toHaveValue('Oslo1');
  });

  it('shows the server options after Reload', async () => {
    const { api, user } = await open();
    api.next(() => apiErrorResponse(409, 'version_conflict'));
    await user.type(field('Option 1'), '1');
    await wait();

    await user.click(button('Reload'));
    await wait();

    expect(field('Option 1')).toHaveValue('Oslo');
    expect(screen.queryByRole('textbox', { name: /^Unsaved/ })).not.toBeInTheDocument();
  });
});
