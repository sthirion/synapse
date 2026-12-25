import type { MouseEvent, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { presenterPath, type PresentState } from '../../hooks/usePresent';
import { useWorkspace } from '../../hooks/useWorkspace';
import { ConfirmDialog } from '../ConfirmDialog';

interface PresentDialogsProps {
  readonly shown: PresentState | null;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  /** In the editor a slide link selects its slide instead of navigating. */
  readonly onSelectSlide?: (slideId: string) => void;
}

/** Why "Present" did not start a session: slides not ready, or already running. */
export function PresentDialogs({ shown, openerRef, onClose, onSelectSlide }: PresentDialogsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { workspace } = useWorkspace();
  if (!shown) return null;
  const { dialog, open, opening } = shown;

  function select(event: MouseEvent, slideId: string) {
    if (!onSelectSlide || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onClose();
    onSelectSlide(slideId);
  }

  if (dialog.kind === 'notReady') {
    const editor = `/w/${workspace.id}/p/${encodeURIComponent(dialog.presentationId)}`;
    return (
      <ConfirmDialog
        key={opening}
        open={open}
        title={t('sessions.present.notReadyHeading')}
        cancelLabel={t('sessions.present.close')}
        pending={false}
        returnFocusRef={openerRef}
        onCancel={onClose}
      >
        <ul className="slide-links">
          {dialog.slides.map(({ slideId, position }) => (
            <li key={slideId}>
              <Link
                to={`${editor}?slide=${encodeURIComponent(slideId)}`}
                onClick={(event) => select(event, slideId)}
              >
                {t('sessions.present.slideLink', { n: position + 1 })}
              </Link>
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    );
  }

  const { session, own } = dialog;
  return (
    <ConfirmDialog
      key={opening}
      open={open}
      title={t('sessions.present.runningHeading')}
      {...(own
        ? {
            confirmLabel: t('sessions.present.returnToSession'),
            variant: 'primary' as const,
            onSubmit: (event) => {
              event.preventDefault();
              void navigate(presenterPath(workspace.id, session.id));
            },
          }
        : {
            description:
              session.hostName === null
                ? t('sessions.present.runningBySomeone')
                : t('sessions.present.runningByOther', { name: session.hostName }),
          })}
      cancelLabel={t(own ? 'sessions.present.cancel' : 'sessions.present.close')}
      pending={false}
      returnFocusRef={openerRef}
      onCancel={onClose}
    />
  );
}
