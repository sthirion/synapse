import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

export const LIVE_COOKIE_MAX_AGE_SECONDS = 32_400;

export const participantCookieName = (sessionId: string): string => `synapse_p_${sessionId}`;
export const displayCookieName = (sessionId: string): string => `synapse_d_${sessionId}`;

export function readParticipantToken(c: Context, sessionId: string): string | undefined {
  return getCookie(c, participantCookieName(sessionId));
}

/** A per-session credential cookie; `secure` in production only, so local http works. */
export function setLiveCookie(c: Context, name: string, token: string, secure: boolean): void {
  setCookie(c, name, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: LIVE_COOKIE_MAX_AGE_SECONDS,
    secure,
  });
}
