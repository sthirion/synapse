import { randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { tabTo } from './support/keyboard';
import { PHONE } from './support/layout';
import { expectPhoneReady, LONG_NICKNAME, LONG_TITLE } from './support/phone';

test.use({ viewport: PHONE });

const CODE = '482913';
const SESSION_ID = randomUUID();
const LOOKUP_ROUTE = `**/api/live/codes/${CODE}`;
const JOIN_ROUTE = '**/api/live/join';
const SESSION = { sessionId: SESSION_ID, title: LONG_TITLE };

const LOCKED = 'The host has locked joining. Ask the host to unlock it, then try again.';
const FULL = 'This session is full.';
const LIMITED = 'Too many attempts. Wait a minute and try again.';
const FAILED_LOOKUP = 'We could not look up this session.';
const REJOIN = 'Join again with another nickname. Your earlier one stays reserved.';

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const apiError = (route: Route, status: number, code: string) =>
  json(route, status, { error: { code, message: 'Refused.', requestId: 'e2e' } });

const joinable = (page: Page) =>
  page.route(LOOKUP_ROUTE, (route) => json(route, 200, { ...SESSION, joinable: true }));

const alert = (page: Page) => page.getByRole('alert');
const nickname = (page: Page) => page.getByLabel('Nickname');
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });

async function submitNickname(page: Page, value: string): Promise<void> {
  await nickname(page).fill(value);
  await page.getByRole('button', { name: 'Join' }).click();
}

test.describe('Join pages on a 320 px phone @TEST', () => {
  test('visitor enters a code with the keyboard', async ({ page }) => {
    // Given
    await joinable(page);
    await page.goto('/join');
    await expectPhoneReady(page);

    // When
    await tabTo(page, page.getByLabel('Session code'));
    await page.keyboard.press('Enter');

    // Then
    await expect(alert(page)).toHaveText('Enter the 6-digit session code.');
    await expectPhoneReady(page);

    // When
    await page.keyboard.type('482 913');
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(/\/j\/482913$/);
    await expect(heading(page, LONG_TITLE)).toBeVisible();
  });

  test('participant joins with the keyboard while the button shows the request', async ({
    page,
  }) => {
    // Given
    const sent: unknown[] = [];
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await joinable(page);
    await page.route(JOIN_ROUTE, async (route) => {
      sent.push(route.request().postDataJSON());
      await held;
      await json(route, 201, {
        sessionId: SESSION_ID,
        participant: { id: randomUUID(), nickname: LONG_NICKNAME },
      });
    });
    await page.goto(`/j/${CODE}`);
    await expect(heading(page, LONG_TITLE)).toBeVisible();
    await expect(page).toHaveTitle(`${LONG_TITLE} - Synapse`);
    await expectPhoneReady(page);

    // When
    await tabTo(page, nickname(page));
    await page.keyboard.type(LONG_NICKNAME);
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByRole('button', { name: 'Joining...' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expectPhoneReady(page);

    // When
    release?.();

    // Then
    await expect(page).toHaveURL(new RegExp(`/live/${SESSION_ID}$`));
    expect(sent).toEqual([{ code: CODE, nickname: LONG_NICKNAME }]);
  });

  test('participant sees what is wrong with a nickname', async ({ page }) => {
    // Given
    await joinable(page);
    await page.route(JOIN_ROUTE, (route) => apiError(route, 409, 'nickname_taken'));
    await page.goto(`/j/${CODE}`);

    for (const [value, message] of [
      ['   ', 'Enter a nickname.'],
      [`${LONG_NICKNAME}W`, 'Nickname must be at most 24 characters.'],
      ['Ada\u0007Lovelace', 'Nickname cannot contain control characters.'],
      [LONG_NICKNAME, 'Someone in this session already uses this nickname. Choose another.'],
    ] as const) {
      // When
      await submitNickname(page, value);

      // Then
      await expect(page.getByText(message)).toBeVisible();
      await expect(nickname(page)).toBeFocused();
      await expectPhoneReady(page);
    }
  });

  for (const [status, code, message] of [
    [409, 'joining_locked', LOCKED],
    [409, 'session_full', FULL],
    [429, 'rate_limited', LIMITED],
    [500, 'internal_error', 'Something went wrong. Try again.'],
  ] as const) {
    test(`participant refused with ${code} keeps the form and the nickname`, async ({ page }) => {
      // Given
      await joinable(page);
      await page.route(JOIN_ROUTE, (route) => apiError(route, status, code));
      await page.goto(`/j/${CODE}`);

      // When
      await submitNickname(page, LONG_NICKNAME);

      // Then
      await expect(alert(page)).toHaveText(message);
      await expect(nickname(page)).toHaveValue(LONG_NICKNAME);
      await expectPhoneReady(page);
    });
  }

  test('removed participant sees only that the host removed them', async ({ page }) => {
    // Given
    await joinable(page);
    await page.route(JOIN_ROUTE, (route) => apiError(route, 403, 'participant_removed'));
    await page.goto(`/j/${CODE}`);

    // When
    await submitNickname(page, LONG_NICKNAME);

    // Then
    await expect(heading(page, 'You were removed from this session')).toBeFocused();
    await expect(nickname(page)).toHaveCount(0);
    await expectPhoneReady(page);
  });

  for (const [reason, message] of [
    ['locked', LOCKED],
    ['full', FULL],
  ] as const) {
    test(`visitor of a ${reason} session tries again with the keyboard`, async ({ page }) => {
      // Given
      let lookups = 0;
      await page.route(LOOKUP_ROUTE, (route) => {
        lookups += 1;
        return json(route, 200, { ...SESSION, joinable: false, reason });
      });
      await page.goto(`/j/${CODE}`);
      await expect(page.getByText(message)).toBeVisible();
      await expect(nickname(page)).toHaveCount(0);
      await expectPhoneReady(page);

      // When
      const answered = page.waitForResponse(LOOKUP_ROUTE);
      await tabTo(page, page.getByRole('button', { name: 'Try again' }));
      await page.keyboard.press('Enter');
      await answered;

      // Then
      await expect(page.getByText(message)).toBeVisible();
      expect(lookups).toBe(2);
    });
  }

  for (const failure of [
    { name: '429', message: LIMITED, answer: (r: Route) => apiError(r, 429, 'rate_limited') },
    { name: 'a 500', message: FAILED_LOOKUP, answer: (r: Route) => apiError(r, 500, 'internal') },
    { name: 'a network failure', message: FAILED_LOOKUP, answer: (r: Route) => r.abort('failed') },
  ]) {
    test(`visitor recovers from ${failure.name} on the lookup`, async ({ page }) => {
      // Given
      let failing = true;
      await page.route(LOOKUP_ROUTE, (route) =>
        failing ? failure.answer(route) : json(route, 200, { ...SESSION, joinable: true }),
      );
      await page.goto(`/j/${CODE}`);
      await expect(alert(page)).toHaveText(failure.message);
      await expectPhoneReady(page);

      // When
      failing = false;
      await tabTo(page, page.getByRole('button', { name: 'Try again' }));
      await page.keyboard.press('Enter');

      // Then
      await expect(nickname(page)).toBeVisible();
      await expect(heading(page, LONG_TITLE)).toBeFocused();
    });
  }

  test('visitor waits for the lookup', async ({ page }) => {
    // Given
    await page.route(LOOKUP_ROUTE, () => {});

    // When
    await page.goto(`/j/${CODE}`);

    // Then
    await expect(page.getByRole('status')).toHaveText('Looking up the session...');
    await expectPhoneReady(page);
  });

  for (const [name, path, sent] of [
    ['an unknown code', `/j/${CODE}`, [`/api/live/codes/${CODE}`]],
    ['a malformed code', '/j/48-29', []],
  ] as const) {
    test(`visitor with ${name} can enter another one`, async ({ page }) => {
      // Given
      const requests: string[] = [];
      await page.route('**/api/live/**', (route) => {
        requests.push(new URL(route.request().url()).pathname);
        return apiError(route, 404, 'session_not_found');
      });
      await page.goto(path);
      await expect(heading(page, 'No session with this code')).toBeVisible();
      expect(requests).toEqual(sent);
      await expectPhoneReady(page);

      // When
      await tabTo(page, page.getByRole('link', { name: 'Enter another code' }));
      await page.keyboard.press('Enter');

      // Then
      await expect(page).toHaveURL(/\/join$/);
    });
  }

  for (const [name, lookup, below] of [
    ['above the form', { joinable: true }, 'Up to 24 characters'],
    ['above the locked message', { joinable: false, reason: 'locked' }, LOCKED],
  ] as const) {
    test(`participant who lost their seat sees the notice ${name}`, async ({ page }) => {
      // Given a marker for a session whose real handshake refuses this browser
      await page.route(LOOKUP_ROUTE, (route) => json(route, 200, { ...SESSION, ...lookup }));
      await page.goto('/join');
      await page.evaluate(([key, code]) => window.localStorage.setItem(key, code), [
        `synapse.join.${SESSION_ID}`,
        CODE,
      ] as const);

      // When
      await page.goto(`/live/${SESSION_ID}`);

      // Then
      await expect(page).toHaveURL(/\/j\/482913$/);
      await expect(page.getByText(REJOIN)).toBeVisible();
      await expect(page.getByText(below)).toBeVisible();
      await expectPhoneReady(page);
    });
  }
});
