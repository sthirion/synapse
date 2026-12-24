import { z } from 'zod';
import { JOIN_CODE_LENGTH } from '../limits.js';

const JOIN_CODE = new RegExp(`^[0-9]{${JOIN_CODE_LENGTH}}$`);

/** A join code as the server holds and sends it: ASCII digits only. */
export const storedJoinCode = z.string().regex(JOIN_CODE);

/** A typed join code: white space is dropped, leading zeros are kept. */
export const joinCodeSchema = z
  .string()
  .transform((value) => value.replace(/\s/g, ''))
  .pipe(storedJoinCode);
