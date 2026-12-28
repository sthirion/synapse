import {
  LEADERBOARD_SIZE,
  PODIUM_SIZE,
  type ParticipantStandingsEvent,
  type RankedStandingsView,
  type SessionContentSnapshot,
  type SessionState,
  type SlideRegistry,
  type StaffStandingsEvent,
} from '@synapse/shared';
import type { PlayerTotalRow } from './response-repository.js';
import type { LiveState } from './state-machine.js';

type SnapshotSlide = SessionContentSnapshot['slides'][number];

export type RankedPlayer = PlayerTotalRow & { rank: number };

/** A slide that takes answers and scores them; one whose type cannot be read does not. */
export function isScoredSlide({ type }: SnapshotSlide, registry: SlideRegistry): boolean {
  try {
    const live = registry.live(type);
    return live.acceptsResponses && live.score !== undefined;
  } catch {
    // Such a slide fails on its own when it is current; here it only has no points.
    return false;
  }
}

/** The views that may be shown now; `hidden` is not one of them. */
export function allowedStandings(
  { status, state }: LiveState,
  slides: { count: number; isScored(index: number): boolean },
): RankedStandingsView[] {
  const { slideIndex, phase } = state;
  if (status !== 'live' || phase !== 'results' || !slides.isScored(slideIndex)) return [];
  for (let index = slideIndex + 1; index < slides.count; index += 1) {
    if (slides.isScored(index)) return ['leaderboard'];
  }
  return ['leaderboard', 'podium'];
}

/** The scored slides of a live session whose results have been revealed. */
export function revealedScoredSlideIds(
  content: SessionContentSnapshot,
  { slideIndex, phase, slideStates }: SessionState,
  registry: SlideRegistry,
): string[] {
  return content.slides
    .filter((slide, index) => {
      const slidePhase = index === slideIndex ? phase : slideStates[slide.id]?.phase;
      return slidePhase === 'results' && isScoredSlide(slide, registry);
    })
    .map((slide) => slide.id);
}

/** By code units: SQLite and `localeCompare` order differently. */
function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** By total, then time, then nickname key. Equal totals share a rank and the next one is skipped. */
export function rankPlayers(players: readonly PlayerTotalRow[]): RankedPlayer[] {
  const ordered = [...players].sort(
    (a, b) => b.total - a.total || a.timeMs - b.timeMs || compareKeys(a.nicknameKey, b.nicknameKey),
  );
  let rank = 0;
  return ordered.map((player, index) => {
    if (player.total !== ordered[index - 1]?.total) rank = index + 1;
    return { ...player, rank };
  });
}

export function staffStandings(
  view: RankedStandingsView,
  ranked: readonly RankedPlayer[],
): StaffStandingsEvent {
  const size = view === 'podium' ? PODIUM_SIZE : LEADERBOARD_SIZE;
  return {
    view,
    entries: ranked.slice(0, size).map(({ rank, nickname, total }) => ({ rank, nickname, total })),
  };
}

/** Each player's own event, by participant id. */
export function participantStandings(
  ranked: readonly RankedPlayer[],
): Map<string, ParticipantStandingsEvent> {
  const players = ranked.length;
  return new Map(
    ranked.map(({ participantId, total, rank }) => [participantId, { total, rank, players }]),
  );
}
