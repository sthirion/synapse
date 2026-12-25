import {
  sessionContentSnapshot,
  sessionState,
  type SessionContentSnapshot,
  type SlideRegistry,
} from '@synapse/shared';
import { createSessionRuntime, type RuntimeFactoryDeps } from './runtime-factory.js';
import { errorReason } from './safe-error.js';
import { MAX_SESSION_DURATION_MS } from './session-limits.js';
import type {
  RunningSessionRow,
  RuntimeSessionRow,
  StoredSessionRow,
} from './session-repository.js';

type SnapshotSlide = SessionContentSnapshot['slides'][number];

/** A stored session this server cannot run. Its name is what the log line says. */
export class UnusableSessionError extends Error {
  constructor(name: string) {
    super(name);
    this.name = name;
  }
}

/** The slide with its config in the current version; the stored snapshot stays as it is. */
function upgradeSlide(slide: SnapshotSlide, registry: SlideRegistry): SnapshotSlide {
  const definition = registry.get(slide.type);
  if (!definition) throw new UnusableSessionError('UnknownSlideTypeError');
  const { configVersion, migrateConfig } = definition;
  if (slide.configVersion > configVersion) throw new UnusableSessionError('NewerConfigVersion');
  let config: unknown = slide.config;
  if (slide.configVersion < configVersion) {
    if (!migrateConfig) throw new UnusableSessionError('MissingConfigMigration');
    config = migrateConfig(slide.configVersion, config);
  }
  if (!definition.config.safeParse(config).success) {
    throw new UnusableSessionError('InvalidSlideConfig');
  }
  return { ...slide, configVersion, config: config as SnapshotSlide['config'] };
}

/** Throws for stored JSON that is broken, does not fit the schema or this server's slide types. */
export function readStoredSession(
  row: StoredSessionRow,
  registry: SlideRegistry,
): RuntimeSessionRow {
  const content = sessionContentSnapshot.parse(JSON.parse(row.contentSnapshot));
  const state = sessionState.parse(JSON.parse(row.state));
  const { slideIndex } = state;
  const fits =
    row.status === 'lobby'
      ? slideIndex === -1
      : slideIndex >= 0 && slideIndex < content.slides.length;
  if (!fits) throw new UnusableSessionError('InvalidSlideIndex');
  return {
    ...row,
    state,
    contentSnapshot: {
      ...content,
      slides: content.slides.map((slide) => upgradeSlide(slide, registry)),
    },
  };
}

type Outcome = 'restored' | 'ended' | 'failed';

function restoreOne(deps: RuntimeFactoryDeps, running: RunningSessionRow): Outcome {
  const { id: sessionId, workspaceId, hostUserId, startedAt } = running;
  const { manager, repository, logger, registry } = deps;
  try {
    const now = deps.now();
    if (now - startedAt.getTime() >= MAX_SESSION_DURATION_MS) {
      repository.end(sessionId, new Date(now), 'max_duration');
      logger.info('live_session_ended', { sessionId, reason: 'max_duration' });
      return 'ended';
    }
    const stored = repository.findStored(sessionId);
    if (!stored) throw new UnusableSessionError('MissingSession');
    const row = readStoredSession(stored, registry);
    manager.add({ sessionId, workspaceId, hostUserId });
    manager.runtime(sessionId, () => createSessionRuntime(deps, row))?.restore();
    return 'restored';
  } catch (error) {
    manager.remove(sessionId);
    logger.error('live_restore_failed', { sessionId, reason: errorReason(error) });
    return 'failed';
  }
}

/**
 * Loads every active session, before the port opens. One that cannot be restored is skipped; only
 * a failure to list them throws.
 */
export function restoreSessions(deps: RuntimeFactoryDeps): void {
  const started = deps.now();
  const counts: Record<Outcome, number> = { restored: 0, ended: 0, failed: 0 };
  const active = deps.repository.listRunning();
  if (active.length === 0) return;
  for (const running of active) counts[restoreOne(deps, running)] += 1;
  deps.logger.info('live_sessions_restored', {
    ...counts,
    durationMs: Math.max(0, deps.now() - started),
  });
}
