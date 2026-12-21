import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  apiErrorResponse,
  installFetch,
  jsonResponse,
  meResponseBody,
  requestsTo,
  signedInAs,
  signedOut,
} from '../test/fetchMock';
import { useCurrentUser } from './useCurrentUser';

function setup(options: Parameters<typeof useCurrentUser>[0] = {}, preload?: null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  if (preload !== undefined) queryClient.setQueryData(QUERY_KEYS.me, preload);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { ...renderHook(() => useCurrentUser(options), { wrapper }), queryClient };
}

describe('useCurrentUser', () => {
  it('starts loading and then reports the signed-in user', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada') });

    const { result } = setup();

    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('signedIn'));
    expect(result.current).toMatchObject({ user: { displayName: 'Ada', id: 'user-1' } });
  });

  it('reports signed out for a 401 and does not retry it', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut });

    const { result } = setup();

    await waitFor(() => expect(result.current.status).toBe('signedOut'));
    expect(requestsTo(fetchMock, 'GET /api/me')).toBe(1);
  });

  it('reports an error for a 500 after retrying once', async () => {
    const fetchMock = installFetch({
      'GET /api/me': () => apiErrorResponse(500, 'internal_error'),
    });

    const { result } = setup();

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(requestsTo(fetchMock, 'GET /api/me')).toBe(2);
  });

  it('reports an error for a network failure', async () => {
    installFetch({
      'GET /api/me': () => {
        throw new TypeError('network');
      },
    });

    const { result } = setup();

    await waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('reports an error for a 200 body that is not a session', async () => {
    installFetch({ 'GET /api/me': () => jsonResponse(200, { user: { id: '' } }) });

    const { result } = setup();

    await waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('reports an error for a body whose expiry is not a date', async () => {
    installFetch({
      'GET /api/me': () => jsonResponse(200, { ...meResponseBody(), sessionExpiresAt: 'tomorrow' }),
    });

    const { result } = setup();

    await waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('stays signed in when a background refetch fails', async () => {
    let failing = false;
    installFetch({
      'GET /api/me': (init) =>
        failing ? apiErrorResponse(500, 'internal_error') : signedInAs('Ada')(init),
    });
    const { result, queryClient } = setup();
    await waitFor(() => expect(result.current.status).toBe('signedIn'));

    failing = true;
    result.current.refetch();

    await waitFor(() =>
      expect(queryClient.getQueryState(QUERY_KEYS.me)?.fetchFailureCount).toBeGreaterThan(0),
    );
    await waitFor(() => expect(queryClient.getQueryState(QUERY_KEYS.me)?.status).toBe('error'));
    expect(result.current.status).toBe('signedIn');
  });

  it('with fresh, ignores a cached signed-out answer and asks the server again', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedInAs('Ada') });

    const { result } = setup({ fresh: true }, null);

    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('signedIn'));
    expect(requestsTo(fetchMock, 'GET /api/me')).toBe(1);
  });

  it('with fresh, reports an error when the refetch fails even though data is cached', async () => {
    installFetch({ 'GET /api/me': () => apiErrorResponse(500, 'internal_error') });

    const { result } = setup({ fresh: true }, null);

    await waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('refetches on demand', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut });
    const { result } = setup();
    await waitFor(() => expect(result.current.status).toBe('signedOut'));

    result.current.refetch();

    await waitFor(() => expect(requestsTo(fetchMock, 'GET /api/me')).toBe(2));
  });
});
