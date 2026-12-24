import { z } from 'zod';

export const livePhase = z.enum(['idle', 'open', 'closed', 'results']);
export type Phase = z.infer<typeof livePhase>;
