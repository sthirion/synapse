import type { Context } from 'hono';
import type { z } from 'zod';
import { ValidationError, toDetails } from '../errors.js';
import type { AppEnv } from '../middleware.js';

/** Parses the JSON body with a strict schema; any failure is `400 validation_failed`. */
export async function parseJsonBody<Schema extends z.ZodType>(
  c: Context<AppEnv>,
  schema: Schema,
): Promise<z.infer<Schema>> {
  let json: unknown;
  try {
    json = JSON.parse(await c.req.text());
  } catch {
    throw new ValidationError([{ path: '', message: 'Body must be valid JSON.' }]);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ValidationError(toDetails(parsed.error));
  return parsed.data;
}
