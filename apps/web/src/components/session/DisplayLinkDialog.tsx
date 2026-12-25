import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspace } from '../../hooks/useWorkspace';
import { createDisplayLink } from '../../services/sessions';
import { ConfirmDialog } from '../ConfirmDialog';

interface DisplayLinkDialogProps {
  readonly open: boolean;
  readonly sessionId: string;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onCopied: () => void;
  readonly onAccessFailure: (error: unknown) => boolean;
}

/** `false` when the browser refuses, also on an insecure origin, where there is no clipboard. */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The link is a secret: it stays in this dialog's state and goes nowhere but the clipboard. */
export function DisplayLinkDialog({
  open,
  sessionId,
  openerRef,
  onClose,
  onCopied,
  onAccessFailure,
}: DisplayLinkDialogProps) {
  const { t } = useTranslation();
  const id = useId();
  const { workspace } = useWorkspace();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const busy = useRef(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [link]);

  async function finishCopy(url: string) {
    if (await copy(url)) {
      onCopied();
      onClose();
      return true;
    }
    return false;
  }

  async function submit() {
    if (link !== null) {
      if (!(await finishCopy(link))) field.current?.select();
      return;
    }
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    try {
      const path = await createDisplayLink(workspace.id, sessionId);
      const url = `${window.location.origin}${path}`;
      if (!(await finishCopy(url))) setLink(url);
    } catch (error) {
      if (!onAccessFailure(error)) setFailed(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title={t('sessions.link.heading')}
      {...(link === null ? { description: t('sessions.link.description') } : {})}
      confirmLabel={t(link === null ? 'sessions.link.confirm' : 'sessions.link.copy')}
      busyConfirmLabel={t('sessions.link.creating')}
      cancelLabel={t(link === null ? 'sessions.link.cancel' : 'sessions.link.close')}
      pending={pending}
      variant="primary"
      returnFocusRef={openerRef}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onCancel={onClose}
    >
      {link === null || !open ? null : (
        <>
          <label htmlFor={id}>{t('sessions.link.copyThis')}</label>
          <input ref={field} id={id} type="text" readOnly value={link} />
        </>
      )}
      {failed ? (
        <p role="alert" className="form__error">
          {t('sessions.link.failed')}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
