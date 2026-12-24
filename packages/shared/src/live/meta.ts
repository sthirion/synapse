import { z } from 'zod';

const id = z.uuid();

/** The `meta` of the `session_already_active` error detail. */
export const sessionAlreadyActiveMeta = z.strictObject({ sessionId: id });
export type SessionAlreadyActiveMeta = z.infer<typeof sessionAlreadyActiveMeta>;

/** The `meta` of a `presentation_not_ready` error detail, one per slide; `position` is 0-based. */
export const presentationNotReadyMeta = z.strictObject({
  slideId: id,
  position: z.number().int().min(0),
});
export type PresentationNotReadyMeta = z.infer<typeof presentationNotReadyMeta>;
