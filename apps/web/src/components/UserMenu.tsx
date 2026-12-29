import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { signOut } from '../services/auth';

interface UserMenuProps {
  readonly displayName: string;
}

/** A disclosure button with a panel holding the Account link and Sign out. */
export function UserMenu({ displayName }: UserMenuProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const signingOut = useRef(false);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    function handlePointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [open]);

  async function handleSignOut() {
    if (signingOut.current) return;
    signingOut.current = true;
    setSignOutFailed(false);
    try {
      await signOut();
    } catch {
      setSignOutFailed(true);
      return;
    } finally {
      signingOut.current = false;
    }
    queryClient.clear();
    queryClient.setQueryData(QUERY_KEYS.me, null);
    setOpen(false);
    void navigate('/');
  }

  return (
    <div className="user-menu" ref={containerRef}>
      <button
        ref={buttonRef}
        type="button"
        className="user-menu__button"
        data-initial={[...displayName][0]?.toUpperCase() ?? '?'}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="menu-text">{displayName || t('header.account')}</span>
      </button>
      {open ? (
        <div id={panelId} className="user-menu__panel">
          <Link className="user-menu__item" to="/account" onClick={() => setOpen(false)}>
            {t('header.account')}
          </Link>
          <button
            type="button"
            className="user-menu__item"
            onClick={() => {
              void handleSignOut();
            }}
          >
            {t('header.signOut')}
          </button>
          {signOutFailed ? (
            <p role="alert" className="form__error">
              {t('header.signOutError')}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
