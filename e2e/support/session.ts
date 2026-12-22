import type { Page } from '@playwright/test';

/**
 * The network answers a signed-in page needs (the session, the delete dialog's check and the
 * workspace list); nothing is ever submitted. The address is a made-up one in a mocked response
 * that never reaches the server.
 */
export async function signInAsAda(
  page: Page,
  user: { displayName?: string; email?: string } = {},
): Promise<void> {
  await page.route('**/api/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        user: {
          id: 'e2e-user-ada',
          email: 'ada@example.com',
          displayName: 'Ada',
          emailVerified: true,
          ...user,
        },
        sessionExpiresAt: '2099-01-01T00:00:00.000Z',
      }),
    }),
  );
  // Without this the unmocked check reaches the real server as a visitor, answers 401 and ends the session.
  await page.route('**/api/me/deletion-check', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ blocking: [], deletedWithAccount: [] }),
    }),
  );
  // The header's workspace switcher loads this when it opens; unmocked it would end the session the same way.
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ workspaces: [] }),
    }),
  );
}
