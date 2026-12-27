import { z } from 'zod';
import { NICKNAME_MAX_LENGTH } from '../limits.js';
import { codePointLength } from '../text.js';

/** Format characters, default ignorables (with the Hangul fillers) and the braille blank. */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const CONTROL = /\p{Cc}/u;

/** What makes two nicknames the same: look-alikes and invisible characters do not tell them apart. */
export function nicknameKey(nickname: string): string {
  const visible = nickname.normalize('NFKC').replace(INVISIBLE, '');
  // Removing and lowercasing can leave a letter and its mark uncomposed, so normalize again.
  return visible.toLowerCase().normalize('NFKC').trim();
}

export const nicknameSchema = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => codePointLength(value) <= NICKNAME_MAX_LENGTH, {
    message: `Must be at most ${NICKNAME_MAX_LENGTH} characters.`,
  })
  .refine((value) => !CONTROL.test(value), { message: 'Must not hold control characters.' })
  // Also refuses the empty string and a name made of invisible characters only.
  .refine((value) => nicknameKey(value) !== '', { message: 'Must hold a visible character.' });
