import type { RouteObject } from 'react-router';
import { Layout } from './components/Layout';
import { ErrorPage } from './pages/ErrorPage';
import { JoinPage } from './pages/JoinPage';
import { LandingPage } from './pages/LandingPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { SignInPage } from './pages/SignInPage';

const pageRoutes: RouteObject[] = [
  { path: '/', element: <LandingPage /> },
  { path: '/join/:code?', element: <JoinPage /> },
  { path: '/signin', element: <SignInPage /> },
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

export const routes = createRoutes(pageRoutes);
