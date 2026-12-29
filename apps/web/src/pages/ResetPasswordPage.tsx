import type { ResetPasswordRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { PasswordField } from '../components/PasswordField';
import { SubmitButton } from '../components/SubmitButton';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit } from '../hooks/useFormSubmit';
import type { ApiRequestError } from '../services/api';
import { RESET_CALLBACK, resetPassword, signOut } from '../services/auth';
import { mapPasswordRejection } from '../services/passwordRejection';
import { isUsableResetToken, validateNewPassword } from '../services/validation';

type ResetField = 'newPassword';

const FIELD_ORDER: readonly ResetField[] = ['newPassword'];

/** The server no longer accepts the token: unknown, used or expired. */
function isTokenRefused(error: ApiRequestError): boolean {
  if (error.code === 'invalid_token') return true;
  return (
    error.code === 'validation_failed' &&
    (error.details ?? []).some((detail) => detail.path === 'token')
  );
}

interface ResetFormProps {
  readonly token: string;
  readonly onTokenRefused: () => void;
}

function ResetForm({ token, onTokenRefused }: ResetFormProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  useDocumentTitle(t('resetPassword.title'));
  const form = useFormSubmit<ResetField, ResetPasswordRequest>({
    fieldOrder: FIELD_ORDER,
    fieldFallbacks: { newPassword: 'authErrors.passwordInvalid' },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const result = validateNewPassword(password);
      return result.ok
        ? { ok: true, body: { newPassword: result.value, token } }
        : { ok: false, fields: { newPassword: result.message } };
    },
    send: async (body) => {
      await resetPassword(body);
      // The server ended this account's sessions. The browser may hold another account's, so sign
      // out too and the page tells the truth. The password is already changed if this fails.
      await signOut().catch(() => undefined);
      // Stop an older /api/me answer from restoring the signed-in cache.
      await queryClient.cancelQueries({ queryKey: QUERY_KEYS.me });
      queryClient.setQueryData(QUERY_KEYS.me, null);
      await navigate('/signin', { replace: true, state: { passwordReset: true } });
    },
    mapError: (error) => mapPasswordRejection(error, 'newPassword'),
    onError: (error) => {
      if (isTokenRefused(error)) onTokenRefused();
    },
  });

  return (
    <>
      <h1>{t('resetPassword.heading')}</h1>
      <form noValidate onSubmit={form.handleSubmit} className="form">
        <PasswordField
          mode="new"
          label={t('resetPassword.passwordLabel')}
          name="newPassword"
          value={password}
          onChange={setPassword}
          error={form.errors.fields.newPassword ? t(form.errors.fields.newPassword) : undefined}
          errorKey={form.failedSubmits}
          inputRef={form.fieldRef('newPassword')}
        />
        <FormAlert
          message={form.errors.form ? t(form.errors.form) : undefined}
          alertKey={form.failedSubmits}
        />
        <SubmitButton
          pending={form.pending}
          label={t('resetPassword.submit')}
          busyLabel={t('resetPassword.submitting')}
        />
      </form>
    </>
  );
}

function LinkNotValid({ focusHeading }: { readonly focusHeading: boolean }) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useDocumentTitle(t('resetPassword.invalidTitle'));
  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, [focusHeading]);

  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        {t('resetPassword.invalidHeading')}
      </h1>
      <p>{t('resetPassword.invalidMessage')}</p>
      <p>
        <Link className="button button--secondary" to="/forgot-password">
          {t('resetPassword.requestNewLink')}
        </Link>
      </p>
      <p>
        <Link className="button button--secondary" to="/signin">
          {t('resetPassword.signIn')}
        </Link>
      </p>
    </>
  );
}

/** Only the first render's query counts: the token is kept in memory and leaves the address bar. */
export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(() => {
    const candidate = searchParams.get('token');
    return !searchParams.get('error') && isUsableResetToken(candidate) ? candidate : null;
  });
  const [refused, setRefused] = useState(false);
  const hasTokenParam = searchParams.has('token');

  useEffect(() => {
    // Replace the whole location (no query, no state) so the token is not left in the history entry.
    if (hasTokenParam) void navigate(RESET_CALLBACK, { replace: true });
  }, [hasTokenParam, navigate]);

  if (token === null) return <LinkNotValid focusHeading={refused} />;
  return (
    <ResetForm
      token={token}
      onTokenRefused={() => {
        setToken(null);
        setRefused(true);
      }}
    />
  );
}
