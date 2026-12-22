import { expect, test } from './helpers/fixtures';
import {
  createSignedInHost,
  signOutThroughMenu,
  submitSignIn,
  userMenuButton,
} from './helpers/host';
import { uniqueEmail, uniquePassword } from './helpers/identity';
import { countMessages, waitForMailLink } from './helpers/outbox';

const INVALID_CREDENTIALS = 'Email or password is incorrect.';
const RESET_SENT = 'If an account exists for this address, we sent a link to reset your password.';
const ACCOUNT_SIGN_IN = '/signin?next=%2Faccount';

test.describe('Forgot password @TEST', () => {
  test('a host resets the password by email, the old password and the used link stop working, an unknown email gets no mail', async ({
    page,
    request,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    await signOutThroughMenu(page, host.displayName);
    const unknownEmail = uniqueEmail();
    const newPassword = uniquePassword();

    // When: the unknown address first, then the known one
    for (const email of [unknownEmail, host.email]) {
      await page.goto('/forgot-password');
      await page.getByLabel('Email').fill(email);
      await page.getByRole('button', { name: 'Send reset link' }).click();

      // Then
      await expect(page.getByRole('status').filter({ hasText: RESET_SENT })).toBeVisible();
    }
    const resetLink = await waitForMailLink(request, host.email, 'reset-password');

    // Then: the unknown address received nothing
    expect(await countMessages(request, unknownEmail)).toBe(0);

    // When
    await page.goto(resetLink);
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByRole('button', { name: 'Set new password' }).click();
    await expect(page).toHaveURL(/\/signin$/);
    await submitSignIn(page, { email: host.email, password: newPassword });

    // Then
    await expect(userMenuButton(page, host.displayName)).toBeVisible();

    // When
    await signOutThroughMenu(page, host.displayName);
    await submitSignIn(page, host);

    // Then
    await expect(page.getByRole('alert').filter({ hasText: INVALID_CREDENTIALS })).toBeVisible();

    // When
    await page.goto(resetLink);

    // Then
    await expect(
      page.getByRole('heading', { level: 1, name: 'Reset link not valid' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Request a new link' })).toBeVisible();
  });
});

test.describe('Change password @TEST', () => {
  test('changing the password signs out the other session and only the new password works', async ({
    page,
    request,
    newClientContext,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    const otherPage = await (await newClientContext()).newPage();
    await submitSignIn(otherPage, host);
    await expect(userMenuButton(otherPage, host.displayName)).toBeVisible();
    const newPassword = uniquePassword();
    await page.goto('/account');

    // When
    await page.getByLabel('Current password').fill(host.password);
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByRole('button', { name: 'Change password' }).click();

    // Then
    await expect(
      page.getByRole('status').filter({ hasText: 'Your password has been changed.' }),
    ).toBeVisible();

    // When: A loads the page afresh, so the answer comes from the server and not from cached state
    await page.goto('/account');

    // Then
    expect((await page.request.get('/api/me')).status()).toBe(200);
    await expect(page).toHaveURL(/\/account$/);
    await expect(userMenuButton(page, host.displayName)).toBeVisible();

    // When
    await otherPage.goto('/account');

    // Then
    await expect(otherPage).toHaveURL(/\/signin\?next=%2Faccount$/);

    // When
    await submitSignIn(otherPage, host, ACCOUNT_SIGN_IN);

    // Then
    await expect(
      otherPage.getByRole('alert').filter({ hasText: INVALID_CREDENTIALS }),
    ).toBeVisible();

    // When
    await submitSignIn(otherPage, { email: host.email, password: newPassword }, ACCOUNT_SIGN_IN);

    // Then
    await expect(otherPage).toHaveURL(/\/account$/);
    await expect(userMenuButton(otherPage, host.displayName)).toBeVisible();
  });

  test('a wrong current password is refused and the other session stays signed in', async ({
    page,
    request,
    newClientContext,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    const otherPage = await (await newClientContext()).newPage();
    await submitSignIn(otherPage, host);
    await expect(userMenuButton(otherPage, host.displayName)).toBeVisible();
    await page.goto('/account');

    // When
    await page.getByLabel('Current password').fill(uniquePassword());
    await page.getByLabel('New password', { exact: true }).fill(uniquePassword());
    await page.getByRole('button', { name: 'Change password' }).click();

    // Then
    await expect(
      page.getByRole('alert').filter({ hasText: 'The password is incorrect.' }),
    ).toBeVisible();

    // When
    await otherPage.goto('/account');

    // Then
    await expect(otherPage.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
    await expect(otherPage).toHaveURL(/\/account$/);
  });
});
