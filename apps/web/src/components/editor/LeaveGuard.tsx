import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import { QUERY_KEYS } from '../../constants/queryKeys';
import type { EditorStore } from '../../services/editorStore';
import { ConfirmDialog } from '../ConfirmDialog';

/** How long leaving waits for the queue to empty before it asks. */
export const LEAVE_WAIT_MS = 2000;

/** In-app navigation with unsent changes: save first, ask only when that does not work out. */
export function LeaveGuard({ store }: { readonly store: EditorStore }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname &&
      store.getSnapshot().pending &&
      // The redirect after a `401` and signing out are never held back.
      store.getSnapshot().stop?.kind !== 'session' &&
      !nextLocation.pathname.startsWith('/signin') &&
      queryClient.getQueryData(QUERY_KEYS.me) !== null,
  );
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });
  const blocked = blocker.state === 'blocked';

  useEffect(() => {
    if (!blocked) return;
    let done = false;
    const check = () => {
      if (done) return;
      const { pending, status } = store.getSnapshot();
      if (!pending) {
        done = true;
        blockerRef.current.proceed?.();
      } else if (status === 'notSaved') {
        done = true;
        setAsking(true);
      }
    };
    const unsubscribe = store.subscribe(check);
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      setAsking(true);
    }, LEAVE_WAIT_MS);
    store.flush();
    check();
    return () => {
      done = true;
      unsubscribe();
      clearTimeout(timer);
      setAsking(false);
    };
  }, [blocked, store]);

  return (
    <ConfirmDialog
      open={asking && blocked}
      title={t('editor.leave.title')}
      confirmLabel={t('editor.leave.confirm')}
      busyConfirmLabel={t('editor.leave.confirm')}
      cancelLabel={t('editor.leave.cancel')}
      pending={false}
      onSubmit={(event) => {
        event.preventDefault();
        store.dispose();
        blocker.proceed?.();
      }}
      onCancel={() => blocker.reset?.()}
    />
  );
}
