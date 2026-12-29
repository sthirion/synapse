/**
 * One session on the load server through the public API: a verified host, 21 slides, 500
 * participants and their sockets, the answers and the slide changes.
 */
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { io } from 'socket.io-client';
import {
  CHANGES,
  LOAD_SLIDE_TYPE,
  PARTICIPANTS,
  addAnswerErrors,
  addError,
  checkAnswers,
  setupComplete,
} from './load-report.mjs';
import { OPTION_COUNT } from './load-slide-type.mjs';

const WAIT_MS = 10_000;
const HTTP_TIMEOUT_MS = 30_000;
const PARALLEL = 25;
const ANSWER_WINDOW_MS = 1500;
const HOST_PAUSE_MS = 250;

/** An error whose message is a code that may be printed. */
class LoadError extends Error {}

/** A code that may be printed: never a message, which can hold a path or an address. */
export function codeOf(error) {
  if (error instanceof LoadError) return error.message;
  return error?.cause?.code ?? error?.code ?? error?.name ?? 'unknown';
}

function cookiesOf(response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

/** One call; a refusal or a failure throws a `LoadError` naming the step and the error code. */
async function call(baseURL, step, route, { method = 'GET', body, headers = {} } = {}) {
  let response;
  try {
    response = await globalThis.fetch(new globalThis.URL(route, baseURL), {
      method,
      redirect: 'manual',
      signal: globalThis.AbortSignal.timeout(HTTP_TIMEOUT_MS),
      headers: {
        origin: baseURL,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const isJson = response.headers.get('content-type')?.includes('application/json');
    // A redirect can name JSON as its type and still have no body.
    const parsed = isJson && text !== '' ? JSON.parse(text) : undefined;
    if (response.status >= 400) {
      throw new LoadError(
        `${step}_refused:${response.status} ${parsed?.error?.code ?? parsed?.code ?? '-'}`,
      );
    }
    return { body: parsed, cookie: cookiesOf(response) };
  } catch (error) {
    if (error instanceof LoadError) throw error;
    throw new LoadError(`${step}_failed:${codeOf(error)}`);
  }
}

async function verificationLink(baseURL, email) {
  const deadline = performance.now() + WAIT_MS;
  while (performance.now() < deadline) {
    const { body } = await call(
      baseURL,
      'outbox',
      `/api/dev/outbox?to=${encodeURIComponent(email)}`,
    );
    const link = body.messages.find((message) => message.kind === 'verify-email')?.links[0];
    if (link) return link;
    await delay(100);
  }
  throw new LoadError('verification_mail_missing');
}

/** Signs up and verifies one host; resolves with the signed-in cookie. */
async function signUpHost(baseURL) {
  const email = `load-${randomBytes(6).toString('hex')}@example.com`;
  const password = randomBytes(24).toString('base64url');
  await call(baseURL, 'sign_up', '/api/auth/sign-up/email', {
    method: 'POST',
    body: { email, name: 'Load Host', password, callbackURL: '/verify-email' },
  });
  // The link alone signs nobody in: its token is confirmed with the password.
  const token = new globalThis.URL(await verificationLink(baseURL, email)).searchParams.get(
    'token',
  );
  const { cookie } = await call(baseURL, 'verify', '/api/auth/verify-email', {
    method: 'POST',
    body: { token, password },
  });
  if (!cookie) throw new LoadError('verify_without_cookie');
  return cookie;
}

/** The answer slide, then 20 `content` slides with titles; then a session in the lobby. */
async function startSession(baseURL, cookie) {
  const send = async (step, route, method, body, version) =>
    (
      await call(baseURL, step, route, {
        method,
        body,
        headers: { cookie, ...(version === undefined ? {} : { 'if-match': String(version) }) },
      })
    ).body;

  const { workspaces } = await send('workspaces', '/api/workspaces', 'GET');
  const workspace = workspaces.find(({ kind }) => kind === 'personal');
  const list = `/api/workspaces/${workspace.id}/presentations`;
  const { presentation } = await send('presentation', list, 'POST', { title: 'Load test' });
  const slides = `${list}/${presentation.id}/slides`;
  const titled = presentation.slides[0].id;

  let { version } = await send(
    'slide',
    slides,
    'POST',
    { type: LOAD_SLIDE_TYPE, position: 0 },
    presentation.version,
  );
  const setTitle = async (slideId, number) => {
    const config = { title: `Slide ${number}` };
    ({ version } = await send('slide', `${slides}/${slideId}`, 'PATCH', { config }, version));
  };
  // The untitled slide of a new presentation is the first of the 20.
  await setTitle(titled, 1);
  for (let number = 2; number <= CHANGES; number += 1) {
    const added = await send('slide', slides, 'POST', { type: 'content' }, version);
    version = added.version;
    await setTitle(added.slide.id, number);
  }
  const { session } = await send('session', `${list}/${presentation.id}/sessions`, 'POST', {});
  return session;
}

/** Runs `work` for every item, `PARALLEL` at a time; each failure is counted and skipped. */
async function inParallel(items, errors, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        try {
          await work(item);
        } catch (error) {
          addError(errors, codeOf(error));
        }
      }
    }),
  );
}

export function createLoadSession({ baseURL, dbPath }, measurements) {
  const { errors } = measurements;
  const clients = [];
  let change;
  let closing = false;

  function onState(client, state) {
    client.state = state;
    if (!change || state.slideIndex !== change.index) return;
    if (change.pending.delete(client) && change.pending.size === 0) change.done(performance.now());
  }

  /** Connects one client and resolves once it has its first `state`, in the lobby. */
  function connect(sessionId, role, cookie) {
    const socket = io(`${baseURL}/live`, {
      auth: { sessionId, role },
      extraHeaders: { cookie, origin: baseURL },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: WAIT_MS,
    });
    const client = { socket, state: undefined };
    clients.push(client);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new LoadError(`first_state_missing:${role}`)), WAIT_MS);
      const fail = (kind) => {
        clearTimeout(timer);
        reject(new LoadError(kind));
      };
      socket.on('state', (state) => {
        onState(client, state);
        clearTimeout(timer);
        resolve(client);
      });
      socket.once('connect_error', (error) => {
        const code = /^[a-z_]{1,32}$/.test(error.message) ? error.message : 'transport';
        fail(`connect_failed:${code}`);
      });
      socket.on('disconnect', (reason) => {
        if (closing) return;
        // Before the first `state` the client never connected; the caller counts that rejection.
        if (client.state === undefined) fail(`connection_lost:${reason}`);
        else addError(errors, `connection_lost:${reason}`);
      });
    });
  }

  async function setUp() {
    const cookie = await signUpHost(baseURL);
    const session = await startSession(baseURL, cookie);
    const participants = [];
    const numbers = Array.from({ length: PARTICIPANTS }, (_, index) => index);
    await inParallel(numbers, errors, async (index) => {
      const joined = await call(baseURL, 'join', '/api/live/join', {
        method: 'POST',
        body: { code: session.joinCode, nickname: `Load ${index + 1}` },
      });
      participants.push({
        id: joined.body.participant.id,
        cookie: joined.cookie,
        option: index % OPTION_COUNT,
      });
      measurements.participants.joined += 1;
    });
    let host;
    await inParallel([undefined], errors, async () => {
      host = await connect(session.id, 'host', cookie);
    });
    await inParallel(participants, errors, async (participant) => {
      participant.client = await connect(session.id, 'participant', participant.cookie);
      measurements.participants.connected += 1;
    });
    return { sessionId: session.id, host, participants };
  }

  /** Sends one host command and waits until every client shows the slide at `index`. */
  async function changeSlide(host, command, index, label) {
    let timer;
    const reached = new Promise((resolve) => {
      change = { index, pending: new Set(clients), done: resolve };
      timer = setTimeout(resolve, WAIT_MS);
    });
    const sentAt = performance.now();
    const acked = host.socket
      .timeout(WAIT_MS)
      .emitWithAck('control', { cmd: command })
      .then(
        (ack) => {
          if (!ack.ok) addError(errors, `command_refused:${ack.error}`);
        },
        () => addError(errors, 'command_ack_missing'),
      );
    const reachedAt = await reached;
    clearTimeout(timer);
    addError(errors, `state_missed (${label})`, change.pending.size);
    change = undefined;
    await acked;
    return reachedAt === undefined ? undefined : reachedAt - sentAt;
  }

  async function answer(participant) {
    await new Promise((resolve) => {
      const sentAt = performance.now();
      const slideId = participant.client.state.slide?.id;
      participant.client.socket
        .timeout(WAIT_MS)
        .emit('respond', { slideId, payload: { option: participant.option } }, (error, ack) => {
          if (error) addError(errors, 'ack_missing');
          else if (!ack.ok) addError(errors, `ack_refused:${ack.error}`);
          else {
            measurements.answers.acknowledged += 1;
            measurements.ackTimesMs.push(performance.now() - sentAt);
          }
          resolve();
        });
    });
  }

  function storedAnswers(sessionId, slideId) {
    const database = new Database(dbPath, { readonly: true });
    try {
      return database
        .prepare(
          'SELECT participant_id AS participantId, payload, submitted_at AS submittedAt ' +
            'FROM responses WHERE session_id = ? AND slide_id = ?',
        )
        .all(sessionId, slideId)
        .map(({ payload, ...row }) => ({ ...row, option: JSON.parse(payload).option }));
    } finally {
      database.close();
    }
  }

  async function checkAnswerSlide({ sessionId, host, participants }) {
    const step = ANSWER_WINDOW_MS / (participants.length - 1);
    await Promise.all(
      participants.map(async (participant, index) => {
        await delay(index * step);
        await answer(participant);
      }),
    );
    const sent = participants.map(({ id, option }) => ({ participantId: id, option }));
    const found = checkAnswers(sent, storedAnswers(sessionId, host.state.slide?.id));
    measurements.answers.stored = found.stored;
    measurements.answerSpreadMs = found.spreadMs;
    addAnswerErrors(errors, found);
  }

  return {
    async run() {
      const session = await setUp();
      const complete = setupComplete({
        hostConnected: session.host !== undefined,
        participants: measurements.participants,
        errors,
      });
      if (!complete) return;
      measurements.measured = true;

      await changeSlide(session.host, 'start', 0, 'start');
      await checkAnswerSlide(session);
      for (let index = 1; index <= CHANGES; index += 1) {
        await delay(HOST_PAUSE_MS);
        const time = await changeSlide(session.host, 'next', index, `change ${index}`);
        if (time !== undefined) measurements.changeTimesMs.push(time);
      }
    },
    close() {
      closing = true;
      for (const { socket } of clients) socket.disconnect();
    },
  };
}
