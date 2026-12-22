import type { Page } from '@playwright/test';

export const JOIN_CODE_ERROR = 'Enter the 6-digit session code.';

export interface ShellPage {
  readonly name: string;
  readonly path: string;
  /** Tab stops in order, named by visible text or label. */
  readonly tabStops: readonly string[];
  /** Brings the page into the state under test after navigation. */
  readonly prepare?: (page: Page) => Promise<void>;
}

/** The shared header stops: skip link, brand link, theme toggle. */
export const COMMON_STOPS = ['Skip to main content', 'Synapse', 'Theme: System'] as const;

/** The stops before the page content on a signed-out page: the shared stops and the header link. */
export const SIGNED_OUT_HEADER_STOPS = [...COMMON_STOPS, 'Sign in'] as const;

export async function triggerJoinError(page: Page): Promise<void> {
  await page.getByLabel('Session code').fill('abc');
  await page.getByRole('button', { name: 'Join' }).click();
  await page.getByRole('alert').waitFor();
}

export const LANDING: ShellPage = {
  name: 'landing',
  path: '/',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Join a session', 'Sign in'],
};
export const JOIN: ShellPage = {
  name: 'join',
  path: '/join',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Session code', 'Join'],
};
export const JOIN_PREFILLED: ShellPage = {
  name: 'join with code',
  path: '/join/123456',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Session code', 'Join'],
};
export const JOIN_WITH_ERROR: ShellPage = {
  name: 'join with validation error',
  path: '/join/123456',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Session code', 'Join'],
  prepare: async (page) => {
    await page.getByLabel('Session code').fill('12345');
    await page.getByRole('button', { name: 'Join' }).click();
    await page.getByRole('alert').waitFor();
  },
};
export const SIGN_IN: ShellPage = {
  name: 'sign-in',
  path: '/signin',
  // No header "Sign in" link here: the form is the only sign-in control.
  tabStops: [
    ...COMMON_STOPS,
    'Email',
    'Password',
    'Show password',
    'Forgot password?',
    'Sign in',
    'Create an account',
  ],
};
export const FORGOT_PASSWORD: ShellPage = {
  name: 'forgot-password',
  path: '/forgot-password',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Email', 'Send reset link', 'Back to sign in'],
};
/** A made-up token of letters only; no spec submits it. */
export const FAKE_RESET_TOKEN = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnop';
const RESET_INVALID_STOPS = [
  ...SIGNED_OUT_HEADER_STOPS,
  'Request a new link',
  'Go to sign in',
] as const;
export const RESET_PASSWORD: ShellPage = {
  name: 'reset-password form',
  path: `/reset-password?token=${FAKE_RESET_TOKEN}`,
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'New password', 'Show password', 'Set new password'],
};
export const RESET_INVALID: ShellPage = {
  name: 'reset link invalid',
  path: '/reset-password?error=INVALID_TOKEN',
  tabStops: RESET_INVALID_STOPS,
};
export const RESET_NO_TOKEN: ShellPage = {
  name: 'reset link missing',
  path: '/reset-password',
  tabStops: RESET_INVALID_STOPS,
};
export const SIGN_UP: ShellPage = {
  name: 'sign-up',
  path: '/signup',
  tabStops: [
    ...SIGNED_OUT_HEADER_STOPS,
    'Email',
    'Display name',
    'Password',
    'Show password',
    'Create account',
  ],
};
export const CHECK_EMAIL: ShellPage = {
  name: 'check-email',
  path: '/signup/check-email',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Email', 'Send a new link'],
};
export const VERIFY_EXPIRED: ShellPage = {
  name: 'verification link expired',
  path: '/verify-email?error=TOKEN_EXPIRED',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Email', 'Send a new link', 'Go to sign in'],
};
export const VERIFY_INVALID: ShellPage = {
  name: 'verification link invalid',
  path: '/verify-email?error=INVALID_TOKEN',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Email', 'Send a new link', 'Go to sign in'],
};
export const NOT_FOUND: ShellPage = {
  name: 'not found',
  path: '/nope',
  tabStops: [...SIGNED_OUT_HEADER_STOPS, 'Go to the home page'],
};

/** The pages AC-9 and AC-11 name; the join page is covered with and without its error. */
export const SHELL_PAGES: readonly ShellPage[] = [
  LANDING,
  JOIN,
  JOIN_PREFILLED,
  JOIN_WITH_ERROR,
  SIGN_IN,
  SIGN_UP,
  CHECK_EMAIL,
  VERIFY_EXPIRED,
  VERIFY_INVALID,
  FORGOT_PASSWORD,
  RESET_PASSWORD,
  RESET_INVALID,
  RESET_NO_TOKEN,
  NOT_FOUND,
];

/** The header only shows its signed-out state once `/api/me` has answered; wait for it. */
async function waitForSignedOutHeader(page: Page, shellPage: ShellPage): Promise<void> {
  if (shellPage.path === SIGN_IN.path) {
    await page.getByLabel('Email').waitFor();
    return;
  }
  await page.getByRole('banner').getByRole('link', { name: 'Sign in' }).waitFor();
}

export async function openShellPage(page: Page, shellPage: ShellPage): Promise<void> {
  await page.goto(shellPage.path);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await waitForSignedOutHeader(page, shellPage);
  await shellPage.prepare?.(page);
}
