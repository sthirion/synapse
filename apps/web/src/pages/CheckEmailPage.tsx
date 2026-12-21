import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { ResendForm } from '../components/ResendForm';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/** The address handed over by the sign-up page in navigation state; empty when opened directly. */
function emailFromState(state: unknown): string {
  if (typeof state === 'object' && state !== null && 'email' in state) {
    return typeof state.email === 'string' ? state.email : '';
  }
  return '';
}

export function CheckEmailPage() {
  const { t } = useTranslation();
  const { state } = useLocation() as { state: unknown };
  useDocumentTitle(t('checkEmail.title'));
  return (
    <>
      <h1>{t('checkEmail.heading')}</h1>
      <p>{t('checkEmail.message')}</p>
      <ResendForm initialEmail={emailFromState(state)} />
    </>
  );
}
