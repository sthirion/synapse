import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { safeNextPath } from '../services/navigation';
import { SessionLoading } from './SessionStatus';

interface RedirectIfSignedInProps {
  readonly children: ReactNode;
}

/** Keeps a signed-in presenter off the sign-in and sign-up forms. */
export function RedirectIfSignedIn({ children }: RedirectIfSignedInProps) {
  const session = useCurrentUser();
  const [searchParams] = useSearchParams();

  if (session.status === 'loading') return <SessionLoading />;
  if (session.status === 'signedIn') {
    return <Navigate replace to={safeNextPath(searchParams.get('next'))} />;
  }
  return <>{children}</>;
}
