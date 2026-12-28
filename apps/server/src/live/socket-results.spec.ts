import { createSlideRegistry, type AnySlideTypeDefinition } from '@synapse/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  answeringType,
  countingAggregator,
  fixtureDefinitions,
  type AnsweringOptions,
} from '../../test/fixtures/slide-types.js';
import {
  OK,
  contentSlide,
  liveRoom,
  settle,
  slide,
  storedResponses,
  totalOf,
  until,
  type ResultsMessage,
  type StateMessage,
} from './socket-responses-spec-support.js';
import { createSession, registerSocketCleanup, type TestClient } from './socket-spec-support.js';

registerSocketCleanup();
afterEach(() => void vi.restoreAllMocks());

const ANSWER = { choice: 1 };
const OTHER = { choice: 2 };
const PEOPLE = ['Ada', 'Grace', 'Alan', 'Edsger', 'Barbara', 'Donald', 'Ken', 'Radia'];

const empty = (slideId: string) => ({ slideId, results: { votes: {}, total: 0 } });

/** The fixtures with one type replaced. */
function registryWith(type: string, options: AnsweringOptions) {
  const others = fixtureDefinitions.filter(
    (definition: AnySlideTypeDefinition) => definition.type !== type,
  );
  return createSlideRegistry([...others, answeringType(type, options)]);
}

describe('counts (AC-6)', () => {
  it('sends hosts the numbers on connect and after a join, also in the lobby', async () => {
    // Given
    const { t, session } = await createSession();
    const screen = await t.displayCookie(session);
    const host = await t.hostClient(session);
    const display = await t.connected(session, 'display', screen);
    const onConnect = await host.next('counts');

    // When
    const person = await t.join(session, 'Ada');
    const afterJoin = await host.next('counts');
    const phone = await t.connected(session, 'participant', person.cookie);
    await host.command({ cmd: 'setBlank', blank: true });
    await Promise.all(
      [phone, display].map((client) => until<StateMessage>(client, 'state', (s) => s.seq === 1)),
    );

    // Then
    expect(onConnect).toEqual({ participants: 0, responses: 0 });
    expect(afterJoin).toEqual({ participants: 1, responses: 0 });
    expect([...phone.all('counts'), ...display.all('counts')]).toEqual([]);
  });

  it('ends a burst of answers with all of them, for hosts and displays only', async () => {
    // Given
    const room = await liveRoom([slide('answering')], { names: PEOPLE });

    // When
    await Promise.all(room.phones.map((phone) => phone.respond(room.slideId, ANSWER)));
    await until<{ responses: number }>(room.host, 'counts', (c) => c.responses === PEOPLE.length);
    const shown = await totalOf(room.display, PEOPLE.length);
    await totalOf(room.host, PEOPLE.length);
    await room.quiet();

    // Then
    expect(shown.results).toEqual({ votes: { 1: PEOPLE.length }, total: PEOPLE.length });
    expect(room.host.all('counts').at(-1)).toEqual({
      participants: PEOPLE.length,
      responses: PEOPLE.length,
    });
    for (const phone of room.phones) {
      expect([...phone.all('counts'), ...phone.all('results')]).toEqual([]);
    }
    expect(room.display.all('counts')).toEqual([]);
  });

  it('follows a slide change with the same numbers, and never with the old ones', async () => {
    // Given
    const room = await liveRoom([slide('answering'), slide('answering')], {
      names: ['Ada', 'Grace'],
    });

    // When
    await room.host.command({ cmd: 'next' });
    const same = await room.host.next('counts');
    await room.host.command({ cmd: 'prev' });
    await room.host.next('counts');
    await room.phone.respond(room.slideId, ANSWER);
    await room.gracePhone.respond(room.slideId, ANSWER);
    await room.host.command({ cmd: 'next' });
    await room.quiet();

    // Then
    expect(same).toEqual({ participants: 2, responses: 0 });
    const last = room.host.names().lastIndexOf('counts');
    expect(room.host.log[last]?.payload).toEqual({ participants: 2, responses: 0 });
    const from = room.host.log.map((entry) => entry.name).lastIndexOf('state', last);
    const moved = room.host.log
      .slice(from)
      .filter((entry) => entry.name === 'counts')
      .map((entry) => entry.payload);
    expect(moved).toEqual([{ participants: 2, responses: 0 }]);
  });
});

describe('results for hosts and displays (AC-7)', () => {
  it('sends empty results when an answering slide is entered', async () => {
    // Given
    const room = await liveRoom([contentSlide, slide('answering')], { names: ['Ada'] });

    // When
    await room.host.command({ cmd: 'next' });
    const sent = await Promise.all([room.host, room.display].map((c) => c.next('results')));
    const state = room.host.all<StateMessage>('state')[0];

    // Then
    expect(sent).toEqual(Array(2).fill(empty(state?.slide?.id ?? '')));
    expect(room.phone.all('results')).toEqual([]);
  });

  it('drops the results due for a slide the host leaves and sends all on return', async () => {
    // Given
    const room = await liveRoom([slide('answering'), contentSlide], { names: ['Ada', 'Grace'] });
    await room.phone.respond(room.slideId, ANSWER);
    await room.host.next('results');
    await room.gracePhone.respond(room.slideId, ANSWER);

    // When
    await room.host.command({ cmd: 'next' });
    await room.quiet();
    const left = [room.host, room.display].map((client) => {
      const moved = client.log.findIndex(
        (entry) =>
          entry.name === 'state' && (entry.payload as StateMessage).slide?.id !== room.slideId,
      );
      return client.log.slice(moved).filter((entry) => entry.name === 'results');
    });
    await room.host.command({ cmd: 'prev' });
    const back = await Promise.all([room.host, room.display].map((c) => totalOf(c, 2)));

    // Then
    expect(left).toEqual([[], []]);
    expect(back.map((message) => message.slideId)).toEqual([room.slideId, room.slideId]);
  });

  it('sends nothing when the results stay the same', async () => {
    // Given
    const room = await liveRoom([slide('changeable')]);
    await room.phone.respond(room.slideId, ANSWER);
    await totalOf(room.display, 1);
    await room.quiet();
    room.clear();

    // When
    const ack = await room.phone.respond(room.slideId, { choice: 1, text: 'edited' });
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    expect([...room.host.all('results'), ...room.display.all('results')]).toEqual([]);
    expect(room.host.all('counts')).toEqual([]);
  });
});

describe('who gets results and feedback (AC-8)', () => {
  it('gives participants neither before the reveal, whatever happens to a shared type', async () => {
    // Given
    const room = await liveRoom([slide('shared')], { names: ['Ada', 'Grace', 'Alan'] });
    const participantId = room.ada.id;

    // When
    await Promise.all(room.phones.map((phone) => phone.respond(room.slideId, ANSWER)));
    await room.gracePhone.respond(room.slideId, OTHER);
    await room.quiet();
    const tab = await room.t.connected(room.session, 'participant', room.grace.cookie);
    await room.host.command({ cmd: 'removeParticipant', participantId });
    await room.host.command({ cmd: 'restoreParticipant', participantId });
    await room.host.command({ cmd: 'closeAnswers' });
    const late = await room.t.connected(room.session, 'participant', room.grace.cookie);
    await settle(room.t, room.session.id, room.host, [room.display, ...room.phones, tab, late]);

    // Then
    const audience = [room.gracePhone, room.phones[2] as TestClient, tab, late];
    for (const client of audience) {
      expect([
        ...client.all('results'),
        ...client.all('feedback'),
        ...client.all('counts'),
      ]).toEqual([]);
    }
    expect(room.host.all('results').length).toBeGreaterThan(0);
  });

  it('sends each their own feedback and shared results, on every tab, after the state', async () => {
    // Given
    const room = await liveRoom([slide('graded')], { names: ['Ada', 'Grace', 'Alan'] });
    const tab = await room.t.connected(room.session, 'participant', room.ada.cookie);
    await room.phone.respond(room.slideId, { choice: 1, text: 'marker-ada' });
    await room.gracePhone.respond(room.slideId, OTHER);
    await room.quiet();
    const alan = room.phones[2] as TestClient;
    const audience = [room.phone, tab, room.gracePhone, alan];
    [...room.clients, tab].forEach((client) => client.clear());

    // When
    await room.host.command({ cmd: 'revealResults' });
    const results = await Promise.all(audience.map((client) => client.next('results')));
    await room.quiet();

    // Then
    const own = (choice: number) => [
      { slideId: room.slideId, feedback: { correct: choice === 1, choice } },
    ];
    expect(room.phone.all('feedback')).toEqual(own(1));
    expect(tab.all('feedback')).toEqual(own(1));
    expect(room.gracePhone.all('feedback')).toEqual(own(2));
    expect(alan.all('feedback')).toEqual([]);
    expect([...room.host.all('feedback'), ...room.display.all('feedback')]).toEqual([]);
    expect(results).toEqual(
      Array(4).fill({ slideId: room.slideId, results: { votes: { 1: 1, 2: 1 }, total: 2 } }),
    );
    expect(room.phone.names().slice(0, 2)).toEqual(['state', 'feedback']);
    expect(JSON.stringify([room.gracePhone.log, alan.log, room.display.log])).not.toContain(
      'marker-ada',
    );
    expect(JSON.stringify([...audience, room.display].map((client) => client.log))).not.toMatch(
      /marker-secret|marker-notes/,
    );
  });

  it('sends feedback and shared results again on return to the slide', async () => {
    // Given
    const room = await liveRoom([slide('graded'), contentSlide]);
    await room.phone.respond(room.slideId, ANSWER);
    await room.host.command({ cmd: 'revealResults' });
    await room.phone.next('results');
    await room.host.command({ cmd: 'next' });
    await room.quiet();
    room.clear();

    // When
    await room.host.command({ cmd: 'prev' });
    await room.phone.next('results');
    await room.quiet();

    // Then
    expect(room.phone.names().slice(0, 2)).toEqual(['state', 'feedback']);
    expect(room.phone.all('feedback')).toHaveLength(1);
    expect(room.phone.all('results')).toHaveLength(1);
  });

  it('keeps results of an unshared type without feedback from participants', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);
    await room.phone.respond(room.slideId, ANSWER);

    // When
    await room.host.command({ cmd: 'revealResults' });
    const tab = await room.t.connected(room.session, 'participant', room.ada.cookie);
    await room.quiet();

    // Then
    for (const client of [room.phone, tab]) {
      expect([...client.all('results'), ...client.all('feedback')]).toEqual([]);
    }
    expect(room.host.all('results').length).toBeGreaterThan(0);
  });

  it('sends shared results but no feedback for a type without feedback', async () => {
    // Given
    const room = await liveRoom([slide('answering')], {
      app: { slideRegistry: registryWith('answering', { shareResultsWithAudience: true }) },
    });
    await room.phone.respond(room.slideId, ANSWER);

    // When
    await room.host.command({ cmd: 'revealResults' });
    await totalOf(room.phone, 1);
    await room.quiet();

    // Then
    expect(room.phone.all('feedback')).toEqual([]);
  });

  it('sends nothing for a second reveal', async () => {
    // Given
    const room = await liveRoom([slide('graded')]);
    await room.phone.respond(room.slideId, ANSWER);
    await room.host.command({ cmd: 'revealResults' });
    await room.phone.next('results');
    await room.quiet();
    room.clear();

    // When
    const ack = await room.host.command({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    // Only the fence's own state.
    expect([room.phone.names(), room.display.names()]).toEqual([['state'], ['state']]);
    expect(room.host.names()).toEqual(['ack', 'state', 'ack']);
  });

  it('updates the shared results of participants after a removal during results', async () => {
    // Given
    const room = await liveRoom([slide('graded')], { names: ['Ada', 'Grace'] });
    await room.phone.respond(room.slideId, ANSWER);
    await room.gracePhone.respond(room.slideId, OTHER);
    await room.host.command({ cmd: 'revealResults' });
    await totalOf(room.gracePhone, 2);
    await room.quiet();
    room.clear();

    // When
    await room.host.command({ cmd: 'removeParticipant', participantId: room.ada.id });
    const updated = await room.gracePhone.next<ResultsMessage>('results');
    await room.phone.next('disconnect');

    // Then
    expect(updated.results).toEqual({ votes: { 2: 1 }, total: 1 });
    expect(room.phone.names()).toEqual(['removed', 'disconnect']);
  });
});

describe('a connecting socket (AC-9)', () => {
  it('brings a host and a display up to date, to that socket only', async () => {
    // Given
    const room = await liveRoom([slide('answering')]);

    // When
    const host = await room.t.connected(room.session, 'host', room.session.host.cookie);
    const display = await room.t.connected(room.session, 'display', room.screen);
    await host.next('results');
    await display.next('results');
    await room.quiet();

    // Then
    expect(host.names().slice(0, 4)).toEqual(['state', 'participants', 'counts', 'results']);
    expect(display.names().slice(0, 3)).toEqual(['state', 'participants', 'results']);
    expect(host.all('results')).toEqual([empty(room.slideId)]);
    expect(room.host.all('counts')).toEqual([]);
    expect([...room.host.all('results'), ...room.display.all('results')]).toEqual([]);
  });

  it.each(['open', 'closed'])(
    'gives a participant connecting in phase %s nothing but the state',
    async (phase) => {
      // Given
      const room = await liveRoom([slide('graded')]);
      await room.phone.respond(room.slideId, ANSWER);
      if (phase === 'closed') await room.host.command({ cmd: 'closeAnswers' });

      // When
      const tab = await room.t.connected(room.session, 'participant', room.ada.cookie);
      tab.socket.emit('control', { cmd: 'next' });
      await room.quiet();
      await until<StateMessage>(tab, 'state', (state) => state.phase === phase);

      // Then
      expect(tab.names().filter((name) => name !== 'state')).toEqual([]);
    },
  );

  it('gives each participant connecting after the reveal their own feedback only', async () => {
    // Given
    const room = await liveRoom([slide('graded')], { names: ['Ada', 'Grace', 'Alan'] });
    await room.phone.respond(room.slideId, ANSWER);
    await room.gracePhone.respond(room.slideId, OTHER);
    await room.host.command({ cmd: 'revealResults' });
    await Promise.all(room.phones.map((phone) => phone.next('results')));
    await room.quiet();
    room.phones.forEach((phone) => phone.socket.disconnect());
    room.clear();

    // When
    const tabs: TestClient[] = [];
    for (const person of [room.ada, room.grace, room.alan]) {
      const tab = await room.t.connected(room.session, 'participant', person.cookie);
      await tab.next('results');
      tabs.push(tab);
    }
    await settle(room.t, room.session.id, room.host, [room.display, ...tabs]);

    // Then
    const shared = { slideId: room.slideId, results: { votes: { 1: 1, 2: 1 }, total: 2 } };
    const own = (choice: number) => ({
      slideId: room.slideId,
      feedback: { correct: choice === 1, choice },
    });
    expect(tabs.map((tab) => tab.all('feedback'))).toEqual([[own(1)], [own(2)], []]);
    expect(tabs.map((tab) => tab.all('results'))).toEqual([[shared], [shared], [shared]]);
    expect(tabs.map((tab) => tab.names().slice(0, 3))).toEqual([
      ['state', 'feedback', 'results'],
      ['state', 'feedback', 'results'],
      ['state', 'results', 'state'],
    ]);
  });

  it.each(['the lobby', 'a content slide'])(
    'gives a host and a display connecting on %s no results',
    async (where) => {
      // Given
      const { t, session } = await createSession({ slides: [contentSlide, slide('answering')] });
      const screen = await t.displayCookie(session);
      const first = await t.hostClient(session);
      if (where === 'a content slide') await first.command({ cmd: 'start' });

      // When
      const host = await t.hostClient(session);
      const display = await t.connected(session, 'display', screen);
      await settle(t, session.id, first, [host, display]);

      // Then
      expect([...host.all('results'), ...display.all('results')]).toEqual([]);
      expect(host.all('counts')).toEqual([{ participants: 0, responses: 0 }]);
    },
  );
});

describe('an earlier session of the same presentation (AC-6, AC-7, AC-9)', () => {
  it('leaves its answers out of the results and counts of the next one', async () => {
    // Given
    const earlier = await liveRoom([slide('answering')]);
    const { t } = earlier;
    await earlier.phone.respond(earlier.slideId, ANSWER);
    await totalOf(earlier.host, 1);
    expect(await earlier.host.command({ cmd: 'end' })).toEqual(OK);
    const { host: user, workspaceId, presentationId } = earlier.session;
    const session = await t.launchSession(user, workspaceId, presentationId);
    const person = await t.join(session, 'Grace');
    const screen = await t.displayCookie(session);
    const host = await t.hostClient(session);
    const display = await t.connected(session, 'display', screen);
    const phone = await t.connected(session, 'participant', person.cookie);
    host.clear();

    // When
    expect(await host.command({ cmd: 'start' })).toEqual(OK);
    const entered = await Promise.all([host, display].map((c) => c.next('results')));
    const counted = await host.next('counts');
    const slideId = host.all<StateMessage>('state')[0]?.slide?.id ?? '';
    await phone.respond(slideId, OTHER);
    const after = await Promise.all([host, display].map((c) => totalOf(c, 1)));
    await settle(t, session.id, host, [display, phone]);

    // Then
    // The slide keeps its id, so only the session tells the answers apart.
    expect(slideId).toBe(earlier.slideId);
    expect(entered).toEqual(Array(2).fill(empty(slideId)));
    expect(counted).toEqual({ participants: 1, responses: 0 });
    expect(after.map((message) => message.results)).toEqual(
      Array(2).fill({ votes: { 2: 1 }, total: 1 }),
    );
    expect(host.all('counts').at(-1)).toEqual({ participants: 1, responses: 1 });
    expect(storedResponses(t)).toHaveLength(2);
  });
});

describe('remove and restore (AC-10)', () => {
  it('takes answers out of every slide, keeps the rows and counts them again', async () => {
    // Given
    const room = await liveRoom([slide('answering'), slide('answering')], {
      names: ['Ada', 'Grace'],
    });
    const participantId = room.ada.id;
    await room.phone.respond(room.slideId, ANSWER);
    await room.host.command({ cmd: 'next' });
    const second = (await room.phone.next<StateMessage>('state')).slide?.id ?? '';
    await room.phone.respond(second, OTHER);
    await room.gracePhone.respond(second, OTHER);
    await totalOf(room.host, 2);
    await room.quiet();
    room.clear();
    const onSlide = (client: TestClient, slideId: string, total: number) =>
      until<ResultsMessage>(
        client,
        'results',
        (message) => message.slideId === slideId && message.results.total === total,
      );

    // When
    await room.host.command({ cmd: 'removeParticipant', participantId });
    const removedCounts = await room.host.next('counts');
    await onSlide(room.host, second, 1);
    await room.host.command({ cmd: 'prev' });
    await onSlide(room.host, room.slideId, 0);
    const rows = storedResponses(room.t).filter((row) => row.participant_id === participantId);
    await room.host.command({ cmd: 'closeAnswers' });
    await room.host.command({ cmd: 'restoreParticipant', participantId });
    await onSlide(room.display, room.slideId, 1);
    const back = await room.t.connected(room.session, 'participant', room.ada.cookie);
    await room.host.command({ cmd: 'next' });
    await onSlide(room.host, second, 2);

    // Then
    expect(removedCounts).toEqual({ participants: 1, responses: 1 });
    expect(rows).toHaveLength(2);
    expect(back.all<StateMessage>('state')[0]?.me.response).toEqual(ANSWER);
  });

  it('sends counts but no results for someone without answers', async () => {
    // Given
    const room = await liveRoom([slide('answering')], { names: ['Ada', 'Grace'] });
    const participantId = room.grace.id;

    // When
    await room.host.command({ cmd: 'removeParticipant', participantId });
    await room.host.next('counts');
    await room.quiet();
    await room.host.command({ cmd: 'restoreParticipant', participantId });
    await room.host.next('counts');
    await room.quiet();

    // Then
    expect(room.host.all('counts')).toEqual([
      { participants: 1, responses: 0 },
      { participants: 2, responses: 0 },
    ]);
    expect([...room.host.all('results'), ...room.display.all('results')]).toEqual([]);
  });
});

describe('a failing slide type (AC-11)', () => {
  const fail = () => {
    throw new Error('marker-type-text');
  };
  const failingAt = (name: 'add' | 'remove' | 'results'): AnsweringOptions => ({
    createAggregator: () => ({ ...countingAggregator(), [name]: fail }),
  });
  const failing = (options: AnsweringOptions) =>
    liveRoom([contentSlide, slide('answering')], {
      app: { slideRegistry: registryWith('answering', options) },
    });

  async function enter(room: Awaited<ReturnType<typeof failing>>): Promise<string> {
    expect(await room.host.command({ cmd: 'next' })).toEqual(OK);
    const slideId = (await room.phone.next<StateMessage>('state')).slide?.id ?? '';
    await room.quiet();
    return slideId;
  }

  const expectLogged = (room: Awaited<ReturnType<typeof failing>>): void => {
    expect(room.t.entries('live_aggregator_failed').length).toBeGreaterThan(0);
    expect(room.t.lines.join('')).not.toContain('marker-type-text');
  };

  it('keeps and confirms the answer when add throws', async () => {
    // Given
    const room = await failing(failingAt('add'));
    const slideId = await enter(room);
    room.clear();

    // When
    const ack = await room.phone.respond(slideId, ANSWER);
    await room.host.next('counts');
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    expect(storedResponses(room.t)).toHaveLength(1);
    expect([...room.host.all('results'), ...room.display.all('results')]).toEqual([]);
    expectLogged(room);
  });

  it('still enters the slide when createAggregator throws', async () => {
    // Given
    const room = await failing({ createAggregator: fail });

    // When
    await enter(room);

    // Then
    expect(room.host.all('counts').length).toBeGreaterThan(0);
    expect([...room.host.all('results'), ...room.display.all('results')]).toEqual([]);
    expectLogged(room);
  });

  it('still removes the participant when remove throws', async () => {
    // Given
    const room = await failing(failingAt('remove'));
    const slideId = await enter(room);
    await room.phone.respond(slideId, ANSWER);
    await totalOf(room.host, 1);
    await room.quiet();
    room.clear();

    // When
    const ack = await room.host.command({
      cmd: 'removeParticipant',
      participantId: room.ada.id,
    });
    await room.host.next('participants');
    const counts = await room.host.next('counts');
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    expect(counts).toEqual({ participants: 0, responses: 0 });
    expect(room.host.all('results')).toEqual([]);
    expectLogged(room);
  });

  it('still connects a display when results throws', async () => {
    // Given
    const room = await failing(failingAt('results'));
    await enter(room);

    // When
    const display = await room.t.connected(room.session, 'display', room.screen);
    await room.quiet();
    await display.next('state');

    // Then
    expect(display.socket.connected).toBe(true);
    expect(display.all('results')).toEqual([]);
    expectLogged(room);
  });

  it('costs only the participant whose feedback throws', async () => {
    // Given
    const room = await liveRoom([slide('graded')], {
      names: ['Ada', 'Grace'],
      app: {
        slideRegistry: registryWith('graded', {
          feedback: (_config, { choice }) => {
            if (choice === 1) fail();
            return { correct: false, choice };
          },
        }),
      },
    });
    await room.phone.respond(room.slideId, ANSWER);
    await room.gracePhone.respond(room.slideId, OTHER);

    // When
    const ack = await room.host.command({ cmd: 'revealResults' });
    await room.quiet();

    // Then
    expect(ack).toEqual(OK);
    expect(room.phone.all('feedback')).toEqual([]);
    expect(room.gracePhone.all('feedback')).toEqual([
      { slideId: room.slideId, feedback: { correct: false, choice: 2 } },
    ]);
    expect(room.t.entries('live_feedback_failed')).toEqual([
      expect.objectContaining({ participantId: room.ada.id }),
    ]);
    expect(room.t.lines.join('')).not.toContain('marker-type-text');
  });
});
