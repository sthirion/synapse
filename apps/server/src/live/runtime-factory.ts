import { SessionRuntime, type RuntimeDeps } from './session-runtime.js';
import type { SessionManager } from './session-manager.js';
import type { RuntimeSessionRow } from './session-repository.js';

export type RuntimeFactoryDeps = Omit<RuntimeDeps, 'onEnded' | 'onHostsChanged'> & {
  manager: SessionManager;
};

/** The runtime of one held session, wired to the manager. */
export function createSessionRuntime(
  { repository, responses, registry, logger, now, manager }: RuntimeFactoryDeps,
  row: RuntimeSessionRow,
): SessionRuntime {
  return new SessionRuntime(row, {
    repository,
    responses,
    registry,
    logger,
    now,
    onEnded: () => manager.remove(row.id),
    onHostsChanged: (count) => manager.hostsChanged(row.id, count),
  });
}
