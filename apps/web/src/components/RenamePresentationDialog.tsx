import {
  PRESENTATION_TITLE_MAX_LENGTH,
  codePointLength,
  presentationTitleSchema,
  versionConflictMeta,
  type PresentationSummary,
} from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit, type FieldMessages } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { ApiRequestError } from '../services/api';
import { isPresentationGone, presentationErrorKey } from '../services/presentationErrors';
import { renamePresentation } from '../services/presentations';
import { endSessionWhenUnauthenticated } from '../services/session';
import type { MessageKey } from '../services/validation';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';
import { TextField } from './TextField';

function titleProblem(value: string): MessageKey {
  const count = codePointLength(value.trim());
  if (count < 1) return 'presentations.rename.required';
  if (count > PRESENTATION_TITLE_MAX_LENGTH) return 'presentations.rename.tooLong';
  return 'presentations.rename.control';
}

interface RenamePresentationDialogProps {
  readonly open: boolean;
  readonly target: PresentationSummary;
  /** Version of the target in the current list data; absent when it left the list. */
  readonly listVersion: number | undefined;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onRenamed: (presentation: PresentationSummary) => void;
  /** The list is stale: after a conflict or a vanished presentation. */
  readonly onStale: () => void;
  readonly onGone: () => void;
}

/** Mounted afresh for every opening, so the title and errors start clean. */
export function RenamePresentationDialog({
  open,
  target,
  listVersion,
  openerRef,
  onClose,
  onRenamed,
  onStale,
  onGone,
}: RenamePresentationDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const [title, setTitle] = useState(target.title);
  const [conflictVersion, setConflictVersion] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Runs after the dialog focused the field.
  useEffect(() => {
    if (open) inputRef.current?.select();
  }, [open]);

  const form = useFormSubmit<'title', string>({
    fieldOrder: ['title'],
    fieldFallbacks: {},
    rateLimited: 'presentationErrors.generic',
    validate: () => {
      const parsed = presentationTitleSchema.safeParse(title);
      if (parsed.success) return { ok: true, body: parsed.data };
      const fields: FieldMessages<'title'> = { title: titleProblem(title) };
      return { ok: false, fields };
    },
    send: async (next) => {
      const version = conflictVersion ?? listVersion;
      // Nothing to compare with: shown as the generic failure, and nothing is sent.
      if (version === undefined) throw new Error('No version to rename with');
      const renamed = await renamePresentation(workspace.id, target.id, next, version);
      onClose();
      onRenamed(renamed);
    },
    mapError: (error) => {
      const key = presentationErrorKey(error, 'rename');
      if (!key) return { fields: {} };
      return key === 'presentationErrors.checkTitle'
        ? { fields: { title: key } }
        : { fields: {}, form: key };
    },
    onError: (error: ApiRequestError) => {
      endSessionWhenUnauthenticated(queryClient, error);
      access.report(error);
      if (isPresentationGone(error)) {
        onClose();
        onGone();
      } else if (error.code === 'version_conflict') {
        const meta = versionConflictMeta.safeParse(error.details?.[0]?.meta);
        setConflictVersion(meta.success ? meta.data.currentVersion : null);
        onStale();
      }
    },
  });

  return (
    <ConfirmDialog
      open={open}
      variant="primary"
      title={t('presentations.rename.heading')}
      confirmLabel={t('presentations.rename.submit')}
      busyConfirmLabel={t('presentations.rename.submitting')}
      cancelLabel={t('presentations.rename.cancel')}
      pending={form.pending}
      onSubmit={form.handleSubmit}
      onCancel={onClose}
      returnFocusRef={openerRef}
    >
      <TextField
        label={t('presentations.rename.label')}
        name="title"
        autoComplete="off"
        value={title}
        onChange={setTitle}
        hint={t('presentations.rename.hint')}
        error={form.errors.fields.title ? t(form.errors.fields.title) : undefined}
        errorKey={form.failedSubmits}
        inputRef={(element) => {
          inputRef.current = element;
          form.fieldRef('title')(element);
        }}
      />
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
    </ConfirmDialog>
  );
}
