import { randomUUID } from 'node:crypto';
import {
  ADA,
  WORKSPACE_ID,
  createPresentationFixture,
} from '../presentations/presentation-test-support.js';
import { SessionManager } from './session-manager.js';
import { createSessionRepository } from './session-repository.js';
import { SessionService, type SessionServiceOptions } from './session-service.js';

export const STARTED_AT = new Date('2026-12-24T17:00:00.000Z');

/** Shared by live tests only: real repositories on an in-memory database, plus seeding. */
export function createLiveFixture(options: Partial<SessionServiceOptions> = {}) {
  const base = createPresentationFixture();
  const { sqlite } = base;
  const repository = createSessionRepository(base.db);
  const manager = new SessionManager();
  let codes = 0;
  const service = new SessionService({
    repository,
    presentations: base.service,
    manager,
    pickCode: () => String((codes += 1)).padStart(6, '0'),
    now: () => STARTED_AT,
    ...options,
  });

  const addImage = (): string => {
    const id = randomUUID();
    sqlite
      .prepare(
        'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, 40, 30, 100, ?, 1)',
      )
      .run(id, WORKSPACE_ID, id, ADA);
    return id;
  };

  /** A presentation with one slide per title; an empty title gives a slide that is not ready. */
  const addPresentation = (
    titles: string[] = ['Welcome'],
    slideImages: (string | undefined)[] = [],
  ): string => {
    const caller = { id: ADA };
    const created = base.service.create(WORKSPACE_ID, caller, 'Team quiz');
    let { version } = created;
    const firstSlide = created.slides[0]?.id ?? '';
    if (titles.length === 0) {
      base.service.deleteSlide(WORKSPACE_ID, caller, created.id, version, firstSlide);
    }
    titles.forEach((title, index) => {
      let slideId = firstSlide;
      if (index > 0) {
        const added = base.service.addSlide(WORKSPACE_ID, caller, created.id, version, {
          type: 'content',
        });
        version = added.version;
        slideId = added.slide.id;
      }
      const imageId = slideImages[index];
      version = base.service.updateSlide(WORKSPACE_ID, caller, created.id, version, slideId, {
        config: { title, body: '' },
        ...(imageId ? { imageId, imageDecorative: true } : {}),
      }).version;
    });
    return created.id;
  };

  return { ...base, repository, manager, sessions: service, addImage, addPresentation };
}

export type LiveFixture = ReturnType<typeof createLiveFixture>;
