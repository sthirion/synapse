import { useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { ApiRequestError } from '../services/api';
import { clearLastWorkspaceId } from '../services/lastWorkspace';
import { endSessionWhenUnauthenticated } from '../services/session';
import { leaveWorkspace, mapWorkspaceAccessError } from '../services/workspaces';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';

function isOwnerCannotLeave(error: unknown): boolean {
  return (
    error instanceof ApiRequestError && error.status === 409 && error.code === 'owner_cannot_leave'
  );
}

interface LeaveDialogProps {
  readonly open: boolean;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly onBecameOwner: () => void;
}

/** Mounted afresh for every opening (the section changes its `key`), so errors start empty. */
function LeaveDialog({ open, openerRef, onClose, onBecameOwner }: LeaveDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const name = useWorkspaceLabel()(workspace);
  // Set once the server accepted: the dialog is still mounted until the navigation renders.
  const left = useRef(false);
  const form = useFormSubmit<never, string>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'authErrors.rateLimited',
    validate: () => (left.current ? { ok: false, fields: {} } : { ok: true, body: workspace.id }),
    send: async (id) => {
      await leaveWorkspace(id);
      left.current = true;
      clearLastWorkspaceId(id);
      // Leave the workspace before its cache entries go, or the layout would request it again
      // and read the answer as an access change.
      await navigate('/w', { replace: true });
      queryClient.removeQueries({ queryKey: QUERY_KEYS.workspace(id) });
      queryClient.removeQueries({ queryKey: QUERY_KEYS.members(id) });
      queryClient.removeQueries({ queryKey: QUERY_KEYS.invitations(id) });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
    },
    mapError: (error): FormErrors<never> | undefined => mapWorkspaceAccessError(error),
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      if (isOwnerCannotLeave(error)) {
        onClose();
        onBecameOwner();
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspace(workspace.id) });
      }
      access.report(error);
    },
  });

  return (
    <ConfirmDialog
      open={open}
      title={t('members.leave.dialogTitle', { name })}
      description={t('members.leave.dialogDescription', { name })}
      confirmLabel={t('members.leave.confirm')}
      busyConfirmLabel={t('members.leave.confirming')}
      cancelLabel={t('members.leave.cancel')}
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

/** Non-owners can leave; the owner is told to transfer ownership or delete the workspace instead. */
export function LeaveSection() {
  const { t } = useTranslation();
  const { workspace, can } = useWorkspace();
  const headingId = useId();
  const openerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [openings, setOpenings] = useState(0);
  // The server says the caller owns the workspace now, before the refetch brings the new role.
  const [becameOwner, setBecameOwner] = useState(false);
  const canLeave = can('workspace.leave') && !becameOwner;
  // The opener and the dialog vanish together: focus moves to the explanation that replaces them.
  const ownerTextRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (becameOwner) ownerTextRef.current?.focus();
  }, [becameOwner]);

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('members.leave.open')}</h2>
      {canLeave ? (
        <>
          <button
            ref={openerRef}
            type="button"
            className="button button--danger"
            onClick={() => {
              setOpenings((count) => count + 1);
              setOpen(true);
            }}
          >
            {t('members.leave.open')}
          </button>
          <LeaveDialog
            key={openings}
            open={open}
            openerRef={openerRef}
            onClose={() => setOpen(false)}
            onBecameOwner={() => setBecameOwner(true)}
          />
        </>
      ) : (
        <p ref={ownerTextRef} tabIndex={-1}>
          {t('members.leave.ownerText')}{' '}
          <Link to={`/w/${workspace.id}/settings`}>{t('members.leave.ownerLink')}</Link>
        </p>
      )}
    </section>
  );
}
