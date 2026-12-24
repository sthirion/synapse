import { z } from 'zod';

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Walks with its own stack: a deeply nested message from a client must not overflow the call stack. */
function isJsonValue(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (next === null || typeof next === 'string' || typeof next === 'boolean') continue;
    if (typeof next === 'number') {
      if (!Number.isFinite(next)) return false;
      continue;
    }
    if (typeof next !== 'object') return false;
    const prototype: unknown = Object.getPrototypeOf(next);
    if (!Array.isArray(next) && prototype !== Object.prototype && prototype !== null) return false;
    for (const child of Object.values(next)) pending.push(child);
  }
  return true;
}

/** Any JSON value; a missing value is refused. */
export const jsonValue = z.custom<JsonValue>(isJsonValue, { message: 'Must be a JSON value.' });
