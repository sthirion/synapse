import { z } from 'zod';

const CONTROL_EXCEPT_NEWLINE = /(?!\n)\p{Cc}/gu;

/** Counts Unicode code points, not UTF-16 units. */
export function codePointLength(value: string): number {
  return [...value].length;
}

/**
 * Normalises `\r\n` and a lone `\r` to `\n` first (so the line break survives), then removes
 * every other control character (`\p{Cc}`). `\n` is itself a control character and is kept.
 */
export function cleanText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(CONTROL_EXCEPT_NEWLINE, '');
}

/** A string cleaned with {@link cleanText}, then limited to `maxLength` code points (after cleaning). */
export function cleanedTextSchema(maxLength: number) {
  return z
    .string()
    .transform(cleanText)
    .refine((value) => codePointLength(value) <= maxLength, {
      message: `Must be at most ${maxLength} characters.`,
    });
}
