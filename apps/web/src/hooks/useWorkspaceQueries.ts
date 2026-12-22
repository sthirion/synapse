import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { QUERY_KEYS } from '../constants/queryKeys';
import { ApiRequestError } from '../services/api';
import { fetchInvitationPreview, fetchInvitations } from '../services/invitations';
import { endSessionWhenUnauthenticated } from '../services/session';
import {
  fetchMembers,
  fetchWorkspace,
  fetchWorkspaces,
  isAccessChange,
} from '../services/workspaces';

/** A `401` on a workspace call ends the session; `RequireAuth` then sends the host to sign-in. */
function useEndSessionOnUnauthenticated(error: unknown) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (error instanceof ApiRequestError) endSessionWhenUnauthenticated(queryClient, error);
  }, [error, queryClient]);
}

// Failures are shown with a "Try again" button; automatic retries would only delay them.
const workspaceListOptions = queryOptions({
  queryKey: QUERY_KEYS.workspaces,
  queryFn: ({ signal }) => fetchWorkspaces(signal),
  select: (data) => data.workspaces,
  retry: false,
});

export function workspaceOptions(id: string) {
  return queryOptions({
    queryKey: QUERY_KEYS.workspace(id),
    queryFn: ({ signal }) => fetchWorkspace(id, signal),
    select: (data) => data.workspace,
    retry: false,
  });
}

/** `GET /api/workspaces`. `fresh` asks the server again on mount instead of trusting the cache. */
export function useWorkspaceList({
  enabled,
  fresh = false,
}: {
  enabled: boolean;
  fresh?: boolean;
}) {
  const query = useQuery({
    ...workspaceListOptions,
    enabled,
    ...(fresh ? { refetchOnMount: 'always' as const } : {}),
  });
  useEndSessionOnUnauthenticated(query.error);
  return query;
}

/** `GET /api/workspaces/:id`; the layout is the only caller that fetches. */
export function useWorkspaceQuery(id: string) {
  const query = useQuery(workspaceOptions(id));
  useEndSessionOnUnauthenticated(query.error);
  return query;
}

/** Reads `['workspace', id]` without ever requesting it (the layout owns the request). */
export function useWorkspaceFromCache(id: string | undefined) {
  return useQuery({ ...workspaceOptions(id ?? ''), enabled: false }).data;
}

export function useMembersQuery(id: string) {
  const query = useQuery({
    queryKey: QUERY_KEYS.members(id),
    queryFn: ({ signal }) => fetchMembers(id, signal),
    select: (data) => data.members,
    retry: false,
    // A refused list is not asked again by a remount (an access change remounts the page); other errors are.
    retryOnMount: (query) => !isAccessChange(query.state.error),
  });
  useEndSessionOnUnauthenticated(query.error);
  return query;
}

/** `GET /api/workspaces/:id/invitations`; only owners and admins may ask (the caller decides with `enabled`). */
export function useInvitationsQuery(id: string, enabled: boolean) {
  const query = useQuery({
    queryKey: QUERY_KEYS.invitations(id),
    queryFn: ({ signal }) => fetchInvitations(id, signal),
    select: (data) => data.invitations,
    retry: false,
    retryOnMount: (query) => !isAccessChange(query.state.error),
    enabled,
  });
  useEndSessionOnUnauthenticated(query.error);
  return query;
}

/** `GET /api/invitations/:token`: public, so a `401` is not special and a `404` is not retried. */
export function useInvitationPreviewQuery(token: string, enabled: boolean) {
  return useQuery({
    queryKey: QUERY_KEYS.invitation(token),
    queryFn: ({ signal }) => fetchInvitationPreview(token, signal),
    retry: false,
    enabled,
  });
}
