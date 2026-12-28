import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import {
  displayLinkResponse,
  joinSessionResponse,
  liveAck,
  sessionResponse,
  type ControlCommand,
} from '@synapse/shared';
import { io, type Socket } from 'socket.io-client';
import { createSignedInHost, type Host } from '../helpers/host';
import { clientIpHeaders } from '../helpers/identity';
import { seedPresentation, type SeededPresentation, type SlideSeed } from './editor';
import { updateSlideByApi, uploadImageByApi } from './presentations';
import { PRESENTER_URL } from './sessions';
import {
  apiActorOf,
  callApi,
  createWorkspace,
  personalWorkspaceId,
  type ApiActor,
  type WorkspaceRef,
} from './workspaces';

const ACK_TIMEOUT_MS = 5000;
const SOCKET_IO_URL = /\/socket\.io\//;
/** The Engine.IO packet that completes the upgrade: from then on the socket is a WebSocket. */
const UPGRADE_PACKET = '5';
const LIVE_EVENT_PREFIX = '42/live,';
const LIVE_ACK_PREFIX = '43/live,';

export interface HostedSession {
  readonly sessionId: string;
  readonly code: string;
  /** The signed-in host's API access, and the workspace and presentation of the session. */
  readonly api: ApiActor;
  readonly workspace: WorkspaceRef;
  readonly presentationId: string;
  readonly slideIds: readonly string[];
  /** The presenter view, the remote and the host's big screen of this session. */
  readonly presentPath: string;
  readonly remotePath: string;
  readonly screenPath: string;
  /** The account of the host. */
  readonly host: Host;
  /** A new display link as `/display/<token>`; the one before stops working. */
  createDisplayLink(): Promise<string>;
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
  readonly slideTitles?: readonly string[];
  /** Instead of `slideTitles`, for slides with a body or notes. */
  readonly slides?: readonly SlideSeed[];
  /** A file uploaded and attached to the first slide, or to every slide, with this alt text. */
  readonly image?: {
    readonly path: string;
    readonly alt: string;
    readonly everySlide?: boolean;
  };
  /** A new organization workspace, to which members can be invited; default: the personal one. */
  readonly organization?: boolean;
  /** Seeds the presentation itself, for other slide types than `content`. */
  readonly seedDeck?: (
    api: ApiActor,
    workspaceId: string,
    title: string,
  ) => Promise<SeededPresentation>;
}

/** `POST .../presentations/:presentationId/sessions`: starts a session in the lobby. */
export async function startSessionByApi(
  actor: ApiActor,
  workspaceId: string,
  presentationId: string,
): Promise<{ readonly id: string; readonly joinCode: string }> {
  const route = `/api/workspaces/${workspaceId}/presentations/${presentationId}/sessions`;
  const { session } = sessionResponse.parse(await callApi(actor, 'POST', route, {}));
  if (session.status === 'ended') throw new Error('The new session has already ended.');
  return { id: session.id, joinCode: session.joinCode };
}

/** A new host signed in on a page of `context`, with a ready presentation. */
async function hostWithPresentation(options: HostOptions) {
  const { context, request, title, image } = options;
  const page = await context.newPage();
  const host = await createSignedInHost(page, request);
  const api = apiActorOf(page, options.baseURL);
  const workspace = options.organization
    ? await createWorkspace(api)
    : { id: await personalWorkspaceId(api), name: 'Personal' };
  const seeds = options.slides ?? (options.slideTitles ?? []).map((slide) => ({ title: slide }));
  const deck = options.seedDeck
    ? await options.seedDeck(api, workspace.id, title)
    : await seedPresentation(api, workspace.id, seeds, title);
  if (image) {
    const { id: imageId } = await uploadImageByApi(api, workspace.id, image.path);
    let version = deck.version;
    for (const slideId of image.everySlide ? deck.slideIds : deck.slideIds.slice(0, 1)) {
      const changes = { imageId, imageAlt: image.alt };
      const presentation = { id: deck.id, version };
      ({ version } = await updateSlideByApi(api, workspace.id, presentation, slideId, changes));
    }
  }
  return { page, host, api, workspace, deck };
}

/** A new display link as `/display/<token>`; the one before stops working. */
export async function newDisplayLink(api: ApiActor, workspaceId: string, sessionId: string) {
  const route = `/api/workspaces/${workspaceId}/sessions/${sessionId}/display-link`;
  return displayLinkResponse.parse(await callApi(api, 'POST', route, {})).url;
}

/**
 * Like `hostSession`, but the host chooses "Present" in the library and no socket is opened: `page`
 * is left on the presenter view, to act through it, and `commands` watches its command acks.
 */
export async function presentThroughUi(options: HostOptions) {
  const { page, host, api, workspace } = await hostWithPresentation(options);
  const commands = await watchCommandAcks(page);
  await page.goto(`/w/${workspace.id}`);
  await page.getByRole('button', { name: `Present ${options.title}`, exact: true }).click();
  await expect(page).toHaveURL(PRESENTER_URL);
  const sessionId = new URL(page.url()).pathname.split('/').at(-2) ?? '';
  const route = `/api/workspaces/${workspace.id}/sessions/${sessionId}`;
  const { session } = sessionResponse.parse(await callApi(api, 'GET', route));
  if (session.status === 'ended') throw new Error('The new session has already ended.');
  await commands.ready();
  const sessionPath = `/w/${workspace.id}/s/${sessionId}`;
  return {
    page,
    commands,
    host,
    api,
    workspace,
    sessionId,
    code: session.joinCode,
    presentPath: `${sessionPath}/present`,
    remotePath: `${sessionPath}/remote`,
    screenPath: `${sessionPath}/screen`,
    createDisplayLink: () => newDisplayLink(api, workspace.id, sessionId),
  };
}

/** A new host in a context of its own, with a started session in the lobby and a live socket. */
export async function hostSession(options: HostOptions): Promise<HostedSession> {
  const { context } = options;
  const { host, api, workspace, deck } = await hostWithPresentation(options);
  const session = await startSessionByApi(api, workspace.id, deck.id);
  const sessionPath = `/w/${workspace.id}/s/${session.id}`;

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
    api,
    workspace,
    presentationId: deck.id,
    slideIds: deck.slideIds,
    presentPath: `${sessionPath}/present`,
    remotePath: `${sessionPath}/remote`,
    screenPath: `${sessionPath}/screen`,
    host,
    createDisplayLink: () => newDisplayLink(api, workspace.id, session.id),
    async command(command) {
      const ack: unknown = await socket.timeout(ACK_TIMEOUT_MS).emitWithAck('control', command);
      expect(liveAck.parse(ack), command.cmd).toEqual({ ok: true });
    },
    close: () => void socket.disconnect(),
  };
}

/**
 * Joins without a page and returns the participant id. Each call sends no cookie, so it takes a new
 * seat.
 */
export async function joinByApi(
  baseURL: string | undefined,
  code: string,
  nickname: string,
): Promise<string> {
  if (!baseURL) throw new Error('The project has no baseURL.');
  const response = await fetch(`${baseURL}/api/live/join`, {
    method: 'POST',
    headers: { ...clientIpHeaders(), 'content-type': 'application/json', origin: baseURL },
    body: JSON.stringify({ code, nickname }),
  });
  expect(response.status, nickname).toBeLessThan(300);
  return joinSessionResponse.parse(await response.json()).participant.id;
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

interface CommandAckWindow extends Window {
  liveUpgraded?: boolean;
  liveAcks?: number;
}

/**
 * A command's `state` arrives before its ack, and until the ack the page sends no other moving
 * command and shows no sign of that. Watches the page's own WebSocket, so a test can press the next
 * one. Install before the page loads; not together with `tapLiveSocket`.
 */
export async function watchCommandAcks(page: Page) {
  await page.addInitScript(
    ([upgradePacket, ackPrefix]) => {
      const seen = window as CommandAckWindow;
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          this.addEventListener('message', ({ data }) => {
            if (String(data).startsWith(ackPrefix)) seen.liveAcks = (seen.liveAcks ?? 0) + 1;
          });
        }

        override send(data: Parameters<WebSocket['send']>[0]) {
          if (data === upgradePacket) seen.liveUpgraded = true;
          super.send(data);
        }
      };
    },
    [UPGRADE_PACKET, LIVE_ACK_PREFIX] as const,
  );

  return {
    /** Call while the server is down, so that `ready` waits for the upgrade of the next connection. */
    async connectionLost() {
      await page.evaluate(() => {
        (window as CommandAckWindow).liveUpgraded = false;
      });
    },
    /** Resolves once the WebSocket carries the connection; an earlier ack would not be seen. */
    async ready() {
      await page.waitForFunction(() => (window as CommandAckWindow).liveUpgraded);
    },
    /** Resolves once the page has handled the ack of its `count`th command since it loaded. */
    async acknowledged(count: number) {
      await page.waitForFunction(
        (expected) => ((window as CommandAckWindow).liveAcks ?? 0) >= expected,
        count,
      );
    },
  };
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
    /** Delivers an event the server did not send, such as `ended` with a reason. */
    emit(event: string, payload: unknown) {
      if (!send) throw new Error('The WebSocket is not open yet.');
      send(`${LIVE_EVENT_PREFIX}${JSON.stringify([event, payload])}`);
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
