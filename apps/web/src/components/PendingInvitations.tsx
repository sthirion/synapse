import type { InvitationSummary } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { useInvitationsQuery } from '../hooks/useWorkspaceQueries';
import { ApiRequestError } from '../services/api';
import { resendInvitation, revokeInvitation } from '../services/invitations';
import { endSessionWhenUnauthenticated, isUnauthenticated } from '../services/session';
import {
  isAccessChange,
  mapWorkspaceAccessError,
  reportAccessChangeOnce,
} from '../services/workspaces';
import type { MessageKey } from '../services/validation';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';
import { InviteForm } from './InviteForm';
import { SessionError, SessionLoading } from './SessionStatus';

function isGone(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.status === 404 &&
    error.code === 'invitation_not_found'
  );
}

interface RevokeDialogProps {
  readonly target: InvitationSummary | null;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onRevoked: (invitation: InvitationSummary) => void;
}

/** Mounted afresh for every opening (the section changes its `key`), so errors start empty. */
function RevokeDialog({ target, openerRef, onClose, onRevoked }: RevokeDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const email = target?.email ?? '';
  const form = useFormSubmit<never, InvitationSummary>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'authErrors.rateLimited',
    validate: () => (target ? { ok: true, body: target } : { ok: false, fields: {} }),
    send: async (invitation) => {
      await revokeInvitation(workspace.id, invitation.id);
      queryClient.setQueryData<{ invitations: InvitationSummary[] }>(
        QUERY_KEYS.invitations(workspace.id),
        (data) =>
          data && { invitations: data.invitations.filter((item) => item.id !== invitation.id) },
      );
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.invitations(workspace.id) });
      onClose();
      onRevoked(invitation);
    },
    mapError: (error): FormErrors<never> | undefined =>
      isGone(error) ? { fields: {}, form: 'members.pending.gone' } : mapWorkspaceAccessError(error),
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      if (isGone(error)) {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.invitations(workspace.id) });
      }
      access.report(error);
    },
  });

  return (
    <ConfirmDialog
      open={target !== null}
      title={t('members.pending.dialogTitle', { email })}
      description={t('members.pending.dialogDescription', { email })}
      confirmLabel={t('members.pending.confirm')}
      busyConfirmLabel={t('members.pending.confirming')}
      cancelLabel={t('members.pending.cancel')}
      pending={form.pending}
      onSubmit={form.handleSubmit}
      onCancel={onClose}
      returnFocusRef={openerRef}
    >
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
    </ConfirmDialog>
  );
}

interface InvitationRowProps {
  readonly invitation: InvitationSummary;
  readonly busy: boolean;
  readonly onResend: (invitation: InvitationSummary) => void;
  readonly onRevoke: (invitation: InvitationSummary, opener: HTMLElement) => void;
}

function InvitationRow({ invitation, busy, onResend, onRevoke }: InvitationRowProps) {
  const { t } = useTranslation();
  return (
    <li className="member-row">
      <div className="member-row__info">
        <p className="member-row__name text-wrap-anywhere">{invitation.email}</p>
        <p className="member-row__detail">{t(`workspace.role.${invitation.role}`)}</p>
        <p className="member-row__detail">
          {invitation.invitedBy
            ? t('members.pending.invitedBy', { name: invitation.invitedBy.displayName })
            : t('members.pending.invitedByFormer')}
        </p>
        <p className="member-row__detail">
          {t('members.pending.expires', { date: new Date(invitation.expiresAt) })}
        </p>
      </div>
      <div className="member-row__controls">
        <button
          type="button"
          className="button button--secondary"
          aria-label={t('members.pending.resendLabel', { email: invitation.email })}
          aria-disabled={busy ? 'true' : undefined}
          onClick={() => onResend(invitation)}
        >
          {t('members.pending.resend')}
        </button>
        <button
          type="button"
          className="button button--danger"
          aria-label={t('members.pending.revokeLabel', { email: invitation.email })}
          onClick={(event) => onRevoke(invitation, event.currentTarget)}
        >
          {t('members.pending.revoke')}
        </button>
      </div>
    </li>
  );
}

interface PendingInvitationsProps {
  /** Announces a success in the page's status region. */
  readonly announce: (message: string) => void;
}

/** The invite form and the pending invitations; owners and admins only (the page decides). */
export function PendingInvitations({ announce }: PendingInvitationsProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const invitations = useInvitationsQuery(workspace.id, true);
  const [target, setTarget] = useState<InvitationSummary | null>(null);
  const [openings, setOpenings] = useState(0);
  const [problem, setProblem] = useState<{ key: MessageKey; n: number } | null>(null);
  const [resending, setResending] = useState(false);
  const resendingRef = useRef(false);
  const [focusRequests, setFocusRequests] = useState(0);

  const { error, refetch } = invitations;
  const { report } = access;
  useEffect(() => {
    reportAccessChangeOnce(report, error);
  }, [error, report]);

  // This section is an ancestor of the dialog, so this effect runs after the dialog's own focus return:
  // the heading wins, which is right because the revoked row (the opener) is gone.
  useEffect(() => {
    if (focusRequests > 0) headingRef.current?.focus();
  }, [focusRequests]);

  async function handleResend(invitation: InvitationSummary) {
    if (resendingRef.current) return;
    resendingRef.current = true;
    setResending(true);
    setProblem(null);
    try {
      await resendInvitation(workspace.id, invitation.id);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.invitations(workspace.id) });
      announce(t('members.pending.resent', { email: invitation.email }));
    } catch (failure) {
      if (!(failure instanceof ApiRequestError)) {
        setProblem((current) => ({ key: 'authErrors.generic', n: (current?.n ?? 0) + 1 }));
        return;
      }
      endSessionWhenUnauthenticated(queryClient, failure);
      access.report(failure);
      const limited = failure.status === 429 || failure.code === 'rate_limited';
      if (isAccessChange(failure) || isUnauthenticated(failure)) return;
      let key: MessageKey = 'authErrors.generic';
      if (isGone(failure)) {
        key = 'members.pending.gone';
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.invitations(workspace.id) });
      } else if (limited) {
        key = 'members.invite.rateLimited';
      }
      setProblem((current) => ({ key, n: (current?.n ?? 0) + 1 }));
    } finally {
      resendingRef.current = false;
      setResending(false);
    }
  }

  let list;
  if (invitations.isPending) {
    list = <SessionLoading message={t('members.pending.loading')} />;
  } else if (invitations.isError) {
    list = (
      <SessionError
        message={t('members.pending.loadError')}
        retryLabel={t('members.pending.retry')}
        onRetry={() => void refetch()}
      />
    );
  } else if (invitations.data.length === 0) {
    list = <p>{t('members.pending.empty')}</p>;
  } else {
    list = (
      <ul className="member-list">
        {invitations.data.map((invitation) => (
          <InvitationRow
            key={invitation.id}
            invitation={invitation}
            busy={resending}
            onResend={(item) => void handleResend(item)}
            onRevoke={(item, opener) => {
              openerRef.current = opener;
              setOpenings((count) => count + 1);
              setTarget(item);
            }}
          />
        ))}
      </ul>
    );
  }

  return (
    <>
      <section className="account-section" aria-labelledby={`${headingId}-invite`}>
        <h2 id={`${headingId}-invite`}>{t('members.invite.heading')}</h2>
        <InviteForm onInvited={(email) => announce(t('members.invite.sent', { email }))} />
      </section>
      <section className="account-section" aria-labelledby={headingId}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1}>
          {t('members.pending.heading')}
        </h2>
        {problem ? <FormAlert message={t(problem.key)} alertKey={problem.n} /> : null}
        {list}
        <RevokeDialog
          key={openings}
          target={target}
          openerRef={openerRef}
          onClose={() => setTarget(null)}
          onRevoked={(invitation) => {
            setProblem(null);
            announce(t('members.pending.revoked', { email: invitation.email }));
            setFocusRequests((count) => count + 1);
          }}
        />
      </section>
    </>
  );
}
