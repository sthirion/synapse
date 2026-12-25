import { useTranslation } from 'react-i18next';

interface ConnectionBannersProps {
  readonly reconnecting: boolean;
  readonly outOfDate: boolean;
}

/** What the connection has to say above a live page. */
export function ConnectionBanners({ reconnecting, outOfDate }: ConnectionBannersProps) {
  const { t } = useTranslation();
  return (
    <>
      {reconnecting ? <p className="live-banner">{t('live.reconnecting')}</p> : null}
      {outOfDate ? (
        <div className="live-banner">
          <p role="alert">{t('live.outOfDate')}</p>
          <button
            type="button"
            className="button button--primary"
            onClick={() => window.location.reload()}
          >
            {t('live.reload')}
          </button>
        </div>
      ) : null}
    </>
  );
}
