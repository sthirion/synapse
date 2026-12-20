// Compiled by `tsc -b`, never imported by the app. Each `@ts-expect-error` proves the translation
// contract rejects one mistake: if the contract stops catching it, the unused directive fails the build.
import type { TFunction } from 'i18next';
import { en, type Translation } from './en';

export const complete: Translation = { ...en };

// @ts-expect-error a language file that misses a key
export const missingKey: Translation = { ...en, app: {} };

// @ts-expect-error a language file that adds an unknown key
export const extraKey: Translation = { ...en, unknown: 'x' };

// @ts-expect-error a language file whose leaf is not a string
export const wrongLeaf: Translation = { ...en, app: { name: 1 } };

export function unknownKey(t: TFunction): string {
  // @ts-expect-error a key that is not in en.ts
  return t('no.such.key');
}
