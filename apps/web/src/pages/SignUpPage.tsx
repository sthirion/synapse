import type { SignUpRequest } from '@synapse/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { PasswordField } from '../components/PasswordField';
import { RedirectIfSignedIn } from '../components/RedirectIfSignedIn';
import { SubmitButton } from '../components/SubmitButton';
import { TextField } from '../components/TextField';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { signUp, verifyCallbackFor } from '../services/auth';
import { acceptedNextPath, emailFromState } from '../services/navigation';
import { mapPasswordRejection } from '../services/passwordRejection';
import { validateDisplayName, validateEmail, validateNewPassword } from '../services/validation';

type SignUpField = 'email' | 'name' | 'password';

const FIELD_ORDER: readonly SignUpField[] = ['email', 'name', 'password'];

function SignUpForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { state } = useLocation();
  const next = searchParams.get('next');
  const [email, setEmail] = useState(emailFromState(state));
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const form = useFormSubmit<SignUpField, SignUpRequest>({
    fieldOrder: FIELD_ORDER,
    fieldFallbacks: {
      email: 'authErrors.emailInvalid',
      name: 'authErrors.nameRequired',
      password: 'authErrors.passwordInvalid',
    },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const emailResult = validateEmail(email);
      const nameResult = validateDisplayName(name);
      const passwordResult = validateNewPassword(password);
      if (emailResult.ok && nameResult.ok && passwordResult.ok) {
        return {
          ok: true,
          body: {
            email: emailResult.value,
            name: nameResult.value,
            password: passwordResult.value,
            callbackURL: verifyCallbackFor(next),
          },
        };
      }
      return {
        ok: false,
        fields: {
          ...(emailResult.ok ? {} : { email: emailResult.message }),
          ...(nameResult.ok ? {} : { name: nameResult.message }),
          ...(passwordResult.ok ? {} : { password: passwordResult.message }),
        },
      };
    },
    send: async (body) => {
      await signUp(body);
      // The address travels in navigation state only, never in the URL.
      const accepted = acceptedNextPath(next);
      await navigate('/signup/check-email', {
        state: { email: body.email, ...(accepted ? { next: accepted } : {}) },
      });
    },
    mapError: (error) => mapPasswordRejection(error, 'password'),
  });
  const { fields } = form.errors;

  return (
    <form noValidate onSubmit={form.handleSubmit} className="form">
      <TextField
        label={t('signUp.emailLabel')}
        name="email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        error={fields.email ? t(fields.email) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('email')}
      />
      <TextField
        label={t('signUp.nameLabel')}
        name="name"
        autoComplete="nickname"
        value={name}
        onChange={setName}
        error={fields.name ? t(fields.name) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('name')}
      />
      <PasswordField
        mode="new"
        label={t('signUp.passwordLabel')}
        name="password"
        value={password}
        onChange={setPassword}
        error={fields.password ? t(fields.password) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('password')}
      />
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
      <SubmitButton
        pending={form.pending}
        label={t('signUp.submit')}
        busyLabel={t('signUp.submitting')}
      />
    </form>
  );
}

export function SignUpPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('signUp.title'));
  return (
    <RedirectIfSignedIn>
      <h1>{t('signUp.heading')}</h1>
      <SignUpForm />
    </RedirectIfSignedIn>
  );
}
