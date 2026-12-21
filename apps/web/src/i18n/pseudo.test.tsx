import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoutes } from '../routes';
import { apiErrorResponse, installFetch, signedInAs } from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { en, type Translation } from './en';
import { i18n } from './index';

const OPEN = '⟦';
const CLOSE = '⟧';

function wrapLeaves<T extends object>(node: T): T {
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    wrapped[key] =
      typeof value === 'string' ? `${OPEN}${value}${CLOSE}` : wrapLeaves(value as object);
  }
  return wrapped as T;
}

function Boom(): never {
  throw new Error('boom');
}

const pseudo: Translation = wrapLeaves(en);

function isWrapped(text: string): boolean {
  return text.startsWith(OPEN) && text.endsWith(CLOSE);
}

/** Every visible text node, aria-label and title that is not wrapped. */
function unwrappedTexts(): string[] {
  const found: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? '').trim();
    if (text && !isWrapped(text)) found.push(`text: ${text}`);
  }
  for (const element of document.body.querySelectorAll('[aria-label]')) {
    const label = element.getAttribute('aria-label') ?? '';
    if (!isWrapped(label)) found.push(`aria-label: ${label}`);
  }
  if (!isWrapped(document.title)) found.push(`title: ${document.title}`);
  return found;
}

beforeEach(async () => {
  i18n.addResourceBundle('pseudo', 'translation', pseudo, true, true);
  await i18n.changeLanguage('pseudo');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
  i18n.removeResourceBundle('pseudo', 'translation');
});

describe('shell strings come from the English file', () => {
  it.each([
    '/',
    '/join',
    '/join/123456',
    '/signin',
    '/signup',
    '/signup/check-email',
    '/verify-email?error=TOKEN_EXPIRED',
    '/verify-email?error=INVALID_TOKEN',
    '/nope',
  ])('wraps every text, aria-label and the title on %s', async (path) => {
    renderApp(path);
    await screen.findByRole('heading', { level: 1 });

    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the signed-in menu; only the display name is user data', async () => {
    const user = userEvent.setup();
    installFetch({ 'GET /api/me': signedInAs('Ada') });
    renderApp('/join');

    await user.click(await screen.findByRole('button', { name: 'Ada' }));

    expect(unwrappedTexts()).toEqual(['text: Ada']);
  });

  it('wraps the sign-up validation messages', async () => {
    const user = userEvent.setup();
    renderApp('/signup');

    await user.click(
      await screen.findByRole('button', { name: `${OPEN}${en.signUp.submit}${CLOSE}` }),
    );

    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the session error', async () => {
    installFetch({ 'GET /api/me': () => apiErrorResponse(500, 'internal_error') });
    renderApp('/verify-email');

    await screen.findByRole('alert');

    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the join validation error', async () => {
    const user = userEvent.setup();
    renderApp('/join');

    await user.click(screen.getByRole('button', { name: `${OPEN}${en.join.submit}${CLOSE}` }));

    expect(screen.getByRole('alert')).toHaveTextContent(`${OPEN}${en.join.codeError}${CLOSE}`);
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the error page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderApp('/', createRoutes([{ path: '/', element: <Boom /> }]));

    expect(
      screen.getByRole('heading', { name: `${OPEN}${en.error.heading}${CLOSE}` }),
    ).toBeInTheDocument();
    expect(unwrappedTexts()).toEqual([]);
  });

  it('detects an unwrapped text so the check is not vacuous', () => {
    document.body.innerHTML = '<p>plain</p>';

    expect(unwrappedTexts()).toContain('text: plain');
  });
});

describe('English file', () => {
  it('keeps the wording of story 5 for the shell', () => {
    expect(en.landing.heading).toBe('Interactive presentations, live');
    expect(en.join.title).toBe('Join a session - Synapse');
    expect(en.notFound.title).toBe('Page not found - Synapse');
  });
});
