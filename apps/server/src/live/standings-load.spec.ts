import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { OK, slide } from './socket-responses-spec-support.js';
import { registerSocketCleanup } from './socket-spec-support.js';
import { entry, seedResponse, slideIdsOf, standingsRoom } from './standings-spec-support.js';

/** Story 104 AC-8: the leaderboard of a large session. */

registerSocketCleanup();
vi.setConfig({ testTimeout: 60_000 });

const PLAYERS = 500;
const SLIDE_COUNT = 20;
const POINTS = 10;

describe('a large session (story 104 AC-8)', () => {
  it('sends the leaderboard within 1 second for 500 players on 20 revealed slides', async () => {
    // Given: participants and answers go straight into the database, so their setup is not measured
    const room = await standingsRoom({
      slides: Array.from({ length: SLIDE_COUNT }, () => slide('scored')),
      names: [],
    });
    const { sqlite, session, t, host } = room;
    const slideIds = slideIdsOf(sqlite, session.id);
    const insert = sqlite.prepare(
      `INSERT INTO participants (id, session_id, nickname, nickname_key, token_hash, status, joined_at)
       VALUES (?, ?, ?, ?, ?, 'active', 1)`,
    );
    sqlite.transaction(() => {
      for (let player = 0; player < PLAYERS; player += 1) {
        const id = randomUUID();
        insert.run(id, session.id, `P${player}`, `p${player}`, id);
        for (const slideId of slideIds) {
          seedResponse(sqlite, session.id, slideId, id, player * POINTS, 1000);
        }
      }
    })();
    for (let index = 0; index < SLIDE_COUNT; index += 1) {
      // Past the message limit's window.
      t.advanceClock(1000);
      await room.run({ cmd: 'revealResults' });
      if (index < SLIDE_COUNT - 1) await room.run({ cmd: 'next' });
    }
    t.advanceClock(1000);
    host.clear();

    // When
    const sentAt = performance.now();
    const ack = host.command({ cmd: 'showStandings', view: 'leaderboard' });
    const standings = await host.next('standings');
    const elapsed = performance.now() - sentAt;

    // Then
    expect(await ack).toEqual(OK);
    expect(elapsed).toBeLessThan(1000);
    expect(standings).toEqual({
      view: 'leaderboard',
      entries: [499, 498, 497, 496, 495].map((player, index) =>
        entry(index + 1, `P${player}`, player * POINTS * SLIDE_COUNT),
      ),
    });
  });
});
