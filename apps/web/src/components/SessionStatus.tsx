import { useTranslation } from 'react-i18next';

interface SessionLoadingProps {
  readonly message?: string;
}

export function SessionLoading({ message }: SessionLoadingProps) {
  const { t } = useTranslation();
  return (
    <p role="status" className="session-status">
      {message ?? t('session.loading')}
    </p>
  );
}

interface SessionErrorProps {
  readonly onRetry: () => void;
}

export function SessionError({ onRetry }: SessionErrorProps) {
  const { t } = useTranslation();
  return (
    <div className="session-status">
      <p role="alert" className="form__error">
        {t('session.error')}
      </p>
      <button type="button" className="button button--secondary" onClick={onRetry}>
        {t('session.retry')}
      </button>
    </div>
  );
}
