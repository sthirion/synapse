import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/** True only for the state the account page passes after a deletion; any other state shows no message. */
function isAccountDeleted(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'accountDeleted' in state
    ? state.accountDeleted === true
    : false;
}

export function LandingPage() {
  const { t } = useTranslation();
  const { state } = useLocation();
  useDocumentTitle(t('landing.title'));
  return (
    <>
      <h1>{t('landing.heading')}</h1>
      {isAccountDeleted(state) ? (
        <p role="status" className="form__status">
          {t('landing.accountDeleted')}
        </p>
      ) : null}
      <p>{t('landing.intro')}</p>
      <div className="actions">
        <Link className="button button--primary" to="/join">
          {t('landing.join')}
        </Link>
        <Link className="button button--secondary" to="/signin">
          {t('landing.signIn')}
        </Link>
      </div>
    </>
  );
}
