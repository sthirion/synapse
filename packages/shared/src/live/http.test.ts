import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  codeLookupResponse,
  displayLinkResponse,
  displaySessionRequest,
  displaySessionResponse,
  emptyRequest,
  joinSessionRequest,
  joinSessionResponse,
  listSessionsQuery,
  sessionListResponse,
  sessionResponse,
} from './http.js';
import { liveImageUrl, liveImageUrlSchema } from './image-url.js';

const ID = '3f0c7a52-6f0e-4c39-9d5b-2a1f7f0f9b11';
const OTHER_ID = '8d7f3a0e-51c4-4b0b-8f43-6f0f8f1b2c3d';
const TOKEN = 'a'.repeat(41) + '-_';
const AT = '2026-12-24T10:00:00.000Z';

const session = { id: ID, joinCode: '482913', status: 'lobby', title: 'Team day', startedAt: AT };
const listed = {
  id: ID,
  title: 'Team day',
  joinCode: '004213',
  status: 'live',
  hostUserId: OTHER_ID,
  hostName: 'Ada',
  participantCount: 0,
  startedAt: AT,
};
const lookup = { sessionId: ID, title: 'Team day' };

describe('live HTTP schemas accept', () => {
  it.each<[string, z.ZodType, unknown]>([
    ['emptyRequest', emptyRequest, {}],
    ['listSessionsQuery', listSessionsQuery, { status: 'active' }],
    ['joinSessionRequest', joinSessionRequest, { code: '482 913', nickname: 'Ada' }],
    ['displaySessionRequest', displaySessionRequest, { token: TOKEN }],
    ['a lobby sessionResponse', sessionResponse, { session }],
    ['a live sessionResponse', sessionResponse, { session: { ...session, status: 'live' } }],
    [
      'an ended sessionResponse without a code',
      sessionResponse,
      { session: { ...session, status: 'ended', joinCode: null } },
    ],
    ['sessionListResponse', sessionListResponse, { sessions: [listed] }],
    [
      'sessionListResponse with a deleted host',
      sessionListResponse,
      { sessions: [{ ...listed, hostUserId: null, hostName: null }] },
    ],
    ['displayLinkResponse', displayLinkResponse, { url: `/display/${TOKEN}` }],
    ['a joinable codeLookupResponse', codeLookupResponse, { ...lookup, joinable: true }],
    [
      'a locked codeLookupResponse',
      codeLookupResponse,
      { ...lookup, joinable: false, reason: 'locked' },
    ],
    [
      'a full codeLookupResponse',
      codeLookupResponse,
      { ...lookup, joinable: false, reason: 'full' },
    ],
    [
      'joinSessionResponse',
      joinSessionResponse,
      { sessionId: ID, participant: { id: OTHER_ID, nickname: 'Ada' } },
    ],
    ['displaySessionResponse', displaySessionResponse, { sessionId: ID }],
  ])('%s', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(true);
  });
});

describe('live HTTP schemas refuse', () => {
  it.each<[string, z.ZodType, unknown]>([
    ['an extra key on emptyRequest', emptyRequest, { a: 1 }],
    ['a missing status', listSessionsQuery, {}],
    ['another status filter', listSessionsQuery, { status: 'ended' }],
    ['a missing nickname', joinSessionRequest, { code: '482913' }],
    ['a short token', displaySessionRequest, { token: 'a'.repeat(42) }],
    ['a long token', displaySessionRequest, { token: 'a'.repeat(44) }],
    ['a token outside base64url', displaySessionRequest, { token: `${'a'.repeat(42)}+` }],
    [
      'a lobby session without a code',
      sessionResponse,
      { session: { ...session, joinCode: null } },
    ],
    [
      'a live session without a code',
      sessionResponse,
      { session: { ...session, status: 'live', joinCode: null } },
    ],
    ['an extra session key', sessionResponse, { session: { ...session, extra: 1 } }],
    ['a non-UUID session id', sessionResponse, { session: { ...session, id: 'x' } }],
    ['an ended list entry', sessionListResponse, { sessions: [{ ...listed, status: 'ended' }] }],
    ['a listed null code', sessionListResponse, { sessions: [{ ...listed, joinCode: null }] }],
    ['an absolute display link', displayLinkResponse, { url: `https://x.test/display/${TOKEN}` }],
    ['a longer display link', displayLinkResponse, { url: `/display/${TOKEN}/x` }],
    ['not joinable without a reason', codeLookupResponse, { ...lookup, joinable: false }],
    ['joinable with a reason', codeLookupResponse, { ...lookup, joinable: true, reason: 'full' }],
    ['an unknown reason', codeLookupResponse, { ...lookup, joinable: false, reason: 'ended' }],
    ['a missing participant', joinSessionResponse, { sessionId: ID }],
    ['a non-UUID display session', displaySessionResponse, { sessionId: 'x' }],
    ['an invalid nickname', joinSessionRequest, { code: '482913', nickname: 'a'.repeat(25) }],
    ['a non-ISO startedAt', sessionResponse, { session: { ...session, startedAt: 'today' } }],
    [
      'a negative participant count',
      sessionListResponse,
      { sessions: [{ ...listed, participantCount: -1 }] },
    ],
  ])('%s', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe('live HTTP schemas are strict', () => {
  const participant = { id: OTHER_ID, nickname: 'Ada' };
  const joined = { sessionId: ID, participant };

  it.each<[string, z.ZodType, object, object]>([
    ['listSessionsQuery', listSessionsQuery, { status: 'active' }, { status: 'active', a: 1 }],
    [
      'joinSessionRequest',
      joinSessionRequest,
      { code: '482913', nickname: 'Ada' },
      { code: '482913', nickname: 'Ada', a: 1 },
    ],
    ['displaySessionRequest', displaySessionRequest, { token: TOKEN }, { token: TOKEN, a: 1 }],
    [
      'a sessionListResponse entry',
      sessionListResponse,
      { sessions: [listed] },
      { sessions: [{ ...listed, a: 1 }] },
    ],
    [
      'displayLinkResponse',
      displayLinkResponse,
      { url: `/display/${TOKEN}` },
      { url: `/display/${TOKEN}`, a: 1 },
    ],
    ['joinSessionResponse', joinSessionResponse, joined, { ...joined, a: 1 }],
    [
      'the joinSessionResponse participant',
      joinSessionResponse,
      joined,
      { ...joined, participant: { ...participant, a: 1 } },
    ],
    ['displaySessionResponse', displaySessionResponse, { sessionId: ID }, { sessionId: ID, a: 1 }],
    ['sessionResponse', sessionResponse, { session }, { session, a: 1 }],
    [
      'an ended sessionResponse session',
      sessionResponse,
      { session: { ...session, status: 'ended', joinCode: null } },
      { session: { ...session, status: 'ended', joinCode: null, a: 1 } },
    ],
    [
      'sessionListResponse',
      sessionListResponse,
      { sessions: [listed] },
      { sessions: [listed], a: 1 },
    ],
    [
      'a not joinable codeLookupResponse',
      codeLookupResponse,
      { ...lookup, joinable: false, reason: 'full' },
      { ...lookup, joinable: false, reason: 'full', a: 1 },
    ],
  ])('%s refuses an extra key', (_name, schema, valid, extra) => {
    expect([schema.safeParse(valid).success, schema.safeParse(extra).success]).toEqual([
      true,
      false,
    ]);
  });
});

describe('liveImageUrl', () => {
  it('builds the path that its schema accepts', () => {
    const url = liveImageUrl(ID, OTHER_ID);

    expect(url).toBe(`/api/live/sessions/${ID}/images/${OTHER_ID}`);
    expect(liveImageUrlSchema.safeParse(url).success).toBe(true);
  });

  it.each([
    `https://x.test${liveImageUrl(ID, OTHER_ID)}`,
    liveImageUrl('x', OTHER_ID),
    liveImageUrl(ID, 'x'),
    `${liveImageUrl(ID, OTHER_ID)}/x`,
    `/api/workspaces/${ID}/images/${OTHER_ID}`,
  ])('refuses %s', (url) => {
    expect(liveImageUrlSchema.safeParse(url).success).toBe(false);
  });
});
