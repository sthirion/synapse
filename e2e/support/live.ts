import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import {
  joinSessionResponse,
  liveAck,
  sessionResponse,
  type ControlCommand,
} from '@synapse/shared';
import { io, type Socket } from 'socket.io-client';
import { createSignedInHost } from '../helpers/host';
import { addSlideByApi, createPresentationByApi, updateSlideByApi } from './presentations';
import { apiActorOf, callApi, personalWorkspaceId } from './workspaces';

const ACK_TIMEOUT_MS = 5000;
const SOCKET_IO_URL = /\/socket\.io\//;
/** The Engine.IO packet that completes the upgrade: from then on the socket is a WebSocket. */
const UPGRADE_PACKET = '5';
const LIVE_EVENT_PREFIX = '42/live,';

export interface HostedSession {
  readonly sessionId: string;
  readonly code: string;
  /** Sends one host command over the host's own socket and expects it to be accepted. */
  command(command: ControlCommand): Promise<void>;
  close(): void;
}

interface HostOptions {
  readonly context: BrowserContext;
  readonly request: APIRequestContext;
  readonly baseURL: string | undefined;
  readonly title: string;
  /** One `content` slide per title. */
  readonly slideTitles: readonly string[];
}

/** A new host in a context of its own, with a started session in the lobby and a live socket. */
export async function hostSession(options: HostOptions): Promise<HostedSession> {
  const { context, request, title, slideTitles } = options;
  const page = await context.newPage();
  await createSignedInHost(page, request);
  const api = apiActorOf(page, options.baseURL);
  const workspaceId = await personalWorkspaceId(api);
  const presentation = await createPresentationByApi(api, workspaceId, title);
  let version = presentation.version;
  for (const [index, slideTitle] of slideTitles.entries()) {
    let slideId = presentation.slides[index]?.id;
    if (!slideId) {
      const added = await addSlideByApi(api, workspaceId, { id: presentation.id, version });
      version = added.version;
      slideId = added.slide.id;
    }
    ({ version } = await updateSlideByApi(
      api,
      workspaceId,
      { id: presentation.id, version },
      slideId,
      { config: { title: slideTitle, body: '' } },
    ));
  }
  const { session } = sessionResponse.parse(
    await callApi(
      api,
      'POST',
      `/api/workspaces/${workspaceId}/presentations/${presentation.id}/sessions`,
      {},
    ),
  );
  if (session.status === 'ended') throw new Error('The new session has already ended.');

  const cookies = await context.cookies();
  const socket: Socket = io(`${api.baseURL}/live`, {
    auth: { sessionId: session.id, role: 'host' },
    extraHeaders: {
      cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
      origin: api.baseURL,
    },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });

  return {
    sessionId: session.id,
    code: session.joinCode,
    async command(command) {
      const ack: unknown = await socket.timeout(ACK_TIMEOUT_MS).emitWithAck('control', command);
      expect(liveAck.parse(ack), command.cmd).toEqual({ ok: true });
    },
    close: () => void socket.disconnect(),
  };
}

/** Joins through the pages and returns the participant id the server answered with. */
export async function joinThroughUi(page: Page, code: string, nickname: string): Promise<string> {
  await page.goto(`/j/${code}`);
  await page.getByLabel('Nickname').fill(nickname);
  const answered = page.waitForResponse((response) => response.url().endsWith('/api/live/join'));
  await page.getByRole('button', { name: 'Join' }).click();
  const { participant } = joinSessionResponse.parse(await (await answered).json());
  await expect(page).toHaveURL(/\/live\/[0-9a-f-]{36}$/);
  return participant.id;
}

export type StateView = Record<string, unknown> & {
  readonly serverNow: number;
  readonly me: Record<string, unknown>;
};

/**
 * Stands between the page and the real server on the live WebSocket, to reach the states a `content`
 * slide cannot produce and to cut the connection. Install it before the page opens the session.
 */
export async function tapLiveSocket(page: Page) {
  let upgraded = false;
  let latest: StateView | undefined;
  let send: ((message: string) => void) | undefined;
  let cut: (() => Promise<void>) | undefined;

  await page.routeWebSocket(SOCKET_IO_URL, (socket) => {
    const server = socket.connectToServer();
    send = (message) => socket.send(message);
    cut = async () => {
      await server.close();
      await socket.close();
    };
    socket.onMessage((message) => {
      server.send(message);
      if (message === UPGRADE_PACKET) upgraded = true;
    });
    server.onMessage((message) => {
      const text = String(message);
      if (text.startsWith(LIVE_EVENT_PREFIX)) {
        const [event, payload] = JSON.parse(text.slice(LIVE_EVENT_PREFIX.length)) as [
          string,
          StateView,
        ];
        if (event === 'state') latest = payload;
      }
      socket.send(message);
    });
  });

  return {
    /** Resolves once the WebSocket carries the connection. */
    async upgraded() {
      await expect.poll(() => upgraded).toBe(true);
    },
    /** Resolves once a `state` matching `changes` has come over the WebSocket. */
    async received(changes: Record<string, unknown>) {
      await expect.poll(() => latest).toMatchObject(changes);
    },
    /** Delivers the latest real `state` again, with `change` applied; its `seq` stays the same. */
    deliver(change: (state: StateView) => Record<string, unknown>) {
      if (!latest || !send) throw new Error('No state has come over the WebSocket yet.');
      send(`${LIVE_EVENT_PREFIX}${JSON.stringify(['state', { ...latest, ...change(latest) }])}`);
    },
    /** Drops the connection and keeps every new attempt from reaching the server. */
    async drop() {
      await page.route(SOCKET_IO_URL, (route) => route.abort());
      upgraded = false;
      await cut?.();
    },
    /** Lets the page through again and tells it that the network is back. */
    async restore() {
      await page.unroute(SOCKET_IO_URL);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    },
  };
}
