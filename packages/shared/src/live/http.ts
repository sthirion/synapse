import { z } from 'zod';
import { joinCodeSchema, storedJoinCode } from './join-code.js';
import { nicknameSchema } from './nickname.js';

const id = z.uuid();
const timestamp = z.iso.datetime();
const DISPLAY_TOKEN = '[A-Za-z0-9_-]{43}';

/** The statuses of a session that has not ended. */
export const activeSessionStatus = z.enum(['lobby', 'live']);
export type ActiveSessionStatus = z.infer<typeof activeSessionStatus>;

/** The body of start, end and display link. */
export const emptyRequest = z.strictObject({});
export type EmptyRequest = z.infer<typeof emptyRequest>;

export const listSessionsQuery = z.strictObject({ status: z.literal('active') });
export type ListSessionsQuery = z.infer<typeof listSessionsQuery>;

export const joinSessionRequest = z.strictObject({
  code: joinCodeSchema,
  nickname: nicknameSchema,
});
export type JoinSessionRequest = z.infer<typeof joinSessionRequest>;

export const displaySessionRequest = z.strictObject({
  token: z.string().regex(new RegExp(`^${DISPLAY_TOKEN}$`)),
});
export type DisplaySessionRequest = z.infer<typeof displaySessionRequest>;

const sessionFields = { id, title: z.string(), startedAt: timestamp };

export const sessionResponse = z.strictObject({
  session: z.discriminatedUnion('status', [
    z.strictObject({
      ...sessionFields,
      status: activeSessionStatus,
      joinCode: storedJoinCode,
    }),
    z.strictObject({
      ...sessionFields,
      status: z.literal('ended'),
      joinCode: storedJoinCode.nullable(),
    }),
  ]),
});
export type SessionResponse = z.infer<typeof sessionResponse>;

export const sessionListResponse = z.strictObject({
  sessions: z.array(
    z.strictObject({
      ...sessionFields,
      joinCode: storedJoinCode,
      status: activeSessionStatus,
      // Both are null once the host's account is deleted.
      hostUserId: id.nullable(),
      hostName: z.string().nullable(),
      participantCount: z.number().int().min(0),
    }),
  ),
});
export type SessionListResponse = z.infer<typeof sessionListResponse>;

export const displayLinkResponse = z.strictObject({
  url: z.string().regex(new RegExp(`^/display/${DISPLAY_TOKEN}$`)),
});
export type DisplayLinkResponse = z.infer<typeof displayLinkResponse>;

export const codeLookupResponse = z.discriminatedUnion('joinable', [
  z.strictObject({ sessionId: id, title: z.string(), joinable: z.literal(true) }),
  z.strictObject({
    sessionId: id,
    title: z.string(),
    joinable: z.literal(false),
    reason: z.enum(['locked', 'full']),
  }),
]);
export type CodeLookupResponse = z.infer<typeof codeLookupResponse>;

export const joinSessionResponse = z.strictObject({
  sessionId: id,
  participant: z.strictObject({ id, nickname: z.string() }),
});
export type JoinSessionResponse = z.infer<typeof joinSessionResponse>;

export const displaySessionResponse = z.strictObject({ sessionId: id });
export type DisplaySessionResponse = z.infer<typeof displaySessionResponse>;
