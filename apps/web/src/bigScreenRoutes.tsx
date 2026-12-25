import { lazy, Suspense, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteObject } from 'react-router';
import { BigScreenShell } from './components/bigscreen/BigScreenShell';
import { HeadingScreen } from './components/live/HeadingScreen';
import { ErrorPage } from './pages/ErrorPage';

// Loaded on demand, so that phones do not download the QR code library.
const ScreenPage = lazy(async () => ({ default: (await import('./pages/ScreenPage')).ScreenPage }));
const DisplayPage = lazy(async () => ({
  default: (await import('./pages/DisplayPage')).DisplayPage,
}));

function Loading() {
  const { t } = useTranslation();
  return <HeadingScreen heading={t('session.loading')} />;
}

const onDemand = (Page: ComponentType) => (
  <Suspense fallback={<Loading />}>
    <Page />
  </Suspense>
);

/** Outside the app layout: no header and no workspace navigation. */
export const bigScreenRoutes: RouteObject = {
  element: <BigScreenShell />,
  children: [
    {
      errorElement: <ErrorPage />,
      children: [
        { path: '/w/:workspaceId/s/:sessionId/screen', element: onDemand(ScreenPage) },
        { path: '/display/:token', element: onDemand(DisplayPage) },
      ],
    },
  ],
};
