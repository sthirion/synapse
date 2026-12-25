import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { LiveRole, SlideRegistry } from '@synapse/shared';
import { Server, type Socket } from 'socket.io';
import type { Logger } from '../logger.js';
import { authenticate, recheck, type AccessDeps, type Admission } from './access.js';
import { createMessageHandler } from './message-handler.js';
import { isAllowedConnection } from './origin.js';
import type { ResponseRepository } from './response-repository.js';
import { createSessionRuntime } from './runtime-factory.js';
import { safeError } from './safe-error.js';
import { startSessionChecks } from './session-limits.js';
import type { LiveClient, SessionRuntime } from './session-runtime.js';

export const LIVE_NAMESPACE = '/live';
export const MAX_MESSAGE_BYTES = 16_384;

const ROOMS: Record<LiveRole, string> = {
  host: 'hosts',
  display: 'display',
  participant: 'participants',
};

export interface LiveDeps extends AccessDeps {
  responses: ResponseRepository;
  registry: SlideRegistry;
  logger: Logger;
  publicOrigin: string;
}

export interface LiveServerOptions {
  /** Runs between the handshake checks and the join (test seam). */
  onAuthenticated?: (admission: Admission) => void;
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(',') : value;
}

function isAllowedRequest(request: IncomingMessage, publicOrigin: string): boolean {
  return isAllowedConnection(
    {
      origin: request.headers.origin,
      secFetchSite: single(request.headers['sec-fetch-site']),
      webSocket: request.headers.upgrade !== undefined,
    },
    publicOrigin,
  );
}

/** How often a stopping server closes the HTTP connections that have gone idle. */
export const IDLE_SWEEP_MS = 100;

/**
 * Closes the listener, but lets idle connections live until the first sweep when `keepIdle` is set:
 * a polling client fetches what was buffered for it over one of them.
 */
function closeListener(
  server: HttpServer,
  keepIdle: boolean,
  callback: ((error?: Error) => void) | undefined,
  close: HttpServer['close'],
): HttpServer {
  const closeIdle = server.closeIdleConnections.bind(server);
  // Node's `close()` would drop the idle connections at once.
  if (keepIdle) server.closeIdleConnections = () => {};
  const closing = close(callback);
  server.closeIdleConnections = closeIdle;
  // A connection that finishes its request later is not closed by Node itself.
  const sweep = setInterval(closeIdle, IDLE_SWEEP_MS);
  sweep.unref();
  server.once('close', () => clearInterval(sweep));
  return closing;
}

/**
 * Serves the `/live` namespace on the app's HTTP server and runs the session time limits.
 * `server.close()` stops in this order: nothing new is accepted, the waiting answers are stored and
 * acked, the sockets are disconnected, and running requests finish.
 */
export function attachLiveServer(
  server: HttpServer,
  deps: LiveDeps,
  { onAuthenticated }: LiveServerOptions = {},
): Server {
  const { logger, manager, publicOrigin } = deps;
  let closed = false;
  const io = new Server({
    maxHttpBufferSize: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
    serveClient: false,
    allowRequest: (request, callback) =>
      callback(null, !closed && isAllowedRequest(request, publicOrigin)),
  });
  io.attach(server);
  const live = io.of(LIVE_NAMESPACE);
  // Only once it listens: a server that cannot take its port is never closed.
  let stopChecks = (): void => {};
  const startChecks = (): void => {
    stopChecks = startSessionChecks(deps);
  };
  if (server.listening) startChecks();
  else server.once('listening', startChecks);
  const connections = new Set<Socket['conn']>();
  io.engine.on('connection', (connection: Socket['conn']) => {
    connections.add(connection);
    connection.once('close', () => connections.delete(connection));
  });

  const close = server.close.bind(server);
  server.close = (callback) => {
    if (closed) return close(callback);
    closed = true;
    stopChecks();
    const connected = io.engine.clientsCount > 0;
    manager.stop();
    // Sends what is buffered, the acks first, and then closes each connection.
    live.disconnectSockets(true);
    // Also the connections that never joined the namespace.
    for (const connection of connections) connection.close();
    server.once('close', () => io.engine.close());
    return closeListener(server, connected, callback, close);
  };

  // Only `/live` is used; Socket.IO accepts the main namespace unless it is refused.
  io.use((_socket, next) => next(new Error('unauthorized')));

  const admissions = new WeakMap<Socket, Admission>();
  /**
   * One `/live` handshake per connection, so one connection can neither multiply its sockets nor
   * retry without end. A client that is refused or dropped opens a new connection.
   */
  const used = new WeakSet<Socket['conn']>();

  const admit = async (socket: Socket): Promise<string | undefined> => {
    if (used.has(socket.conn)) return 'unauthorized';
    used.add(socket.conn);
    if (closed) return 'unavailable';
    try {
      const found = await authenticate(
        deps,
        socket.handshake.auth,
        socket.handshake.headers.cookie,
      );
      if (closed) return 'unavailable';
      if (!found.ok) {
        const { code, sessionId, role } = found;
        logger.info('live_refused', { sessionId, role, result: code });
        return code;
      }
      admissions.set(socket, { sessionId: found.sessionId, credential: found.credential });
      onAuthenticated?.(found);
      return undefined;
    } catch (error) {
      logger.error('live_handshake_failed', { error: safeError(error) });
      return 'unavailable';
    }
  };

  live.use((socket, next) => {
    void admit(socket).then((code) => next(code === undefined ? undefined : new Error(code)));
  });

  const runtimeFor = (sessionId: string): SessionRuntime | undefined =>
    manager.runtime(sessionId, () => {
      const row = deps.repository.findRuntime(sessionId);
      if (!row) throw new Error('A held session has no active row.');
      return createSessionRuntime(deps, row);
    });

  const join = (socket: Socket, admission: Admission): void => {
    const { sessionId, credential } = admission;
    // The stop began between the handshake and here.
    if (closed) {
      socket.disconnect(true);
      return;
    }
    // No await from here to the join: nothing can change in between.
    const checked = recheck(deps, admission);
    if (checked.result !== 'ok') {
      if (checked.result === 'ended') socket.emit('ended', { reason: checked.reason });
      if (checked.result === 'removed') socket.emit('removed', {});
      socket.disconnect(true);
      return;
    }
    const runtime = runtimeFor(sessionId);
    if (!runtime) {
      socket.conn.close();
      return;
    }
    const client: LiveClient = {
      identity: credential,
      send: (event, payload) => void socket.emit(event, payload),
      disconnect: () => void socket.disconnect(true),
    };
    void socket.join(`${sessionId}:${ROOMS[credential.role]}`);
    socket.onAny(
      createMessageHandler({
        sessionId,
        credential,
        access: deps,
        runtime,
        client,
        logger,
        stopped: () => closed,
      }),
    );
    socket.on('disconnect', () => runtime.leave(client));
    runtime.join(client);
    logger.info('live_connected', {
      sessionId,
      role: credential.role,
      ...(credential.role === 'host' ? { userId: credential.userId } : {}),
      ...(credential.role === 'participant' ? { participantId: credential.participantId } : {}),
    });
  };

  live.on('connection', (socket) => {
    const admission = admissions.get(socket);
    try {
      if (!admission) throw new Error('A socket connected without admission.');
      join(socket, admission);
    } catch (error) {
      logger.error('live_join_failed', {
        sessionId: admission?.sessionId,
        role: admission?.credential.role,
        error: safeError(error),
      });
      // A dropped connection, so the client tries again.
      socket.conn.close();
    }
  });

  return io;
}
