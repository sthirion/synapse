import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import '../i18n';
import { installFetch, signedOut } from './fetchMock';

// jsdom has no modal dialog: a minimal stand-in that toggles `open` and fires `close`.
if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    if (!this.open) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

// jsdom has no `matchMedia`: a wide screen without a reduced-motion wish, which tests may override.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      media: query,
      matches: query === '(min-width: 768px)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
}

beforeEach(() => {
  // The header asks `/api/me` on every page; by default nobody is signed in. Tests override it.
  installFetch({ 'GET /api/me': signedOut });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
