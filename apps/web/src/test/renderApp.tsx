import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, type RouteObject } from 'react-router';
// Loaded up front, so that a lazy route resolves at once and no test waits for a module transform.
import '../pages/AccountPage';
import '../pages/ArchivePage';
import '../pages/DisplayPage';
import '../pages/EditorPage';
import '../pages/LibraryPage';
import '../pages/MembersPage';
import '../pages/PresenterPage';
import '../pages/RemotePage';
import '../pages/ScreenPage';
import '../pages/WorkspaceSettingsPage';
import { App } from '../App';
import { routes } from '../routes';

export function renderApp(
  path: string | { pathname: string; search?: string; state?: unknown },
  appRoutes: RouteObject[] = routes,
) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  // No delay between the one retry the session query is allowed.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const result = render(<App router={router} queryClient={queryClient} />);
  return { ...result, router, queryClient };
}
