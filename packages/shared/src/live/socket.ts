import { z } from 'zod';
import { MAX_SLIDES_PER_PRESENTATION } from '../limits.js';
import { jsonValue } from './json.js';
import { standingsView } from './standings.js';

const id = z.uuid();

/** A command without arguments. */
const bare = <Cmd extends string>(cmd: Cmd) => z.strictObject({ cmd: z.literal(cmd) });

export const controlCommand = z.discriminatedUnion('cmd', [
  bare('start'),
  bare('next'),
  bare('prev'),
  z.strictObject({
    cmd: z.literal('goTo'),
    index: z
      .number()
      .int()
      .min(0)
      .max(MAX_SLIDES_PER_PRESENTATION - 1),
  }),
  bare('closeAnswers'),
  bare('revealResults'),
  z.strictObject({ cmd: z.literal('setJoinLocked'), locked: z.boolean() }),
  z.strictObject({ cmd: z.literal('setBanner'), visible: z.boolean() }),
  z.strictObject({ cmd: z.literal('setBlank'), blank: z.boolean() }),
  z.strictObject({ cmd: z.literal('showStandings'), view: standingsView }),
  z.strictObject({ cmd: z.literal('removeParticipant'), participantId: id }),
  z.strictObject({ cmd: z.literal('restoreParticipant'), participantId: id }),
  bare('end'),
]);
export type ControlCommand = z.infer<typeof controlCommand>;

/** The payload is checked later against the slide type's `response` schema. */
export const respondRequest = z.strictObject({ slideId: id, payload: jsonValue });
export type RespondRequest = z.infer<typeof respondRequest>;

export const LiveErrorCode = z.enum([
  'forbidden',
  'invalid_command',
  'session_ended',
  'rate_limited',
  'not_current_slide',
  'answers_closed',
  'already_answered',
  'invalid_response',
]);
export type LiveErrorCode = z.infer<typeof LiveErrorCode>;

export const liveAck = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), error: LiveErrorCode }),
]);
export type LiveAck = z.infer<typeof liveAck>;

export const liveRole = z.enum(['host', 'participant', 'display']);
export type LiveRole = z.infer<typeof liveRole>;

export const liveHandshake = z.strictObject({ sessionId: id, role: liveRole });
export type LiveHandshake = z.infer<typeof liveHandshake>;

export const liveConnectErrorCode = z.enum([
  'unauthorized',
  'session_ended',
  'participant_removed',
  /** A temporary server problem; clients treat it as a dropped connection and try again. */
  'unavailable',
]);
export type LiveConnectErrorCode = z.infer<typeof liveConnectErrorCode>;
