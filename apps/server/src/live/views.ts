import {
  displayStateView,
  hostStateView,
  liveImageUrl,
  participantStateView,
  type DisplayStateView,
  type HostStateView,
  type ParticipantStateView,
  type SessionContentSnapshot,
  type SlideRegistry,
} from '@synapse/shared';
import { allowedStandings, isScoredSlide } from './standings.js';
import type { LiveState } from './state-machine.js';

type SnapshotSlide = SessionContentSnapshot['slides'][number];

export interface ViewInput extends LiveState {
  sessionId: string;
  title: string;
  joinCode: string | null;
  content: SessionContentSnapshot;
  serverNow: number;
  registry: SlideRegistry;
}

export interface Viewer {
  id: string;
  nickname: string;
  /** Their own stored answer to the current slide, or `null`. */
  response: unknown;
}

/** The only place role views are built. Each passes its role's strict schema or throws. */
export interface Views {
  host(): HostStateView;
  display(): DisplayStateView;
  participant(me: Viewer): ParticipantStateView;
}

function memo<Value>(build: () => Value): () => Value {
  let cached: { value: Value } | undefined;
  return () => (cached ??= { value: build() }).value;
}

function nextSlideOf(slide: SnapshotSlide | undefined) {
  if (!slide) return null;
  const raw = slide.config['title'];
  const title = typeof raw === 'string' ? raw.trim() : '';
  return { id: slide.id, type: slide.type, title: title === '' ? null : title };
}

export function createViews(input: ViewInput): Views {
  const { status, state, content, registry, sessionId, joinCode } = input;
  const lobby = status === 'lobby';
  const current = lobby ? undefined : content.slides[state.slideIndex];
  if (!lobby && !current) throw new Error('The current slide is not in the snapshot.');

  const common = {
    seq: state.seq,
    serverNow: input.serverNow,
    title: input.title,
    slideCount: content.slides.length,
    joinLocked: state.joinLocked,
    bannerVisible: state.bannerVisible,
    blank: state.blank,
    standings: state.standings,
    status,
    slideIndex: lobby ? -1 : state.slideIndex,
    phase: lobby ? ('idle' as const) : state.phase,
    deadline: !lobby && state.phase === 'open' ? state.deadline : null,
  };

  const slideWith = (slide: SnapshotSlide, config: unknown) => ({
    id: slide.id,
    type: slide.type,
    config,
    image: slide.image
      ? {
          url: liveImageUrl(sessionId, slide.image.id),
          width: slide.image.width,
          height: slide.image.height,
          alt: slide.image.alt,
          decorative: slide.image.decorative,
        }
      : null,
  });

  const host = memo((): HostStateView =>
    hostStateView.parse({
      ...common,
      joinCode,
      allowedStandings: allowedStandings(input, {
        count: content.slides.length,
        isScored: (index) => {
          const slide = content.slides[index];
          return slide !== undefined && isScoredSlide(slide, registry);
        },
      }),
      nextSlide: nextSlideOf(content.slides[lobby ? 0 : state.slideIndex + 1]),
      slide: current ? { ...slideWith(current, current.config), notes: current.notes } : null,
    }),
  );

  const display = memo((): DisplayStateView =>
    displayStateView.parse({
      ...common,
      joinCode,
      slide: current
        ? slideWith(current, registry.live(current.type).displayConfig(current.config, state.phase))
        : null,
    }),
  );

  const audienceSlide = memo(() =>
    current
      ? slideWith(current, registry.live(current.type).audienceConfig(current.config, state.phase))
      : null,
  );

  return {
    host,
    display,
    participant: ({ id, nickname, response }) =>
      participantStateView.parse({
        ...common,
        slide: audienceSlide(),
        me: { id, nickname, response },
      }),
  };
}
