import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

export type CardAction = 'rename' | 'duplicate' | 'copy' | 'archive' | 'restore' | 'delete';

interface CardActionsProps {
  readonly title: string;
  readonly actions: readonly CardAction[];
  /** A request for this card is running: no further action can be started. */
  readonly busy: boolean;
  /** `button` is the disclosure button: it has focus and is where a dialog returns it. */
  readonly onChoose: (action: CardAction, button: HTMLButtonElement) => void;
}

/** A disclosure button whose panel holds the actions of one card. */
export function CardActions({ title, actions, busy, onChoose }: CardActionsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: Event) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || !open) return;
    setOpen(false);
    buttonRef.current?.focus();
  }

  function choose(action: CardAction) {
    const button = buttonRef.current;
    if (busy || !button) return;
    setOpen(false);
    button.focus();
    onChoose(action, button);
  }

  return (
    <div className="card-actions" ref={containerRef} onKeyDown={handleKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className="button button--secondary"
        aria-label={t('presentations.actions.label', { title })}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        {t('presentations.actions.button')}
      </button>
      <div id={panelId} className="card-actions__panel" hidden={!open}>
        {actions.map((action) => (
          <button
            key={action}
            type="button"
            className={action === 'delete' ? 'button button--danger' : 'button button--secondary'}
            aria-disabled={busy ? 'true' : undefined}
            onClick={() => choose(action)}
          >
            {t(`presentations.actions.${action}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
