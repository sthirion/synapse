import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import * as shared from '@synapse/shared';
import {
  countsEvent,
  displayParticipantsEvent,
  endedEvent,
  feedbackEvent,
  hostParticipantsEvent,
  removedEvent,
  resultsEvent,
} from './events.js';
import { presentationNotReadyMeta, sessionAlreadyActiveMeta } from './meta.js';

const ID = '3f0c7a52-6f0e-4c39-9d5b-2a1f7f0f9b11';
const row = { id: ID, nickname: 'Ada', status: 'active' };

describe('event and meta schemas accept', () => {
  it.each<[string, z.ZodType, unknown]>([
    [
      'host participants',
      hostParticipantsEvent,
      { count: 1, list: [row, { ...row, status: 'removed' }] },
    ],
    ['display participants', displayParticipantsEvent, { count: 1, list: [{ nickname: 'Ada' }] }],
    ['counts', countsEvent, { participants: 0, responses: 0 }],
    ['results', resultsEvent, { slideId: ID, results: [1, 2] }],
    ['feedback', feedbackEvent, { slideId: ID, feedback: null }],
    ['removed', removedEvent, {}],
    ['ended by the host', endedEvent, { reason: 'host' }],
    ['ended by host absence', endedEvent, { reason: 'host_absent' }],
    ['ended by duration', endedEvent, { reason: 'max_duration' }],
    ['sessionAlreadyActiveMeta', sessionAlreadyActiveMeta, { sessionId: ID }],
    ['presentationNotReadyMeta', presentationNotReadyMeta, { slideId: ID, position: 0 }],
  ])('%s', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(true);
  });
});

describe('event and meta schemas refuse', () => {
  it.each<[string, z.ZodType, unknown]>([
    [
      'an id in a display row',
      displayParticipantsEvent,
      { count: 1, list: [{ nickname: 'Ada', id: ID }] },
    ],
    [
      'a status in a display row',
      displayParticipantsEvent,
      { count: 1, list: [{ nickname: 'Ada', status: 'active' }] },
    ],
    ['an unknown status', hostParticipantsEvent, { count: 0, list: [{ ...row, status: 'gone' }] }],
    ['a negative list count', hostParticipantsEvent, { count: -1, list: [] }],
    ['a negative response count', countsEvent, { participants: 1, responses: -1 }],
    ['a fractional count', countsEvent, { participants: 1.5, responses: 0 }],
    ['missing results', resultsEvent, { slideId: ID }],
    ['missing feedback', feedbackEvent, { slideId: ID }],
    ['a key on removed', removedEvent, { id: ID }],
    ['an unknown ended reason', endedEvent, { reason: 'crash' }],
    ['a meta without a session id', sessionAlreadyActiveMeta, {}],
    ['a meta with a bad session id', sessionAlreadyActiveMeta, { sessionId: 'x' }],
    ['a negative position', presentationNotReadyMeta, { slideId: ID, position: -1 }],
    ['a meta with an extra key', presentationNotReadyMeta, { slideId: ID, position: 0, a: 1 }],
    ['an extra key in a host row', hostParticipantsEvent, { count: 1, list: [{ ...row, a: 1 }] }],
    ['an extra key on counts', countsEvent, { participants: 0, responses: 0, a: 1 }],
    ['an extra key on results', resultsEvent, { slideId: ID, results: 1, a: 1 }],
    ['an extra key on feedback', feedbackEvent, { slideId: ID, feedback: 1, a: 1 }],
    ['an extra key on ended', endedEvent, { reason: 'host', a: 1 }],
    ['an extra key on the active meta', sessionAlreadyActiveMeta, { sessionId: ID, a: 1 }],
    ['a non-UUID results slide', resultsEvent, { slideId: 'x', results: 1 }],
    ['a non-UUID feedback slide', feedbackEvent, { slideId: 'x', feedback: 1 }],
  ])('%s', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe('package entry', () => {
  it('exports the live constants', () => {
    expect([
      shared.JOIN_CODE_LENGTH,
      shared.NICKNAME_MAX_LENGTH,
      shared.MAX_PARTICIPANTS_PER_SESSION,
    ]).toEqual([6, 24, 500]);
  });

  it.each([
    'joinCodeSchema',
    'nicknameSchema',
    'emptyRequest',
    'listSessionsQuery',
    'joinSessionRequest',
    'displaySessionRequest',
    'sessionResponse',
    'sessionListResponse',
    'displayLinkResponse',
    'codeLookupResponse',
    'joinSessionResponse',
    'displaySessionResponse',
    'liveImageUrlSchema',
    'controlCommand',
    'respondRequest',
    'liveAck',
    'LiveErrorCode',
    'liveHandshake',
    'liveConnectErrorCode',
    'hostStateView',
    'displayStateView',
    'participantStateView',
    'hostParticipantsEvent',
    'displayParticipantsEvent',
    'countsEvent',
    'resultsEvent',
    'feedbackEvent',
    'removedEvent',
    'endedEvent',
    'sessionAlreadyActiveMeta',
    'presentationNotReadyMeta',
    'sessionContentSnapshot',
    'sessionState',
  ])('exports the schema %s', (name) => {
    const schema = (shared as Record<string, unknown>)[name] as z.ZodType;

    expect(schema.safeParse).toBeTypeOf('function');
  });

  it('exports the functions', () => {
    expect([typeof shared.nicknameKey, typeof shared.liveImageUrl]).toEqual([
      'function',
      'function',
    ]);
  });
});
