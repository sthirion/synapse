import { z } from 'zod';
import { jsonValue } from './json.js';

const id = z.uuid();
const count = z.number().int().min(0);

export const participantStatus = z.enum(['active', 'removed']);
export type ParticipantStatus = z.infer<typeof participantStatus>;

/** `count` covers active participants only; the list also holds removed ones. */
export const hostParticipantsEvent = z.strictObject({
  count,
  list: z.array(z.strictObject({ id, nickname: z.string(), status: participantStatus })),
});
export type HostParticipantsEvent = z.infer<typeof hostParticipantsEvent>;

export const displayParticipantsEvent = z.strictObject({
  count,
  list: z.array(z.strictObject({ nickname: z.string() })),
});
export type DisplayParticipantsEvent = z.infer<typeof displayParticipantsEvent>;

export const countsEvent = z.strictObject({ participants: count, responses: count });
export type CountsEvent = z.infer<typeof countsEvent>;

export const resultsEvent = z.strictObject({ slideId: id, results: jsonValue });
export type ResultsEvent = z.infer<typeof resultsEvent>;

export const feedbackEvent = z.strictObject({ slideId: id, feedback: jsonValue });
export type FeedbackEvent = z.infer<typeof feedbackEvent>;

export const removedEvent = z.strictObject({});
export type RemovedEvent = z.infer<typeof removedEvent>;

export const endedReason = z.enum(['host', 'host_absent', 'max_duration']);
export type EndedReason = z.infer<typeof endedReason>;

export const endedEvent = z.strictObject({ reason: endedReason });
export type EndedEvent = z.infer<typeof endedEvent>;
