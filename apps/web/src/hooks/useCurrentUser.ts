import { useQuery } from '@tanstack/react-query';
import type { MeResponse } from '@synapse/shared';
import { QUERY_KEYS } from '../constants/queryKeys';
import { fetchCurrentUser } from '../services/auth';

const SESSION_STALE_MS = 60_000;

export type CurrentUser = MeResponse['user'];

export type CurrentUserState =
  | { readonly status: 'loading' }
  | { readonly status: 'signedOut' }
  | { readonly status: 'error' }
  | { readonly status: 'signedIn'; readonly user: CurrentUser };

interface CurrentUserOptions {
  /** Ask the server again on mount and report `loading` until it answers, instead of trusting the cache. */
  readonly fresh?: boolean;
}

/** The session from `GET /api/me`: loading, signed in, signed out (401) or error. */
export function useCurrentUser({ fresh = false }: CurrentUserOptions = {}): CurrentUserState & {
  readonly refetch: () => void;
} {
  const query = useQuery({
    queryKey: QUERY_KEYS.me,
    queryFn: ({ signal }) => fetchCurrentUser(signal),
    retry: 1,
    staleTime: SESSION_STALE_MS,
    refetchOnMount: fresh ? 'always' : true,
  });
  const refetch = () => {
    void query.refetch();
  };
  if (fresh) {
    if (query.isFetching) return { status: 'loading', refetch };
    if (query.isError) return { status: 'error', refetch };
  }
  // A failed background refetch keeps the last answer, so data wins over the error.
  if (query.data === null) return { status: 'signedOut', refetch };
  if (query.data !== undefined) return { status: 'signedIn', user: query.data.user, refetch };
  if (query.isError) return { status: 'error', refetch };
  return { status: 'loading', refetch };
}
