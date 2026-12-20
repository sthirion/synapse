import { useRef, type MouseEvent } from 'react';
import { Link, Outlet } from 'react-router';

export function Layout() {
  const mainRef = useRef<HTMLElement>(null);

  function skipToMain(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    mainRef.current?.focus();
  }

  return (
    <>
      <a className="skip-link" href="#main" onClick={skipToMain}>
        Skip to main content
      </a>
      <header className="app-header">
        <Link className="app-header__home" to="/">
          Synapse
        </Link>
      </header>
      <main id="main" ref={mainRef} tabIndex={-1} className="app-main">
        <div className="content" data-testid="content-column">
          <Outlet />
        </div>
      </main>
    </>
  );
}
