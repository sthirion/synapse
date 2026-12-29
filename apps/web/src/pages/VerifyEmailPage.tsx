import { confirmEmailRequest, type ConfirmEmailRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { PasswordField } from '../components/PasswordField';
import { ResendForm } from '../components/ResendForm';
import { SessionError, SessionLoading } from '../components/SessionStatus';
import { SubmitButton } from '../components/SubmitButton';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { confirmEmail } from '../services/auth';
import { acceptedNextPath, authPathFor, safeNextPath } from '../services/navigation';
import { validateExistingPassword } from '../services/validation';

const EXPIRED_ERROR = 'TOKEN_EXPIRED';

function VerificationFailed({
  expired,
  next,
}: {
  readonly expired: boolean;
  readonly next: string | null;
}) {
  const { t } = useTranslation();
  return (
    <>
      <h1>{expired ? t('verifyEmail.expiredHeading') : t('verifyEmail.invalidHeading')}</h1>
      <p>{expired ? t('verifyEmail.expiredMessage') : t('verifyEmail.invalidMessage')}</p>
      <ResendForm initialEmail="" next={next} />
      <p>
        <Link className="button button--secondary" to={authPathFor('/signin', next)}>
          {t('verifyEmail.signIn')}
        </Link>
      </p>
    </>
  );
}

type ConfirmField = 'password';

const FIELD_ORDER: readonly ConfirmField[] = ['password'];

interface ConfirmFormProps {
  readonly token: string;
  readonly next: string | null;
  readonly onConfirmed: () => void;
  readonly onLinkRefused: () => void;
}

/**
 * The mailed link alone does not sign anyone in: whoever opens it gives the password of the account,
 * so an account that someone else opened with this address cannot be taken into use.
 */
function ConfirmForm({ token, next, onConfirmed, onLinkRefused }: ConfirmFormProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const form = useFormSubmit<ConfirmField, ConfirmEmailRequest>({
    fieldOrder: FIELD_ORDER,
    fieldFallbacks: { password: 'authErrors.passwordInvalid' },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const result = validateExistingPassword(password);
      return result.ok
        ? { ok: true, body: { token, password: result.value } }
        : { ok: false, fields: { password: result.message } };
    },
    send: async (body) => {
      await confirmEmail(body);
      // Whatever the tab still holds was read for an earlier user.
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== QUERY_KEYS.me[0] });
      onConfirmed();
    },
    mapError: (error) =>
      error.code === 'invalid_credentials'
        ? { fields: {}, form: 'verifyEmail.wrongPassword' }
        : undefined,
    onError: (error) => {
      if (error.code === 'invalid_token') onLinkRefused();
      if (error.code === 'invalid_credentials') setPassword('');
    },
  });

  return (
    <>
      <h1>{t('verifyEmail.confirmHeading')}</h1>
      <p>{t('verifyEmail.confirmMessage')}</p>
      <form noValidate onSubmit={form.handleSubmit} className="form">
        <PasswordField
          mode="current"
          label={t('verifyEmail.passwordLabel')}
          name="password"
          value={password}
          onChange={setPassword}
          error={form.errors.fields.password ? t(form.errors.fields.password) : undefined}
          errorKey={form.failedSubmits}
          inputRef={form.fieldRef('password')}
        />
        <FormAlert
          message={form.errors.form ? t(form.errors.form) : undefined}
          alertKey={form.failedSubmits}
        />
        <SubmitButton
          pending={form.pending}
          label={t('verifyEmail.confirm')}
          busyLabel={t('verifyEmail.confirming')}
        />
      </form>
      <p>
        <Link to="/forgot-password">{t('verifyEmail.forgotPassword')}</Link>
      </p>
      <p>
        <Link to={authPathFor('/signin', next)}>{t('verifyEmail.signIn')}</Link>
      </p>
    </>
  );
}

/** Confirming has set the session cookie (unless the address was verified before): ask `/api/me`. */
function VerificationSucceeded({ next }: { readonly next: string | null }) {
  const { t } = useTranslation();
  // A cached signed-out answer must not decide a fresh verification.
  const session = useCurrentUser({ fresh: true });

  if (session.status === 'signedIn') return <Navigate replace to={safeNextPath(next)} />;
  if (session.status === 'signedOut') return <Navigate replace to={authPathFor('/signin', next)} />;
  return (
    <>
      <h1>{t('verifyEmail.verifyingHeading')}</h1>
      {session.status === 'error' ? (
        <SessionError onRetry={session.refetch} />
      ) : (
        <SessionLoading message={t('verifyEmail.verifying')} />
      )}
    </>
  );
}

/** Only the first render's token counts: it is kept in memory and leaves the address bar. */
export function VerifyEmailPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(() => {
    const candidate = searchParams.get('token');
    return confirmEmailRequest.shape.token.safeParse(candidate).success ? candidate : null;
  });
  const [refused, setRefused] = useState(false);
  const error = searchParams.get('error');
  const next = searchParams.get('next');
  const hasTokenParam = searchParams.has('token');
  useDocumentTitle(t('verifyEmail.title'));

  useEffect(() => {
    if (!hasTokenParam) return;
    const remaining = new URLSearchParams(searchParams);
    remaining.delete('token');
    void navigate({ search: remaining.toString() }, { replace: true });
  }, [hasTokenParam, searchParams, navigate]);

  // Only the raw code picks the copy; it is never displayed.
  if (error || refused)
    return <VerificationFailed expired={error === EXPIRED_ERROR} next={acceptedNextPath(next)} />;
  if (token !== null)
    return (
      <ConfirmForm
        token={token}
        next={acceptedNextPath(next)}
        onConfirmed={() => setToken(null)}
        onLinkRefused={() => setRefused(true)}
      />
    );
  return <VerificationSucceeded next={next} />;
}
