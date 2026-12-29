import {
  SIGN_UP_CODE_MAX_LENGTH,
  VERIFY_EMAIL_CALLBACK,
  type SignUpRequest,
} from '@synapse/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { PasswordField } from '../components/PasswordField';
import { RedirectIfSignedIn } from '../components/RedirectIfSignedIn';
import { SubmitButton } from '../components/SubmitButton';
import { TextField } from '../components/TextField';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { fetchSignUpOptions, signUp, verifyCallbackFor } from '../services/auth';
import { acceptedNextPath, emailFromState } from '../services/navigation';
import { mapPasswordRejection } from '../services/passwordRejection';
import { validateDisplayName, validateEmail, validateNewPassword } from '../services/validation';

type SignUpField = 'email' | 'name' | 'password' | 'signUpCode';

const FIELD_ORDER: readonly SignUpField[] = ['email', 'name', 'password', 'signUpCode'];

function SignUpForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { state } = useLocation();
  const next = searchParams.get('next');
  const [email, setEmail] = useState(emailFromState(state));
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeRefused, setCodeRefused] = useState(false);
  const callbackURL = verifyCallbackFor(next);
  const invited = callbackURL !== VERIFY_EMAIL_CALLBACK;
  // A failed or pending answer only hides the field; the server's refusal still brings it up.
  const options = useQuery({
    queryKey: QUERY_KEYS.signUpOptions,
    queryFn: ({ signal }) => fetchSignUpOptions(signal),
    retry: false,
  });
  const showCode = codeRefused || (!invited && options.data?.codeRequired === true);
  // An invitation may replace the code, so only the server can say whether it is missing.
  const codeMandatory = showCode && !invited;
  const form = useFormSubmit<SignUpField, SignUpRequest>({
    fieldOrder: FIELD_ORDER,
    fieldFallbacks: {
      email: 'authErrors.emailInvalid',
      name: 'authErrors.nameRequired',
      password: 'authErrors.passwordInvalid',
      signUpCode: 'authErrors.signUpCodeTooLong',
    },
    rateLimited: 'signUp.rateLimited',
    validate: () => {
      const emailResult = validateEmail(email);
      const nameResult = validateDisplayName(name);
      const passwordResult = validateNewPassword(password);
      const signUpCode = showCode ? code.trim() : '';
      const codeError =
        signUpCode.length > SIGN_UP_CODE_MAX_LENGTH
          ? 'authErrors.signUpCodeTooLong'
          : codeMandatory && !signUpCode
            ? 'authErrors.signUpCodeRequired'
            : undefined;
      if (emailResult.ok && nameResult.ok && passwordResult.ok && !codeError) {
        return {
          ok: true,
          body: {
            email: emailResult.value,
            name: nameResult.value,
            password: passwordResult.value,
            callbackURL,
            ...(signUpCode ? { signUpCode } : {}),
          },
        };
      }
      return {
        ok: false,
        fields: {
          ...(emailResult.ok ? {} : { email: emailResult.message }),
          ...(nameResult.ok ? {} : { name: nameResult.message }),
          ...(passwordResult.ok ? {} : { password: passwordResult.message }),
          ...(codeError ? { signUpCode: codeError } : {}),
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
    onError: (error) => {
      if (error.code === 'sign_up_code_invalid') setCodeRefused(true);
    },
    mapError: (error) =>
      error.code === 'sign_up_code_invalid'
        ? { fields: { signUpCode: 'authErrors.signUpCodeInvalid' } }
        : mapPasswordRejection(error, 'password'),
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
      {showCode ? (
        <TextField
          label={t('signUp.codeLabel')}
          name="signUpCode"
          autoComplete="off"
          verbatim
          required={codeMandatory}
          hint={t('signUp.codeHint')}
          value={code}
          onChange={setCode}
          error={fields.signUpCode ? t(fields.signUpCode) : undefined}
          errorKey={form.failedSubmits}
          inputRef={form.fieldRef('signUpCode')}
        />
      ) : null}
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
