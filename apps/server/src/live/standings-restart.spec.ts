import { describe, expect, it, vi } from 'vitest';
import { scoredRegistry } from '../../test/fixtures/slide-types.js';
import { createWorld, registerRestartCleanup, type World } from './restart-spec-support.js';
import { OK } from './socket-responses-spec-support.js';
import type { LiveSession } from './socket-spec-support.js';
import {
  BOTH_REVEALED,
  EXAMPLE_ENTRIES,
  NAMES,
  SLIDES,
  seedExample,
} from './standings-spec-support.js';

/** Story 104 AC-7: standings over a restart on the same database. */

registerRestartCleanup();
vi.setConfig({ testTimeout: 60_000 });

const start = (w: World) => w.start({ slideRegistry: scoredRegistry });

async function session(w: World, status: 'lobby' | 'live') {
  await start(w);
  const user = await w.signUp();
  const created = await w.startSession(user, SLIDES);
  if (status === 'live') {
    const host = await w.connected(created, 'host', user.cookie);
    expect(await host.command({ cmd: 'start' })).toEqual(OK);
  }
  return { user, session: created };
}

/** What a host, a display and Ada are sent when they connect now. */
async function standingsFor(
  w: World,
  live: LiveSession,
  cookies: { host: string; display: string; ada: string },
) {
  const clients = [
    await w.connected(live, 'host', cookies.host),
    await w.connected(live, 'display', cookies.display),
    await w.connected(live, 'participant', cookies.ada),
  ];
  const events = [];
  for (const client of clients) {
    const event = await client.next('standings');
    events.push({ view: client.all('state')[0]?.['standings'], event });
    client.socket.close();
  }
  return events;
}

describe('standings over a restart (story 104 AC-7)', () => {
  it('keeps the view and sends the same entries, totals and ranks', async () => {
    // Given
    const w = createWorld();
    await start(w);
    const user = await w.signUp();
    const live = await w.startSession(user, SLIDES);
    const ada = await w.join(live, 'Ada');
    for (const name of NAMES.slice(1)) await w.join(live, name);
    const host = await w.connected(live, 'host', user.cookie);
    expect(await host.command({ cmd: 'start' })).toEqual(OK);
    seedExample(w.sqlite(), live.id);
    for (const command of [...BOTH_REVEALED, { cmd: 'showStandings', view: 'podium' } as const]) {
      expect(await host.command(command)).toEqual(OK);
    }
    host.socket.close();
    const cookies = {
      host: user.cookie,
      display: (await w.displayLink(live)).cookie,
      ada: ada.cookie,
    };
    const before = await standingsFor(w, live, cookies);

    // When
    await w.stop();
    await start(w);
    const after = await standingsFor(w, live, cookies);

    // Then
    const staff = {
      view: 'podium',
      event: { view: 'podium', entries: EXAMPLE_ENTRIES.slice(0, 3) },
    };
    expect(before).toEqual([
      staff,
      staff,
      { view: 'podium', event: { total: 1500, rank: 1, players: 4 } },
    ]);
    expect(after).toEqual(before);
  });

  it('stores hidden for a new session', async () => {
    // Given
    const w = createWorld();

    // When
    const { session: created } = await session(w, 'lobby');

    // Then
    expect(w.storedState(created.id)['standings']).toBe('hidden');
  });

  it.each(['lobby', 'live'] as const)(
    'restores a %s session stored without standings, which takes commands',
    async (status) => {
      // Given
      const w = createWorld();
      const { user, session: old } = await session(w, status);
      await w.stop();
      const { standings, ...state } = w.storedState(old.id);
      expect(standings).toBe('hidden');
      w.setState(old.id, state);

      // When
      await start(w);
      const host = await w.connected(old, 'host', user.cookie);
      const ack = await host.command(status === 'lobby' ? { cmd: 'start' } : { cmd: 'next' });

      // Then
      expect(host.all('state')[0]?.['standings']).toBe('hidden');
      expect(ack).toEqual(OK);
      expect(w.storedState(old.id)['standings']).toBe('hidden');
      expect(w.entries('live_restore_failed')).toEqual([]);
    },
  );

  it('skips only the session with a view that does not exist', async () => {
    // Given
    const w = createWorld();
    const { user, session: good } = await session(w, 'live');
    const broken = await w.startSession(user, SLIDES);
    const person = await w.join(broken, 'Grace');
    await w.stop();
    w.setState(broken.id, { ...w.storedState(broken.id), standings: 'table' });

    // When
    await start(w);
    await w.connected(good, 'host', user.cookie);
    const client = w.open(broken, 'participant', person.cookie);

    // Then
    expect(await client.refusal()).toBe('unavailable');
    expect(w.entries('live_restore_failed')).toEqual([
      expect.objectContaining({ level: 'error', sessionId: broken.id }),
    ]);
    expect(w.entries('live_sessions_restored').at(-1)).toMatchObject({ restored: 1, failed: 1 });
  });
});
