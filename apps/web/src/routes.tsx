import { lazy } from 'react';
import type { RouteObject } from 'react-router';
import { bigScreenRoutes } from './bigScreenRoutes';
import { Layout } from './components/Layout';
import { onDemand } from './components/onDemand';
import { RequireAuth } from './components/RequireAuth';
import { SessionLoading } from './components/SessionStatus';
import { WorkspaceLayout } from './components/WorkspaceLayout';
import { CheckEmailPage } from './pages/CheckEmailPage';
import { ConfirmEmailChangePage } from './pages/ConfirmEmailChangePage';
import { CreateWorkspacePage } from './pages/CreateWorkspacePage';
import { ErrorPage } from './pages/ErrorPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { JoinPage } from './pages/JoinPage';
import { JoinCodePage } from './pages/JoinCodePage';
import { LivePage } from './pages/LivePage';
import { AcceptInvitationPage } from './pages/AcceptInvitationPage';
import { LandingPage } from './pages/LandingPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { SignInPage } from './pages/SignInPage';
import { SignUpPage } from './pages/SignUpPage';
import { VerifyEmailPage } from './pages/VerifyEmailPage';
import { WorkspaceRedirectPage } from './pages/WorkspaceRedirectPage';

// Host-only pages, loaded on demand: the audience's phones only need the join and live pages.
const AccountPage = lazy(async () => ({
  default: (await import('./pages/AccountPage')).AccountPage,
}));
const EditorPage = lazy(async () => ({ default: (await import('./pages/EditorPage')).EditorPage }));
const MembersPage = lazy(async () => ({
  default: (await import('./pages/MembersPage')).MembersPage,
}));
const PresenterPage = lazy(async () => ({
  default: (await import('./pages/PresenterPage')).PresenterPage,
}));
const RemotePage = lazy(async () => ({ default: (await import('./pages/RemotePage')).RemotePage }));
const ArchivePage = lazy(async () => ({
  default: (await import('./pages/ArchivePage')).ArchivePage,
}));
const LibraryPage = lazy(async () => ({
  default: (await import('./pages/LibraryPage')).LibraryPage,
}));
const WorkspaceSettingsPage = lazy(async () => ({
  default: (await import('./pages/WorkspaceSettingsPage')).WorkspaceSettingsPage,
}));

const pageRoutes: RouteObject[] = [
  { path: '/', element: <LandingPage /> },
  { path: '/join/:code?', element: <JoinPage /> },
  { path: '/j/:code', element: <JoinCodePage /> },
  { path: '/live/:sessionId', element: <LivePage /> },
  { path: '/invite/:token', element: <AcceptInvitationPage /> },
  { path: '/signin', element: <SignInPage /> },
  { path: '/signup', element: <SignUpPage /> },
  { path: '/signup/check-email', element: <CheckEmailPage /> },
  { path: '/verify-email', element: <VerifyEmailPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  // Public: the link is often opened in a browser that is not signed in.
  { path: '/account/confirm-email', element: <ConfirmEmailChangePage /> },
  {
    path: '/account',
    element: <RequireAuth>{onDemand(AccountPage, <SessionLoading />)}</RequireAuth>,
  },
  {
    path: '/w',
    element: (
      <RequireAuth>
        <WorkspaceRedirectPage />
      </RequireAuth>
    ),
  },
  {
    path: '/w/:workspaceId',
    element: (
      <RequireAuth>
        <WorkspaceLayout />
      </RequireAuth>
    ),
    children: [
      { index: true, element: onDemand(LibraryPage, <SessionLoading />) },
      { path: 'archive', element: onDemand(ArchivePage, <SessionLoading />) },
      { path: 'p/:presentationId', element: onDemand(EditorPage, <SessionLoading />) },
      { path: 's/:sessionId/present', element: onDemand(PresenterPage, <SessionLoading />) },
      { path: 's/:sessionId/remote', element: onDemand(RemotePage, <SessionLoading />) },
      { path: 'members', element: onDemand(MembersPage, <SessionLoading />) },
      { path: 'settings', element: onDemand(WorkspaceSettingsPage, <SessionLoading />) },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/workspaces/new',
    element: (
      <RequireAuth>
        <CreateWorkspacePage />
      </RequireAuth>
    ),
  },
  { path: '*', element: <NotFoundPage /> },
];

/** Wraps page routes in the layout; the error element sits inside it so the header and skip link survive. */
export function createRoutes(pages: RouteObject[]): RouteObject[] {
  return [
    {
      element: <Layout />,
      children: [{ errorElement: <ErrorPage />, children: pages }],
    },
  ];
}

export const routes: RouteObject[] = [...createRoutes(pageRoutes), bigScreenRoutes];
