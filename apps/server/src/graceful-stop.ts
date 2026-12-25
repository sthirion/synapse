import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Logger } from './logger.js';

export const STOP_TIMEOUT_MS = 10_000;

export interface GracefulStopOptions {
  logger: Logger;
  /** Stops background work; resolves once nothing of it uses the database. */
  stopWork: () => Promise<void> | undefined;
  closeDatabase: () => void;
}

/** Emitted on the server once the database has closed. */
export const STOPPED_EVENT = 'stopped';

/**
 * Wraps `server.close()`: once the open connections are done, background work stops and then the
 * database closes. After `STOP_TIMEOUT_MS` the remaining connections are cut and the database
 * closes anyway. `STOPPED_EVENT` follows the closed database; the `close()` callback may come
 * before it, while a background pass is still returning.
 */
export function installGracefulStop(
  server: Server,
  { logger, stopWork, closeDatabase }: GracefulStopOptions,
): void {
  // Upgraded connections are not among those `closeAllConnections` cuts.
  const sockets = new Set<Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  const close = server.close.bind(server);
  let stopping = false;

  server.close = (callback) => {
    if (stopping) return close(callback);
    stopping = true;
    const started = Date.now();
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      closeDatabase();
      server.emit(STOPPED_EVENT);
    };
    const timer = setTimeout(() => {
      logger.warn('server_stop_timeout', { durationMs: Date.now() - started });
      void stopWork();
      for (const socket of sockets) socket.destroy();
      finish();
    }, STOP_TIMEOUT_MS);
    return close((error) => {
      const pending = stopWork();
      // Nothing to wait for: a caller awaiting `close()` finds the database closed.
      if (pending) void pending.then(finish);
      else finish();
      callback?.(error);
    });
  };
}
