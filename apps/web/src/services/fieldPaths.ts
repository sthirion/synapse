/**
 * Paths inside a slide config. A path is dot-joined with zero-based list positions
 * (`options.1.text`); in a declared pattern `*` stands for any position (`options.*.text`).
 */
import type { FieldRules } from '../slides/defineSlideEditor';

const POSITION = /^(0|[1-9]\d*)$/;

export interface FieldValue {
  readonly path: string;
  readonly value: unknown;
  /** The value at the same place of the saved config; list items are matched by `id`. */
  readonly saved: unknown;
  /** 1-based position in the innermost list; `null` outside a list. */
  readonly item: number | null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function ownValue(source: unknown, key: string): unknown {
  return isRecord(source) && Object.hasOwn(source, key) ? source[key] : undefined;
}

/** The top-level config field that contains a path. */
export function topField(path: string): string {
  return path.split('.', 1)[0] as string;
}

/** The declared pattern a path belongs to, if any. */
export function matchField(fields: FieldRules, path: string): string | undefined {
  const parts = path.split('.');
  return Object.keys(fields).find((pattern) => {
    const segments = pattern.split('.');
    return (
      segments.length === parts.length &&
      segments.every((segment, index) =>
        segment === '*' ? POSITION.test(parts[index] as string) : segment === parts[index],
      )
    );
  });
}

function savedItem(entry: unknown, index: number, saved: unknown): unknown {
  if (!Array.isArray(saved)) return undefined;
  const id = ownValue(entry, 'id');
  return id === undefined ? saved[index] : saved.find((other) => ownValue(other, 'id') === id);
}

/** Every value of the config at a pattern; a missing list or object yields nothing. */
export function fieldValues(pattern: string, config: unknown, saved?: unknown): FieldValue[] {
  const found: FieldValue[] = [];
  const walk = (
    segments: readonly string[],
    value: unknown,
    before: unknown,
    path: readonly (string | number)[],
    item: number | null,
  ): void => {
    const [head, ...rest] = segments;
    if (head === undefined) {
      found.push({ path: path.join('.'), value, saved: before, item });
    } else if (head !== '*') {
      walk(rest, ownValue(value, head), ownValue(before, head), [...path, head], item);
    } else if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        walk(rest, entry, savedItem(entry, index, before), [...path, index], index + 1);
      });
    }
  };
  walk(pattern.split('.'), config, saved, [], null);
  return found;
}

/** Equality of two JSON values; the order of object keys does not matter. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    );
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
  );
}
