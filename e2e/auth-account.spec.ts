import { expect, test } from './helpers/fixtures';
import {
  createSignedInHost,
  signOutThroughMenu,
  submitSignIn,
  userMenuButton,
} from './helpers/host';
import { uniqueDisplayName, uniqueEmail, uniquePassword } from './helpers/identity';
import { waitForAccountDeleted, waitForMailLink } from './helpers/outbox';

const INVALID_CREDENTIALS = 'Email or password is incorrect.';

test.describe('Change display name @TEST', () => {
  test('a saved display name shows in the header and survives a reload', async ({
    page,
    request,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const newName = uniqueDisplayName();
    await page.goto('/account');

    // When
    await page.getByRole('textbox', { name: 'Display name' }).fill(newName);
    await page.getByRole('button', { name: 'Save display name' }).click();

    // Then
    await expect(userMenuButton(page, newName)).toBeVisible();

    // When
    await page.reload();

    // Then
    await expect(userMenuButton(page, newName)).toBeVisible();
  });

  test('a whitespace-only display name is refused and the header keeps the old name', async ({
    page,
    request,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    await page.goto('/account');

    // When
    await page.getByRole('textbox', { name: 'Display name' }).fill('   ');
    await page.getByRole('button', { name: 'Save display name' }).click();

    // Then
    await expect(
      page.getByRole('alert').filter({ hasText: 'Enter a display name.' }),
    ).toBeVisible();
    await expect(userMenuButton(page, host.displayName)).toBeVisible();
  });
});

test.describe('Change email @TEST', () => {
  test('the approve link then the verify link change the email and only the new one signs in', async ({
    page,
    request,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    const newEmail = uniqueEmail();
    await page.goto('/account');

    // When
    await page.getByLabel('New email').fill(newEmail);
    await page.getByRole('button', { name: 'Change email' }).click();
    const approveLink = await waitForMailLink(request, host.email, 'change-email-approve');
    await page.goto(approveLink);

    // Then
    await expect(page.getByRole('main')).toContainText(newEmail);

    // When
    await page.getByRole('button', { name: 'Change email address' }).click();

    // Then
    await expect(page.getByRole('status').filter({ hasText: 'Change approved' })).toBeVisible();

    // When
    await page.goto(await waitForMailLink(request, newEmail, 'change-email-verify'));

    // Then
    await expect(
      page.getByRole('status').filter({ hasText: 'Your email address has been changed' }),
    ).toBeVisible();
    await expect(page.getByRole('main')).toContainText(newEmail);

    // When
    await signOutThroughMenu(page, host.displayName);
    await submitSignIn(page, { email: newEmail, password: host.password });

    // Then
    await expect(userMenuButton(page, host.displayName)).toBeVisible();

    // When
    await signOutThroughMenu(page, host.displayName);
    await submitSignIn(page, host);

    // Then
    await expect(page.getByRole('alert').filter({ hasText: INVALID_CREDENTIALS })).toBeVisible();
  });

  test('an approve link with an altered token shows the invalid-link alert and keeps the email', async ({
    page,
    request,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    await page.goto('/account');
    await page.getByLabel('New email').fill(uniqueEmail());
    await page.getByRole('button', { name: 'Change email' }).click();
    const approveUrl = new URL(await waitForMailLink(request, host.email, 'change-email-approve'));
    const token = approveUrl.searchParams.get('token');
    if (!token) throw new Error('The approve link has no token parameter.');
    const position = token.length - 6;
    const flipped = token[position] === 'A' ? 'B' : 'A';
    approveUrl.searchParams.set(
      'token',
      `${token.slice(0, position)}${flipped}${token.slice(position + 1)}`,
    );

    // When
    await page.goto(approveUrl.toString());

    // Then
    await expect(
      page.getByRole('alert').filter({ hasText: 'This email change link is not valid' }),
    ).toBeVisible();
    await expect(page.getByRole('main')).toContainText(host.email);
  });
});

test.describe('Delete account @TEST', () => {
  test('a wrong password keeps the account, the right one deletes it and sends the confirmation mail', async ({
    page,
    request,
  }) => {
    // Given
    const host = await createSignedInHost(page, request);
    await page.goto('/account');
    await page.getByRole('button', { name: 'Delete account' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete your account?' });
    const passwordField = dialog.getByLabel('Password', { exact: true });

    // When
    await passwordField.fill(uniquePassword());
    await dialog.getByRole('button', { name: 'Delete my account' }).click();

    // Then
    await expect(
      dialog.getByRole('alert').filter({ hasText: 'The password is incorrect.' }),
    ).toBeVisible();
    await expect(userMenuButton(page, host.displayName)).toBeVisible();

    // When
    await passwordField.fill(host.password);
    await dialog.getByRole('button', { name: 'Delete my account' }).click();

    // Then
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText('Your account has been deleted.')).toBeVisible();
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
    expect((await waitForAccountDeleted(request, host.email)).kind).toBe('account-deleted');

    // When
    await submitSignIn(page, host);

    // Then
    await expect(page.getByRole('alert').filter({ hasText: INVALID_CREDENTIALS })).toBeVisible();
  });
});
