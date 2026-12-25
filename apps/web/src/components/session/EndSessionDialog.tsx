import { useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspace } from '../../hooks/useWorkspace';
import { endSession } from '../../services/sessions';
import { ConfirmDialog } from '../ConfirmDialog';

interface EndSessionDialogProps {
  readonly open: boolean;
  readonly sessionId: string;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onEnded: () => void;
  readonly onAccessFailure: (error: unknown) => boolean;
}

/** Ends over HTTP, so it also works while the socket is reconnecting. */
export function EndSessionDialog({
  open,
  sessionId,
  openerRef,
  onClose,
  onEnded,
  onAccessFailure,
}: EndSessionDialogProps) {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);

  async function submit() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    try {
      await endSession(workspace.id, sessionId);
      onEnded();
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
      title={t('sessions.end.heading')}
      description={t('sessions.end.description')}
      confirmLabel={t('sessions.end.confirm')}
      busyConfirmLabel={t('sessions.end.ending')}
      cancelLabel={t('sessions.end.cancel')}
      pending={pending}
      returnFocusRef={openerRef}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onCancel={onClose}
    >
      {failed ? (
        <p role="alert" className="form__error">
          {t('sessions.end.failed')}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
