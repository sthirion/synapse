import './zod-config';
import './i18n';
import { QueryClient } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { App } from './App';
import { routes } from './routes';
import './styles/theme.css';
import './styles/global.css';
import './styles/editor.css';
import './styles/session.css';
import './styles/bigscreen.css';
import './styles/desktop.css';
import './styles/shell.css';
import './styles/phone.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

createRoot(rootElement).render(
  <StrictMode>
    <App router={createBrowserRouter(routes)} queryClient={new QueryClient()} />
  </StrictMode>,
);
