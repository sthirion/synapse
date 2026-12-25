import {
  presentationNotReadyMeta,
  sessionAlreadyActiveMeta,
  type PresentationNotReadyMeta,
} from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { ApiRequestError } from '../services/api';
import { endSessionWhenUnauthenticated, isUnauthenticated } from '../services/session';
import { fetchActiveSessions, startSession, type ActiveSession } from '../services/sessions';
import type { MessageKey } from '../services/validation';
import { isAccessChange } from '../services/workspaces';
import { useCurrentUser } from './useCurrentUser';
import { useWorkspace, useWorkspaceAccess } from './useWorkspace';

export type PresentDialog =
  | {
      readonly kind: 'notReady';
      readonly presentationId: string;
      readonly slides: readonly PresentationNotReadyMeta[];
    }
  | { readonly kind: 'running'; readonly session: ActiveSession; readonly own: boolean };

export interface PresentState {
  readonly dialog: PresentDialog;
  readonly open: boolean;
  /** One per opening; keys the dialog so it starts clean. */
  readonly opening: number;
}

export interface Presenting {
  readonly id: string;
  readonly saving: boolean;
}

interface PresentOptions {
  /** A message to show, or `null` to clear the last one. */
  readonly onAlert: (key: MessageKey | null) => void;
  /** The presentation no longer exists. */
  readonly onGone?: () => void;
}

export const presenterPath = (workspaceId: string, sessionId: string) =>
  `/w/${encodeURIComponent(workspaceId)}/s/${encodeURIComponent(sessionId)}/present`;

/** "Present": starts a session and goes to it, or says why that is not possible. */
export function usePresent({ onAlert, onGone }: PresentOptions) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { workspace } = useWorkspace();
  const { report } = useWorkspaceAccess();
  const user = useCurrentUser();
  const [presenting, setPresenting] = useState<Presenting | null>(null);
  const [shown, setShown] = useState<PresentState | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const show = (dialog: PresentDialog) =>
    setShown((current) => ({ dialog, open: true, opening: (current?.opening ?? 0) + 1 }));
  const close = () => setShown((current) => current && { ...current, open: false });

  /** The redirect or the access notice; `false` for every other failure. */
  function refused(error: unknown): boolean {
    if (!(error instanceof ApiRequestError)) return false;
    if (!isUnauthenticated(error) && !isAccessChange(error as unknown)) return false;
    endSessionWhenUnauthenticated(queryClient, error);
    report(error);
    return true;
  }

  async function explainRunning(error: ApiRequestError) {
    const meta = sessionAlreadyActiveMeta.safeParse(error.details?.[0]?.meta);
    if (!meta.success) return onAlert('presentationErrors.generic');
    let sessions: ActiveSession[];
    try {
      sessions = await fetchActiveSessions(workspace.id);
    } catch (listError) {
      if (mountedRef.current && !refused(listError)) onAlert('presentationErrors.generic');
      return;
    }
    if (!mountedRef.current) return;
    const session = sessions.find((item) => item.id === meta.data.sessionId);
    if (!session) return onAlert('sessions.present.earlierEnded');
    const own = user.status === 'signedIn' && session.hostUserId === user.user.id;
    show({ kind: 'running', session, own });
  }

  async function fail(error: unknown, presentationId: string) {
    if (refused(error)) return;
    if (!(error instanceof ApiRequestError)) return onAlert('presentationErrors.generic');
    switch (error.code) {
      case 'presentation_empty':
        return onAlert('sessions.present.empty');
      case 'presentation_not_found':
        onAlert('presentationErrors.notFound');
        return onGone?.();
      case 'presentation_not_ready': {
        const slides = (error.details ?? []).flatMap((detail) => {
          const meta = presentationNotReadyMeta.safeParse(detail.meta);
          return meta.success ? [meta.data] : [];
        });
        if (slides.length === 0) return onAlert('presentationErrors.generic');
        return show({ kind: 'notReady', presentationId, slides });
      }
      case 'session_already_active':
        return explainRunning(error);
      default:
        return onAlert('presentationErrors.generic');
    }
  }

  /** `save` runs first and answers whether everything is saved; only then a session is started. */
  async function present(
    presentationId: string,
    button: HTMLButtonElement,
    save?: () => Promise<boolean>,
  ) {
    if (busyRef.current) return;
    busyRef.current = true;
    openerRef.current = button;
    onAlert(null);
    try {
      if (save) {
        setPresenting({ id: presentationId, saving: true });
        const saved = await save();
        if (!mountedRef.current) return;
        if (!saved) return onAlert('sessions.present.notSaved');
      }
      setPresenting({ id: presentationId, saving: false });
      try {
        const session = await startSession(workspace.id, presentationId);
        void queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.activeSessions(workspace.id),
        });
        if (mountedRef.current) void navigate(presenterPath(workspace.id, session.id));
      } catch (error) {
        if (mountedRef.current) await fail(error, presentationId);
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setPresenting(null);
    }
  }

  return { present, presenting, shown, close, openerRef };
}
