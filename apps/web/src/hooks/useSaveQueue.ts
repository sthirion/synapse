import type { PresentationDetail } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { QUERY_KEYS } from '../constants/queryKeys';
import { EditorStore } from '../services/editorStore';
import { endSessionWhenUnauthenticated } from '../services/session';
import { slideEditors } from '../slides/registry';
import { useWorkspaceAccess } from './useWorkspace';

/**
 * The editor's save queue for one presentation, wired to the page: `beforeunload` while something is
 * unsent, sending at once when the page is hidden and retrying at once when the browser is online.
 */
export function useSaveQueue(workspaceId: string, initial: PresentationDetail) {
  const queryClient = useQueryClient();
  const { report } = useWorkspaceAccess();
  const reportRef = useRef(report);
  useEffect(() => {
    reportRef.current = report;
  }, [report]);

  const [store] = useState(
    () =>
      new EditorStore(initial, {
        workspaceId,
        presentationId: initial.id,
        configLimits: (type) => slideEditors.get(type)?.fields ?? {},
        titleLabels: (type) => slideEditors.get(type)?.titleLabels,
        onAccessError: (error) => {
          endSessionWhenUnauthenticated(queryClient, error);
          reportRef.current(error);
        },
        onLateAnswer: () =>
          void queryClient.invalidateQueries({
            queryKey: QUERY_KEYS.presentations(workspaceId),
          }),
      }),
  );
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') store.flush();
    };
    const onOnline = () => store.online();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      store.dispose();
    };
  }, [store]);

  const { pending } = state;
  useEffect(() => {
    if (!pending) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers ask only when a value is set.
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [pending]);

  return { store, state };
}
