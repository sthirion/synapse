import type { ConsoleMessage, Page } from '@playwright/test';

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

export interface Problems {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly failedRequests: string[];
}

/** Collects what goes wrong on `page`; call it before the first navigation that should be watched. */
export async function watchForProblems(page: Page): Promise<Problems> {
  const problems: Problems = { consoleErrors: [], pageErrors: [], failedRequests: [] };
  page.on('console', (message) => {
    if (message.type() === 'error' && !isExpectedSessionProbe(message)) {
      problems.consoleErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => problems.pageErrors.push(error.message));
  page.on('requestfailed', (request) => problems.failedRequests.push(request.url()));
  await page.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { cspViolations: string[] }).cspViolations = violations;
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return problems;
}

/** The CSP violations of the current document, recorded since `watchForProblems`. */
export async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations);
}
