import { approveEmailChangeRequest, type ApproveEmailChangeRequest } from '@synapse/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { SubmitButton } from '../components/SubmitButton';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { approveEmailChange } from '../services/auth';
import { newEmailOfLink } from '../services/emailLink';

const PAGE_PATH = '/account/confirm-email';

function ToAccount() {
  const { t } = useTranslation();
  return (
    <p>
      <Link className="button button--secondary" to="/account">
        {t('confirmEmailChange.toAccount')}
      </Link>
    </p>
  );
}

interface ApproveFormProps {
  readonly token: string;
  readonly email: string;
  readonly onDone: () => void;
  readonly onLinkRefused: () => void;
}

function ApproveForm({ token, email, onDone, onLinkRefused }: ApproveFormProps) {
  const { t } = useTranslation();
  const form = useFormSubmit<never, ApproveEmailChangeRequest>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'authErrors.rateLimited',
    validate: () => ({ ok: true, body: { token } }),
    send: async (body) => {
      await approveEmailChange(body);
      onDone();
    },
    onError: (error) => {
      if (error.code === 'invalid_token') onLinkRefused();
    },
  });

  return (
    <>
      <h1>{t('confirmEmailChange.heading')}</h1>
      <p>{t('confirmEmailChange.message', { email })}</p>
      <p>{t('confirmEmailChange.warning')}</p>
      <form noValidate onSubmit={form.handleSubmit} className="form">
        <FormAlert
          message={form.errors.form ? t(form.errors.form) : undefined}
          alertKey={form.failedSubmits}
        />
        <SubmitButton
          pending={form.pending}
          label={t('confirmEmailChange.submit')}
          busyLabel={t('confirmEmailChange.submitting')}
        />
      </form>
    </>
  );
}

/**
 * Where an approve link leads. Nothing happens until the button is pressed, so a mail scanner that
 * opens the link cannot approve the change. The token is kept in memory and leaves the address bar.
 */
export function ConfirmEmailChangePage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [link] = useState(() => {
    const token = searchParams.get('token');
    if (!approveEmailChangeRequest.shape.token.safeParse(token).success || !token) return null;
    const email = newEmailOfLink(token);
    return email ? { token, email } : null;
  });
  const [outcome, setOutcome] = useState<'open' | 'done' | 'refused'>('open');
  const hasTokenParam = searchParams.has('token');
  useDocumentTitle(t('confirmEmailChange.title'));

  useEffect(() => {
    if (hasTokenParam) void navigate(PAGE_PATH, { replace: true });
  }, [hasTokenParam, navigate]);

  if (outcome === 'done') {
    return (
      <>
        <h1>{t('confirmEmailChange.heading')}</h1>
        <p role="status" className="form__status">
          {t('confirmEmailChange.done')}
        </p>
        <ToAccount />
      </>
    );
  }
  if (link === null || outcome === 'refused') {
    return (
      <>
        <h1>{t('confirmEmailChange.invalidHeading')}</h1>
        <p>{t('confirmEmailChange.invalidMessage')}</p>
        <ToAccount />
      </>
    );
  }
  return (
    <ApproveForm
      token={link.token}
      email={link.email}
      onDone={() => setOutcome('done')}
      onLinkRefused={() => setOutcome('refused')}
    />
  );
}
