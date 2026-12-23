import type { PresentationSummary } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { presentationErrorKey } from '../services/presentationErrors';
import { deletePresentation } from '../services/presentations';
import { endSessionWhenUnauthenticated } from '../services/session';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';

interface DeletePresentationDialogProps {
  readonly open: boolean;
  readonly target: PresentationSummary;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onDeleted: (presentation: PresentationSummary) => void;
  /** Gone or restored meanwhile: the dialog closes and the page says why. */
  readonly onRefused: (error: unknown) => void;
}

export function DeletePresentationDialog({
  open,
  target,
  openerRef,
  onClose,
  onDeleted,
  onRefused,
}: DeletePresentationDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const form = useFormSubmit<never, PresentationSummary>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'presentationErrors.generic',
    validate: () => ({ ok: true, body: target }),
    send: async (presentation) => {
      await deletePresentation(workspace.id, presentation.id);
      onClose();
      onDeleted(presentation);
    },
    mapError: (error) => {
      const key = presentationErrorKey(error, 'delete');
      return key ? { fields: {}, form: key } : { fields: {} };
    },
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      access.report(error);
      if (error.code === 'presentation_not_found' || error.code === 'not_archived') {
        onClose();
        onRefused(error);
      }
    },
  });

  return (
    <ConfirmDialog
      open={open}
      title={t('presentations.delete.heading', { title: target.title })}
      description={t('presentations.delete.description')}
      confirmLabel={t('presentations.delete.confirm')}
      busyConfirmLabel={t('presentations.delete.confirming')}
      cancelLabel={t('presentations.delete.cancel')}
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
