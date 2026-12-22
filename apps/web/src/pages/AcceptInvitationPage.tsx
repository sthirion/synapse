import { invitationTokenSchema, type InvitationPreviewResponse } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormAlert } from '../components/FormAlert';
import { ResendLinkButton } from '../components/ResendLinkButton';
import { SessionError, SessionLoading } from '../components/SessionStatus';
import { SubmitButton } from '../components/SubmitButton';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useCurrentUser, type CurrentUser } from '../hooks/useCurrentUser';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { useInvitationPreviewQuery } from '../hooks/useWorkspaceQueries';
import { ApiRequestError } from '../services/api';
import { signOut } from '../services/auth';
import { acceptInvitation, declineInvitation, invitePath } from '../services/invitations';
import { authPathFor } from '../services/navigation';

function isInvitationGone(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.status === 404 &&
    error.code === 'invitation_not_found'
  );
}

function isRateLimited(error: unknown): boolean {
  return (
    error instanceof ApiRequestError && (error.status === 429 || error.code === 'rate_limited')
  );
}

function HomeLink({ signedIn }: { readonly signedIn: boolean }) {
  const { t } = useTranslation();
  return signedIn ? (
    <Link to="/w">{t('invitation.goToWorkspaces')}</Link>
  ) : (
    <Link to="/">{t('invitation.goHome')}</Link>
  );
}

/** Unknown, expired, used, replaced, revoked or malformed: one page, no detail about the invitation. */
function InvalidInvitation() {
  const { t } = useTranslation();
  const session = useCurrentUser();
  return (
    <>
      <h1>{t('invitation.invalid.heading')}</h1>
      <p>{t('invitation.invalid.message')}</p>
      <p>
        <HomeLink signedIn={session.status === 'signedIn'} />
      </p>
    </>
  );
}

interface DeclineDialogProps {
  readonly token: string;
  readonly workspaceName: string;
  readonly open: boolean;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly onDeclined: () => void;
  readonly onGone: () => void;
}

/** Mounted afresh for every opening (the view changes its `key`), so errors start empty. */
function DeclineDialog({
  token,
  workspaceName,
  open,
  openerRef,
  onClose,
  onDeclined,
  onGone,
}: DeclineDialogProps) {
  const { t } = useTranslation();
  const form = useFormSubmit<never, string>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'invitation.rateLimited',
    validate: () => ({ ok: true, body: token }),
    send: async (value) => {
      await declineInvitation(value);
      onClose();
      onDeclined();
    },
    onError: (error) => {
      if (isInvitationGone(error)) onGone();
    },
  });

  return (
    <ConfirmDialog
      open={open}
      title={t('invitation.declineTitle', { name: workspaceName })}
      description={t('invitation.declineDescription', { name: workspaceName })}
      confirmLabel={t('invitation.declineConfirm')}
      busyConfirmLabel={t('invitation.declining')}
      cancelLabel={t('invitation.cancel')}
      pending={form.pending}
      onSubmit={form.handleSubmit}
      onCancel={onClose}
      returnFocusRef={openerRef}
    >
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
    </ConfirmDialog>
  );
}

/** The dialog and its opener are gone after a decline: focus moves to the result so it is announced. */
function DeclinedNotice({
  workspaceName,
  signedIn,
}: {
  readonly workspaceName: string;
  readonly signedIn: boolean;
}) {
  const { t } = useTranslation();
  const statusRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    statusRef.current?.focus();
  }, []);
  return (
    <>
      <p ref={statusRef} tabIndex={-1} role="status" className="form__status">
        {t('invitation.declined', { name: workspaceName })}
      </p>
      <p>
        <HomeLink signedIn={signedIn} />
      </p>
    </>
  );
}

type JoinProblem = 'verify' | null;

interface InvitationViewProps {
  readonly token: string;
  readonly preview: InvitationPreviewResponse;
  readonly user: CurrentUser | null;
  readonly sessionReady: boolean;
  readonly onSignedOut: () => void;
}

function InvitationView({ token, preview, user, sessionReady, onSignedOut }: InvitationViewProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [gone, setGone] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [openings, setOpenings] = useState(0);
  const [joinProblem, setJoinProblem] = useState<JoinProblem>(null);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const signingOut = useRef(false);
  // Set once the server accepted: the page is still mounted until the navigation renders.
  const accepted = useRef(false);
  const declineOpenerRef = useRef<HTMLButtonElement>(null);
  const path = invitePath(token);

  const join = useFormSubmit<never, string>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'invitation.rateLimited',
    validate: () => (accepted.current ? { ok: false, fields: {} } : { ok: true, body: token }),
    send: async (value) => {
      setJoinProblem(null);
      const { workspaceId } = await acceptInvitation(value);
      accepted.current = true;
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      // Leave the page before the preview goes, or this page would request it again.
      await navigate(`/w/${workspaceId}`, { replace: true });
      queryClient.removeQueries({ queryKey: QUERY_KEYS.invitation(value) });
    },
    mapError: (error): FormErrors<never> | undefined => {
      if (!(error instanceof ApiRequestError)) return undefined;
      const handled =
        isInvitationGone(error) ||
        error.code === 'invitation_email_mismatch' ||
        error.code === 'email_not_verified' ||
        error.status === 401 ||
        error.code === 'unauthenticated';
      return handled ? { fields: {} } : undefined;
    },
    onError: (error) => {
      if (isInvitationGone(error)) {
        setGone(true);
      } else if (error.code === 'invitation_email_mismatch') {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
      } else if (error.code === 'email_not_verified') {
        setJoinProblem('verify');
      } else if (error.status === 401 || error.code === 'unauthenticated') {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
      }
    },
  });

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
    // The page stays; its parent mounts the queries again so the preview is asked for once more.
    onSignedOut();
  }

  if (gone) return <InvalidInvitation />;

  const signedIn = user !== null;
  if (declined) {
    return <DeclinedNotice workspaceName={preview.workspaceName} signedIn={signedIn} />;
  }

  const matches = user !== null && user.email.toLowerCase() === preview.email.toLowerCase();
  const role = t(`workspace.role.${preview.role}`);
  let actions;
  if (!sessionReady) {
    actions = null;
  } else if (user && !matches) {
    actions = (
      <>
        <p>{t('invitation.otherEmail', { invited: preview.email, own: user.email })}</p>
        <button
          type="button"
          className="button button--secondary"
          onClick={() => void handleSignOut()}
        >
          {t('invitation.signOut')}
        </button>
        {signOutFailed ? (
          <p role="alert" className="form__error">
            {t('header.signOutError')}
          </p>
        ) : null}
      </>
    );
  } else {
    actions = (
      <>
        {user ? (
          <form noValidate className="form" onSubmit={join.handleSubmit}>
            <FormAlert
              message={join.errors.form ? t(join.errors.form) : undefined}
              alertKey={join.failedSubmits}
            />
            {joinProblem === 'verify' ? (
              <>
                <p role="alert" className="form__error">
                  {t('invitation.verifyFirst')}
                </p>
                <ResendLinkButton email={user.email} next={path} />
              </>
            ) : null}
            <SubmitButton
              pending={join.pending}
              label={t('invitation.join')}
              busyLabel={t('invitation.joining')}
            />
          </form>
        ) : (
          <p className="actions">
            <Link
              className="button button--primary"
              to={authPathFor('/signin', path)}
              state={{ email: preview.email }}
            >
              {t('invitation.signIn')}
            </Link>
            <Link
              className="button button--secondary"
              to={authPathFor('/signup', path)}
              state={{ email: preview.email }}
            >
              {t('invitation.createAccount')}
            </Link>
          </p>
        )}
        <button
          ref={declineOpenerRef}
          type="button"
          className="button button--secondary"
          onClick={() => {
            setOpenings((count) => count + 1);
            setDeclineOpen(true);
          }}
        >
          {t('invitation.decline')}
        </button>
        <DeclineDialog
          key={openings}
          token={token}
          workspaceName={preview.workspaceName}
          open={declineOpen}
          openerRef={declineOpenerRef}
          onClose={() => setDeclineOpen(false)}
          onDeclined={() => setDeclined(true)}
          onGone={() => setGone(true)}
        />
      </>
    );
  }

  return (
    <>
      <h1 className="text-wrap-anywhere">
        {t('invitation.heading', { name: preview.workspaceName })}
      </h1>
      <p className="text-wrap-anywhere">
        {preview.inviterName
          ? t('invitation.invitedBy', { inviter: preview.inviterName, role })
          : t('invitation.invitedAnonymous', { role })}
      </p>
      <p className="text-wrap-anywhere">{t('invitation.emailLine', { email: preview.email })}</p>
      <p>{t('invitation.expires', { date: new Date(preview.expiresAt) })}</p>
      {actions}
    </>
  );
}

interface InvitationLoaderProps {
  readonly token: string;
  readonly onSignedOut: () => void;
}

function InvitationLoader({ token, onSignedOut }: InvitationLoaderProps) {
  const { t } = useTranslation();
  const session = useCurrentUser();
  const preview = useInvitationPreviewQuery(token, true);

  if (preview.isPending) return <SessionLoading message={t('invitation.loading')} />;
  if (preview.isError) {
    if (isInvitationGone(preview.error)) return <InvalidInvitation />;
    return (
      <SessionError
        message={
          isRateLimited(preview.error) ? t('invitation.rateLimited') : t('invitation.loadError')
        }
        retryLabel={t('invitation.retry')}
        onRetry={() => void preview.refetch()}
      />
    );
  }
  return (
    <>
      <InvitationView
        token={token}
        preview={preview.data}
        user={session.status === 'signedIn' ? session.user : null}
        sessionReady={session.status === 'signedIn' || session.status === 'signedOut'}
        onSignedOut={onSignedOut}
      />
      {session.status === 'error' ? <SessionError onRetry={session.refetch} /> : null}
    </>
  );
}

/** `/invite/:token`: public; shows the invitation and lets the invitee join or decline it. */
export function AcceptInvitationPage() {
  const { t } = useTranslation();
  const { token = '' } = useParams();
  const [generation, setGeneration] = useState(0);
  useDocumentTitle(t('invitation.title'));

  // A malformed token never reaches the server.
  if (!invitationTokenSchema.safeParse(token).success) return <InvalidInvitation />;
  return (
    <InvitationLoader
      key={generation}
      token={token}
      onSignedOut={() => setGeneration((count) => count + 1)}
    />
  );
}
