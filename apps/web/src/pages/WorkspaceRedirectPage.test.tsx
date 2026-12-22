import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  apiErrorResponse,
  installFetch,
  jsonResponse,
  pending,
  requestsTo,
  signedInAs,
  signedOut,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import {
  ACME_ID,
  LAST_WORKSPACE_KEY,
  OTHER_ID,
  PERSONAL_ID,
  listResponse,
  personal,
  workspace,
  workspaceResponse,
} from '../test/workspaceFixtures';

const LIST = 'GET /api/workspaces';

function install(list = listResponse(personal, workspace())) {
  return installFetch({
    'GET /api/me': signedInAs('Ada'),
    [LIST]: list,
    [`GET /api/workspaces/${ACME_ID}`]: workspaceResponse(workspace()),
    [`GET /api/workspaces/${PERSONAL_ID}`]: workspaceResponse(personal),
  });
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('/w redirect', () => {
  it('opens the last-used workspace with replace', async () => {
    localStorage.setItem(LAST_WORKSPACE_KEY, ACME_ID);
    install();
    const { router } = renderApp('/w');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${ACME_ID}`));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it.each([
    ['missing', undefined],
    ['a UUID that is not in the list', OTHER_ID],
    ['not a UUID', 'not-a-uuid'],
  ])('opens the personal workspace when the remembered id is %s', async (_label, stored) => {
    if (stored) localStorage.setItem(LAST_WORKSPACE_KEY, stored);
    install();
    const { router } = renderApp('/w');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('asks the server again instead of trusting a cached list that still holds the remembered id', async () => {
    install(listResponse(personal));
    const { router, queryClient } = renderApp(`/w/${ACME_ID}`);
    await screen.findByRole('navigation', { name: 'Workspace' });
    queryClient.setQueryDefaults(QUERY_KEYS.workspaces, { staleTime: Infinity });
    queryClient.setQueryData(QUERY_KEYS.workspaces, {
      workspaces: [personal, workspace({ id: OTHER_ID })],
    });
    localStorage.setItem(LAST_WORKSPACE_KEY, OTHER_ID);

    await act(() => router.navigate('/w'));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`));
  });

  it('opens the personal workspace when storage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    install();
    const { router } = renderApp('/w');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`));
  });

  it('shows a loading message while the list loads and does not navigate', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada'), [LIST]: pending });
    const { router } = renderApp('/w');

    expect(await screen.findByText('Opening your workspace...')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/w');
  });

  it('shows an error with Try again, stays on /w and recovers on retry', async () => {
    let failing = true;
    const fetchMock = install(() =>
      failing
        ? apiErrorResponse(500, 'internal_error')
        : jsonResponse(200, { workspaces: [personal] }),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/w');

    expect(await screen.findByRole('alert')).toHaveTextContent('We could not open your workspace.');
    expect(router.state.location.pathname).toBe('/w');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`));
    expect(requestsTo(fetchMock, LIST)).toBe(2);
  });

  it('shows the error when the list has no personal workspace', async () => {
    install(listResponse(workspace()));
    const { router } = renderApp('/w');

    expect(await screen.findByRole('alert')).toHaveTextContent('We could not open your workspace.');
    expect(router.state.location.pathname).toBe('/w');
  });

  it('sends a signed-out visitor to sign-in with next=/w', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp('/w');

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.search).toBe('?next=%2Fw');
  });
});
