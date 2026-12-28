import type { PresentationSummary, WorkspaceKind, WorkspaceRole } from '@synapse/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import { SEARCH_DELAY_MS } from '../hooks/useListParams';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  pending,
  requestsTo,
  signedInAs,
  type Handler,
} from '../test/fetchMock';
import { ACTIVE, noActiveSessions } from '../test/hostFixtures';
import {
  NEW_ID,
  QUIZ_ID,
  TALK_ID,
  listPath,
  pageResponse,
  summary,
} from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import {
  ACME_ID,
  OTHER_ID,
  PERSONAL_ID,
  listResponse,
  personal,
  workspace,
  workspaceResponse,
} from '../test/workspaceFixtures';

const ACME = `GET /api/workspaces/${ACME_ID}`;
const LIST = `GET ${listPath(ACME_ID)}`;
const BASE = `/api/workspaces/${ACME_ID}/presentations`;
const CREATE = `POST ${BASE}`;
const RENAME = `PATCH ${BASE}/${QUIZ_ID}`;
const DUPLICATE = `POST ${BASE}/${QUIZ_ID}/duplicate`;
const COPY = `POST ${BASE}/${QUIZ_ID}/copy`;
const ARCHIVE = `POST ${BASE}/${QUIZ_ID}/archive`;
const RESTORE = `POST ${BASE}/${QUIZ_ID}/restore`;
const DELETE = `DELETE ${BASE}/${QUIZ_ID}`;
const ARCHIVED_LIST = `GET ${listPath(ACME_ID, 'archived=true&sort=updated')}`;

const quiz = summary();
const talk = summary({ id: TALK_ID, title: 'Talk', slideCount: 1 });
const archivedQuiz = summary({ archivedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
const ops = workspace({ id: OTHER_ID, name: 'Ops', role: 'admin' });

interface Setup {
  readonly role?: WorkspaceRole;
  readonly kind?: WorkspaceKind;
  readonly routes?: Readonly<Record<string, Handler>>;
  readonly path?: string;
}

let fetchMock: Mock<typeof fetch>;
let role: WorkspaceRole;

function install({ role: initial = 'editor', kind = 'organization', routes = {} }: Setup = {}) {
  role = initial;
  const acme = () => workspace({ role, kind });
  fetchMock = installFetch({
    'GET /api/me': signedInAs('Ada'),
    'GET /api/workspaces': listResponse(personal, acme(), ops),
    [ACME]: () => jsonResponse(200, { workspace: acme() }),
    [LIST]: pageResponse([quiz, talk]),
    [ACTIVE]: noActiveSessions,
    [ARCHIVED_LIST]: pageResponse([archivedQuiz]),
    ...routes,
  });
}

async function open(setup: Setup = {}) {
  install(setup);
  const user = userEvent.setup();
  const rendered = renderApp(setup.path ?? `/w/${ACME_ID}`);
  await screen.findByRole('heading', { level: 1 });
  await waitFor(() =>
    expect(screen.queryByText('Loading presentations...')).not.toBeInTheDocument(),
  );
  return { user, ...rendered };
}

const openArchive = (setup: Setup = {}) => open({ ...setup, path: `/w/${ACME_ID}/archive` });

type User = ReturnType<typeof userEvent.setup>;

const actionsOf = (title = 'Quiz') => screen.getByRole('button', { name: `Actions for ${title}` });

async function choose(user: User, action: string, title = 'Quiz') {
  await user.click(actionsOf(title));
  await user.click(screen.getByRole('button', { name: action }));
}

const dialog = () => screen.getByRole('dialog');
const inDialog = (name: string) => within(dialog()).getByRole('button', { name });
const heading = () => screen.getByRole('heading', { level: 1 });

function region(role: 'status' | 'alert'): HTMLElement {
  return screen
    .getAllByRole(role)
    .find((element) => element.className.includes('library-status')) as HTMLElement;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Library list', () => {
  it('shows the cards in server order with title link, slide count and last edit', async () => {
    await open();

    const cards = screen.getAllByRole('heading', { level: 2 }).map((item) => item.textContent);
    expect(cards).toEqual(['Quiz', 'Talk']);
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Quiz' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}/p/${QUIZ_ID}`,
    );
    expect(screen.getByText('12 slides')).toBeInTheDocument();
    expect(screen.getByText('1 slide')).toBeInTheDocument();
    const time = document.querySelector('time') as HTMLTimeElement;
    expect(time).toHaveAttribute('dateTime', quiz.updatedAt);
    expect(time.textContent).toMatch(/^5 minutes ago \(.*\d{4}.*\)$/);
    expect(time.parentElement?.textContent).toMatch(/^Edited 5 minutes ago .* by Ada$/);
    expect(heading()).toHaveTextContent('Presentations');
    expect(document.title).toBe('Library - Acme - Synapse');
  });

  it('names a former member and shows HTML-like titles as text', async () => {
    await open({
      routes: {
        [LIST]: pageResponse([summary({ title: '<b>x</b>', updatedBy: null, slideCount: 0 })]),
      },
    });

    expect(
      within(screen.getByRole('main')).getByRole('link', { name: '<b>x</b>' }),
    ).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText('0 slides')).toBeInTheDocument();
    expect(document.querySelector('time')?.parentElement?.textContent).toMatch(
      /by a former member$/,
    );
  });

  it('shows a loading status while the list is in flight', async () => {
    install({ routes: { [LIST]: pending } });
    renderApp(`/w/${ACME_ID}`);

    expect(await screen.findByText('Loading presentations...')).toHaveAttribute('role', 'status');
    expect(document.querySelector('.presentation-list')).toBeNull();
  });

  it.each([
    ['500', () => apiErrorResponse(500, 'internal_error')],
    ['400', () => apiErrorResponse(400, 'validation_failed')],
    ['an unexpected body', () => jsonResponse(200, { presentations: 'no' })],
    [
      'a network error',
      () => {
        throw new TypeError('network');
      },
    ],
  ] as const)('shows the error and retries after %s', async (_label, failure) => {
    let failing = true;
    const { user } = await open({
      routes: {
        [LIST]: (init) => (failing ? failure() : pageResponse([quiz])(init)),
      },
    });
    expect(screen.getByText('We could not load the presentations.')).toHaveAttribute(
      'role',
      'alert',
    );
    expect(screen.queryByText('There are no presentations here yet.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Search presentations')).toBeEnabled();

    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Quiz' }),
    ).toBeInTheDocument();
  });

  it('reports a refused list once and adds no page error', async () => {
    const { queryClient } = await open({
      routes: { [LIST]: () => apiErrorResponse(403, 'forbidden') },
    });

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    // The report asks for the workspace again and remounts the content: wait for that to settle.
    await waitFor(() => expect(requestsTo(fetchMock, ACME)).toBe(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(requestsTo(fetchMock, LIST)).toBe(1);
    expect(screen.queryByText('We could not load the presentations.')).not.toBeInTheDocument();
  });

  it('ends the session on 401', async () => {
    install({ routes: { [LIST]: () => apiErrorResponse(401, 'unauthenticated') } });
    const { router } = renderApp(`/w/${ACME_ID}`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });

  it('sends no presentation request for an unknown workspace', async () => {
    install({ routes: { [ACME]: () => apiErrorResponse(404, 'workspace_not_found') } });
    renderApp(`/w/${ACME_ID}`);

    await screen.findByRole('heading', { name: 'Workspace not found' });

    expect(requestsTo(fetchMock, LIST)).toBe(0);
  });

  it('has no accessibility violation with an open actions panel', async () => {
    const { user } = await open();
    await user.click(actionsOf());

    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(result.violations).toEqual([]);
  });
});

describe('Search and sort', () => {
  const found = (query: string, items: PresentationSummary[] = [quiz]) => ({
    [`GET ${listPath(ACME_ID, query)}`]: pageResponse(items),
  });

  it('sends one trimmed request after the pause, keeps it in the URL and announces the count', async () => {
    const { user, router } = await open({ routes: found('q=cafe&sort=updated') });

    await user.type(screen.getByLabelText('Search presentations'), ' cafe ');

    await waitFor(() => expect(region('status')).toHaveTextContent('1 presentation found'));
    expect(requestsTo(fetchMock, `GET ${listPath(ACME_ID, 'q=cafe&sort=updated')}`)).toBe(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('q='))).toHaveLength(1);
    expect(router.state.location.search).toBe('?q=cafe');
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('keeps q when the sort changes and announces nothing more', async () => {
    const { user, router } = await open({
      path: `/w/${ACME_ID}?q=cafe`,
      routes: { ...found('q=cafe&sort=updated'), ...found('q=cafe&sort=title', [quiz, talk]) },
    });
    await waitFor(() => expect(region('status')).toHaveTextContent('1 presentation found'));

    await user.selectOptions(screen.getByLabelText('Sort by'), 'Title (A to Z)');

    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Talk' }),
    ).toBeInTheDocument();
    expect(region('status')).toHaveTextContent('1 presentation found');
    expect(router.state.location.search).toBe('?q=cafe&sort=title');
  });

  it('refuses more than 120 characters and keeps the previous results', async () => {
    const { user, router } = await open({
      path: `/w/${ACME_ID}?q=cafe`,
      routes: found('q=cafe&sort=updated'),
    });
    const box = screen.getByLabelText('Search presentations');

    await user.click(box);
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: 'x'.repeat(121) } });
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS * 2));

    expect(box).toHaveAccessibleDescription('Search up to 120 characters.');
    expect(router.state.location.search).toBe('?q=cafe');
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Quiz' }),
    ).toBeInTheDocument();
    expect(requestsTo(fetchMock, LIST)).toBe(0);
  });

  it('accepts 120 characters counted as code points', async () => {
    const title = '\u{1F600}'.repeat(120);
    const route = `GET ${listPath(ACME_ID, new URLSearchParams({ q: title, sort: 'updated' }).toString())}`;
    const match = summary({ id: NEW_ID, title: 'Smiles' });
    const { router } = await open({ routes: { [route]: pageResponse([match]) } });
    const box = screen.getByLabelText('Search presentations');

    fireEvent.change(box, { target: { value: title } });

    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Smiles' }),
    ).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get('q')).toBe(title);
    expect(box).not.toHaveAttribute('aria-invalid');
  });

  it('sends the search once the pause of 300 ms is over, not before', async () => {
    const route = `GET ${listPath(ACME_ID, 'q=cafe&sort=updated')}`;
    await open({ routes: found('q=cafe&sort=updated') });
    vi.useFakeTimers();

    fireEvent.change(screen.getByLabelText('Search presentations'), { target: { value: 'cafe' } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    const early = requestsTo(fetchMock, route);
    await act(() => vi.advanceTimersByTimeAsync(1));

    expect([early, requestsTo(fetchMock, route)]).toEqual([0, 1]);
  });

  it('keeps a character typed while the applied search is on its way to the URL', async () => {
    await open({
      routes: { ...found('q=cafe&sort=updated'), ...found('q=cafes&sort=updated') },
    });
    const box = screen.getByLabelText('Search presentations');
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: 'cafe' } });

    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DELAY_MS);
      fireEvent.change(box, { target: { value: 'cafes' } });
      await Promise.resolve();
    });

    expect(box).toHaveValue('cafes');
  });

  it('empties the box when the Library link drops the search', async () => {
    const { user, router } = await open({
      path: `/w/${ACME_ID}?q=cafe`,
      routes: found('q=cafe&sort=updated', [talk]),
    });
    const box = screen.getByLabelText('Search presentations');

    await user.click(screen.getByRole('link', { name: 'Library' }));
    vi.useFakeTimers();
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS * 2));
    vi.useRealTimers();

    expect(box).toHaveValue('');
    expect(router.state.location.search).toBe('');
    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Quiz' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Talk' }),
    ).toBeInTheDocument();
  });

  it.each(['?sort=size', `?q=${'x'.repeat(121)}`])(
    'drops the invalid URL value %s',
    async (search) => {
      const { router } = await open({ path: `/w/${ACME_ID}${search}` });

      await waitFor(() => expect(router.state.location.search).toBe(''));
      expect(requestsTo(fetchMock, LIST)).toBe(1);
    },
  );

  it('offers Clear search on an empty result, lists all and focuses the box', async () => {
    const { user } = await open({
      path: `/w/${ACME_ID}?q=zzz`,
      routes: found('q=zzz&sort=updated', []),
    });
    expect(screen.getByText('No presentations match "zzz".')).toBeInTheDocument();
    expect(region('status')).toHaveTextContent('No presentations found');

    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Quiz' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Search presentations')).toHaveFocus();
    expect(screen.getByLabelText('Search presentations')).toHaveValue('');
  });
});

describe('Paging', () => {
  const NEXT = `GET ${listPath(ACME_ID, 'sort=updated&cursor=c1')}`;
  const more = () => screen.getByRole('button', { name: 'Load more' });
  const withNext = (next: Handler) => ({
    [LIST]: pageResponse([quiz], 'c1'),
    [NEXT]: next,
  });

  it('appends the next page and focuses its first title', async () => {
    const { user } = await open({ routes: withNext(pageResponse([quiz, talk])) });

    await user.click(more());

    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByRole('link', { name: 'Talk' })).toHaveFocus(),
    );
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('shows the busy label while the next page loads', async () => {
    const { user } = await open({ routes: withNext(pending) });

    await user.click(more());

    expect(screen.getByRole('button', { name: 'Loading...' })).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps focus on the button when the page adds no new card', async () => {
    const { user } = await open({ routes: withNext(pageResponse([quiz], 'c1')) });

    await user.click(more());

    await waitFor(() => expect(requestsTo(fetchMock, NEXT)).toBe(1));
    expect(more()).toHaveFocus();
  });

  it('focuses the heading when nothing new came and the button is gone', async () => {
    const { user } = await open({ routes: withNext(pageResponse([])) });

    await user.click(more());

    await waitFor(() => expect(heading()).toHaveFocus());
  });

  it('starts over when the cursor is refused', async () => {
    const { user } = await open({
      routes: withNext(() => apiErrorResponse(400, 'validation_failed')),
    });

    await user.click(more());

    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toBe(2));
    expect(region('status')).toHaveTextContent(
      'The list changed, so it was loaded again from the start.',
    );
    expect(heading()).toHaveFocus();
  });

  it('keeps the cards and offers to try again when the next page fails', async () => {
    let failing = true;
    const { user } = await open({
      routes: withNext((init) =>
        failing ? apiErrorResponse(500, 'internal_error') : pageResponse([talk], 'c2')(init),
      ),
    });

    await user.click(more());

    await waitFor(() =>
      expect(region('alert')).toHaveTextContent('We could not load more presentations.'),
    );
    const visible = () => more().parentElement?.querySelector('.form__error');
    expect(visible()).toHaveTextContent('We could not load more presentations.');
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Quiz' }),
    ).toBeInTheDocument();
    failing = false;
    await user.click(more());
    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Talk' }),
    ).toBeInTheDocument();
    expect(visible()).toBeNull();
  });

  it('sends one request when Load more is chosen again while busy', async () => {
    const { user } = await open({ routes: withNext(pending) });
    await user.click(more());

    await user.click(screen.getByRole('button', { name: 'Loading...' }));

    expect(requestsTo(fetchMock, NEXT)).toBe(1);
  });

  it('leaves the focus in the search box when a search replaces a pending next page', async () => {
    const { user } = await open({
      routes: {
        ...withNext(pending),
        [`GET ${listPath(ACME_ID, 'q=talk&sort=updated')}`]: pageResponse([talk]),
      },
    });
    await user.click(more());
    const box = screen.getByLabelText('Search presentations');

    await user.type(box, 'talk');

    await waitFor(() => expect(region('status')).toHaveTextContent('1 presentation found'));
    expect(box).toHaveFocus();
  });
});

describe('Empty states', () => {
  it.each([
    ['editor', 1],
    ['viewer', 0],
  ] as const)('shows the sentence for an %s', async (value, buttons) => {
    await open({ role: value, routes: { [LIST]: pageResponse([]) } });

    expect(screen.getByText('There are no presentations here yet.')).toBeInTheDocument();
    expect(
      screen.queryAllByRole('button', { name: 'Create your first presentation' }),
    ).toHaveLength(buttons);
  });

  it('says that the archive is empty', async () => {
    await openArchive({ routes: { [ARCHIVED_LIST]: pageResponse([]) } });

    expect(screen.getByText('The archive is empty.')).toBeInTheDocument();
  });
});

describe('Create', () => {
  const created = summary({ id: NEW_ID, title: 'Untitled', slideCount: 0 });
  const detail = { ...created, slides: [] };

  it('creates, caches the detail, invalidates the lists and opens the editor route', async () => {
    const { user, router, queryClient } = await open({
      routes: { [CREATE]: () => jsonResponse(201, { presentation: detail }) },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await user.click(screen.getByRole('button', { name: 'New presentation' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${ACME_ID}/p/${NEW_ID}`));
    expect(bodiesSentTo(fetchMock, CREATE)).toEqual([{}]);
    expect(queryClient.getQueryData(QUERY_KEYS.presentation(ACME_ID, NEW_ID))).toEqual(detail);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.presentations(ACME_ID) });
  });

  it('cannot be started twice while creating', async () => {
    const { user } = await open({ routes: { [CREATE]: pending } });

    await user.click(screen.getByRole('button', { name: 'New presentation' }));
    await user.click(screen.getByRole('button', { name: 'Creating...' }));

    expect(requestsTo(fetchMock, CREATE)).toBe(1);
  });

  it.each([
    [
      409,
      'presentation_limit_reached',
      'This workspace has reached its limit of 1,000 presentations. Delete archived presentations to make room.',
    ],
    [500, 'internal_error', 'Something went wrong. Try again.'],
  ] as const)('announces %i %s and stays usable', async (status, code, message) => {
    const { user } = await open({ routes: { [CREATE]: () => apiErrorResponse(status, code) } });

    await user.click(screen.getByRole('button', { name: 'New presentation' }));

    await waitFor(() => expect(region('alert')).toHaveTextContent(message));
    expect(screen.getByRole('button', { name: 'New presentation' })).not.toHaveAttribute(
      'aria-disabled',
    );
    expect(screen.queryByText('Server text')).not.toBeInTheDocument();
  });
});

describe('Rename', () => {
  const renamed = summary({ title: 'Final quiz', version: 5 });
  const ok: Handler = () => jsonResponse(200, { presentation: renamed });
  const field = () => within(dialog()).getByLabelText('Title');
  const conflict =
    (meta?: Record<string, unknown>): Handler =>
    () =>
      apiErrorResponse(409, 'version_conflict', [
        { path: 'If-Match', message: 'x', ...(meta ? { meta } : {}) },
      ]);
  const sentVersions = () =>
    fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'PATCH')
      .map(([, init]) => (init?.headers as Record<string, string>)['If-Match']);

  async function save(user: User, title: string) {
    await user.clear(field());
    if (title) await user.type(field(), title);
    await user.click(inDialog('Save'));
  }

  it('opens with the title selected, saves with the version and returns focus', async () => {
    let list = [quiz];
    const { user, queryClient } = await open({
      routes: {
        [LIST]: (init) => pageResponse(list)(init),
        [RENAME]: (init) => {
          list = [renamed];
          return ok(init);
        },
      },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await choose(user, 'Rename');
    const input = field() as HTMLInputElement;
    expect(input).toHaveFocus();
    expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe('Quiz');
    expect(input).toHaveAccessibleDescription('Up to 120 characters');
    await save(user, 'Final quiz');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodiesSentTo(fetchMock, RENAME)).toEqual([{ title: 'Final quiz' }]);
    expect(sentVersions()).toEqual(['4']);
    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Final quiz' }),
    ).toBeInTheDocument();
    expect(actionsOf('Final quiz')).toHaveFocus();
    expect(region('status')).toHaveTextContent('Presentation renamed.');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.presentations(ACME_ID) });
  });

  it('closes and shows the viewer controls when the role was lowered', async () => {
    const { user } = await open({
      routes: {
        [RENAME]: () => {
          role = 'viewer';
          return apiErrorResponse(403, 'forbidden');
        },
      },
    });
    await choose(user, 'Rename');

    await save(user, 'New');

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it.each([
    ['   ', 'Enter a title.'],
    ['x'.repeat(121), 'Title must be at most 120 characters.'],
  ])('refuses the title %j without a request', async (title, message) => {
    const { user } = await open();
    await choose(user, 'Rename');

    await save(user, title);

    expect(within(dialog()).getByRole('alert')).toHaveTextContent(message);
    expect(requestsTo(fetchMock, RENAME)).toBe(0);
  });

  it('refuses control characters', async () => {
    const { user } = await open({
      routes: { [LIST]: pageResponse([summary({ title: 'a\u0007b' })]) },
    });
    await choose(user, 'Rename', 'a\u0007b');

    await user.click(inDialog('Save'));

    expect(within(dialog()).getByRole('alert')).toHaveTextContent(
      'Title cannot contain control characters.',
    );
  });

  it.each([
    ['title', 'Check the title.'],
    ['If-Match', 'Something went wrong. Try again.'],
  ])('maps a 400 with detail path %s', async (path, message) => {
    const { user } = await open({
      routes: {
        [RENAME]: () => apiErrorResponse(400, 'validation_failed', [{ path, message: 'x' }]),
      },
    });
    await choose(user, 'Rename');

    await save(user, 'New');

    await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent(message));
  });

  it('keeps the title after a conflict and saves again with the current version, even when unlisted', async () => {
    let list = [quiz];
    const { user } = await open({
      routes: {
        [LIST]: (init) => pageResponse(list)(init),
        [RENAME]: (init) => {
          list = [talk];
          return conflict({ currentVersion: 6, updatedBy: null, updatedAt: quiz.updatedAt })(init);
        },
      },
    });
    await choose(user, 'Rename');
    await save(user, 'Final quiz');
    await within(screen.getByRole('main')).findByRole('link', { name: 'Talk' });

    expect(within(dialog()).getByRole('alert')).toHaveTextContent(
      'Someone changed this presentation meanwhile. Check the title and save again.',
    );
    expect(field()).toHaveValue('Final quiz');
    await user.click(inDialog('Save'));

    await waitFor(() => expect(sentVersions()).toEqual(['4', '6']));
  });

  it('uses the refreshed list version when the conflict has no meta', async () => {
    let list = [quiz];
    const { user } = await open({
      routes: {
        [LIST]: (init) => pageResponse(list)(init),
        [RENAME]: (init) => {
          list = [summary({ version: 9, title: 'Theirs' })];
          return conflict()(init);
        },
      },
    });
    await choose(user, 'Rename');
    await save(user, 'Mine');
    await screen.findByRole('heading', { level: 2, name: 'Theirs', hidden: true });

    await user.click(inDialog('Save'));

    await waitFor(() => expect(sentVersions()).toEqual(['4', '9']));
  });

  it('sends nothing after a conflict without meta when the presentation left the list', async () => {
    let list = [quiz];
    const { user } = await open({
      routes: {
        [LIST]: (init) => pageResponse(list)(init),
        [RENAME]: (init) => {
          list = [talk];
          return conflict()(init);
        },
      },
    });
    await choose(user, 'Rename');
    await save(user, 'Mine');
    await screen.findByRole('heading', { level: 2, name: 'Talk', hidden: true });

    await user.click(inDialog('Save'));

    await waitFor(() =>
      expect(within(dialog()).getByRole('alert')).toHaveTextContent(
        'Something went wrong. Try again.',
      ),
    );
    expect(requestsTo(fetchMock, RENAME)).toBe(1);
  });

  it('closes, refreshes and announces a presentation that no longer exists', async () => {
    const { user } = await open({
      routes: { [RENAME]: () => apiErrorResponse(404, 'presentation_not_found') },
    });
    await choose(user, 'Rename');

    await save(user, 'New');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(region('alert')).toHaveTextContent('This presentation no longer exists.');
    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toBe(2));
  });
});

describe('Duplicate', () => {
  const copy = summary({ id: NEW_ID, title: 'Copy of Quiz' });

  it('sends no body, refreshes, announces and keeps focus on the actions button', async () => {
    let list = [quiz];
    const { user } = await open({
      routes: {
        [LIST]: (init) => pageResponse(list)(init),
        [DUPLICATE]: () => {
          list = [copy, quiz];
          return jsonResponse(201, { presentation: copy });
        },
      },
    });

    await choose(user, 'Duplicate');

    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Copy of Quiz' }),
    ).toBeInTheDocument();
    expect(region('status')).toHaveTextContent('"Copy of Quiz" created.');
    expect(bodiesSentTo(fetchMock, DUPLICATE)).toEqual([undefined]);
    expect(actionsOf()).toHaveFocus();
  });

  it('cannot be started again while in flight', async () => {
    const { user } = await open({ routes: { [DUPLICATE]: pending } });
    await choose(user, 'Duplicate');

    await choose(user, 'Duplicate');

    expect(screen.getByRole('button', { name: 'Duplicate' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(requestsTo(fetchMock, DUPLICATE)).toBe(1);
  });

  it.each([
    [
      429,
      'rate_limited',
      'You have duplicated or copied many presentations in the last hour. Try again later.',
    ],
    [404, 'presentation_not_found', 'This presentation no longer exists.'],
    [500, 'internal_error', 'Something went wrong. Try again.'],
  ] as const)('announces %i %s as an alert', async (status, code, message) => {
    const { user } = await open({
      routes: { [DUPLICATE]: () => apiErrorResponse(status, code) },
    });

    await choose(user, 'Duplicate');

    await waitFor(() => expect(region('alert')).toHaveTextContent(message));
  });
});

describe('Copy to another workspace', () => {
  const copied: Handler = () =>
    jsonResponse(201, { presentation: summary({ id: NEW_ID }), workspaceId: OTHER_ID });

  async function openCopy(setup: Setup = {}) {
    const rendered = await open(setup);
    await choose(rendered.user, 'Copy to workspace');
    return rendered;
  }

  const radio = (name: RegExp) => within(dialog()).findByRole('radio', { name });

  it('lists only other editable workspaces, none selected, and focuses the first', async () => {
    await openCopy({
      routes: {
        'GET /api/workspaces': listResponse(
          personal,
          workspace({ role: 'editor' }),
          ops,
          workspace({ id: NEW_ID, name: 'Sales', role: 'viewer' }),
        ),
      },
    });

    await radio(/Ops/);
    const radios = within(dialog()).getAllByRole('radio');

    expect(radios.map((item) => item.closest('label')?.textContent)).toEqual([
      'PersonalOwner',
      'OpsAdmin',
    ]);
    expect(radios.every((item) => !(item as HTMLInputElement).checked)).toBe(true);
    expect(radios[0]).toHaveFocus();
  });

  it('asks for a workspace when none is chosen', async () => {
    const { user } = await openCopy();
    await radio(/Ops/);

    await user.click(inDialog('Copy'));

    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Choose a workspace.');
    expect(requestsTo(fetchMock, COPY)).toBe(0);
  });

  it('copies, returns focus, invalidates the target and offers the copy', async () => {
    const { user, queryClient } = await openCopy({ routes: { [COPY]: copied } });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await user.click(await radio(/Ops/));
    await user.click(inDialog('Copy'));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodiesSentTo(fetchMock, COPY)).toEqual([{ targetWorkspaceId: OTHER_ID }]);
    expect(region('status')).toHaveTextContent('Copied to Ops.');
    expect(screen.getByRole('link', { name: 'Open the copy' })).toHaveAttribute(
      'href',
      `/w/${OTHER_ID}/p/${NEW_ID}`,
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.presentations(OTHER_ID) });
    expect(invalidate).not.toHaveBeenCalledWith({
      queryKey: QUERY_KEYS.presentations(ACME_ID),
    });
    expect(actionsOf()).toHaveFocus();
  });

  it('says when no workspace qualifies and disables Copy', async () => {
    await openCopy({
      routes: { 'GET /api/workspaces': listResponse(workspace({ role: 'editor' })) },
    });

    expect(
      await within(dialog()).findByText(/You cannot edit any other workspace/),
    ).toBeInTheDocument();
    expect(inDialog('Copy')).toBeDisabled();
  });

  it('shows loading with Copy disabled', async () => {
    await openCopy({ routes: { 'GET /api/workspaces': pending } });

    expect(within(dialog()).getByText('Loading workspaces...')).toBeInTheDocument();
    expect(inDialog('Copy')).toBeDisabled();
  });

  it('shows a load failure and recovers with Try again', async () => {
    let failing = true;
    const { user } = await openCopy({
      routes: {
        'GET /api/workspaces': (init) =>
          failing ? apiErrorResponse(500, 'internal_error') : listResponse(ops)(init),
      },
    });
    expect(
      await within(dialog()).findByText('We could not load your workspaces.'),
    ).toBeInTheDocument();
    expect(inDialog('Copy')).toBeDisabled();

    failing = false;
    await user.click(inDialog('Try again'));

    expect(await radio(/Ops/)).toBeInTheDocument();
  });

  it('offers no cached workspaces when the fresh request fails', async () => {
    const { user, queryClient } = await open({
      routes: { 'GET /api/workspaces': () => apiErrorResponse(500, 'internal_error') },
    });
    queryClient.setQueryData(QUERY_KEYS.workspaces, { workspaces: [ops] });

    await choose(user, 'Copy to workspace');

    expect(
      await within(dialog()).findByText('We could not load your workspaces.'),
    ).toBeInTheDocument();
    expect(within(dialog()).queryByRole('radio')).not.toBeInTheDocument();
  });

  it.each([
    [
      409,
      'presentation_limit_reached',
      'Ops has reached its limit of 1,000 presentations. Delete archived presentations there to make room.',
    ],
    [
      409,
      'storage_quota_exceeded',
      'Ops does not have enough image storage left for this presentation. Remove images there first.',
    ],
    [
      429,
      'rate_limited',
      'You have duplicated or copied many presentations in the last hour. Try again later.',
    ],
    [404, 'presentation_not_found', 'This presentation no longer exists.'],
    [400, 'validation_failed', 'Choose a workspace.'],
    [500, 'internal_error', 'Something went wrong. Try again.'],
  ] as const)('stays open on %i %s', async (status, code, message) => {
    const { user } = await openCopy({
      routes: { [COPY]: () => apiErrorResponse(status, code) },
    });

    await user.click(await radio(/Ops/));
    await user.click(inDialog('Copy'));

    await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent(message));
  });

  it('keeps the dialog and reports nothing when only the target was lost', async () => {
    const { user } = await openCopy({
      routes: { [COPY]: () => apiErrorResponse(403, 'forbidden') },
    });

    await user.click(await radio(/Ops/));
    await user.click(inDialog('Copy'));

    await waitFor(() => expect(requestsTo(fetchMock, ACME)).toBe(2));
    await waitFor(() => expect(requestsTo(fetchMock, 'GET /api/workspaces')).toBe(2));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(
      'You can no longer copy to this workspace. The list was updated.',
    );
    expect(screen.queryByText('Your access to this workspace changed.')).not.toBeInTheDocument();
  });

  it('refreshes the list when the presentation to copy no longer exists', async () => {
    const { user } = await openCopy({
      routes: { [COPY]: () => apiErrorResponse(404, 'presentation_not_found') },
    });

    await user.click(await radio(/Ops/));
    await user.click(inDialog('Copy'));

    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toBe(2));
  });

  it('reports and shows the viewer controls when the source role was lowered', async () => {
    const { user } = await openCopy({
      routes: {
        [COPY]: () => {
          role = 'viewer';
          return apiErrorResponse(403, 'forbidden');
        },
      },
    });

    await user.click(await radio(/Ops/));
    await user.click(inDialog('Copy'));

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });
});

describe('Archive and restore', () => {
  it('archives without a body, removes the card and focuses the heading', async () => {
    let list = [quiz, talk];
    const { user, queryClient } = await open({
      routes: {
        [LIST]: (init) => pageResponse(list)(init),
        [ARCHIVE]: () => {
          list = [talk];
          return jsonResponse(200, { presentation: archivedQuiz });
        },
      },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await choose(user, 'Archive');

    await waitFor(() =>
      expect(
        within(screen.getByRole('main')).queryByRole('link', { name: 'Quiz' }),
      ).not.toBeInTheDocument(),
    );
    expect(bodiesSentTo(fetchMock, ARCHIVE)).toEqual([undefined]);
    expect(region('status')).toHaveTextContent('"Quiz" moved to the archive.');
    expect(heading()).toHaveFocus();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.presentations(ACME_ID) });
  });

  it.each([
    [404, 'presentation_not_found', 'This presentation no longer exists.', 2],
    [500, 'internal_error', 'Something went wrong. Try again.', 1],
  ] as const)('announces archive %i %s', async (status, code, message, lists) => {
    const { user } = await open({ routes: { [ARCHIVE]: () => apiErrorResponse(status, code) } });

    await choose(user, 'Archive');

    await waitFor(() => expect(region('alert')).toHaveTextContent(message));
    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toBe(lists));
  });

  it.each([
    [404, 'presentation_not_found', 'This presentation no longer exists.', 2],
    [500, 'internal_error', 'Something went wrong. Try again.', 1],
  ] as const)('announces restore %i %s', async (status, code, message, lists) => {
    const { user } = await openArchive({
      routes: { [RESTORE]: () => apiErrorResponse(status, code) },
    });

    await choose(user, 'Restore');

    await waitFor(() => expect(region('alert')).toHaveTextContent(message));
    await waitFor(() => expect(requestsTo(fetchMock, ARCHIVED_LIST)).toBe(lists));
  });

  it('lists the archive with its own line and title, and restores', async () => {
    let list = [archivedQuiz];
    const { user, queryClient } = await openArchive({
      routes: {
        [ARCHIVED_LIST]: (init) => pageResponse(list)(init),
        [RESTORE]: () => {
          list = [];
          return jsonResponse(200, { presentation: quiz });
        },
      },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    expect(heading()).toHaveTextContent('Archive');
    expect(document.title).toBe('Archive - Acme - Synapse');
    expect(document.querySelector('time')?.parentElement?.textContent).toMatch(
      /^Archived 2 hours ago/,
    );
    expect(screen.queryByRole('button', { name: 'New presentation' })).not.toBeInTheDocument();

    await choose(user, 'Restore');

    expect(await screen.findByText('The archive is empty.')).toBeInTheDocument();
    expect(region('status')).toHaveTextContent('"Quiz" restored to the library.');
    expect(heading()).toHaveFocus();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.presentations(ACME_ID) });
  });
});

describe('Delete permanently', () => {
  async function openDelete(routes: Readonly<Record<string, Handler>> = {}) {
    const rendered = await openArchive({ routes });
    await choose(rendered.user, 'Delete permanently');
    return rendered;
  }

  it('explains, and Escape closes without a request with focus back', async () => {
    const { user } = await openDelete();
    expect(dialog()).toHaveAccessibleName('Delete "Quiz" permanently?');
    expect(dialog()).toHaveAccessibleDescription(
      'Its slides and images are removed for everyone in this workspace. This cannot be undone.',
    );

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(actionsOf()).toHaveFocus();
    expect(requestsTo(fetchMock, DELETE)).toBe(0);
  });

  it('deletes, removes the card, announces and focuses the heading', async () => {
    let list = [archivedQuiz];
    const { user, queryClient } = await openDelete({
      [ARCHIVED_LIST]: (init) => pageResponse(list)(init),
      [DELETE]: () => {
        list = [];
        return new Response(null, { status: 204 });
      },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await user.click(inDialog('Delete permanently'));

    expect(await screen.findByText('The archive is empty.')).toBeInTheDocument();
    expect(region('status')).toHaveTextContent('"Quiz" was deleted.');
    expect(heading()).toHaveFocus();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.presentations(ACME_ID) });
  });

  it('closes and shows the viewer controls when the role was lowered', async () => {
    const { user } = await openDelete({
      [DELETE]: () => {
        role = 'viewer';
        return apiErrorResponse(403, 'forbidden');
      },
    });

    await user.click(inDialog('Delete permanently'));

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it('shows the busy label', async () => {
    const { user } = await openDelete({ [DELETE]: pending });

    await user.click(inDialog('Delete permanently'));

    expect(inDialog('Deleting...')).toHaveAttribute('aria-busy', 'true');
  });

  it.each([
    [409, 'not_archived', 'This presentation was restored to the library, so it was not deleted.'],
    [404, 'presentation_not_found', 'This presentation no longer exists.'],
  ] as const)('closes and announces %i %s', async (status, code, message) => {
    const { user } = await openDelete({ [DELETE]: () => apiErrorResponse(status, code) });

    await user.click(inDialog('Delete permanently'));

    await waitFor(() => expect(region('alert')).toHaveTextContent(message));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, ARCHIVED_LIST)).toBe(2));
  });

  it('stays open with the generic message on a server error', async () => {
    const { user } = await openDelete({
      [DELETE]: () => apiErrorResponse(500, 'internal_error'),
    });

    await user.click(inDialog('Delete permanently'));

    await waitFor(() =>
      expect(within(dialog()).getByRole('alert')).toHaveTextContent(
        'Something went wrong. Try again.',
      ),
    );
  });
});

describe('Permissions', () => {
  it.each([
    ['owner', 'organization', true],
    ['admin', 'organization', true],
    ['editor', 'organization', true],
    ['viewer', 'organization', false],
    ['owner', 'personal', true],
  ] as const)('offers the controls to %s of a %s workspace: %s', async (value, kind, allowed) => {
    const { user } = await open({ role: value, kind });

    expect(screen.queryAllByRole('button', { name: 'New presentation' })).toHaveLength(
      allowed ? 1 : 0,
    );
    expect(screen.queryAllByRole('button', { name: /^Actions for/ })).toHaveLength(allowed ? 2 : 0);
    expect(screen.queryByRole('button', { name: 'Delete permanently' })).not.toBeInTheDocument();
    if (allowed) {
      await user.click(actionsOf());
      const panel = document.getElementById(
        actionsOf().getAttribute('aria-controls') ?? '',
      ) as HTMLElement;
      expect(
        within(panel)
          .getAllByRole('button')
          .map((item) => item.textContent),
      ).toEqual(['Rename', 'Duplicate', 'Copy to workspace', 'Archive']);
    }
  });

  it('gives a viewer no actions in the archive', async () => {
    await openArchive({ role: 'viewer' });

    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Quiz' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it('switches to the viewer controls when an action answers 403', async () => {
    const { user } = await open({
      routes: {
        [DUPLICATE]: () => {
          role = 'viewer';
          return apiErrorResponse(403, 'forbidden');
        },
      },
    });

    await choose(user, 'Duplicate');

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument(),
    );
    expect(region('alert')).toBeEmptyDOMElement();
  });
});

describe('Actions disclosure', () => {
  it('opens with the keyboard, closes on Escape with focus back and on outside press', async () => {
    const { user } = await open();
    actionsOf().focus();

    await user.keyboard('{Enter}');
    expect(actionsOf()).toHaveAttribute('aria-expanded', 'true');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Rename' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(actionsOf()).toHaveAttribute('aria-expanded', 'false');
    expect(actionsOf()).toHaveFocus();
    await user.click(actionsOf());
    await user.click(heading());

    expect(actionsOf()).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Workspace change', () => {
  it('starts with a clean page for another workspace', async () => {
    const { router } = await open({
      routes: {
        [`GET /api/workspaces/${PERSONAL_ID}`]: workspaceResponse(personal),
        [`GET ${listPath(PERSONAL_ID)}`]: pageResponse([]),
      },
    });

    await act(() => router.navigate(`/w/${PERSONAL_ID}`));

    expect(await screen.findByText('There are no presentations here yet.')).toBeInTheDocument();
  });
});
