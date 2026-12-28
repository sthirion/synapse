import type { HostParticipantsEvent, HostStateView } from '@synapse/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { installFetch, jsonResponse, signedInPerson, type Handler } from './fetchMock';
import { latestSocket } from './fakeSocket';
import { SERVER_NOW, SESSION_ID, SLIDE_ONE, SLIDE_TWO } from './liveFixtures';
import { renderApp } from './renderApp';
import { ACME_ID, ada, personal, workspace } from './workspaceFixtures';

export const SESSION_PATH = `/api/workspaces/${ACME_ID}/sessions/${SESSION_ID}`;
export const READ = `GET ${SESSION_PATH}`;
export const ACTIVE = `GET /api/workspaces/${ACME_ID}/sessions?status=active`;
export const END = `POST ${SESSION_PATH}/end`;
export const LINK = `POST ${SESSION_PATH}/display-link`;
export const DISPLAY_URL = `/display/${'d'.repeat(43)}`;
export const JOHN_ID = '77777777-7777-4777-8777-777777777771';
export const GRACE_ID = '77777777-7777-4777-8777-777777777772';

export const noActiveSessions: Handler = () => jsonResponse(200, { sessions: [] });

export function sessionBody(status: 'lobby' | 'live' | 'ended' = 'live') {
  return {
    session: {
      id: SESSION_ID,
      title: 'Team kick-off',
      startedAt: '2030-01-01T00:00:00.000Z',
      status,
      joinCode: '482913',
    },
  };
}

export const sessionRead =
  (status: 'lobby' | 'live' | 'ended' = 'live'): Handler =>
  () =>
    jsonResponse(200, sessionBody(status));

const common = {
  serverNow: SERVER_NOW,
  title: 'Team kick-off',
  joinCode: '482913',
  joinLocked: false,
  bannerVisible: true,
  blank: false,
  standings: 'hidden',
  allowedStandings: [],
  slideCount: 8,
};

export function hostLobby(overrides: Record<string, unknown> = {}): HostStateView {
  return {
    ...common,
    seq: 1,
    status: 'lobby',
    slideIndex: -1,
    phase: 'idle',
    deadline: null,
    slide: null,
    nextSlide: { id: SLIDE_ONE, type: 'content', title: 'Welcome' },
    ...overrides,
  } as HostStateView;
}

interface HostSlideOptions {
  readonly seq?: number;
  readonly index?: number;
  readonly slideId?: string;
  readonly config?: Record<string, unknown>;
  readonly notes?: string;
  readonly phase?: HostStateView['phase'];
  readonly nextTitle?: string | null;
  readonly image?: Extract<HostStateView, { status: 'live' }>['slide']['image'];
  readonly extra?: Record<string, unknown>;
}

export function hostSlide({
  seq = 2,
  index = 1,
  slideId = SLIDE_ONE,
  config = { title: 'Agenda' },
  notes = '',
  phase = 'idle',
  nextTitle = 'Wrap-up',
  image = null,
  extra = {},
}: HostSlideOptions = {}): HostStateView {
  return {
    ...common,
    seq,
    status: 'live',
    slideIndex: index,
    phase,
    deadline: null,
    slide: { id: slideId, type: 'content', config, image, notes },
    nextSlide: index === 7 ? null : { id: SLIDE_TWO, type: 'content', title: nextTitle },
    ...extra,
  } as HostStateView;
}

export function participants(...people: [string, string, ('active' | 'removed')?][]) {
  const list = people.map(([id, nickname, status = 'active']) => ({ id, nickname, status }));
  return {
    count: list.filter((person) => person.status === 'active').length,
    list,
  } satisfies HostParticipantsEvent;
}

/** A screen at least 1024 px wide; `resize` moves the boundary either way. */
export function stubWidth(wide: boolean) {
  let matches = wide;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    get matches() {
      return query === '(min-width: 1024px)' ? matches : query === '(min-width: 768px)';
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    resize(next: boolean) {
      matches = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export function hostRoutes(routes: Readonly<Record<string, Handler>> = {}) {
  return installFetch({
    'GET /api/me': signedInPerson(ada),
    'GET /api/workspaces': () => jsonResponse(200, { workspaces: [personal, workspace()] }),
    [`GET /api/workspaces/${ACME_ID}`]: () => jsonResponse(200, { workspace: workspace() }),
    [ACTIVE]: noActiveSessions,
    [READ]: sessionRead(),
    ...routes,
  });
}

interface OpenOptions {
  readonly page?: 'present' | 'remote';
  readonly routes?: Readonly<Record<string, Handler>>;
  readonly state?: HostStateView;
}

/** Opens a host page with a connected socket that has sent `state`. */
export async function openHost({
  page = 'present',
  routes,
  state = hostSlide(),
}: OpenOptions = {}) {
  const fetchMock = hostRoutes(routes);
  const user = userEvent.setup();
  const rendered = renderApp(`/w/${ACME_ID}/s/${SESSION_ID}/${page}`);
  await screen.findByText('Connecting to the session...');
  await vi.waitFor(() => latestSocket());
  latestSocket().accept(state);
  return { user, fetchMock, socket: latestSocket(), ...rendered };
}
