import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { ResendForm } from '../components/ResendForm';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { emailFromState, nextFromState } from '../services/navigation';

export function CheckEmailPage() {
  const { t } = useTranslation();
  const { state } = useLocation() as { state: unknown };
  useDocumentTitle(t('checkEmail.title'));
  return (
    <>
      <h1>{t('checkEmail.heading')}</h1>
      <p>{t('checkEmail.message')}</p>
      <ResendForm initialEmail={emailFromState(state)} next={nextFromState(state)} />
    </>
  );
}
