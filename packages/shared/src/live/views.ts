import { z } from 'zod';
import { liveImageUrlSchema } from './image-url.js';
import { storedJoinCode } from './join-code.js';
import { jsonValue } from './json.js';
import { livePhase } from './phase.js';
import { rankedStandingsView, standingsView } from './standings.js';

const id = z.uuid();
const dimension = z.number().int().min(1);

const slideFields = {
  id,
  type: z.string(),
  /** Open JSON: the server must build it from `audienceConfig` or `displayConfig` for those roles. */
  config: z.record(z.string(), z.unknown()),
  image: z
    .strictObject({
      url: liveImageUrlSchema,
      width: dimension,
      height: dimension,
      alt: z.string(),
      decorative: z.boolean(),
    })
    .nullable(),
};
const audienceSlide = z.strictObject(slideFields);
const hostSlide = z.strictObject({ ...slideFields, notes: z.string() });

const commonFields = {
  seq: z.number().int().min(0),
  serverNow: z.number().int(),
  title: z.string(),
  slideCount: z.number().int().min(0),
  joinLocked: z.boolean(),
  bannerVisible: z.boolean(),
  blank: z.boolean(),
  standings: standingsView,
};

/** Nothing has been shown yet. */
const lobbyFields = {
  ...commonFields,
  status: z.literal('lobby'),
  slideIndex: z.literal(-1),
  phase: z.literal('idle'),
  deadline: z.null(),
  slide: z.null(),
};

const liveFields = {
  ...commonFields,
  status: z.literal('live'),
  slideIndex: z.number().int().min(0),
  phase: livePhase,
  deadline: z.number().int().nullable(),
};

const hostFields = {
  joinCode: storedJoinCode,
  nextSlide: z.strictObject({ id, type: z.string(), title: z.string().nullable() }).nullable(),
  /** The views `showStandings` accepts now. */
  allowedStandings: z.array(rankedStandingsView),
};
const displayFields = { joinCode: storedJoinCode };
const participantFields = {
  me: z.strictObject({ id, nickname: z.string(), response: jsonValue.nullable() }),
};

export const hostStateView = z.discriminatedUnion('status', [
  z.strictObject({ ...lobbyFields, ...hostFields }),
  z.strictObject({ ...liveFields, ...hostFields, slide: hostSlide }),
]);
export type HostStateView = z.infer<typeof hostStateView>;

export const displayStateView = z.discriminatedUnion('status', [
  z.strictObject({ ...lobbyFields, ...displayFields }),
  z.strictObject({ ...liveFields, ...displayFields, slide: audienceSlide }),
]);
export type DisplayStateView = z.infer<typeof displayStateView>;

export const participantStateView = z.discriminatedUnion('status', [
  z.strictObject({ ...lobbyFields, ...participantFields }),
  z.strictObject({ ...liveFields, ...participantFields, slide: audienceSlide }),
]);
export type ParticipantStateView = z.infer<typeof participantStateView>;
