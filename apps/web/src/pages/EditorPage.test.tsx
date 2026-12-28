import type { PresentationDetail } from '@synapse/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  EDITOR_BASE,
  NEW_IMAGE_ID,
  NEW_SLIDE,
  SLIDE_A,
  SLIDE_B,
  SLIDE_C,
  deferred,
  fakeEditorApi,
  image,
  imagePath,
  presentation,
  slide,
} from '../test/editorFixtures';
import { apiErrorResponse, jsonResponse } from '../test/fetchMock';
import { QUIZ_ID } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import { ACME_ID } from '../test/workspaceFixtures';

const EDITOR_PATH = `/w/${ACME_ID}/p/${QUIZ_ID}`;
const originalMatchMedia = window.matchMedia;

/** A viewport whose width tests can change. */
function viewport(initial: number) {
  let width = initial;
  const listeners = new Set<() => void>();
  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return query === '(min-width: 768px)' && width >= 768;
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }) as unknown as MediaQueryList;
  return (next: number) => {
    width = next;
    act(() => listeners.forEach((listener) => listener()));
  };
}

/**
 * dnd-kit keeps one frame scheduler for the whole module: a fake or late frame dropped at the end
 * of a test would leave it waiting for ever, so frames run as microtasks in this file.
 */
function microtaskFrames() {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    queueMicrotask(() => callback(performance.now()));
    return 0;
  });
}

/** Undoes the prototype and document patches of `layout()`. */
const restores: (() => void)[] = [];

beforeEach(microtaskFrames);
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  window.matchMedia = originalMatchMedia;
  vi.useRealTimers();
});

interface Setup {
  readonly detail?: PresentationDetail;
  readonly role?: 'editor' | 'viewer';
  readonly prepare?: (api: ReturnType<typeof fakeEditorApi>) => void;
}

async function open({ detail = presentation(), role = 'editor', prepare }: Setup = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  microtaskFrames();
  const api = fakeEditorApi(detail, { role: role as 'editor' | 'viewer' });
  prepare?.(api);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const rendered = renderApp(EDITOR_PATH);
  await screen.findByRole('link', { name: 'Back to library' });
  return { api, user, ...rendered };
}

const wait = (ms = 800) => act(() => vi.advanceTimersByTimeAsync(ms));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByRole('textbox', { name });
const entries = () =>
  within(screen.getByRole('region', { name: 'Slides' }))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.slide-entry__label')?.textContent);
const entry = (label: string) => button(new RegExp(`^\\d+ ${label}`));
const status = () => document.querySelector('.editor__status');
const preview = () => screen.getByRole('region', { name: 'Preview' });
const unload = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const accessible = async () =>
  (await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations;

describe('opening the editor (AC-2)', () => {
  it('shows the top bar, the list, the first slide, its preview and the document title', async () => {
    const { api } = await open();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Quiz');
    expect(document.title).toBe('Quiz - Synapse');
    expect(entries()).toEqual(['Slide A', 'Slide B', 'Slide C']);
    expect(entry('Slide A')).toHaveAttribute('aria-current', 'true');
    expect(field('Title')).toHaveValue('Slide A');
    expect(within(preview()).getByText('Slide A')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to library' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}`,
    );
    expect(status()).toHaveTextContent('');
    expect(api.fetchMock.mock.calls.filter(([url]) => String(url) === EDITOR_BASE)).toHaveLength(1);
  });

  it('reads from the server although the cache holds the presentation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    microtaskFrames();
    fakeEditorApi(presentation([slide(SLIDE_A)], { title: 'Fresh' }));
    const { router, queryClient } = renderApp('/join');
    queryClient.setQueryData(
      QUERY_KEYS.presentation(ACME_ID, QUIZ_ID),
      presentation([], { title: 'Stale' }),
    );

    await act(() => router.navigate(EDITOR_PATH));

    expect(await screen.findByRole('textbox', { name: 'Presentation title' })).toHaveValue('Fresh');
  });

  it('says that an archived presentation is archived and still edits it', async () => {
    await open({
      detail: presentation(undefined, { archivedAt: '2030-01-01T00:00:00.000Z' }),
    });

    expect(screen.getByText('This presentation is archived.')).toBeInTheDocument();
    expect(field('Title')).toBeEnabled();
  });

  it('offers only the add control without slides', async () => {
    await open({ detail: presentation([]) });

    expect(screen.getByText('No slides yet.')).toBeInTheDocument();
    expect(button('Add slide')).toBeEnabled();
    expect(screen.queryByRole('region', { name: 'Preview' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Title' })).not.toBeInTheDocument();
  });

  it('shows the loading text, then an error with "Try again"', async () => {
    const answer = deferred();
    const api = fakeEditorApi();
    api.detail(answer.reply);
    const user = userEvent.setup();
    renderApp(EDITOR_PATH);
    expect(await screen.findByText('Loading presentation...')).toBeInTheDocument();

    answer.resolve(apiErrorResponse(500, 'internal_error'));

    expect(await screen.findByText('We could not load this presentation.')).toBeInTheDocument();
    expect(api.fetchMock.mock.calls.filter(([url]) => String(url) === EDITOR_BASE)).toHaveLength(1);
    api.detail(() => jsonResponse(200, { presentation: presentation() }));
    await user.click(button('Try again'));
    expect(await screen.findByRole('textbox', { name: 'Presentation title' })).toBeInTheDocument();
  });

  it('shows "Presentation not found" with a link to the library', async () => {
    fakeEditorApi().detail(() => apiErrorResponse(404, 'presentation_not_found'));

    renderApp(EDITOR_PATH);

    expect(
      await screen.findByRole('heading', { name: 'Presentation not found' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to library' })).toBeInTheDocument();
    expect(document.title).toBe('Presentation not found - Synapse');
  });

  it.each([
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
  ])('reports %i %s to the workspace', async (code, name) => {
    fakeEditorApi().detail(() => apiErrorResponse(code, name));

    renderApp(EDITOR_PATH);

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
  });

  it('ends the session on 401', async () => {
    fakeEditorApi().detail(() => apiErrorResponse(401, 'unauthenticated'));

    const { router } = renderApp(EDITOR_PATH);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });

  it('invalidates the library lists when the host leaves', async () => {
    const { user, queryClient } = await open();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await user.click(screen.getByRole('link', { name: 'Back to library' }));

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: QUERY_KEYS.presentations(ACME_ID),
      }),
    );
  });
});

describe('read-only mode (AC-3)', () => {
  const detail = () =>
    presentation([slide(SLIDE_A, { notes: 'Remember', ready: false }), slide(SLIDE_B)]);
  const controls = /Add slide|Duplicate|Delete|Move slide|Reorder|Remove image/;

  it.each([
    ['a viewer', 'viewer', 1280, 'You can view this presentation.'],
    ['a host at 767 px', 'editor', 767, 'Editing needs a screen at least 768 pixels wide.'],
  ] as const)('shows %s no edit control', async (_label, role, width, note) => {
    viewport(width);
    const { user, api } = await open({ detail: detail(), role });

    await user.click(entry('Slide B'));
    await user.click(entry('Slide A'));

    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.getByText('Remember')).toBeInTheDocument();
    expect(screen.getByText('Not ready')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: controls })).not.toBeInTheDocument();
    expect(status()).toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(api.calls).toHaveLength(0);
    expect(await accessible()).toEqual([]);
  });

  it('switches at 768 px and sends pending edits when narrowing', async () => {
    const resize = viewport(768);
    const { user, api } = await open();
    await user.type(field('Body'), 'x');
    await wait(200);

    resize(767);

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await wait(0);
    expect(api.sent()).toEqual([`PATCH /slides/${SLIDE_A}`]);
    resize(768);
    expect(field('Body')).toHaveValue('x');
  });
});

describe('saving from the page (AC-4, AC-6, AC-10)', () => {
  it('shows a change at once, saves after the pause and says so', async () => {
    const answer = deferred();
    const { user, api } = await open({ prepare: (fake) => fake.next(answer.reply) });

    await user.type(field('Title'), '!');
    expect(entries()[0]).toBe('Slide A!');
    expect(within(preview()).getByText('Slide A!')).toBeInTheDocument();
    await wait();
    expect(status()).toHaveTextContent('Saving...');
    answer.resolve(jsonResponse(200, { slide: slide(SLIDE_A), version: 42 }));
    await wait(0);

    expect(status()).toHaveTextContent('Saved');
    expect(status()).toHaveAttribute('role', 'status');
    expect(api.calls).toHaveLength(1);
  });

  it('keeps the trailing space and the caret through a save', async () => {
    const { user } = await open({ detail: presentation([slide(SLIDE_A, { config: {} })]) });

    await user.type(field('Body'), 'Hello ');
    await wait();
    expect(field('Body')).toHaveValue('Hello ');
    await user.keyboard('world');

    expect(field('Body')).toHaveValue('Hello world');
  });

  it('keeps a focused config field over a differing server answer until blur', async () => {
    const answered = slide(SLIDE_A, { config: { title: 'From server', body: '' } });
    const { user } = await open({
      prepare: (fake) => fake.next(() => jsonResponse(200, { slide: answered, version: 42 })),
    });

    await user.type(field('Title'), '!');
    await wait();
    expect(field('Title')).toHaveValue('Slide A!');
    await user.tab();

    expect(field('Title')).toHaveValue('From server');
  });

  it('sends pending edits when the page is hidden', async () => {
    const { user, api } = await open();
    await user.type(field('Speaker notes'), 'x');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    fireEvent(document, new Event('visibilitychange'));
    await wait(0);

    expect(api.calls).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('asks before the tab closes only while something is unsent', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const { user } = await open();
    expect(add.mock.calls.filter(([type]) => type === 'beforeunload')).toHaveLength(0);
    expect(unload()).toBe(false);

    await user.type(field('Speaker notes'), 'x');
    expect(unload()).toBe(true);
    await wait();

    expect(unload()).toBe(false);
    add.mockRestore();
  });

  it('retries at once when the browser fires "online"', async () => {
    const fail = () => apiErrorResponse(500, 'internal_error');
    const { user, api } = await open({ prepare: (fake) => fake.next(fail, fail, fail) });
    await user.type(field('Speaker notes'), 'x');
    await wait();
    await wait(1000);
    await wait(2000);
    expect(api.calls).toHaveLength(3);

    // The next backoff step is 4 seconds.
    fireEvent(window, new Event('online'));
    await wait(0);

    expect(api.calls).toHaveLength(4);
  });

  it('asks at once when the queue has stopped', async () => {
    const { user, router } = await open({
      prepare: (fake) => fake.next(() => apiErrorResponse(400, 'validation_failed')),
    });
    await user.type(field('Speaker notes'), 'x');
    await wait();

    await user.click(screen.getByRole('link', { name: 'Back to library' }));
    await wait(0);

    expect(screen.getByRole('dialog', { name: 'Leave without saving?' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(EDITOR_PATH);
  });

  it('leaves without a question when the save answers within 2 seconds', async () => {
    const answer = deferred();
    const { user, router } = await open({ prepare: (fake) => fake.next(answer.reply) });
    await user.type(field('Speaker notes'), 'x');

    await user.click(screen.getByRole('link', { name: 'Back to library' }));
    await wait(1000);
    expect(router.state.location.pathname).toBe(EDITOR_PATH);
    answer.resolve(jsonResponse(200, { slide: slide(SLIDE_A), version: 42 }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${ACME_ID}`));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks after 2 seconds; "Stay" keeps the editor and "Leave" drops the retry', async () => {
    const { user, router, api } = await open({
      prepare: (fake) =>
        fake.next(
          () => apiErrorResponse(500, 'internal_error'),
          () => apiErrorResponse(500, 'internal_error'),
          () => apiErrorResponse(500, 'internal_error'),
          () => apiErrorResponse(500, 'internal_error'),
        ),
    });
    await user.type(field('Speaker notes'), 'x');
    await wait();
    expect(status()).toHaveTextContent("Can't save, retrying");
    const back = () => user.click(screen.getByRole('link', { name: 'Back to library' }));

    await back();
    // The clock also runs on its own, so the check keeps a margin below 2 seconds.
    await wait(1500);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await wait(500);
    expect(screen.getByRole('dialog', { name: 'Leave without saving?' })).toBeInTheDocument();
    await user.click(button('Stay'));
    expect(router.state.location.pathname).toBe(EDITOR_PATH);

    await back();
    await wait(2000);
    await user.click(button('Leave'));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${ACME_ID}`));
    const sent = api.calls.length;
    await wait(60_000);

    expect(api.calls).toHaveLength(sent);
  });

  it('does not ask on a hash change', async () => {
    const { user, router } = await open();
    await user.type(field('Speaker notes'), 'x');

    await act(() => router.navigate(`${EDITOR_PATH}#main`));

    expect(router.state.location.hash).toBe('#main');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('goes to sign-in on a 401 without asking', async () => {
    const { user, router } = await open({
      prepare: (fake) => fake.next(() => apiErrorResponse(401, 'unauthenticated')),
    });

    await user.type(field('Speaker notes'), 'x');
    await wait();

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('failure notices (AC-8)', () => {
  async function failWith(status: number, code: string) {
    const context = await open({
      prepare: (fake) => fake.next(() => apiErrorResponse(status, code)),
    });
    await context.user.type(field('Speaker notes'), 'draft');
    await wait();
    return context;
  }

  it('shows "could not be saved" with the unsaved text and reloads', async () => {
    const { user } = await failWith(400, 'validation_failed');
    expect(screen.getByRole('alert')).toHaveTextContent('Your changes could not be saved.');
    expect(field('Unsaved speaker notes of slide 1')).toHaveValue('draft');
    expect(status()).toHaveTextContent('Not saved');

    await user.click(button('Reload'));
    await wait(0);

    expect(screen.queryByText('Your changes could not be saved.')).not.toBeInTheDocument();
    expect(field('Speaker notes')).toHaveValue('');
    expect(entry('Slide A')).toHaveFocus();
  });

  it('says that the presentation was deleted', async () => {
    await failWith(404, 'presentation_not_found');

    expect(screen.getByRole('alert')).toHaveTextContent('This presentation was deleted.');
    expect(within(screen.getByRole('alert')).getByRole('link')).toHaveAttribute(
      'href',
      `/w/${ACME_ID}`,
    );
  });

  it.each(['add', 'duplicate'])('says that the limit is reached on %s', async (operation) => {
    const { user } = await open({
      prepare: (fake) => fake.next(() => apiErrorResponse(409, 'slide_limit_reached')),
    });

    if (operation === 'add') {
      await user.click(button('Add slide'));
      await user.click(button('Content'));
    } else {
      await user.click(button('Duplicate slide 1'));
    }
    await wait(0);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'A presentation can have at most 100 slides.',
    );
    expect(entries()).toEqual(['Slide A', 'Slide B', 'Slide C']);
  });

  it.each([
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
  ])('reports %i %s from a save', async (code, name) => {
    await failWith(code, name);

    expect(screen.getByText('Your access to this workspace changed.')).toBeInTheDocument();
  });
});

describe('conflict dialog (AC-9)', () => {
  const conflict = (updatedBy: string | null) => () =>
    apiErrorResponse(409, 'version_conflict', [
      {
        path: '',
        message: 'x',
        meta: { currentVersion: 50, updatedBy, updatedAt: '2030-03-04T12:00:00.000Z' },
      },
    ]);

  async function conflicted(updatedBy: string | null = 'Bob') {
    const context = await open({ prepare: (fake) => fake.next(conflict(updatedBy)) });
    await context.user.click(entry('Slide B'));
    await context.user.type(field('Body'), 'Draft');
    await wait();
    return context;
  }

  const dialog = () => screen.getByRole('alertdialog');

  it('names who changed it, shows the unsaved text and keeps focus inside', async () => {
    const { user } = await conflicted();

    expect(dialog()).toHaveTextContent(/Bob changed this presentation at .*2030/);
    expect(field('Unsaved body of slide 2')).toHaveValue('Draft');
    expect(field('Unsaved body of slide 2')).toHaveAttribute('readonly');
    expect(dialog()).toHaveTextContent('will be lost');
    expect(button('Reload')).toHaveFocus();
    await user.tab();
    expect(dialog().contains(document.activeElement)).toBe(true);
    await user.tab({ shift: true });
    expect(button('Reload')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(dialog()).toBeInTheDocument();
    expect(await accessible()).toEqual([]);
  });

  it('closes an open delete confirmation on Reload', async () => {
    const { user, api } = await open({ prepare: (fake) => fake.next(conflict('Bob')) });
    await user.click(entry('Slide B'));
    await user.type(field('Body'), 'Draft');
    await user.click(button('Delete slide 2'));
    await wait();
    api.detail(() =>
      jsonResponse(200, { presentation: presentation([slide(SLIDE_A), slide(SLIDE_C)]) }),
    );

    await user.click(button('Reload'));
    await wait(0);

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(entry('Slide A')).toHaveFocus();
  });

  it('labels the text of a deleted slide apart from the slide that took its number', async () => {
    const first = deferred();
    const { user } = await open({ prepare: (fake) => fake.next(first.reply) });
    await user.type(field('Body'), 'gone');
    await user.click(button('Delete slide 1'));
    await user.click(button('Delete'));
    await user.type(field('Body'), 'kept');

    first.resolve(conflict('Bob')());
    await wait(0);

    expect(field('Unsaved body of deleted slide 1')).toHaveValue('gone');
    expect(field('Unsaved body of slide 1')).toHaveValue('kept');
  });

  it('says "Someone else" without a name', async () => {
    await conflicted(null);

    expect(dialog()).toHaveTextContent(/Someone else changed this presentation at /);
  });

  it('keeps the dialog open when Reload fails, then reloads and focuses the same slide', async () => {
    const { user, api } = await conflicted();
    api.detail(() => apiErrorResponse(500, 'internal_error'));

    await user.click(button('Reload'));
    await wait(0);
    expect(dialog()).toHaveTextContent('We could not load this presentation.');

    api.detail(() => jsonResponse(200, { presentation: presentation() }));
    await user.click(button('Reload'));
    await wait(0);

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(entry('Slide B')).toHaveFocus();
    expect(entry('Slide B')).toHaveAttribute('aria-current', 'true');
  });
});

describe('presentation title field (AC-11)', () => {
  it('shows the limit at 121 code points and sends nothing', async () => {
    const { api } = await open();

    fireEvent.change(field('Presentation title'), {
      target: { value: '\u{1F600}'.repeat(121) },
    });
    await wait();

    expect(screen.getByRole('alert')).toHaveTextContent('The title can be at most 120 characters.');
    expect(status()).toHaveTextContent("Some changes can't be saved");
    expect(api.calls).toHaveLength(0);
  });

  it('asks for a title and restores the saved one on blur', async () => {
    const { user } = await open();

    await user.clear(field('Presentation title'));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a title.');
    await user.tab();

    expect(field('Presentation title')).toHaveValue('Quiz');
  });

  it('shows "Check the title." when the server refuses the rename', async () => {
    const { user } = await open({
      prepare: (fake) =>
        fake.next(() =>
          apiErrorResponse(400, 'validation_failed', [{ path: 'title', message: 'x' }]),
        ),
    });

    await user.type(field('Presentation title'), '!');
    await wait();

    expect(screen.getByText('Check the title.')).toHaveAttribute('role', 'alert');
  });

  it('shows a title message when the rename answers 428 version_required', async () => {
    const { user } = await open({
      prepare: (fake) => fake.next(() => apiErrorResponse(428, 'version_required')),
    });

    await user.type(field('Presentation title'), '!');
    await wait();

    expect(field('Presentation title')).toHaveAccessibleDescription(
      'Something went wrong. Try again.',
    );
  });
});

describe('slide list (AC-12)', () => {
  it('labels entries by title, first body line or "Untitled slide"', async () => {
    await open({
      detail: presentation([
        slide(SLIDE_A, { config: { title: '  Intro  ', body: 'x' } }),
        slide(SLIDE_B, { config: { title: '', body: '\nFirst line\nSecond' } }),
        slide(SLIDE_C, { config: {} }),
      ]),
    });

    expect(entries()).toEqual(['Intro', 'First line', 'Untitled slide']);
  });

  it('adds after the selected slide, selects and focuses the new one', async () => {
    const answer = deferred();
    const { user, api } = await open({ prepare: (fake) => fake.next(answer.reply) });
    await user.click(entry('Slide B'));

    await user.click(button('Add slide'));
    await user.click(button('Content'));
    expect(button('Adding...')).toHaveFocus();
    answer.resolve(
      jsonResponse(201, { slide: slide(NEW_SLIDE, { config: {}, position: 2 }), version: 42 }),
    );
    await wait(0);

    expect(api.calls[0]?.body).toEqual({ type: 'content', position: 2 });
    expect(entries()).toEqual(['Slide A', 'Slide B', 'Untitled slide', 'Slide C']);
    expect(entry('Untitled slide')).toHaveFocus();
    expect(entry('Untitled slide')).toHaveAttribute('aria-current', 'true');
  });

  it('does not steal focus when the add answers after the host moved on', async () => {
    const answer = deferred();
    const { user } = await open({ prepare: (fake) => fake.next(answer.reply) });
    await user.click(button('Add slide'));
    await user.click(button('Content'));

    await user.click(field('Body'));
    answer.resolve(jsonResponse(201, { slide: slide(NEW_SLIDE, { position: 1 }), version: 42 }));
    await wait(0);

    expect(field('Body')).toHaveFocus();
    expect(entry('Slide A')).toHaveAttribute('aria-current', 'true');
  });

  it('places the copy after the original, selected and focused', async () => {
    const { user } = await open();

    await user.click(button('Duplicate slide 2'));
    await wait(0);

    expect(entries()).toEqual(['Slide A', 'Slide B', 'Slide B', 'Slide C']);
    const copy = screen.getByRole('button', { name: /^3 Slide B/ });
    expect(copy).toHaveFocus();
    expect(copy).toHaveAttribute('aria-current', 'true');
  });

  it('asks before deleting; Cancel returns focus and sends nothing', async () => {
    const { user, api } = await open();

    await user.click(button('Delete slide 2'));
    expect(screen.getByRole('dialog', { name: 'Delete slide 2?' })).toBeInTheDocument();
    expect(await accessible()).toEqual([]);
    await user.click(button('Cancel'));

    expect(button('Delete slide 2')).toHaveFocus();
    expect(api.calls).toHaveLength(0);
  });

  it.each([
    [2, 'Slide C', ['Slide A', 'Slide C']],
    [3, 'Slide B', ['Slide A', 'Slide B']],
  ])('after deleting slide %i selects and focuses %s', async (number, next, remaining) => {
    const { user } = await open();

    await user.click(button(`Delete slide ${number}`));
    await user.click(button('Delete'));

    expect(entries()).toEqual(remaining);
    expect(entry(next)).toHaveFocus();
    expect(entry(next)).toHaveAttribute('aria-current', 'true');
  });

  it('focuses the add control after the last slide is deleted', async () => {
    const { user } = await open({ detail: presentation([slide(SLIDE_A)]) });

    await user.click(button('Delete slide 1'));
    await user.click(button('Delete'));

    expect(button('Add slide')).toHaveFocus();
  });

  it('disables add and duplicate at 100 slides until one is deleted', async () => {
    const slides = Array.from({ length: 100 }, (_, index) =>
      slide(`55555555-5555-4555-8555-${String(index).padStart(12, '0')}`),
    );
    const { user } = await open({ detail: presentation(slides) });
    expect(button('Add slide')).toBeDisabled();
    expect(button('Duplicate slide 1')).toBeDisabled();
    expect(button('Add slide')).toHaveAccessibleDescription(
      'A presentation can have at most 100 slides.',
    );

    await user.click(button('Delete slide 1'));
    await user.click(button('Delete'));

    expect(button('Add slide')).toBeEnabled();
    expect(button('Duplicate slide 1')).toBeEnabled();
  });
});

describe('reordering (AC-13)', () => {
  const announced = () => screen.getByText(/moved to position/);

  it('moves with the buttons, keeps focus and announces the result', async () => {
    const { user, api } = await open();
    expect(button('Move slide 1 up')).toBeDisabled();
    expect(button('Move slide 3 down')).toBeDisabled();

    await user.click(button('Move slide 1 down'));
    await wait(0);

    expect(entries()).toEqual(['Slide B', 'Slide A', 'Slide C']);
    expect(button('Move slide 2 down')).toHaveFocus();
    expect(entry('Slide A')).toHaveAttribute('aria-current', 'true');
    expect(announced()).toHaveTextContent('Slide 1 moved to position 2 of 3.');
    expect(announced().closest('[role="status"]')).not.toBeNull();
    expect(api.sent()).toEqual(['PUT /slide-order']);

    await user.click(button('Move slide 2 down'));
    expect(button('Move slide 3 up')).toHaveFocus();
  });

  it('announces the same move twice in a row as a new node', async () => {
    const { user } = await open();
    await user.click(button('Move slide 1 down'));
    const before = announced();

    await user.click(button('Move slide 1 down'));

    expect(announced()).toHaveTextContent('Slide 1 moved to position 2 of 3.');
    expect(announced()).not.toBe(before);
  });

  /** jsdom has no layout or animations: every list entry gets a row of its own. */
  function layout() {
    const none = () => [];
    const patch = (target: object, values: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(values)) {
        const original = Object.getOwnPropertyDescriptor(target, name);
        Object.defineProperty(target, name, { configurable: true, writable: true, value });
        restores.push(() => {
          if (original) Object.defineProperty(target, name, original);
          else Reflect.deleteProperty(target, name);
        });
      }
    };
    patch(document, { getAnimations: none });
    const animate = () => ({ finished: Promise.resolve(), cancel() {}, finish() {} });
    patch(Element.prototype, {
      animate,
      getAnimations: none,
      scrollIntoView: () => undefined,
    });
    class Observer {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal('ResizeObserver', Observer);
    vi.stubGlobal('IntersectionObserver', Observer);
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const item = this.closest('li');
      const index = item ? [...(item.parentElement?.children ?? [])].indexOf(item) : 0;
      return new DOMRect(0, index * 100, 100, 90);
    });
    restores.push(() => rect.mockRestore());
  }

  it('gives the drag handle translated texts', async () => {
    await open();

    const handle = button('Reorder slide 1');

    expect(handle).toHaveAttribute('aria-roledescription', 'sortable slide');
    // The library adds its attributes on the next animation frame.
    await wait(100);

    expect(handle).toHaveAccessibleDescription(/To reorder, press Space/);
  });

  it('drags with the keyboard and announces the steps', async () => {
    layout();
    const { user, api } = await open();
    await wait(100);
    button('Reorder slide 1').focus();

    await user.keyboard(' ');
    await wait(600);
    expect(screen.getByText('Picked up slide 1.')).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    await wait(600);
    expect(screen.getByText('Slide 1 is over position 2 of 3.')).toBeInTheDocument();
    await user.keyboard('{ArrowUp}');
    await wait(600);
    expect(screen.getByText('Slide 1 is over position 1 of 3.')).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    await wait(600);
    await user.keyboard('{ArrowDown}');
    await wait(600);
    expect(screen.getByText('Slide 1 is over position 3 of 3.')).toBeInTheDocument();
    await user.keyboard(' ');
    await wait(600);
    expect(screen.getByText('Slide 1 dropped.')).toBeInTheDocument();

    expect(entries()).toEqual(['Slide B', 'Slide C', 'Slide A']);
    expect(announced()).toHaveTextContent('Slide 1 moved to position 3 of 3.');
    expect(api.sent()).toEqual(['PUT /slide-order']);
  });

  it('cancels a keyboard drag without a request', async () => {
    layout();
    const { user, api } = await open();
    await wait(100);
    button('Reorder slide 1').focus();

    await user.keyboard(' ');
    await wait(600);
    await user.keyboard('{ArrowDown}');
    await wait(600);
    await user.keyboard('{Escape}');
    await wait(600);

    expect(screen.getByText('Move cancelled. Slide 1 is back in its place.')).toBeInTheDocument();
    expect(entries()).toEqual(['Slide A', 'Slide B', 'Slide C']);
    expect(api.calls).toHaveLength(0);
  });
});

describe('content panel, notes and issues (AC-14, AC-15)', () => {
  it('counts code points and links the counter', async () => {
    await open({ detail: presentation([slide(SLIDE_A, { config: { title: '\u{1F600}' } })]) });

    expect(field('Title')).toHaveAccessibleDescription('1 / 150');
    expect(field('Body')).toHaveAccessibleDescription('0 / 1,000');
    expect(field('Speaker notes')).toHaveAccessibleDescription('0 / 2,000');
  });

  it('shows each issue once at its field and unknown ones at the top', async () => {
    await open({
      detail: presentation([
        slide(SLIDE_A, {
          ready: false,
          image: image(),
          issues: [
            { path: 'title', code: 'title_or_body_required' },
            { path: 'imageAlt', code: 'image_alt_required' },
            { path: 'layout', code: 'odd' },
            { path: 'body', code: 'odd' },
          ],
        }),
      ]),
    });

    expect(field('Title')).toHaveAccessibleDescription(/Add a title or body text\./);
    expect(field('Alt text')).toHaveAccessibleDescription(
      /Add alt text, or mark the image as decorative\./,
    );
    expect(screen.getAllByText('Add a title or body text.')).toHaveLength(1);
    expect(screen.getAllByText('This slide is not ready to present.')).toHaveLength(1);
  });

  it('refuses 2,001 code points of notes', async () => {
    const { api } = await open();

    fireEvent.change(field('Speaker notes'), { target: { value: 'a'.repeat(2001) } });
    await wait();

    expect(screen.getByRole('alert')).toHaveTextContent('Notes can be at most 2,000 characters.');
    expect(api.calls).toHaveLength(0);
  });

  it.each([
    {
      name: 'Title',
      max: 150,
      message: 'The title can be at most 150 characters.',
      value: (length: number) => '\u{1F600}'.repeat(length),
      body: (value: string) => ({ config: { title: value, body: '' } }),
    },
    {
      name: 'Body',
      max: 1000,
      message: 'The body can be at most 1,000 characters.',
      value: (length: number) => 'a'.repeat(length),
      body: (value: string) => ({ config: { title: 'Slide A', body: value } }),
    },
    {
      name: 'Alt text',
      max: 250,
      message: 'Alt text can be at most 250 characters.',
      value: (length: number) => `  ${'a'.repeat(length)}  `,
      body: (value: string) => ({ imageAlt: value }),
    },
  ])('holds "$name" over $max and sends it at the limit', async ({ name, max, ...limit }) => {
    const { api } = await open({ detail: presentation([slide(SLIDE_A, { image: image() })]) });

    fireEvent.change(field(name), { target: { value: limit.value(max + 1) } });
    await wait();

    expect(screen.getByRole('alert')).toHaveTextContent(limit.message);
    expect(status()).toHaveTextContent("Some changes can't be saved");
    expect(api.calls).toHaveLength(0);
    fireEvent.change(field(name), { target: { value: limit.value(max) } });
    await wait();
    expect(api.calls.map((call) => call.body)).toEqual([limit.body(limit.value(max))]);
  });

  it('offers no config control for an unknown slide type', async () => {
    await open({ detail: presentation([slide(SLIDE_A, { type: 'future' })]) });

    expect(
      screen.getByText('This slide type is not supported by this version. Reload the page.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Title' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Preview' })).not.toBeInTheDocument();
  });
});

describe('image field (AC-16)', () => {
  const file = (type = 'image/png', size = 10) =>
    new File([new Uint8Array(size)], 'picture', { type });
  const pick = (chosen: File, label = 'Add image') =>
    fireEvent.change(screen.getByLabelText(label), { target: { files: [chosen] } });

  it.each([
    ['image/gif', 10, 'Choose a JPEG, PNG or WebP image.'],
    ['', 10, 'Choose a JPEG, PNG or WebP image.'],
    ['image/jpeg', 5_242_881, 'The image must be 5 MB or smaller.'],
  ])('refuses type "%s" of %i bytes without a request', async (type, size, message) => {
    const { api } = await open();

    pick(file(type, size));

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(api.calls).toHaveLength(0);
  });

  it('uploads a file of exactly 5 MB, shows the image and queues its id', async () => {
    const answer = deferred();
    const { api } = await open();
    api.upload(answer.reply);
    expect(screen.getByLabelText('Add image')).toHaveAttribute(
      'accept',
      'image/jpeg,image/png,image/webp',
    );

    pick(file('image/png', 5_242_880));
    expect(screen.getByText('Uploading image...')).toBeInTheDocument();
    expect(screen.getByLabelText('Add image')).toHaveAttribute('aria-disabled', 'true');
    pick(file());
    answer.resolve(
      jsonResponse(201, {
        image: { id: NEW_IMAGE_ID, url: imagePath(NEW_IMAGE_ID), width: 1, height: 1 },
      }),
    );
    await wait(0);

    expect(api.sent()).toEqual(['POST /images', `PATCH /slides/${SLIDE_A}`]);
    expect(api.calls[1]?.body).toEqual({ imageId: NEW_IMAGE_ID });
    expect(within(preview()).getByRole('presentation')).toHaveAttribute(
      'src',
      imagePath(NEW_IMAGE_ID),
    );
    expect(screen.getByLabelText('Replace image')).toBeInTheDocument();
  });

  it('accepts a dropped file', async () => {
    const { api } = await open();

    fireEvent.drop(screen.getByRole('group', { name: 'Image' }), {
      dataTransfer: { files: [file()] },
    });
    await wait(0);

    expect(api.sent()[0]).toBe('POST /images');
  });

  it.each([
    [413, 'payload_too_large', undefined, 'The image must be 5 MB or smaller.'],
    [
      415,
      'unsupported_image',
      undefined,
      'We could not read this image. Use a JPEG, PNG or WebP image.',
    ],
    [409, 'storage_quota_exceeded', undefined, 'This workspace has no room for more images.'],
    [429, 'rate_limited', '5', 'Too many uploads right now. Try again in a few seconds.'],
    [429, 'rate_limited', '60', 'Too many uploads right now. Try again in a few seconds.'],
    [429, 'rate_limited', '61', 'You have uploaded many images recently. Try again in 2 minutes.'],
    [
      429,
      'rate_limited',
      '1800',
      'You have uploaded many images recently. Try again in 30 minutes.',
    ],
    [429, 'rate_limited', undefined, 'Too many uploads right now. Try again later.'],
    [400, 'validation_failed', undefined, 'The image could not be uploaded. Try again.'],
    [500, 'internal_error', undefined, 'The image could not be uploaded. Try again.'],
    [404, 'presentation_not_found', undefined, 'The image could not be uploaded. Try again.'],
  ])('explains %i %s (Retry-After %s)', async (code, name, retryAfter, message) => {
    const { api } = await open();
    api.upload(() =>
      apiErrorResponse(
        code,
        name,
        undefined,
        retryAfter ? { 'Retry-After': retryAfter } : undefined,
      ),
    );

    pick(file());
    await wait(60_000);

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText('Add image')).toBeInTheDocument();
    expect(api.sent()).toEqual(['POST /images']);
  });

  it.each([
    ['a network error', () => Promise.reject<Response>(new TypeError('offline'))],
    ['a body that fails its schema', () => jsonResponse(201, {})],
  ])('explains %s', async (_label, reply) => {
    const { api } = await open();
    api.upload(reply);

    pick(file());
    await wait(0);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The image could not be uploaded. Try again.',
    );
  });

  it.each([
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
  ])('reports %i %s to the workspace', async (code, name) => {
    const { api } = await open();
    api.upload(() => apiErrorResponse(code, name));

    pick(file());
    await wait(0);

    expect(screen.getByText('Your access to this workspace changed.')).toBeInTheDocument();
  });

  it('ends the session on 401', async () => {
    const { api, router } = await open();
    api.upload(() => apiErrorResponse(401, 'unauthenticated'));

    pick(file());

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });

  it('sends alt text debounced, the checkbox at once, and removes with focus on "Add image"', async () => {
    const { user, api } = await open({
      detail: presentation([slide(SLIDE_A, { image: image() })]),
    });
    expect(field('Alt text')).toHaveAccessibleDescription(
      'Describe the image for people who cannot see it. 0 / 250',
    );

    await user.type(field('Alt text'), 'A cat');
    await user.click(screen.getByRole('checkbox', { name: 'Decorative image' }));
    await wait(0);
    expect(api.calls.map((call) => call.body)).toEqual([
      { imageAlt: 'A cat' },
      { imageDecorative: true },
    ]);
    await user.click(button('Remove image'));
    await wait(0);

    expect(api.calls[2]?.body).toEqual({ imageId: null });
    expect(screen.getByLabelText('Add image')).toHaveFocus();
  });
});

describe('previews (AC-17)', () => {
  it('switches the tabs with the arrow keys and holds nothing else focusable', async () => {
    const { user } = await open({
      detail: presentation([slide(SLIDE_A, { image: image() })]),
    });
    const tab = (name: string) => screen.getByRole('tab', { name });
    expect(tab('Big screen')).toHaveAttribute('aria-selected', 'true');
    tab('Big screen').focus();

    await user.keyboard('{ArrowRight}');

    expect(tab('Phone')).toHaveFocus();
    expect(tab('Phone')).toHaveAttribute('aria-selected', 'true');
    expect(preview().querySelector('.preview-frame--phone')).not.toBeNull();
    expect(
      preview().querySelectorAll(
        'h1,h2,h3,a,input,[tabindex="0"]:not([role="tab"], .preview-frame)',
      ),
    ).toHaveLength(0);
    await user.keyboard('{ArrowRight}');
    expect(tab('Big screen')).toHaveFocus();
  });

  it('shows markup as text and creates no element from it', async () => {
    const body = '<img src=x onerror=alert(1)>';
    await open({ detail: presentation([slide(SLIDE_A, { config: { title: '', body } })]) });

    expect(within(preview()).getByText(body)).toBeInTheDocument();
    expect(preview().querySelector('img')).toBeNull();
  });

  it.each([
    ['the alt text', { alt: 'A cat' }, 'A cat'],
    ['nothing when decorative', { alt: 'A cat', decorative: true }, ''],
  ])('gives the image %s', async (_label, values, alt) => {
    await open({
      detail: presentation([slide(SLIDE_A, { image: image(undefined, values) })]),
    });

    expect(preview().querySelector('img')).toHaveAttribute('alt', alt);
  });

  it('says "Empty slide" without text and image', async () => {
    await open({ detail: presentation([slide(SLIDE_A, { config: {} })]) });

    expect(within(preview()).getByText('Empty slide')).toBeInTheDocument();
  });
});

describe('accessibility (AC-18)', () => {
  it('has no axe violations in edit mode with an image', async () => {
    await open({ detail: presentation([slide(SLIDE_A, { image: image(), ready: false })]) });

    expect(await accessible()).toEqual([]);
  });
});
