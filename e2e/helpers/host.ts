import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { uniqueDisplayName, uniqueEmail, uniquePassword } from './identity';
import { waitForMailLink } from './outbox';

export interface Host {
  readonly email: string;
  readonly displayName: string;
  readonly password: string;
}

/** A host with a fresh address, name and password; nothing is sent to the server yet. */
export function newHostIdentity(): Host {
  return { email: uniqueEmail(), displayName: uniqueDisplayName(), password: uniquePassword() };
}

/** The header's user-menu button, named by the display name (the workspace switcher is ignored). */
export function userMenuButton(page: Page, displayName: string): Locator {
  return page.getByRole('banner').getByRole('button', { name: displayName, exact: true });
}

/** Fills the sign-up form and submits it; resolves on `/signup/check-email`. */
export async function signUpThroughUi(page: Page, host: Host): Promise<void> {
  await page.goto('/signup');
  await page.getByLabel('Email').fill(host.email);
  await page.getByLabel('Display name').fill(host.displayName);
  await page.getByLabel('Password', { exact: true }).fill(host.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/signup\/check-email$/);
}

/** Fills the sign-in form (at `path`) and submits it. */
export async function submitSignIn(
  page: Page,
  credentials: { email: string; password: string },
  path = '/signin',
): Promise<void> {
  await page.goto(path);
  await page.getByLabel('Email').fill(credentials.email);
  await page.getByLabel('Password', { exact: true }).fill(credentials.password);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
}

/** Opens a verification link and gives the password it asks for. */
export async function confirmFromLink(page: Page, link: string, password: string): Promise<void> {
  await page.goto(link);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Confirm email address' }).click();
}

/**
 * Signs up a unique host, opens the verification link from the outbox and returns the host with
 * `page`'s browser context signed in. Sends one `verify-email` message. `host` is the identity to
 * sign up with (default: a fresh one), for a caller that needs the address before the account exists.
 */
export async function createSignedInHost(
  page: Page,
  request: APIRequestContext,
  host: Host = newHostIdentity(),
): Promise<Host> {
  await signUpThroughUi(page, host);
  const link = await waitForMailLink(request, host.email, 'verify-email');
  await confirmFromLink(page, link, host.password);
  await expect(userMenuButton(page, host.displayName)).toBeVisible();
  // The library is still loading here; navigating away now would abort its list request.
  await expect(page.getByText('There are no presentations here yet.')).toBeVisible();
  return host;
}

/** Opens the user menu and chooses Sign out; resolves when the header offers "Sign in". */
export async function signOutThroughMenu(page: Page, displayName: string): Promise<void> {
  await userMenuButton(page, displayName).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
}
