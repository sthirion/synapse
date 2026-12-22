import type { DeleteAccountRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import type { ApiRequestError } from '../services/api';
import { deleteAccount } from '../services/auth';
import { endSessionWhenUnauthenticated, mapUnauthenticated } from '../services/session';
import { validateExistingPassword } from '../services/validation';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';
import { PasswordField } from './PasswordField';

function mapDeleteError(error: ApiRequestError): FormErrors<'password'> | undefined {
  if (error.code === 'invalid_current_password') {
    return { fields: { password: 'account.passwordIncorrect' } };
  }
  return mapUnauthenticated(error);
}

interface DeleteAccountDialogProps {
  readonly open: boolean;
  readonly onCancel: () => void;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
}

/** Mounted afresh for every opening (the section changes its `key`), so the password and errors start empty. */
function DeleteAccountDialog({ open, onCancel, openerRef }: DeleteAccountDialogProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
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
      endSessionWhenUnauthenticated(queryClient, error);
    },
  });
  const passwordError = form.errors.fields.password;

  return (
    <ConfirmDialog
      open={open}
      title={t('account.delete.dialogTitle')}
      description={t('account.delete.dialogDescription')}
      confirmLabel={t('account.delete.confirm')}
      busyConfirmLabel={t('account.delete.confirming')}
      cancelLabel={t('account.delete.cancel')}
      pending={form.pending}
      onSubmit={form.handleSubmit}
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
        inputRef={form.fieldRef('password')}
      />
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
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
        open={open}
        onCancel={() => setOpen(false)}
        openerRef={openerRef}
      />
    </section>
  );
}
