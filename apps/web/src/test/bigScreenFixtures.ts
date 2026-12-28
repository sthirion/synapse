import type { DisplayStateView } from '@synapse/shared';
import { hostLobby, hostSlide } from './hostFixtures';

export const DISPLAY_TOKEN = 'a1-B2_c3'.padEnd(43, 'x');
export const EXCHANGE = 'POST /api/live/display';

/** What a display receives: the host's view without the host's parts. */
function withoutHostParts(view: Readonly<Record<string, unknown>>): DisplayStateView {
  const { slide, ...rest } = view as { slide: Record<string, unknown> | null };
  const copy: Record<string, unknown> = { ...rest, slide };
  delete copy.nextSlide;
  delete copy.allowedStandings;
  if (slide) {
    const reduced = { ...slide };
    delete reduced.notes;
    copy.slide = reduced;
  }
  return copy as DisplayStateView;
}

export function displayLobby(overrides: Record<string, unknown> = {}): DisplayStateView {
  return withoutHostParts(hostLobby(overrides));
}

export function displaySlide(options: Parameters<typeof hostSlide>[0] = {}): DisplayStateView {
  return withoutHostParts(hostSlide({ config: { title: 'Agenda', body: 'Hello' }, ...options }));
}
