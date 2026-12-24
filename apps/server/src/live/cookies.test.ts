import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { parseSetCookie } from '../test-support.js';
import {
  displayCookieName,
  participantCookieName,
  readParticipantToken,
  setLiveCookie,
} from './cookies.js';

async function setCookieOf(secure: boolean) {
  const app = new Hono();
  app.get('/', (c) => {
    setLiveCookie(c, participantCookieName('s1'), 'tok', secure);
    return c.body(null);
  });
  const response = await app.request('/');
  return parseSetCookie(response.headers.getSetCookie()[0] ?? '');
}

describe('live cookies', () => {
  it('names the participant and display cookies per session', () => {
    expect(participantCookieName('s1')).toBe('synapse_p_s1');
    expect(displayCookieName('s1')).toBe('synapse_d_s1');
  });

  it('sets an HttpOnly, Lax cookie for the whole site and nine hours', async () => {
    const cookie = await setCookieOf(false);

    expect(cookie.value).toBe('tok');
    expect(Object.fromEntries(cookie.attributes)).toEqual({
      httponly: '',
      samesite: 'Lax',
      path: '/',
      'max-age': '32400',
    });
  });

  it('adds Secure when asked', async () => {
    const cookie = await setCookieOf(true);

    expect(cookie.attributes.has('secure')).toBe(true);
  });

  it('reads the participant cookie of the asked session only', async () => {
    const app = new Hono();
    app.get('/', (c) => c.json([readParticipantToken(c, 's1'), readParticipantToken(c, 's2')]));

    const response = await app.request('/', { headers: { Cookie: 'synapse_p_s1=tok' } });

    expect(await response.json()).toEqual(['tok', null]);
  });
});
