import type { SignInRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { PasswordField } from '../components/PasswordField';
import { RedirectIfSignedIn } from '../components/RedirectIfSignedIn';
import { ResendLinkButton } from '../components/ResendLinkButton';
import { SubmitButton } from '../components/SubmitButton';
import { TextField } from '../components/TextField';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import type { ApiRequestError } from '../services/api';
import { signIn } from '../services/auth';
import { authPathFor, emailFromState, safeNextPath } from '../services/navigation';
import { validateEmail, validateExistingPassword } from '../services/validation';

type SignInField = 'email' | 'password';

const FIELD_ORDER: readonly SignInField[] = ['email', 'password'];

function SignInForm({ onSubmitStart }: { readonly onSubmitStart: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const { state } = useLocation();
  const next = searchParams.get('next');
  // The invited email, handed over in navigation state: it prefills the field and stays editable.
  const invitedEmail = emailFromState(state);
  const [email, setEmail] = useState(invitedEmail);
  const [password, setPassword] = useState('');
  // The address that was refused as unverified, for the "Send another link" button.
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);

  function mapSignInError(error: ApiRequestError): FormErrors<SignInField> | undefined {
    if (error.code === 'invalid_credentials') {
      return { fields: {}, form: 'signIn.invalidCredentials' };
    }
    if (error.code === 'email_not_verified') {
      return { fields: {}, form: 'signIn.notVerified' };
    }
    return undefined;
  }

  function handleSignInFailure(error: ApiRequestError, body: SignInRequest) {
    if (error.code === 'invalid_credentials') setPassword('');
    // The address that was submitted, not whatever the field holds by now.
    if (error.code === 'email_not_verified') setUnverifiedEmail(body.email);
  }

  const form = useFormSubmit<SignInField, SignInRequest>({
    fieldOrder: FIELD_ORDER,
    fieldFallbacks: {
      email: 'authErrors.emailInvalid',
      password: 'authErrors.passwordInvalid',
    },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const emailResult = validateEmail(email);
      const passwordResult = validateExistingPassword(password);
      if (emailResult.ok && passwordResult.ok) {
        return { ok: true, body: { email: emailResult.value, password: passwordResult.value } };
      }
      return {
        ok: false,
        fields: {
          ...(emailResult.ok ? {} : { email: emailResult.message }),
          ...(passwordResult.ok ? {} : { password: passwordResult.message }),
        },
      };
    },
    send: async (body) => {
      setUnverifiedEmail(null);
      await signIn(body);
      // Whatever the tab still holds was read for an earlier user (expired session, password reset).
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== QUERY_KEYS.me[0] });
      await queryClient.refetchQueries({ queryKey: QUERY_KEYS.me });
      await navigate(safeNextPath(next), { replace: true });
    },
    mapError: mapSignInError,
    onError: handleSignInFailure,
  });
  const { fields } = form.errors;

  // The reset message goes on every submit, including one that fails validation.
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    onSubmitStart();
    form.handleSubmit(event);
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="form">
      <TextField
        label={t('signIn.emailLabel')}
        name="email"
        type="email"
        autoComplete="username"
        value={email}
        onChange={setEmail}
        error={fields.email ? t(fields.email) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('email')}
      />
      <PasswordField
        mode="current"
        label={t('signIn.passwordLabel')}
        name="password"
        value={password}
        onChange={setPassword}
        error={fields.password ? t(fields.password) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('password')}
      />
      <Link to="/forgot-password">{t('signIn.forgotPassword')}</Link>
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
      {unverifiedEmail && form.errors.form === 'signIn.notVerified' ? (
        <ResendLinkButton email={unverifiedEmail} next={next} />
      ) : null}
      <SubmitButton
        pending={form.pending}
        label={t('signIn.submit')}
        busyLabel={t('signIn.submitting')}
      />
      <Link
        to={authPathFor('/signup', next)}
        {...(invitedEmail ? { state: { email: invitedEmail } } : {})}
      >
        {t('signIn.createAccount')}
      </Link>
    </form>
  );
}

/** True only for the state the reset page passes; any other state value shows no message. */
function isPasswordReset(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'passwordReset' in state
    ? state.passwordReset === true
    : false;
}

export function SignInPage() {
  const { t } = useTranslation();
  const { state } = useLocation();
  const [passwordReset, setPasswordReset] = useState(() => isPasswordReset(state));
  useDocumentTitle(t('signIn.title'));
  return (
    <RedirectIfSignedIn>
      <h1>{t('signIn.heading')}</h1>
      {passwordReset ? (
        <p role="status" className="form__status">
          {t('signIn.passwordReset')}
        </p>
      ) : null}
      <SignInForm onSubmitStart={() => setPasswordReset(false)} />
    </RedirectIfSignedIn>
  );
}
