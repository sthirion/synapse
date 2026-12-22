import type { DeleteAccountRequest, DeletionCheckResponse } from '@synapse/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type SubmitEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { ApiRequestError } from '../services/api';
import { deleteAccount, fetchDeletionCheck } from '../services/auth';
import {
  endSessionWhenUnauthenticated,
  isUnauthenticated,
  mapUnauthenticated,
} from '../services/session';
import { validateExistingPassword } from '../services/validation';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';
import { PasswordField } from './PasswordField';

function mapDeleteError(error: ApiRequestError): FormErrors<'password'> | undefined {
  if (error.code === 'invalid_current_password') {
    return { fields: { password: 'account.passwordIncorrect' } };
  }
  if (error.code === 'owns_shared_workspaces') {
    return { fields: {}, form: 'account.delete.nowBlocked' };
  }
  return mapUnauthenticated(error);
}

type DeletionCheckData = DeletionCheckResponse;

function BlockingWorkspaces({
  workspaces,
}: {
  readonly workspaces: DeletionCheckData['blocking'];
}) {
  const { t } = useTranslation();
  const headingId = useId();
  if (workspaces.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="account-delete__section">
      <h3 id={headingId}>{t('account.delete.blockingHeading')}</h3>
      <p>{t('account.delete.blockingExplanation')}</p>
      <ul className="account-delete__list">
        {workspaces.map((workspace) => (
          <li key={workspace.id}>
            <span className="account-delete__workspace-name">{workspace.name}</span>{' '}
            <span>{t('account.delete.memberCount', { count: workspace.memberCount })}</span>{' '}
            <Link
              to={`/w/${workspace.id}/settings`}
              aria-label={t('account.delete.settingsLink', { name: workspace.name })}
            >
              {t('account.delete.settingsLabel')}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DeletedWithAccount({
  workspaces,
}: {
  readonly workspaces: DeletionCheckData['deletedWithAccount'];
}) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <>
      {workspaces.length > 0 ? (
        <section aria-labelledby={headingId} className="account-delete__section">
          <h3 id={headingId}>{t('account.delete.deletedHeading')}</h3>
          <ul className="account-delete__list">
            {workspaces.map((workspace) => (
              <li key={workspace.id}>
                <span className="account-delete__workspace-name">{workspace.name}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p>{t('account.delete.personalDeleted')}</p>
    </>
  );
}

interface DeleteAccountDialogProps {
  readonly open: boolean;
  /** Counts the openings; the check is keyed by it. */
  readonly opening: number;
  readonly onCancel: () => void;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
}

/** Mounted afresh for every opening (the section changes its `key`), so the password and errors start empty. */
function DeleteAccountDialog({ open, opening, onCancel, openerRef }: DeleteAccountDialogProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const passwordRef = useRef<HTMLInputElement | null>(null);
  // Every opening has its own key and the entry is dropped when unused: the check is never reused.
  const check = useQuery({
    queryKey: QUERY_KEYS.deletionCheck(opening),
    queryFn: ({ signal }) => fetchDeletionCheck(signal),
    enabled: open,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const { refetch } = check;
  const checkError = check.error instanceof ApiRequestError ? check.error : null;
  const sessionEnded = checkError !== null && isUnauthenticated(checkError);
  useEffect(() => {
    if (checkError) endSessionWhenUnauthenticated(queryClient, checkError);
  }, [checkError, queryClient]);
  const canConfirm =
    check.data !== undefined &&
    !check.isFetching &&
    !check.isError &&
    check.data.blocking.length === 0;
  const form = useFormSubmit<'password', DeleteAccountRequest>({
    fieldOrder: ['password'],
    fieldFallbacks: { password: 'authErrors.passwordInvalid' },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const result = validateExistingPassword(password);
      return result.ok
        ? { ok: true, body: { password: result.value } }
        : { ok: false, fields: { password: result.message } };
    },
    send: async (body) => {
      await deleteAccount(body);
      // Leave the page before the cache turns signed out, or RequireAuth would redirect to /signin.
      await navigate('/', { replace: true, state: { accountDeleted: true } });
      await queryClient.cancelQueries({ queryKey: QUERY_KEYS.me });
      queryClient.clear();
      queryClient.setQueryData(QUERY_KEYS.me, null);
    },
    mapError: mapDeleteError,
    onError: (error) => {
      if (error.code === 'invalid_current_password') setPassword('');
      if (error.code === 'owns_shared_workspaces') void refetch();
      endSessionWhenUnauthenticated(queryClient, error);
    },
  });
  const passwordError = form.errors.fields.password;
  const passwordField = form.fieldRef('password');

  // The confirm button turned disabled under the focus (after a 409): keep focus inside the dialog.
  // A layout effect runs before the browser may move a disabled focused element's focus to <body>;
  // focus that already left the dialog (body, null) is pulled back as well. Only the change from
  // confirmable to not confirmable counts, so focus never moves when a check merely settles.
  const wasConfirmable = useRef(false);
  useLayoutEffect(() => {
    const turnedDisabled = wasConfirmable.current && !canConfirm;
    wasConfirmable.current = canConfirm;
    if (!turnedDisabled) return;
    const field = passwordRef.current;
    const active = document.activeElement;
    const insideDialog = active !== null && field?.closest('dialog')?.contains(active) === true;
    const disabledButton = active instanceof HTMLButtonElement && active.disabled;
    if (!insideDialog || disabledButton) field?.focus();
  }, [canConfirm]);

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    // Implicit submission (Enter in the field) ignores `disabled` in some browsers: check again here.
    if (!canConfirm) {
      event.preventDefault();
      return;
    }
    form.handleSubmit(event);
  }

  return (
    <ConfirmDialog
      open={open}
      title={t('account.delete.dialogTitle')}
      description={t('account.delete.dialogDescription')}
      confirmLabel={t('account.delete.confirm')}
      busyConfirmLabel={t('account.delete.confirming')}
      cancelLabel={t('account.delete.cancel')}
      pending={form.pending}
      confirmDisabled={!canConfirm}
      onSubmit={handleSubmit}
      onCancel={onCancel}
      returnFocusRef={openerRef}
    >
      <PasswordField
        mode="current"
        label={t('account.delete.passwordLabel')}
        name="password"
        value={password}
        onChange={setPassword}
        error={passwordError ? t(passwordError) : undefined}
        errorKey={form.failedSubmits}
        inputRef={(element) => {
          passwordRef.current = element;
          passwordField(element);
        }}
      />
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
      {check.isFetching ? (
        <p role="status" className="form__hint">
          {t('account.delete.checking')}
        </p>
      ) : null}
      {check.isError && !check.isFetching && !sessionEnded ? (
        <div>
          <FormAlert message={t('account.delete.checkFailed')} alertKey={check.errorUpdateCount} />
          <button type="button" className="button button--secondary" onClick={() => void refetch()}>
            {t('account.delete.retryCheck')}
          </button>
        </div>
      ) : null}
      {check.data ? (
        <>
          <BlockingWorkspaces workspaces={check.data.blocking} />
          <DeletedWithAccount workspaces={check.data.deletedWithAccount} />
        </>
      ) : null}
    </ConfirmDialog>
  );
}

export function DeleteAccountSection() {
  const { t } = useTranslation();
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const [openings, setOpenings] = useState(0);
  const openerRef = useRef<HTMLButtonElement>(null);

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('account.delete.heading')}</h2>
      <p>{t('account.delete.explanation')}</p>
      <button
        ref={openerRef}
        type="button"
        className="button button--danger"
        onClick={() => {
          setOpenings((count) => count + 1);
          setOpen(true);
        }}
      >
        {t('account.delete.open')}
      </button>
      <DeleteAccountDialog
        key={openings}
        opening={openings}
        open={open}
        onCancel={() => setOpen(false)}
        openerRef={openerRef}
      />
    </section>
  );
}
