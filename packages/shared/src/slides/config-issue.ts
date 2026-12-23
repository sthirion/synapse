import { z } from 'zod';

/** One reason a slide is not ready: a config path and a stable machine-readable code, never config text. */
export const ConfigIssue = z.strictObject({
  path: z.string(),
  code: z.string().min(1),
});
export type ConfigIssue = z.infer<typeof ConfigIssue>;
