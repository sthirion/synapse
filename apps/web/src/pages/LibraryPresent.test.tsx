import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIP_REFRESH_MS } from '../components/session/ActiveSessions';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  pending,
  requestsTo,
  signedInPerson,
  type Handler,
} from '../test/fetchMock';
import { fakeIo, sockets } from '../test/fakeSocket';
import { ACTIVE, noActiveSessions, sessionBody } from '../test/hostFixtures';
import { SESSION_ID, SLIDE_ONE, SLIDE_TWO } from '../test/liveFixtures';
import { QUIZ_ID, TALK_ID, listPath, pageResponse, summary } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import { ACME_ID, ADA_ID, BOB_ID, ada, personal, workspace } from '../test/workspaceFixtures';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const START = `POST /api/workspaces/${ACME_ID}/presentations/${QUIZ_ID}/sessions`;
const LIST = `GET ${listPath(ACME_ID)}`;
const OTHER_SESSION = '0b5f0f0e-6f1a-4f43-9a4e-5a3f3d0d2b99';

function active(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    title: 'Quiz',
    startedAt: '2030-01-01T00:00:00.000Z',
    joinCode: '482913',
    status: 'live',
    hostUserId: ADA_ID,
    hostName: 'Ada',
    participantCount: 1,
    ...overrides,
  };
}

const activeList =
  (...sessions: unknown[]): Handler =>
  () =>
    jsonResponse(200, { sessions });

async function open(
  routes: Record<string, Handler> = {},
  { role = 'editor' as 'editor' | 'viewer', path = '' } = {},
) {
  const fetchMock = installFetch({
    'GET /api/me': signedInPerson(ada),
    'GET /api/workspaces': () => jsonResponse(200, { workspaces: [personal, workspace({ role })] }),
    [`GET /api/workspaces/${ACME_ID}`]: () => jsonResponse(200, { workspace: workspace({ role }) }),
    [LIST]: pageResponse([summary(), summary({ id: TALK_ID, title: 'Talk' })]),
    [ACTIVE]: noActiveSessions,
    ...routes,
  });
  const user = userEvent.setup();
  const rendered = renderApp(`/w/${ACME_ID}${path}`);
  await within(screen.getByRole('main')).findByRole('link', { name: 'Quiz' });
  return { user, fetchMock, ...rendered };
}

const present = () => screen.getByRole('button', { name: 'Present Quiz' });
const notReady = (): Response =>
  apiErrorResponse(409, 'presentation_not_ready', [
    { path: 'slides', message: 'not_ready', meta: { slideId: SLIDE_ONE, position: 2 } },
    { path: 'slides', message: 'not_ready', meta: { slideId: SLIDE_TWO, position: 4 } },
  ]);
const running = (): Response =>
  apiErrorResponse(409, 'session_already_active', [
    { path: 'session', message: 'already_active', meta: { sessionId: SESSION_ID } },
  ]);

beforeEach(() => {
  sockets.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Present on a library card', () => {
  it('sends one request with {} and goes to the presenter view', async () => {
    const { user, fetchMock, router } = await open({
      [START]: () => jsonResponse(201, sessionBody('lobby')),
      [`GET /api/workspaces/${ACME_ID}/sessions/${SESSION_ID}`]: pending,
    });

    await user.click(present());

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/w/${ACME_ID}/s/${SESSION_ID}/present`),
    );
    expect(bodiesSentTo(fetchMock, START)).toEqual([{}]);
  });

  it('reads "Starting..." and ignores a second choice', async () => {
    const { user, fetchMock } = await open({ [START]: pending });

    await user.click(present());
    await user.click(screen.getByRole('button', { name: 'Starting...' }));

    expect(requestsTo(fetchMock, START)).toBe(1);
  });

  it('is not offered to a viewer', async () => {
    await open({}, { role: 'viewer' });

    expect(screen.queryByRole('button', { name: /^Present/ })).not.toBeInTheDocument();
  });

  it('is not offered in the archive', async () => {
    await open(
      {
        [`GET ${listPath(ACME_ID, 'archived=true&sort=updated')}`]: pageResponse([
          summary({ archivedAt: '2030-01-01T00:00:00.000Z' }),
        ]),
      },
      { path: '/archive' },
    );

    expect(screen.queryByRole('button', { name: /^Present/ })).not.toBeInTheDocument();
  });

  it.each([
    [409, 'presentation_empty', 'This presentation has no slides. Add a slide first.'],
    [404, 'presentation_not_found', 'This presentation no longer exists.'],
    [500, 'internal_error', 'Something went wrong. Try again.'],
  ])('stays and explains %i %s', async (status, code, message) => {
    const { user, router } = await open({ [START]: () => apiErrorResponse(status, code) });

    await user.click(present());

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    expect(router.state.location.pathname).toBe(`/w/${ACME_ID}`);
  });

  it('refreshes the list when the presentation is gone', async () => {
    const { user, fetchMock } = await open({
      [START]: () => apiErrorResponse(404, 'presentation_not_found'),
    });

    await user.click(present());

    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toBe(2));
  });

  it('explains a network failure', async () => {
    const { user } = await open({ [START]: () => Promise.reject(new TypeError('offline')) });

    await user.click(present());

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.'),
    );
  });

  it('shows the access notice on 403', async () => {
    const { user } = await open({ [START]: () => apiErrorResponse(403, 'forbidden') });

    await user.click(present());

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
  });

  it('sends a signed-out host to sign-in', async () => {
    const { user, router } = await open({
      [START]: () => apiErrorResponse(401, 'unauthenticated'),
    });

    await user.click(present());

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });

  it('shows the access notice for a lost workspace', async () => {
    const { user } = await open({
      [START]: () => apiErrorResponse(404, 'workspace_not_found'),
    });

    await user.click(present());

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong. Try again.')).not.toBeInTheDocument();
  });

  it('lists the slides that are not ready as links into the editor', async () => {
    const { user } = await open({ [START]: notReady });

    await user.click(present());
    const dialog = await screen.findByRole('dialog', { name: 'Some slides are not ready' });

    const links = within(dialog).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Slide 3', `/w/${ACME_ID}/p/${QUIZ_ID}?slide=${SLIDE_ONE}`],
      ['Slide 5', `/w/${ACME_ID}/p/${QUIZ_ID}?slide=${SLIDE_TWO}`],
    ]);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(present()).toHaveFocus();
  });
});

describe('a presentation that is already running', () => {
  const HEADING = 'This presentation is already running';

  it('offers the host to return', async () => {
    const { user, router } = await open({
      [START]: running,
      [ACTIVE]: activeList(active()),
      [`GET /api/workspaces/${ACME_ID}/sessions/${SESSION_ID}`]: pending,
    });

    await user.click(present());
    const dialog = await screen.findByRole('dialog', { name: HEADING });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Return to session' }));

    expect(router.state.location.pathname).toBe(`/w/${ACME_ID}/s/${SESSION_ID}/present`);
  });

  it.each([
    ['Bob', 'Bob is running this presentation.'],
    [null, 'Someone else is running this presentation.'],
  ])('tells others that %s runs it', async (hostName, start) => {
    const { user } = await open({
      [START]: running,
      [ACTIVE]: activeList(active({ hostUserId: BOB_ID, hostName })),
    });

    await user.click(present());
    const dialog = await screen.findByRole('dialog', { name: HEADING });

    expect(dialog).toHaveTextContent(`${start} You can start it when that session has ended.`);
    expect(within(dialog).queryByRole('button', { name: 'Return to session' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('says that the session has just ended when it is no longer listed', async () => {
    const { user } = await open({
      [START]: running,
      [ACTIVE]: activeList(active({ id: OTHER_SESSION })),
    });

    await user.click(present());

    expect(
      await screen.findByText('The earlier session has just ended. Choose Present again.'),
    ).toBeInTheDocument();
  });

  it.each([
    ['500', () => apiErrorResponse(500, 'internal_error'), 'Something went wrong. Try again.'],
    ['403', () => apiErrorResponse(403, 'forbidden'), 'Your access to this workspace changed.'],
  ])('handles an active list that answers %s', async (_status, reply, text) => {
    let calls = 0;
    const { user } = await open({
      [START]: running,
      // The first read is the strip's.
      [ACTIVE]: () => (calls++ === 0 ? jsonResponse(200, { sessions: [] }) : reply()),
    });

    await user.click(present());

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Active sessions strip', () => {
  const strip = () => screen.findByRole('region', { name: 'Active sessions' });
  const two = activeList(
    active({ title: 'Mine' }),
    active({
      id: OTHER_SESSION,
      title: 'Theirs',
      hostUserId: BOB_ID,
      hostName: 'Bob',
      participantCount: 3,
    }),
    active({
      id: SLIDE_ONE,
      title: 'Orphan',
      hostUserId: null,
      hostName: null,
      participantCount: 0,
    }),
  );

  it('lists the sessions in order with host and participants, and links only mine', async () => {
    await open({ [ACTIVE]: two });
    const region = await strip();

    const items = within(region).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'MineHosted by Ada1 participantReturn to session',
      'TheirsHosted by Bob3 participants',
      'OrphanHosted by a former member0 participants',
    ]);
    expect(within(region).getByRole('link', { name: 'Return to session Mine' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}/s/${SESSION_ID}/present`,
    );
  });

  it('gives a host who is now a viewer no link', async () => {
    await open({ [ACTIVE]: two }, { role: 'viewer' });

    expect(within(await strip()).queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['there is no session', noActiveSessions],
    ['the first load runs', pending],
  ])('is absent while %s', async (_name, reply) => {
    await open({ [ACTIVE]: reply });

    expect(screen.queryByRole('region', { name: 'Active sessions' })).not.toBeInTheDocument();
  });

  it('shows an error with "Try again" next to a working list', async () => {
    let fail = true;
    const { user } = await open({
      [ACTIVE]: () =>
        fail
          ? apiErrorResponse(500, 'internal_error')
          : jsonResponse(200, { sessions: [active()] }),
    });
    expect(await screen.findByText('We could not load the active sessions.')).toBeInTheDocument();
    expect(present()).toBeInTheDocument();
    fail = false;

    await user.click(within(await strip()).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('1 participant')).toBeInTheDocument();
  });

  it('refreshes on focus and every 30 seconds, and keeps the list when that fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fail = false;
    const { fetchMock } = await open({
      [ACTIVE]: () =>
        fail
          ? apiErrorResponse(500, 'internal_error')
          : jsonResponse(200, { sessions: [active()] }),
    });
    await strip();
    fail = true;

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(requestsTo(fetchMock, ACTIVE)).toBe(2));
    await act(() => vi.advanceTimersByTimeAsync(STRIP_REFRESH_MS));

    expect(requestsTo(fetchMock, ACTIVE)).toBe(3);
    expect(screen.getByText('1 participant')).toBeInTheDocument();
  });

  it('does not refresh while the tab is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fetchMock } = await open({ [ACTIVE]: activeList(active()) });
    await strip();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void window.dispatchEvent(new Event('visibilitychange')));

    await act(() => vi.advanceTimersByTimeAsync(3 * STRIP_REFRESH_MS));

    expect(requestsTo(fetchMock, ACTIVE)).toBe(1);
  });

  it('does not ask again after a 403', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fetchMock } = await open({ [ACTIVE]: () => apiErrorResponse(403, 'forbidden') });
    await screen.findByText('Your access to this workspace changed.');

    await act(() => vi.advanceTimersByTimeAsync(3 * STRIP_REFRESH_MS));

    expect(requestsTo(fetchMock, ACTIVE)).toBe(1);
  });

  it('sends a signed-out host to sign-in', async () => {
    const { router } = await open({
      [ACTIVE]: () => apiErrorResponse(401, 'unauthenticated'),
    });

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });

  it('gives the access notice for a lost workspace', async () => {
    await open({ [ACTIVE]: () => apiErrorResponse(404, 'workspace_not_found') });

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    expect(screen.queryByText('We could not load the active sessions.')).not.toBeInTheDocument();
  });

  it('gives the access notice instead of its error', async () => {
    await open({ [ACTIVE]: () => apiErrorResponse(403, 'forbidden') });

    expect(await screen.findByText('Your access to this workspace changed.')).toBeInTheDocument();
    expect(screen.queryByText('We could not load the active sessions.')).not.toBeInTheDocument();
  });
});
