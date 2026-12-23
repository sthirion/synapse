import { z } from 'zod';
import { ValidationError } from '../errors.js';

export type LibrarySort = 'updated' | 'created' | 'title';

/** Where the next page starts: the last row's id, plus its timestamp (ms) for the time sorts. */
export type LibraryCursor =
  { sort: 'updated' | 'created'; at: number; id: string } | { sort: 'title'; id: string };

const TAGS = { updated: 'u', created: 'c', title: 't' } as const;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const TIMESTAMP = /^\d{1,15}$/;
const uuid = z.uuid();

const invalid = () => new ValidationError([{ path: 'cursor', message: 'Cursor is invalid.' }]);

/** An opaque base64url of `<tag>.<ms>.<id>` (`<tag>.<id>` for a title): short, never a title. */
export function encodeCursor(cursor: LibraryCursor): string {
  const parts =
    cursor.sort === 'title'
      ? [TAGS.title, cursor.id]
      : [TAGS[cursor.sort], String(cursor.at), cursor.id];
  return Buffer.from(parts.join('.'), 'utf8').toString('base64url');
}

/** Throws `400 validation_failed` (path `cursor`, fixed message) for anything not issued for `sort`. */
export function decodeCursor(value: string, sort: LibrarySort): LibraryCursor {
  if (!BASE64URL.test(value)) throw invalid();
  const parts = Buffer.from(value, 'base64url').toString('utf8').split('.');
  if (parts[0] !== TAGS[sort]) throw invalid();
  if (sort === 'title') {
    const [, id, ...rest] = parts;
    if (id === undefined || rest.length > 0 || !uuid.safeParse(id).success) throw invalid();
    return { sort, id };
  }
  const [, at, id, ...rest] = parts;
  if (
    at === undefined ||
    id === undefined ||
    rest.length > 0 ||
    !TIMESTAMP.test(at) ||
    !uuid.safeParse(id).success
  ) {
    throw invalid();
  }
  return { sort, at: Number(at), id };
}
