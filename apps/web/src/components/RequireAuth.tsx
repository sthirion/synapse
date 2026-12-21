import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { signInPathFor } from '../services/navigation';
import { SessionError, SessionLoading } from './SessionStatus';

interface RequireAuthProps {
  readonly children: ReactNode;
}

/** Renders its children for a signed-in presenter; a signed-out visitor is sent to `/signin?next=`. */
export function RequireAuth({ children }: RequireAuthProps) {
  const session = useCurrentUser();
  const location = useLocation();

  switch (session.status) {
    case 'loading':
      return <SessionLoading />;
    case 'error':
      return <SessionError onRetry={session.refetch} />;
    case 'signedOut':
      return (
        <Navigate
          replace
          to={signInPathFor(`${location.pathname}${location.search}${location.hash}`)}
        />
      );
    case 'signedIn':
      return <>{children}</>;
  }
}
