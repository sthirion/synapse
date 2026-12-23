import {
  can,
  type CopyPresentationResponse,
  type PresentationSummary,
  type WorkspaceSummary,
} from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';
import { useWorkspaceList, workspaceOptions } from '../hooks/useWorkspaceQueries';
import { ApiRequestError } from '../services/api';
import { presentationErrorKey } from '../services/presentationErrors';
import { copyPresentation } from '../services/presentations';
import { endSessionWhenUnauthenticated } from '../services/session';
import { isAccessChange } from '../services/workspaces';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';

interface CopyPresentationDialogProps {
  readonly open: boolean;
  readonly target: PresentationSummary;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onCopied: (response: CopyPresentationResponse, workspaceLabel: string) => void;
  /** The presentation is gone or the source changed: the list is stale. */
  readonly onStale: () => void;
}

/** Mounted afresh for every opening; asks for the workspaces again each time. */
export function CopyPresentationDialog({
  open,
  target,
  openerRef,
  onClose,
  onCopied,
  onStale,
}: CopyPresentationDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const labelOf = useWorkspaceLabel();
  const list = useWorkspaceList({ enabled: open, fresh: true });
  const [chosen, setChosen] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [targetName, setTargetName] = useState('');
  const groupRef = useRef<HTMLFieldSetElement>(null);
  const errorId = useId();

  // A cached list is not offered before the server answered for this opening.
  const loading = !list.isFetchedAfterMount || (list.isError && list.isFetching);
  // A failed fresh request is a load failure even over a cached list; a later failed refresh keeps
  // the choices that were already used.
  const failed = !loading && list.isError && (!list.data || !submitted);
  const options: WorkspaceSummary[] =
    loading || failed
      ? []
      : (list.data ?? []).filter(
          (item) => item.id !== workspace.id && can(item.role, 'content.edit', item.kind),
        );
  const hasOptions = options.length > 0;

  // The options arrive after the dialog opened: focus its first field then.
  useEffect(() => {
    const group = groupRef.current;
    if (!open || !hasOptions || !group || group.contains(document.activeElement)) return;
    group.querySelector('input')?.focus();
  }, [open, hasOptions]);

  /** `403`/`404` cannot tell the source from the target: ask what is left of the source. */
  async function checkSource(refused: ApiRequestError) {
    void list.refetch();
    try {
      const { workspace: source } = await queryClient.fetchQuery({
        ...workspaceOptions(workspace.id),
        staleTime: 0,
      });
      if (!can(source.role, 'content.edit', source.kind)) access.report(refused);
    } catch (error) {
      if (isAccessChange(error)) access.report(refused);
    }
  }

  const form = useFormSubmit<never, WorkspaceSummary>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'presentationErrors.rateLimited',
    validate: () => {
      const selected = options.find((item) => item.id === chosen);
      return selected ? { ok: true, body: selected } : { ok: false, fields: {} };
    },
    send: async (destination) => {
      setSubmitted(true);
      setTargetName(labelOf(destination));
      const response = await copyPresentation(workspace.id, target.id, destination.id);
      onClose();
      onCopied(response, labelOf(destination));
    },
    mapError: (error) => {
      const key = presentationErrorKey(error, 'copy');
      return key ? { fields: {}, form: key } : { fields: {} };
    },
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      if (error.code === 'presentation_not_found') onStale();
      else if (isAccessChange(error)) void checkSource(error);
    },
  });

  // Submitting without a choice has no request error: the form hook only counts the attempt.
  const unchosen =
    form.failedSubmits > 0 && !form.errors.form && !options.some((item) => item.id === chosen);
  const message = unchosen
    ? t('presentationErrors.chooseWorkspace')
    : form.errors.form
      ? t(form.errors.form, { workspace: targetName })
      : undefined;

  return (
    <ConfirmDialog
      open={open}
      variant="primary"
      title={t('presentations.copy.heading')}
      confirmLabel={t('presentations.copy.submit')}
      busyConfirmLabel={t('presentations.copy.submitting')}
      cancelLabel={t('presentations.copy.cancel')}
      pending={form.pending}
      confirmDisabled={!hasOptions}
      onSubmit={form.handleSubmit}
      onCancel={onClose}
      returnFocusRef={openerRef}
    >
      {loading ? (
        <p role="status" className="session-status">
          {t('presentations.copy.loading')}
        </p>
      ) : failed ? (
        <div>
          <p role="alert" className="form__error">
            {t('presentations.copy.loadError')}
          </p>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => void list.refetch()}
          >
            {t('presentations.copy.retry')}
          </button>
        </div>
      ) : hasOptions ? (
        <fieldset
          ref={groupRef}
          className="copy-targets"
          aria-describedby={message ? errorId : undefined}
        >
          <legend>{t('presentations.copy.legend')}</legend>
          {options.map((item) => (
            <label key={item.id} className="copy-targets__option">
              <input
                type="radio"
                name="targetWorkspaceId"
                value={item.id}
                checked={chosen === item.id}
                onChange={() => setChosen(item.id)}
              />
              <span className="text-wrap-anywhere">{labelOf(item)}</span>
              <span className="copy-targets__role">{t(`workspace.role.${item.role}`)}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p>{t('presentations.copy.none')}</p>
      )}
      <div id={errorId}>
        <FormAlert message={message} alertKey={form.failedSubmits} />
      </div>
    </ConfirmDialog>
  );
}
