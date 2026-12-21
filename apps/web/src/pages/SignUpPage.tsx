import { passwordRejectionReason, type SignUpRequest } from '@synapse/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { PasswordField } from '../components/PasswordField';
import { RedirectIfSignedIn } from '../components/RedirectIfSignedIn';
import { SubmitButton } from '../components/SubmitButton';
import { TextField } from '../components/TextField';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import type { ApiRequestError } from '../services/api';
import { VERIFY_CALLBACK, signUp } from '../services/auth';
import {
  validateDisplayName,
  validateEmail,
  validateNewPassword,
  type MessageKey,
} from '../services/validation';

type SignUpField = 'email' | 'name' | 'password';

const FIELD_ORDER: readonly SignUpField[] = ['email', 'name', 'password'];

const REJECTION_MESSAGES: Record<string, MessageKey> = {
  too_short: 'authErrors.passwordTooShort',
  too_long: 'authErrors.passwordTooLong',
  common: 'authErrors.passwordCommon',
  breached: 'authErrors.passwordBreached',
};

/** The server's rejection reason, shown in our words; an unknown reason gets a neutral message. */
function mapSignUpError(error: ApiRequestError): FormErrors<SignUpField> | undefined {
  if (error.code !== 'password_rejected') return undefined;
  const reason = passwordRejectionReason.safeParse(error.details?.[0]?.message);
  const message = reason.success ? REJECTION_MESSAGES[reason.data] : undefined;
  return { fields: { password: message ?? 'authErrors.passwordOther' } };
}

function SignUpForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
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
            callbackURL: VERIFY_CALLBACK,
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
      await navigate('/signup/check-email', { state: { email: body.email } });
    },
    mapError: mapSignUpError,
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
