import {
  confirmFromLink,
  createSignedInHost,
  newHostIdentity,
  signOutThroughMenu,
  signUpThroughUi,
  submitSignIn,
  userMenuButton,
} from './helpers/host';
import { expect, test } from './helpers/fixtures';
import { waitForMailLink, waitForMessages } from './helpers/outbox';
import { PHONE } from './support/layout';

const ACCOUNT_SIGN_IN = '/signin?next=%2Faccount';
const INVALID_CREDENTIALS = 'Email or password is incorrect.';

function journey(sizeLabel: string): void {
  test(`a new host signs up, verifies, signs out and signs in again at ${sizeLabel}`, async ({
    page,
    request,
  }) => {
    // Given
    const host = newHostIdentity();

    // When
    await signUpThroughUi(page, host);

    // Then
    await expect(page).toHaveURL(/\/signup\/check-email$/);

    // When
    await confirmFromLink(
      page,
      await waitForMailLink(request, host.email, 'verify-email'),
      host.password,
    );

    // Then
    await expect(userMenuButton(page, host.displayName)).toBeVisible();
    await page.goto('/account');
    await expect(page.getByRole('main')).toContainText(host.email);

    // When
    await signOutThroughMenu(page, host.displayName);

    // Then
    await page.goto('/account');
    await expect(page).toHaveURL(/\/signin\?next=%2Faccount$/);

    // When
    await submitSignIn(page, host, ACCOUNT_SIGN_IN);

    // Then
    await expect(page).toHaveURL(/\/account$/);
    await expect(userMenuButton(page, host.displayName)).toBeVisible();
  });
}

test.describe('Sign-up, verify, sign-out and sign-in at 1280 px @TEST', () => {
  journey('1280 px');
});

test.describe('Sign-up, verify, sign-out and sign-in at 320 px @TEST', () => {
  test.use({ viewport: PHONE });
  journey('320 px');
});

test.describe('Sign-in refusals @TEST', () => {
  test('a host who did not verify stays signed out and gets a second verification mail', async ({
    page,
    request,
  }) => {
    // Given
    const host = newHostIdentity();
    await signUpThroughUi(page, host);

    // When
    await submitSignIn(page, host);

    // Then
    await expect(
      page.getByRole('alert').filter({ hasText: 'Verify your email before signing in.' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send another link' })).toBeVisible();
    await expect(page).toHaveURL(/\/signin$/);
    expect((await page.request.get('/api/me')).status()).toBe(401);
    expect(
      await waitForMessages(request, host.email, 'verify-email', { minCount: 2 }),
    ).toHaveLength(2);
  });

  test('a verified host with a wrong password sees the invalid-credentials error', async ({
    page,
    request,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    await signOutThroughMenu(page, host.displayName);

    // When
    await submitSignIn(page, { email: host.email, password: `${host.password}-wrong` });

    // Then
    await expect(page.getByRole('alert').filter({ hasText: INVALID_CREDENTIALS })).toBeVisible();
    await expect(page).toHaveURL(/\/signin$/);
  });
});
