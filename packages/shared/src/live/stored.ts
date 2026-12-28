/** The JSON the server stores in `sessions.content_snapshot` and `sessions.state`. */
import { z } from 'zod';
import { livePhase } from './phase.js';
import { standingsView } from './standings.js';

const id = z.uuid();
const dimension = z.number().int().min(1);
const deadline = z.number().int().nullable();

export const sessionContentSnapshot = z.strictObject({
  presentationTitle: z.string(),
  slides: z.array(
    z.strictObject({
      id,
      type: z.string(),
      configVersion: z.number().int().min(1),
      config: z.record(z.string(), z.unknown()),
      notes: z.string(),
      image: z
        .strictObject({
          id,
          width: dimension,
          height: dimension,
          alt: z.string(),
          decorative: z.boolean(),
        })
        .nullable(),
    }),
  ),
});
export type SessionContentSnapshot = z.infer<typeof sessionContentSnapshot>;

export const sessionState = z.strictObject({
  seq: z.number().int().min(0),
  /** -1 in the lobby. */
  slideIndex: z.number().int().min(-1),
  phase: livePhase,
  deadline,
  joinLocked: z.boolean(),
  bannerVisible: z.boolean(),
  blank: z.boolean(),
  /** Missing in a session stored before standings existed. */
  standings: standingsView.default('hidden'),
  /** The last phase of each visited slide other than the current one, by slide id. */
  slideStates: z.record(id, z.strictObject({ phase: livePhase, deadline })),
});
export type SessionState = z.infer<typeof sessionState>;
