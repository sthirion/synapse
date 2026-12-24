import type { VersionConflictMeta } from '@synapse/shared';
import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnsavedText } from '../../services/editorStore';
import { UnsavedTexts } from './UnsavedTexts';

interface ConflictDialogProps {
  readonly meta: VersionConflictMeta;
  readonly texts: readonly UnsavedText[];
  readonly hasUnsaved: boolean;
  readonly reloading: boolean;
  readonly failed: boolean;
  readonly onReload: () => void;
}

/** A modal with one action: Escape does not close it and Tab stays inside. */
export function ConflictDialog({
  meta,
  texts,
  hasUnsaved,
  reloading,
  failed,
  onReload,
}: ConflictDialogProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    reloadRef.current?.focus();
    return () => dialog.close();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('textarea, button')];
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  const time = new Date(meta.updatedAt);
  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      onKeyDown={onKeyDown}
      onCancel={(event) => event.preventDefault()}
      // A second native cancel can close the element anyway: it opens again.
      onClose={(event) => {
        const dialog = event.currentTarget;
        if (dialog.isConnected && !dialog.open) dialog.showModal();
      }}
    >
      <div className="form">
        <h2 id={titleId}>{t('editor.conflict.heading')}</h2>
        <p id={messageId}>
          {meta.updatedBy === null
            ? t('editor.conflict.bySomeone', { time })
            : t('editor.conflict.byName', { name: meta.updatedBy, time })}
        </p>
        {hasUnsaved ? <UnsavedTexts texts={texts} /> : null}
        {failed ? (
          <p role="alert" className="form__error">
            {t('editor.load.error')}
          </p>
        ) : null}
        <div className="confirm-dialog__actions">
          <button
            ref={reloadRef}
            type="button"
            className="button button--primary"
            aria-disabled={reloading ? 'true' : undefined}
            onClick={() => {
              if (!reloading) onReload();
            }}
          >
            {t('editor.reload')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
