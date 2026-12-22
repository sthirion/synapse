import type { DeleteWorkspaceRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import type { ApiRequestError } from '../services/api';
import { clearLastWorkspaceId } from '../services/lastWorkspace';
import { endSessionWhenUnauthenticated } from '../services/session';
import { deleteWorkspace, mapWorkspaceAccessError } from '../services/workspaces';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';
import { TextField } from './TextField';

type DeleteField = 'confirmName';

function mapDeleteError(error: ApiRequestError): FormErrors<DeleteField> | undefined {
  if (error.code === 'confirmation_mismatch') {
    return { fields: { confirmName: 'settings.delete.mismatch' } };
  }
  return mapWorkspaceAccessError(error);
}

interface DeleteDialogProps {
  readonly open: boolean;
  readonly onCancel: () => void;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
}

/** Mounted afresh for every opening (the section changes its `key`), so the typed name starts empty. */
function DeleteDialog({ open, onCancel, openerRef }: DeleteDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const [typed, setTyped] = useState('');
  const form = useFormSubmit<DeleteField, DeleteWorkspaceRequest>({
    fieldOrder: ['confirmName'],
    fieldFallbacks: { confirmName: 'settings.delete.mismatch' },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const confirmName = typed.trim();
      // The server compares exactly (case and inner spaces count): so does the client.
      return confirmName === workspace.name
        ? { ok: true, body: { confirmName } }
        : { ok: false, fields: { confirmName: 'settings.delete.mismatch' } };
    },
    send: async (body) => {
      await deleteWorkspace(workspace.id, body);
      clearLastWorkspaceId(workspace.id);
      // Leave the workspace before its cache entries go, or the layout would request it again.
      await navigate('/w', { replace: true });
      queryClient.removeQueries({ queryKey: QUERY_KEYS.workspace(workspace.id) });
      queryClient.removeQueries({ queryKey: QUERY_KEYS.members(workspace.id) });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
    },
    mapError: mapDeleteError,
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      access.report(error);
    },
  });
  const fieldError = form.errors.fields.confirmName;

  return (
    <ConfirmDialog
      open={open}
      title={t('settings.delete.dialogTitle')}
      description={t('settings.delete.dialogDescription')}
      confirmLabel={t('settings.delete.confirm')}
      busyConfirmLabel={t('settings.delete.confirming')}
      cancelLabel={t('settings.delete.cancel')}
      pending={form.pending}
      onSubmit={form.handleSubmit}
      onCancel={onCancel}
      returnFocusRef={openerRef}
    >
      <TextField
        label={t('settings.delete.confirmLabel', { name: workspace.name })}
        name="confirmName"
        autoComplete="off"
        value={typed}
        onChange={setTyped}
        error={fieldError ? t(fieldError) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('confirmName')}
      />
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
    </ConfirmDialog>
  );
}

/** The owner deletes the workspace after typing its name. */
export function WorkspaceDeleteSection() {
  const { t } = useTranslation();
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const [openings, setOpenings] = useState(0);
  const openerRef = useRef<HTMLButtonElement>(null);

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.delete.heading')}</h2>
      <p>{t('settings.delete.explanation')}</p>
      <button
        ref={openerRef}
        type="button"
        className="button button--danger"
        onClick={() => {
          setOpenings((count) => count + 1);
          setOpen(true);
        }}
      >
        {t('settings.delete.open')}
      </button>
      <DeleteDialog
        key={openings}
        open={open}
        onCancel={() => setOpen(false)}
        openerRef={openerRef}
      />
    </section>
  );
}
