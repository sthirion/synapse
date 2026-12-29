import { useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet } from 'react-router';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { HeaderSlotContext } from '../hooks/useHeaderSlot';
import { useSideMenu } from '../hooks/useSideMenu';
import { HeaderAuth } from './HeaderAuth';
import { LogoMark } from './LogoMark';
import { MenuIcon } from './MenuIcon';
import { ThemeToggle } from './ThemeToggle';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

export function Layout() {
  const { t } = useTranslation();
  const mainRef = useRef<HTMLElement>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const { side, collapsed, toggle } = useSideMenu();
  const signedIn = useCurrentUser().status === 'signedIn';
  const headerClass = ['app-header'];
  if (side) headerClass.push('app-header--side');
  if (collapsed) headerClass.push('app-header--collapsed');

  function skipToMain(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    mainRef.current?.focus();
  }

  return (
    <>
      <a className="skip-link" href="#main" onClick={skipToMain}>
        {t('layout.skipToMain')}
      </a>
      <header className={headerClass.join(' ')}>
        <Link className="app-header__home" to="/">
          <LogoMark />
          <span className="menu-text">{t('app.name')}</span>
        </Link>
        {side ? (
          <button
            type="button"
            className="app-header__collapse"
            aria-expanded={!collapsed}
            onClick={toggle}
          >
            <MenuIcon name={collapsed ? 'expand' : 'collapse'} />
            <span className="visually-hidden">
              {t(collapsed ? 'workspace.nav.expand' : 'workspace.nav.collapse')}
            </span>
          </button>
        ) : null}
        {side && signedIn ? <WorkspaceSwitcher /> : null}
        <div className="app-header__slot" ref={setSlot} />
        <div className="app-header__actions">
          <ThemeToggle />
          <HeaderAuth switcher={!side} />
        </div>
      </header>
      <main id="main" ref={mainRef} tabIndex={-1} className="app-main">
        <div className="content" data-testid="content-column">
          <HeaderSlotContext value={slot}>
            <Outlet />
          </HeaderSlotContext>
        </div>
      </main>
    </>
  );
}
