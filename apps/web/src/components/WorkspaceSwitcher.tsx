import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useMatch } from 'react-router';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';
import { useWorkspaceFromCache, useWorkspaceList } from '../hooks/useWorkspaceQueries';

/** A disclosure button before the user menu; its panel lists the host's workspaces and a Create link. */
export function WorkspaceSwitcher() {
  const { t } = useTranslation();
  const labelOf = useWorkspaceLabel();
  const match = useMatch({ path: '/w/:workspaceId', end: false });
  const currentId = match?.params.workspaceId;
  const current = useWorkspaceFromCache(currentId);
  const [open, setOpen] = useState(false);
  // The list is requested when the panel opens for the first time, not on every page.
  const [requested, setRequested] = useState(false);
  const list = useWorkspaceList({ enabled: requested });
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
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

  function toggle() {
    setRequested(true);
    setOpen((value) => !value);
  }

  return (
    <div className="workspace-switcher" ref={containerRef}>
      <button
        ref={buttonRef}
        type="button"
        className="workspace-switcher__button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
      >
        <span className="text-wrap-anywhere">
          {current ? labelOf(current) : t('header.workspaces')}
        </span>
      </button>
      {open ? (
        <div id={panelId} className="workspace-switcher__panel">
          {list.data ? (
            <ul className="workspace-switcher__list">
              {list.data.map((workspace) => (
                <li key={workspace.id}>
                  <Link
                    className="workspace-switcher__item"
                    to={`/w/${workspace.id}`}
                    aria-current={workspace.id === currentId ? 'page' : undefined}
                    onClick={() => setOpen(false)}
                  >
                    <span className="text-wrap-anywhere">{labelOf(workspace)}</span>
                    <span className="workspace-switcher__role">
                      {t(`workspace.role.${workspace.role}`)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : list.isError ? (
            <div>
              <p role="alert" className="form__error">
                {t('switcher.error')}
              </p>
              <button
                type="button"
                className="button button--secondary"
                onClick={() => void list.refetch()}
              >
                {t('switcher.retry')}
              </button>
            </div>
          ) : (
            <p role="status" className="session-status">
              {t('switcher.loading')}
            </p>
          )}
          <Link
            className="workspace-switcher__item"
            to="/workspaces/new"
            onClick={() => setOpen(false)}
          >
            {t('switcher.create')}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
