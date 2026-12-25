import type { RouteObject } from 'react-router';
import { bigScreenRoutes } from './bigScreenRoutes';
import { Layout } from './components/Layout';
import { RequireAuth } from './components/RequireAuth';
import { WorkspaceLayout } from './components/WorkspaceLayout';
import { AccountPage } from './pages/AccountPage';
import { CheckEmailPage } from './pages/CheckEmailPage';
import { CreateWorkspacePage } from './pages/CreateWorkspacePage';
import { EditorPage } from './pages/EditorPage';
import { ErrorPage } from './pages/ErrorPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { JoinPage } from './pages/JoinPage';
import { JoinCodePage } from './pages/JoinCodePage';
import { LivePage } from './pages/LivePage';
import { AcceptInvitationPage } from './pages/AcceptInvitationPage';
import { LandingPage } from './pages/LandingPage';
import { MembersPage } from './pages/MembersPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PresenterPage } from './pages/PresenterPage';
import { RemotePage } from './pages/RemotePage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { SignInPage } from './pages/SignInPage';
import { SignUpPage } from './pages/SignUpPage';
import { VerifyEmailPage } from './pages/VerifyEmailPage';
import { ArchivePage } from './pages/ArchivePage';
import { LibraryPage } from './pages/LibraryPage';
import { WorkspaceRedirectPage } from './pages/WorkspaceRedirectPage';
import { WorkspaceSettingsPage } from './pages/WorkspaceSettingsPage';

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
  {
    path: '/account',
    element: (
      <RequireAuth>
        <AccountPage />
      </RequireAuth>
    ),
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
      { index: true, element: <LibraryPage /> },
      { path: 'archive', element: <ArchivePage /> },
      { path: 'p/:presentationId', element: <EditorPage /> },
      { path: 's/:sessionId/present', element: <PresenterPage /> },
      { path: 's/:sessionId/remote', element: <RemotePage /> },
      { path: 'members', element: <MembersPage /> },
      { path: 'settings', element: <WorkspaceSettingsPage /> },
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
