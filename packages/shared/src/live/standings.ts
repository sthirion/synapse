import { z } from 'zod';

/** The views that show players. */
export const rankedStandingsView = z.enum(['leaderboard', 'podium']);
export type RankedStandingsView = z.infer<typeof rankedStandingsView>;

/** What the host has put on the big screen. */
export const standingsView = z.enum(['hidden', ...rankedStandingsView.options]);
export type StandingsView = z.infer<typeof standingsView>;

export const LEADERBOARD_SIZE = 5;
export const PODIUM_SIZE = 3;

const rank = z.number().int().min(1);
const total = z.number().int();

/** `standings` for hosts and displays: the first players only. */
export const staffStandingsEvent = z.strictObject({
  view: rankedStandingsView,
  entries: z.array(z.strictObject({ rank, nickname: z.string(), total })).max(LEADERBOARD_SIZE),
});
export type StaffStandingsEvent = z.infer<typeof staffStandingsEvent>;

/** `standings` for one participant: their own standing, and no other player's data. */
export const participantStandingsEvent = z.strictObject({
  total,
  rank,
  players: z.number().int().min(1),
});
export type ParticipantStandingsEvent = z.infer<typeof participantStandingsEvent>;
