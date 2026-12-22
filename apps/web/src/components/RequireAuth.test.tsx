import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '../routes';
import {
  apiErrorResponse,
  installFetch,
  requestsTo,
  signedInAs,
  signedOut,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { RequireAuth } from './RequireAuth';

const protectedRoutes = createRoutes([
  {
    path: '/protected',
    element: (
      <RequireAuth>
        <p>secret content</p>
      </RequireAuth>
    ),
  },
  { path: '/signin', element: <p>sign-in page</p> },
]);

describe('RequireAuth', () => {
  it('sends a signed-out visitor to sign-in with the full path encoded and shows no content', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp('/protected?x=1#y', protectedRoutes);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));

    expect(router.state.location.search).toBe('?next=%2Fprotected%3Fx%3D1%23y');
    expect(screen.queryByText('secret content')).not.toBeInTheDocument();
  });

  it('replaces the history entry so Back does not return to the protected page', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp('/protected', protectedRoutes);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));

    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('renders the content for a signed-in presenter', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada') });
    const { router } = renderApp('/protected', protectedRoutes);

    expect(await screen.findByText('secret content')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/protected');
  });

  it('shows a loading status and does not redirect while the session is unknown', () => {
    installFetch({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    const { router } = renderApp('/protected', protectedRoutes);

    expect(screen.getByRole('status')).toHaveTextContent('Loading...');
    expect(router.state.location.pathname).toBe('/protected');
    expect(screen.queryByText('secret content')).not.toBeInTheDocument();
  });

  it('shows an error with a retry button, without redirecting, and recovers on retry', async () => {
    let failing = true;
    const fetchMock = installFetch({
      'GET /api/me': (init) =>
        failing ? apiErrorResponse(500, 'internal_error') : signedInAs('Ada')(init),
    });
    const user = userEvent.setup();
    const { router } = renderApp('/protected', protectedRoutes);

    expect(await screen.findByText('We could not check your session.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/protected');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('secret content')).toBeInTheDocument();
    expect(requestsTo(fetchMock, 'GET /api/me')).toBe(3);
  });
});
