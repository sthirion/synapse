import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import { WorkspaceDeleteSection } from '../components/WorkspaceDeleteSection';
import { WorkspaceRenameForm } from '../components/WorkspaceRenameForm';
import { WorkspaceTransferSection } from '../components/WorkspaceTransferSection';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';

/** Rename, transfer and delete for the owner; everyone else sees the name, the owner and a note. */
export function WorkspaceSettingsPage() {
  const { t } = useTranslation();
  const { workspace, can } = useWorkspace();
  const access = useWorkspaceAccess();
  const name = useWorkspaceLabel()(workspace);
  const [announcement, setAnnouncement] = useState('');
  useDocumentTitle(t('settings.title', { name }));

  const canRename = can('workspace.rename');
  const canTransfer = can('workspace.transfer');
  const canDelete = can('workspace.delete');
  const readOnly = !canRename && !canTransfer && !canDelete;

  // The dialog opener disappears after a transfer and after an access change remounts the sections:
  // focus then moves to the heading instead of falling back to the document.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previous = useRef({ epoch: access.epoch, canTransfer });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { epoch: access.epoch, canTransfer };
    if (before.epoch !== access.epoch || (before.canTransfer && !canTransfer)) {
      headingRef.current?.focus();
    }
  }, [access.epoch, canTransfer]);

  // Personal workspaces have no settings; the layout shows no link, a typed address lands on the home page.
  if (workspace.kind === 'personal') return <Navigate replace to={`/w/${workspace.id}`} />;

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1}>
        {t('settings.heading')}
      </h1>
      <p role="status" className="form__status">
        {announcement}
      </p>
      {/* A new key drops open dialogs and typed values when the access changed. */}
      <div key={access.epoch}>
        {canRename ? (
          <WorkspaceRenameForm onRenamed={() => setAnnouncement(t('settings.rename.done'))} />
        ) : (
          <dl className="settings-summary">
            <dt>{t('settings.fields.name')}</dt>
            <dd className="text-wrap-anywhere">{workspace.name}</dd>
            {readOnly ? (
              <>
                <dt>{t('settings.fields.owner')}</dt>
                <dd className="text-wrap-anywhere">
                  {workspace.owner.displayName || t('settings.ownerFallback')}
                </dd>
              </>
            ) : null}
          </dl>
        )}
        {readOnly ? <p>{t('settings.ownerOnly')}</p> : null}
        {canTransfer ? (
          <WorkspaceTransferSection
            onTransferred={(member) =>
              setAnnouncement(t('settings.transfer.done', { name: member }))
            }
          />
        ) : null}
        {canDelete ? <WorkspaceDeleteSection /> : null}
      </div>
    </>
  );
}
