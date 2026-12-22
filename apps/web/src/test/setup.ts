import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import '../i18n';
import { installFetch, signedOut } from './fetchMock';

beforeEach(() => {
  // The header asks `/api/me` on every page; by default nobody is signed in. Tests override it.
  installFetch({ 'GET /api/me': signedOut });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
