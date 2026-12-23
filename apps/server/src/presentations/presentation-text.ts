import { PRESENTATION_TITLE_MAX_LENGTH } from '@synapse/shared';
import { ValidationError, VersionRequiredError } from '../errors.js';

const COMBINING_MARKS = /\p{M}/gu;
const LIKE_WILDCARDS = /[\\%_]/g;
/** One positive integer of at most 15 digits, bare or as a quoted strong entity tag. */
const IF_MATCH = /^(?:([1-9]\d{0,14})|"([1-9]\d{0,14})")$/;

export const IF_MATCH_HEADER = 'If-Match';

/** The search form of a title: NFKD, combining marks removed, lowercased. */
export function toTitleSearch(title: string): string {
  return title.normalize('NFKD').replace(COMBINING_MARKS, '').toLowerCase();
}

const DUPLICATE_TITLE_PREFIX = 'Copy of ';

/** `Copy of <title>` cut to the title limit by code points, then trimmed at the end. */
export function duplicateTitle(title: string): string {
  return Array.from(`${DUPLICATE_TITLE_PREFIX}${title}`)
    .slice(0, PRESENTATION_TITLE_MAX_LENGTH)
    .join('')
    .trimEnd();
}

/** Escapes `%`, `_` and `\` for a `LIKE ? ESCAPE '\'` pattern. */
export function escapeLike(value: string): string {
  return value.replace(LIKE_WILDCARDS, (character) => `\\${character}`);
}

/**
 * The version of an `If-Match` header: `4` or `"4"`. A missing header is `428 version_required`;
 * any other form (a wildcard, weak tag, list, zero, negative, text, empty, over 15 digits) is
 * `400 validation_failed`. The value is never echoed.
 */
export function parseIfMatch(header: string | null | undefined): number {
  if (header === undefined || header === null) throw new VersionRequiredError();
  const match = IF_MATCH.exec(header);
  const digits = match?.[1] ?? match?.[2];
  if (digits === undefined) {
    throw new ValidationError([{ path: IF_MATCH_HEADER, message: 'Must be one version number.' }]);
  }
  return Number(digits);
}
