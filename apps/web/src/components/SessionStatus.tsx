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
  readonly message?: string;
  readonly retryLabel?: string;
}

export function SessionError({ onRetry, message, retryLabel }: SessionErrorProps) {
  const { t } = useTranslation();
  return (
    <div className="session-status">
      <p role="alert" className="form__error">
        {message ?? t('session.error')}
      </p>
      <button type="button" className="button button--secondary" onClick={onRetry}>
        {retryLabel ?? t('session.retry')}
      </button>
    </div>
  );
}
