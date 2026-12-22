import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { DeleteAccountSection } from '../components/DeleteAccountSection';
import { DisplayNameSection } from '../components/DisplayNameSection';
import { EmailSection } from '../components/EmailSection';
import { PasswordSection } from '../components/PasswordSection';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import type { MessageKey } from '../services/validation';

const ACCOUNT_PATH = '/account';

interface LinkResult {
  readonly role: 'status' | 'alert';
  readonly message: MessageKey;
  /** The email address changed on the server: ask for the session again. */
  readonly refreshSession: boolean;
}

// The change-email links redirect here; any other value shows nothing and is never displayed.
const EMAIL_RESULTS: ReadonlyMap<string, LinkResult> = new Map([
  ['approved', { role: 'status', message: 'account.linkResult.approved', refreshSession: false }],
  ['changed', { role: 'status', message: 'account.linkResult.changed', refreshSession: true }],
]);

const EXPIRED: LinkResult = {
  role: 'alert',
  message: 'account.linkResult.expired',
  refreshSession: false,
};
const INVALID: LinkResult = {
  role: 'alert',
  message: 'account.linkResult.invalid',
  refreshSession: false,
};
const ERROR_RESULTS: ReadonlyMap<string, LinkResult> = new Map([
  ['TOKEN_EXPIRED', EXPIRED],
  ['INVALID_TOKEN', INVALID],
  ['USER_NOT_FOUND', INVALID],
  [
    'INVALID_USER',
    { role: 'alert', message: 'account.linkResult.otherAccount', refreshSession: false },
  ],
]);

function readLinkResult(params: URLSearchParams): LinkResult | undefined {
  const error = params.get('error');
  if (error) return ERROR_RESULTS.get(error);
  return EMAIL_RESULTS.get(params.get('email') ?? '');
}

/** Rendered inside `RequireAuth`: a signed-in presenter changes their name, password and email or deletes the account. */
export function AccountPage() {
  const { t } = useTranslation();
  const session = useCurrentUser();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { search } = useLocation();
  // Only the first render's query counts: the result is kept in memory and leaves the address bar.
  const [linkResult] = useState(() => readLinkResult(searchParams));
  const refreshSession = linkResult?.refreshSession === true;
  useDocumentTitle(t('account.title'));

  useEffect(() => {
    if (refreshSession) void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
  }, [refreshSession, queryClient]);

  useEffect(() => {
    // Replace the whole location (no query, no state) so the result is not left in the history entry.
    if (search) void navigate(ACCOUNT_PATH, { replace: true });
  }, [search, navigate]);

  if (session.status !== 'signedIn') return null;
  const { user } = session;

  return (
    <>
      <h1>{t('account.heading')}</h1>
      {linkResult ? (
        <p
          role={linkResult.role}
          className={linkResult.role === 'alert' ? 'form__error' : 'form__status'}
        >
          {t(linkResult.message)}
        </p>
      ) : null}
      <DisplayNameSection displayName={user.displayName} />
      <PasswordSection />
      <EmailSection currentEmail={user.email} />
      <DeleteAccountSection />
    </>
  );
}
