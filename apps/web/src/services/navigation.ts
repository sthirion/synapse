/** Where a presenter lands after sign-in or verification: the last-used or personal workspace. */
export const DEFAULT_DESTINATION = '/w';

const NEXT_MAX_LENGTH = 2048;
const AUTH_PAGE_PATHS: ReadonlySet<string> = new Set([
  '/signin',
  '/signup',
  '/signup/check-email',
  '/verify-email',
]);

/**
 * Returns the `next` target when it is a same-origin path that is not an auth page, else the default.
 * The result is rebuilt from the parsed URL, never the raw string.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (typeof next !== 'string' || next.length === 0 || next.length > NEXT_MAX_LENGTH) {
    return DEFAULT_DESTINATION;
  }
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return DEFAULT_DESTINATION;
  }
  let url: URL;
  try {
    url = new URL(next, window.location.origin);
  } catch {
    return DEFAULT_DESTINATION;
  }
  if (url.origin !== window.location.origin) return DEFAULT_DESTINATION;
  if (AUTH_PAGE_PATHS.has(url.pathname.replace(/\/+$/, ''))) return DEFAULT_DESTINATION;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in page address that returns to `path` afterwards. */
export function signInPathFor(path: string): string {
  return `/signin?next=${encodeURIComponent(path)}`;
}
