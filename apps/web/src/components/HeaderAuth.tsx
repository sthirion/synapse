import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { UserMenu } from './UserMenu';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

/** The signed-in menu, or a "Sign in" link (not on `/signin`, where the form is the only control). */
export function HeaderAuth() {
  const { t } = useTranslation();
  const session = useCurrentUser();
  const { pathname } = useLocation();

  if (session.status === 'loading') return null;
  if (session.status === 'signedIn') {
    return (
      <>
        <WorkspaceSwitcher />
        <UserMenu displayName={session.user.displayName} />
      </>
    );
  }
  if (pathname === '/signin') return null;
  return (
    <Link className="app-header__link" to="/signin">
      {t('header.signIn')}
    </Link>
  );
}
