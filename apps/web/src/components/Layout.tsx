import { useRef, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet } from 'react-router';
import { HeaderAuth } from './HeaderAuth';
import { ThemeToggle } from './ThemeToggle';

export function Layout() {
  const { t } = useTranslation();
  const mainRef = useRef<HTMLElement>(null);

  function skipToMain(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    mainRef.current?.focus();
  }

  return (
    <>
      <a className="skip-link" href="#main" onClick={skipToMain}>
        {t('layout.skipToMain')}
      </a>
      <header className="app-header">
        <Link className="app-header__home" to="/">
          {t('app.name')}
        </Link>
        <div className="app-header__actions">
          <ThemeToggle />
          <HeaderAuth />
        </div>
      </header>
      <main id="main" ref={mainRef} tabIndex={-1} className="app-main">
        <div className="content" data-testid="content-column">
          <Outlet />
        </div>
      </main>
    </>
  );
}
