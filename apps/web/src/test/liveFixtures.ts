import type { ParticipantStateView } from '@synapse/shared';

export const SESSION_ID = '0b5f0f0e-6f1a-4f43-9a4e-5a3f3d0d2b11';
export const PARTICIPANT_ID = '6a1c6a52-9d0e-4a55-8d1c-52b0a9c3a7e2';
export const SLIDE_ONE = '2d4a8a0c-1f0b-4a2e-9a55-0d2c3f4b5a61';
export const SLIDE_TWO = '3e5b9b1d-2a1c-4b3f-8b66-1e3d4a5c6b72';
export const IMAGE_ID = '4f6cac2e-3b2d-4c40-9c77-2f4e5b6d7c83';
export const SERVER_NOW = 1_800_000_000_000;

type LiveView = Extract<ParticipantStateView, { status: 'live' }>;

const common = {
  serverNow: SERVER_NOW,
  title: 'Team kick-off',
  slideCount: 3,
  joinLocked: false,
  bannerVisible: true,
  blank: false,
  standings: 'hidden' as const,
};

export function lobbyState(seq = 1, nickname = 'Ada'): ParticipantStateView {
  return {
    ...common,
    seq,
    status: 'lobby',
    slideIndex: -1,
    phase: 'idle',
    deadline: null,
    slide: null,
    me: { id: PARTICIPANT_ID, nickname, response: null },
  };
}

interface SlideStateOptions {
  readonly seq?: number;
  readonly slideId?: string;
  readonly index?: number;
  readonly type?: string;
  readonly config?: Record<string, unknown>;
  readonly image?: LiveView['slide']['image'];
  readonly phase?: LiveView['phase'];
  readonly deadline?: number | null;
  readonly response?: LiveView['me']['response'];
}

export function slideState({
  seq = 2,
  slideId = SLIDE_ONE,
  index = 0,
  type = 'content',
  config = { title: 'Welcome' },
  image = null,
  phase = 'idle',
  deadline = null,
  response = null,
}: SlideStateOptions = {}): LiveView {
  return {
    ...common,
    seq,
    status: 'live',
    slideIndex: index,
    phase,
    deadline,
    slide: { id: slideId, type, config, image },
    me: { id: PARTICIPANT_ID, nickname: 'Ada', response },
  };
}
