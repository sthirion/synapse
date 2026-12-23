import type { PresentationListResponse, PresentationSummary } from '@synapse/shared';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { QUERY_KEYS, type PresentationListKey } from '../constants/queryKeys';
import { ApiRequestError } from '../services/api';
import { fetchPresentations } from '../services/presentations';
import { endSessionWhenUnauthenticated } from '../services/session';
import { isAccessChange, reportAccessChangeOnce } from '../services/workspaces';
import { useWorkspaceAccess } from './useWorkspace';

export type PresentationPages = InfiniteData<PresentationListResponse, string | null>;

/** Loaded cards in server order; a card that moved between two page requests is shown once. */
export function presentationsOf(data: PresentationPages | undefined): PresentationSummary[] {
  const seen = new Map<string, PresentationSummary>();
  for (const page of data?.pages ?? []) {
    for (const item of page.presentations) if (!seen.has(item.id)) seen.set(item.id, item);
  }
  return [...seen.values()];
}

/** The library or archive list, page by page; refused calls are reported to the layout. */
export function usePresentationList(workspaceId: string, list: PresentationListKey) {
  const queryClient = useQueryClient();
  const { report } = useWorkspaceAccess();
  const query = useInfiniteQuery({
    queryKey: QUERY_KEYS.presentationList(workspaceId, list),
    queryFn: ({ pageParam, signal }) =>
      fetchPresentations(
        workspaceId,
        { ...list, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
    // An access change remounts the content: a refused list must not be asked again by that.
    refetchOnMount: (current) => !isAccessChange(current.state.error),
    retryOnMount: (current) => !isAccessChange(current.state.error),
  });

  const { error, data } = query;
  useEffect(() => {
    if (error instanceof ApiRequestError) endSessionWhenUnauthenticated(queryClient, error);
    reportAccessChangeOnce(report, error);
  }, [error, queryClient, report]);

  const items = useMemo(() => presentationsOf(data), [data]);
  return { query, items };
}
