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
  // Dot segments collapse in parsing, so `/.//host` passes the checks above and becomes `//host`.
  if (url.pathname.startsWith('//')) return DEFAULT_DESTINATION;
  if (AUTH_PAGE_PATHS.has(url.pathname.replace(/\/+$/, ''))) return DEFAULT_DESTINATION;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in page address that returns to `path` afterwards. */
export function signInPathFor(path: string): string {
  return `/signin?next=${encodeURIComponent(path)}`;
}

/**
 * The `next` target only when it was accepted: null for an absent or rejected value (and for a plain `/w`,
 * which is where every page goes anyway). Links and callbacks carry `next` only through this.
 */
export function acceptedNextPath(next: string | null | undefined): string | null {
  const path = safeNextPath(next);
  return path === DEFAULT_DESTINATION ? null : path;
}

/** The sign-in or sign-up address, with `next` when one was accepted. */
export function authPathFor(page: '/signin' | '/signup', next: string | null | undefined): string {
  const accepted = acceptedNextPath(next);
  return accepted ? `${page}?next=${encodeURIComponent(accepted)}` : page;
}

function stateField(state: unknown, key: 'email' | 'next'): string {
  if (typeof state === 'object' && state !== null && key in state) {
    const value = (state as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : '';
  }
  return '';
}

/** The address handed over in navigation state (never in the URL); empty when there is none. */
export function emailFromState(state: unknown): string {
  return stateField(state, 'email');
}

/** The `next` handed over in navigation state; still to be checked with `safeNextPath`. */
export function nextFromState(state: unknown): string {
  return stateField(state, 'next');
}
