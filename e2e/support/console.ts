import type { ConsoleMessage } from '@playwright/test';

const SESSION_PROBE_PATH = '/api/me';
const UNAUTHORIZED = '401';

/**
 * Chromium logs "Failed to load resource" for the signed-out `GET /api/me` answering 401.
 * Only that exact URL with status 401 is expected; the text alone never decides.
 */
export function isExpectedSessionProbe(message: ConsoleMessage): boolean {
  const { url } = message.location();
  const path = url.split(/[?#]/)[0] ?? '';
  return (
    message.type() === 'error' &&
    path.endsWith(SESSION_PROBE_PATH) &&
    message.text().startsWith('Failed to load resource') &&
    message.text().includes(UNAUTHORIZED)
  );
}
