import type { MemberSummary, TransferOwnershipRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type RefObject, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { useMembersQuery } from '../hooks/useWorkspaceQueries';
import type { ApiRequestError } from '../services/api';
import { endSessionWhenUnauthenticated } from '../services/session';
import {
  mapWorkspaceAccessError,
  reportAccessChangeOnce,
  transferOwnership,
} from '../services/workspaces';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';

type TransferField = 'userId';

function mapTransferError(error: ApiRequestError): FormErrors<TransferField> | undefined {
  if (error.status === 404 && error.code === 'member_not_found') {
    return { fields: {}, form: 'settings.transfer.memberGone' };
  }
  return mapWorkspaceAccessError(error);
}

interface TransferDialogProps {
  readonly target: MemberSummary | null;
  readonly onClose: () => void;
  readonly onTransferred: (name: string) => void;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
  readonly onMemberGone: () => void;
}

/** Mounted afresh for every opening (the section changes its `key`), so errors start empty. */
function TransferDialog({
  target,
  onClose,
  onTransferred,
  onMemberGone,
  openerRef,
}: TransferDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const name = target?.displayName ?? '';
  const form = useFormSubmit<TransferField, TransferOwnershipRequest>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'authErrors.rateLimited',
    validate: () =>
      target ? { ok: true, body: { userId: target.userId } } : { ok: false, fields: {} },
    send: async (body) => {
      const response = await transferOwnership(workspace.id, body);
      queryClient.setQueryData(QUERY_KEYS.workspace(workspace.id), response);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.members(workspace.id) });
      onClose();
      onTransferred(name);
    },
    mapError: mapTransferError,
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      if (error.status === 404 && error.code === 'member_not_found') onMemberGone();
      access.report(error);
    },
  });

  return (
    <ConfirmDialog
      open={target !== null}
      title={t('settings.transfer.dialogTitle', { name })}
      description={t('settings.transfer.dialogDescription', { name })}
      confirmLabel={t('settings.transfer.confirm')}
      busyConfirmLabel={t('settings.transfer.confirming')}
      cancelLabel={t('settings.transfer.cancel')}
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

interface WorkspaceTransferSectionProps {
  readonly onTransferred: (name: string) => void;
}

/** The owner picks another member and confirms the transfer in a dialog. */
export function WorkspaceTransferSection({ onTransferred }: WorkspaceTransferSectionProps) {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const members = useMembersQuery(workspace.id);
  const headingId = useId();
  const selectId = useId();
  const errorId = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const [chosenId, setChosenId] = useState('');
  const [chooseError, setChooseError] = useState(0);
  const [target, setTarget] = useState<MemberSummary | null>(null);
  const [openings, setOpenings] = useState(0);

  const { error: membersError, refetch } = members;
  const { report } = access;
  useEffect(() => {
    reportAccessChangeOnce(report, membersError);
  }, [membersError, report]);

  const candidates = (members.data ?? []).filter((member) => member.userId !== workspace.owner.id);

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const member = candidates.find((candidate) => candidate.userId === chosenId);
    if (!member) {
      setChooseError((count) => count + 1);
      selectRef.current?.focus();
      return;
    }
    setChooseError(0);
    setOpenings((count) => count + 1);
    setTarget(member);
  }

  let body;
  if (members.isPending) {
    body = (
      <p role="status" className="form__status">
        {t('settings.transfer.loading')}
      </p>
    );
  } else if (members.isError) {
    body = (
      <div>
        <p role="alert" className="form__error">
          {t('settings.transfer.loadError')}
        </p>
        <button type="button" className="button button--secondary" onClick={() => void refetch()}>
          {t('settings.transfer.retry')}
        </button>
      </div>
    );
  } else if (candidates.length === 0) {
    body = <p>{t('settings.transfer.none')}</p>;
  } else {
    body = (
      <form noValidate className="form" onSubmit={handleSubmit}>
        <label htmlFor={selectId}>{t('settings.transfer.selectLabel')}</label>
        <select
          ref={selectRef}
          id={selectId}
          className="form__select"
          value={chosenId}
          onChange={(event) => setChosenId(event.target.value)}
          aria-invalid={chooseError > 0 ? 'true' : undefined}
          aria-describedby={chooseError > 0 ? errorId : undefined}
        >
          <option value="">{t('settings.transfer.placeholder')}</option>
          {candidates.map((member) => (
            <option key={member.userId} value={member.userId}>
              {t('settings.transfer.option', { name: member.displayName, email: member.email })}
            </option>
          ))}
        </select>
        {chooseError > 0 ? (
          <p key={chooseError} id={errorId} role="alert" className="form__error">
            {t('settings.transfer.choose')}
          </p>
        ) : null}
        <button ref={openerRef} type="submit" className="button button--primary">
          {t('settings.transfer.submit')}
        </button>
      </form>
    );
  }

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.transfer.heading')}</h2>
      <p>{t('settings.transfer.explanation')}</p>
      {body}
      <TransferDialog
        key={openings}
        target={target}
        openerRef={openerRef}
        onClose={() => setTarget(null)}
        onTransferred={onTransferred}
        onMemberGone={() => {
          setChosenId('');
          void refetch();
        }}
      />
    </section>
  );
}
