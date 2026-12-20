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

export async function triggerJoinError(page: Page): Promise<void> {
  await page.getByLabel('Session code').fill('abc');
  await page.getByRole('button', { name: 'Join' }).click();
  await page.getByRole('alert').waitFor();
}

export const LANDING: ShellPage = {
  name: 'landing',
  path: '/',
  tabStops: [...COMMON_STOPS, 'Join a session', 'Sign in'],
};
export const JOIN: ShellPage = {
  name: 'join',
  path: '/join',
  tabStops: [...COMMON_STOPS, 'Session code', 'Join'],
};
export const JOIN_PREFILLED: ShellPage = {
  name: 'join with code',
  path: '/join/123456',
  tabStops: [...COMMON_STOPS, 'Session code', 'Join'],
};
export const JOIN_WITH_ERROR: ShellPage = {
  name: 'join with validation error',
  path: '/join/123456',
  tabStops: [...COMMON_STOPS, 'Session code', 'Join'],
  prepare: async (page) => {
    await page.getByLabel('Session code').fill('12345');
    await page.getByRole('button', { name: 'Join' }).click();
    await page.getByRole('alert').waitFor();
  },
};
export const SIGN_IN: ShellPage = {
  name: 'sign-in',
  path: '/signin',
  tabStops: [...COMMON_STOPS, 'Back to the home page'],
};
export const NOT_FOUND: ShellPage = {
  name: 'not found',
  path: '/nope',
  tabStops: [...COMMON_STOPS, 'Go to the home page'],
};

/** The pages AC-9 and AC-11 name; the join page is covered with and without its error. */
export const SHELL_PAGES: readonly ShellPage[] = [
  LANDING,
  JOIN,
  JOIN_PREFILLED,
  JOIN_WITH_ERROR,
  SIGN_IN,
  NOT_FOUND,
];

export async function openShellPage(page: Page, shellPage: ShellPage): Promise<void> {
  await page.goto(shellPage.path);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await shellPage.prepare?.(page);
}
