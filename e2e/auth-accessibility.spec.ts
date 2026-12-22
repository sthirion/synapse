import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { uniqueEmail, uniquePassword } from './helpers/identity';
import { blockingAxeRules } from './support/accessibility';
import { DESKTOP, PHONE } from './support/layout';
import {
  CHECK_EMAIL,
  FORGOT_PASSWORD,
  openShellPage,
  RESET_INVALID,
  RESET_NO_TOKEN,
  RESET_PASSWORD,
  SIGN_IN,
  SIGN_UP,
  VERIFY_EXPIRED,
  VERIFY_INVALID,
  type ShellPage,
} from './support/pages';
import { signInAsAda } from './support/session';
import { THEME_STATES, applyThemeState } from './support/theme';

interface AuthState {
  readonly name: string;
  /** Reaches the state; resolves once the state is on screen. */
  readonly open: (page: Page) => Promise<void>;
}

function shellState(shellPage: ShellPage, name = shellPage.name): AuthState {
  return { name, open: (page) => openShellPage(page, shellPage) };
}

/** A sign-in refused by a mocked answer; the answers never reach the server and send no mail. */
function refusedSignIn(
  name: string,
  status: number,
  code: string,
  message: RegExp | string,
): AuthState {
  return {
    name,
    open: async (page) => {
      await page.route('**/api/auth/sign-in/email', (route) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code, message: 'Refused.' } }),
        }),
      );
      await openShellPage(page, SIGN_IN);
      await page.getByLabel('Email').fill(uniqueEmail());
      await page.getByLabel('Password', { exact: true }).fill(uniquePassword());
      await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
      await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
    },
  };
}

const SIGN_UP_WITH_ERRORS: AuthState = {
  name: '/signup with field errors',
  open: async (page) => {
    await openShellPage(page, SIGN_UP);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Enter a valid email address.' }),
    ).toBeVisible();
  },
};

const FORGOT_PASSWORD_SENT: AuthState = {
  name: '/forgot-password after submit',
  open: async (page) => {
    await openShellPage(page, FORGOT_PASSWORD);
    // An unknown address: the same answer as for a known one, and no mail is sent.
    await page.getByLabel('Email').fill(uniqueEmail());
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'we sent a link' })).toBeVisible();
  },
};

async function openAccount(page: Page, query: string): Promise<void> {
  await signInAsAda(page);
  await page.goto(`/account${query}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
  await expect(
    page.getByRole('banner').getByRole('button', { name: 'Ada', exact: true }),
  ).toBeVisible();
}

function accountState(
  name: string,
  query: string,
  role: 'status' | 'alert',
  text: RegExp,
): AuthState {
  return {
    name,
    open: async (page) => {
      await openAccount(page, query);
      await expect(page.getByRole(role).filter({ hasText: text })).toBeVisible();
    },
  };
}

const ACCOUNT_LINK_RESULTS: readonly AuthState[] = [
  accountState('/account email=approved', '?email=approved', 'status', /Change approved/),
  accountState(
    '/account email=changed',
    '?email=changed',
    'status',
    /Your email address has been changed/,
  ),
  accountState(
    '/account error=TOKEN_EXPIRED',
    '?error=TOKEN_EXPIRED',
    'alert',
    /This email change link has expired/,
  ),
  accountState(
    '/account error=INVALID_TOKEN',
    '?error=INVALID_TOKEN',
    'alert',
    /This email change link is not valid/,
  ),
];

const USER_MENU_OPEN: AuthState = {
  name: 'signed-in header with the user menu open',
  open: async (page) => {
    await openAccount(page, '');
    await page.getByRole('banner').getByRole('button', { name: 'Ada', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  },
};

const REFUSED_SIGN_INS: readonly AuthState[] = [
  refusedSignIn(
    '/signin with invalid credentials',
    401,
    'invalid_credentials',
    'Email or password is incorrect.',
  ),
  refusedSignIn(
    '/signin with email not verified',
    403,
    'email_not_verified',
    'Verify your email before signing in.',
  ),
];

/** States missing at 1280 px: the existing specs cover the others there (ASSUMPTION-6). */
const DESKTOP_STATES: readonly AuthState[] = [
  ...REFUSED_SIGN_INS,
  SIGN_UP_WITH_ERRORS,
  FORGOT_PASSWORD_SENT,
  ...ACCOUNT_LINK_RESULTS,
  USER_MENU_OPEN,
];

/** States missing at 320 px: none of the auth states has an axe check there yet. */
const PHONE_STATES: readonly AuthState[] = [
  shellState(SIGN_IN),
  ...REFUSED_SIGN_INS,
  shellState(SIGN_UP),
  SIGN_UP_WITH_ERRORS,
  shellState(CHECK_EMAIL),
  shellState(VERIFY_EXPIRED),
  shellState(VERIFY_INVALID),
  shellState(FORGOT_PASSWORD),
  FORGOT_PASSWORD_SENT,
  shellState(RESET_PASSWORD),
  shellState(RESET_INVALID),
  shellState(RESET_NO_TOKEN),
  {
    name: '/account default',
    open: (page) => openAccount(page, ''),
  },
  ...ACCOUNT_LINK_RESULTS,
  {
    name: '/account with the delete dialog open',
    open: async (page) => {
      await openAccount(page, '');
      await page.getByRole('button', { name: 'Delete account' }).click();
      await expect(page.getByRole('dialog', { name: 'Delete your account?' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Delete my account' })).toBeEnabled();
    },
  },
  USER_MENU_OPEN,
];

const LIGHT_AND_DARK = THEME_STATES.slice(0, 2);

for (const [label, viewport, states] of [
  ['320 px', PHONE, PHONE_STATES],
  ['1280 px', DESKTOP, DESKTOP_STATES],
] as const) {
  test.describe(`Auth pages: accessibility at ${label} @TEST`, () => {
    test.use({ viewport });

    for (const theme of LIGHT_AND_DARK) {
      for (const state of states) {
        test(`${state.name} has no serious or critical axe violation in ${theme.name}`, async ({
          page,
        }) => {
          // Given
          await applyThemeState(page, theme);
          await state.open(page);

          // When
          const rules = await blockingAxeRules(page);

          // Then
          expect(rules).toEqual([]);
        });
      }
    }
  });
}
