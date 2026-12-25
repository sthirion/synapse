import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { LiveRole, SlideRegistry } from '@synapse/shared';
import { Server, type Socket } from 'socket.io';
import type { Logger } from '../logger.js';
import { authenticate, recheck, type AccessDeps, type Admission } from './access.js';
import { createMessageHandler } from './message-handler.js';
import { isAllowedConnection } from './origin.js';
import type { ResponseRepository } from './response-repository.js';
import { safeError } from './safe-error.js';
import { SessionRuntime, type LiveClient } from './session-runtime.js';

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

/**
 * Serves the `/live` namespace on the app's HTTP server. `server.close()` also disconnects the
 * sockets and stops the session timers, because Node's `close` event waits for open connections.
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
    allowRequest: (request, callback) => callback(null, isAllowedRequest(request, publicOrigin)),
  });
  io.attach(server);

  const close = server.close.bind(server);
  server.close = (callback) => {
    closed = true;
    manager.shutdown();
    // Closes the transports, so clients see a dropped connection and reconnect after a restart.
    io.engine.close();
    return close(callback);
  };

  // Only `/live` is used; Socket.IO accepts the main namespace unless it is refused.
  io.use((_socket, next) => next(new Error('unauthorized')));

  const live = io.of(LIVE_NAMESPACE);
  const admissions = new WeakMap<Socket, Admission>();
  /**
   * One `/live` handshake per connection, so one connection can neither multiply its sockets nor
   * retry without end. A client that is refused or dropped opens a new connection.
   */
  const used = new WeakSet<Socket['conn']>();

  const admit = async (socket: Socket): Promise<string | undefined> => {
    if (used.has(socket.conn)) return 'unauthorized';
    used.add(socket.conn);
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
      return new SessionRuntime(row, {
        repository: deps.repository,
        responses: deps.responses,
        registry: deps.registry,
        logger,
        now: deps.now,
        onEnded: () => manager.remove(sessionId),
      });
    });

  const join = (socket: Socket, admission: Admission): void => {
    const { sessionId, credential } = admission;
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
