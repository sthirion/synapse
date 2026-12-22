import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import { LeaveSection } from '../components/LeaveSection';
import { MemberList } from '../components/MemberList';
import { PendingInvitations } from '../components/PendingInvitations';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { useWorkspaceLabel } from '../hooks/useWorkspaceLabel';

function MembersContent() {
  const { t } = useTranslation();
  const { workspace, can } = useWorkspace();
  const access = useWorkspaceAccess();
  const name = useWorkspaceLabel()(workspace);
  const [announcement, setAnnouncement] = useState('');
  const [focusRequests, setFocusRequests] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useDocumentTitle(t('members.title', { name }));

  // The member list sits below this component, so this effect runs after the dialog's focus return:
  // the heading wins, which is right because the removed row (the opener) is gone.
  useEffect(() => {
    if (focusRequests > 0) headingRef.current?.focus();
  }, [focusRequests]);

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1}>
        {t('members.heading')}
      </h1>
      <p role="status" className="form__status">
        {announcement}
      </p>
      {/* A new key drops open dialogs and typed values when the access changed; the lists mount again
          and ask the server again, so a demoted admin gets the viewer view. */}
      <div key={access.epoch}>
        <MemberList
          announce={setAnnouncement}
          onRemoved={() => setFocusRequests((count) => count + 1)}
        />
        {can('members.manage') ? <PendingInvitations announce={setAnnouncement} /> : null}
        <LeaveSection />
      </div>
    </>
  );
}

/** Lists the members of an organization workspace; owners and admins also invite and manage. */
export function MembersPage() {
  const { workspace } = useWorkspace();
  // A personal workspace has no members page: nothing is requested before the redirect.
  if (workspace.kind === 'personal') return <Navigate replace to={`/w/${workspace.id}`} />;
  return <MembersContent />;
}
