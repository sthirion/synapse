import { MAX_PRESENTATIONS_PER_WORKSPACE } from '@synapse/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  AppError,
  ForbiddenError,
  ImageNotFoundError,
  PreparedCopyStaleError,
  PresentationLimitReachedError,
  PresentationNotFoundError,
  RateLimitedError,
  WorkspaceNotFoundError,
} from '../errors.js';
import type { ImagePipeline } from '../images/image-pipeline.js';
import { createImageRepository } from '../images/image-repository.js';
import { ImageService, type PreparedCopy } from '../images/image-service.js';
import type { ImageStore } from '../images/image-store.js';
import { imageIdOf, recordingLogger, sha256Of } from '../images/image-test-support.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import { COPY_MAX_PER_HOUR, PresentationCopyLimiter } from './presentation-copy-limiter.js';
import { PresentationCopyService } from './presentation-copy-service.js';
import {
  ADA,
  AT,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
  countOf,
  createPresentationFixture,
  rowOf,
  seedPresentation,
} from './presentation-test-support.js';

const CONTEXT = { requestId: 'req-1', userId: ADA };
const SOURCE_IMAGE = imageIdOf(1);
const SOURCE_BYTES = 100;

function setup() {
  const f = createPresentationFixture();
  const membership = f.sqlite.prepare(
    'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  for (const workspaceId of [WORKSPACE_ID, OTHER_WORKSPACE_ID]) {
    membership.run(workspaceId, ADA, 'owner', AT, AT);
  }
  const imageRepository = createImageRepository(f.db);
  const store = {
    copy: vi.fn(() => Promise.resolve(true)),
    remove: vi.fn(() => Promise.resolve()),
  };
  const log = recordingLogger();
  let imageCounter = 100;
  const imageService = new ImageService(
    imageRepository,
    store as unknown as ImageStore,
    {} as ImagePipeline,
    log.logger,
    { now: () => new Date(AT), newId: () => imageIdOf((imageCounter += 1)) },
  );
  const images = {
    prepareCopy: vi.fn(imageService.prepareCopy.bind(imageService)),
    insertPrepared: vi.fn(imageService.insertPrepared.bind(imageService)),
  };
  const limiter = new PresentationCopyLimiter();
  const count = vi.spyOn(limiter, 'count');
  let counter = 0;
  const service = new PresentationCopyService({
    repository: f.repository,
    workspaces: createWorkspaceRepository(f.db),
    images,
    limiter,
    logger: log.logger,
    newId: () => `50000000-0000-4000-8000-${String((counter += 1)).padStart(12, '0')}`,
    now: () => new Date(AT + 5000),
  });

  const addImage = (id: string, workspaceId: string, content: string, bytes = SOURCE_BYTES) =>
    imageRepository.insert({
      id,
      workspaceId,
      sha256: sha256Of(content),
      width: 40,
      height: 30,
      bytes,
      createdBy: ADA,
      createdAt: new Date(AT),
    });

  /** "Quiz" with two slides; with `image`, the first slide uses an image of the source workspace. */
  const seedSource = (options: { image?: boolean } = {}): string => {
    const created = f.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz');
    f.service.addSlide(WORKSPACE_ID, { id: ADA }, created.id, 1, { type: 'content' });
    f.sqlite
      .prepare('UPDATE presentations SET settings = \'{"theme":"dark"}\' WHERE id = ?')
      .run(created.id);
    f.sqlite
      .prepare("UPDATE slides SET notes = 'speaker' WHERE presentation_id = ?")
      .run(created.id);
    if (options.image) {
      addImage(SOURCE_IMAGE, WORKSPACE_ID, 'source');
      f.sqlite
        .prepare(
          "UPDATE slides SET image_id = ?, image_alt = 'A cat' WHERE presentation_id = ? AND position = 0",
        )
        .run(SOURCE_IMAGE, created.id);
    }
    return created.id;
  };

  const setRole = (workspaceId: string, role: string) =>
    f.sqlite
      .prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?')
      .run(role, workspaceId, ADA);
  const presentationsIn = (workspaceId: string) =>
    countOf(f.sqlite, 'presentations', 'workspace_id = ?', workspaceId);
  const seedMany = (workspaceId: string, total: number) => {
    for (let i = 0; i < total; i += 1) {
      seedPresentation(f.sqlite, {
        id: `70000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        workspaceId,
        title: 't',
        titleSearch: 't',
      });
    }
  };
  const slidesOf = (presentationId: string) => f.repository.listSlidesForCopy(presentationId);
  const imageRows = (workspaceId: string) =>
    countOf(f.sqlite, 'images', 'workspace_id = ?', workspaceId);

  return {
    ...f,
    service,
    images,
    store,
    limiter,
    count,
    log,
    seedSource,
    addImage,
    setRole,
    presentationsIn,
    seedMany,
    slidesOf,
    imageRows,
  };
}

type Setup = ReturnType<typeof setup>;

const thrown = async (work: () => unknown): Promise<unknown> => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('expected an error');
};

const copyTo = (s: Setup, presentationId: string, target = OTHER_WORKSPACE_ID) =>
  s.service.copy(CONTEXT, WORKSPACE_ID, presentationId, target);

describe('PresentationCopyService.duplicate', () => {
  it('inserts a titled copy with the source settings, slides and shared image', () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });

    const summary = s.service.duplicate(CONTEXT, WORKSPACE_ID, sourceId);

    expect(summary).toMatchObject({
      title: 'Copy of Quiz',
      slideCount: 2,
      version: 1,
      updatedBy: { id: ADA, displayName: 'Ada' },
      archivedAt: null,
    });
    expect(summary.createdAt).toBe(summary.updatedAt);
    expect(s.slidesOf(summary.id)).toEqual(s.slidesOf(sourceId));
    expect(s.slidesOf(summary.id)[0]?.imageId).toBe(SOURCE_IMAGE);
    expect(
      rowOf<{ settings: string; workspace_id: string; title_search: string; created_by: string }>(
        s.sqlite,
        'SELECT settings, workspace_id, title_search, created_by FROM presentations WHERE id = ?',
        summary.id,
      ),
    ).toEqual({
      settings: '{"theme":"dark"}',
      workspace_id: WORKSPACE_ID,
      title_search: 'copy of quiz',
      created_by: ADA,
    });
    expect(s.imageRows(WORKSPACE_ID)).toBe(1);
    expect(s.store.copy).not.toHaveBeenCalled();
  });

  it('duplicates an archived presentation as an active one', () => {
    const s = setup();
    const sourceId = s.seedSource();
    s.sqlite.prepare('UPDATE presentations SET archived_at = ? WHERE id = ?').run(AT, sourceId);

    const summary = s.service.duplicate(CONTEXT, WORKSPACE_ID, sourceId);

    expect(summary.archivedAt).toBeNull();
  });

  it('leaves the source row and slides unchanged', () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    const before = {
      row: rowOf(s.sqlite, 'SELECT * FROM presentations WHERE id = ?', sourceId),
      slides: s.sqlite.prepare('SELECT * FROM slides WHERE presentation_id = ?').all(sourceId),
    };

    s.service.duplicate(CONTEXT, WORKSPACE_ID, sourceId);

    expect(rowOf(s.sqlite, 'SELECT * FROM presentations WHERE id = ?', sourceId)).toEqual(
      before.row,
    );
    expect(
      s.sqlite.prepare('SELECT * FROM slides WHERE presentation_id = ?').all(sourceId),
    ).toEqual(before.slides);
  });

  it('logs one info entry with ids only', () => {
    const s = setup();
    const sourceId = s.seedSource();

    const summary = s.service.duplicate(CONTEXT, WORKSPACE_ID, sourceId);

    expect(s.log.entries('presentation_duplicated')).toEqual([
      expect.objectContaining({
        level: 'info',
        requestId: 'req-1',
        userId: ADA,
        workspaceId: WORKSPACE_ID,
        sourcePresentationId: sourceId,
        presentationId: summary.id,
      }),
    ]);
    expect(Object.keys(s.log.entries('presentation_duplicated')[0] ?? {}).sort()).toEqual(
      [
        'level',
        'msg',
        'presentationId',
        'requestId',
        'sourcePresentationId',
        'time',
        'userId',
        'workspaceId',
      ].sort(),
    );
  });

  it('answers presentation_not_found without counting the request', async () => {
    const s = setup();

    const error = await thrown(() =>
      s.service.duplicate(CONTEXT, WORKSPACE_ID, '50000000-0000-4000-8000-00000000ffff'),
    );

    expect(error).toBeInstanceOf(PresentationNotFoundError);
    expect(s.count).not.toHaveBeenCalled();
  });

  it('does not find a presentation of another workspace', async () => {
    const s = setup();
    const sourceId = s.seedSource();

    const error = await thrown(() => s.service.duplicate(CONTEXT, OTHER_WORKSPACE_ID, sourceId));

    expect(error).toBeInstanceOf(PresentationNotFoundError);
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(0);
  });

  it('counts the request once, then refuses at the presentation limit and adds nothing', async () => {
    const s = setup();
    const sourceId = s.seedSource();
    s.seedMany(WORKSPACE_ID, MAX_PRESENTATIONS_PER_WORKSPACE - 1);

    const error = await thrown(() => s.service.duplicate(CONTEXT, WORKSPACE_ID, sourceId));

    expect(error).toBeInstanceOf(PresentationLimitReachedError);
    expect(s.count).toHaveBeenCalledTimes(1);
    expect(s.presentationsIn(WORKSPACE_ID)).toBe(MAX_PRESENTATIONS_PER_WORKSPACE);
    expect(countOf(s.sqlite, 'slides')).toBe(2);
  });

  it('refuses the 31st request in an hour, logs it and adds nothing', async () => {
    const s = setup();
    const sourceId = s.seedSource();
    for (let i = 0; i < COPY_MAX_PER_HOUR; i += 1) s.limiter.count(ADA);

    const error = await thrown(() => s.service.duplicate(CONTEXT, WORKSPACE_ID, sourceId));

    expect(error).toBeInstanceOf(RateLimitedError);
    expect(s.presentationsIn(WORKSPACE_ID)).toBe(1);
    expect(s.log.entries('presentation_copy_limited')).toEqual([
      expect.objectContaining({ level: 'info', requestId: 'req-1', userId: ADA }),
    ]);
  });

  it('checks the limit before the presentation limit', async () => {
    const s = setup();
    const sourceId = s.seedSource();
    s.seedMany(WORKSPACE_ID, MAX_PRESENTATIONS_PER_WORKSPACE);
    for (let i = 0; i < COPY_MAX_PER_HOUR; i += 1) s.limiter.count(ADA);

    const error = await thrown(() => s.service.duplicate(CONTEXT, WORKSPACE_ID, sourceId));

    expect(error).toBeInstanceOf(RateLimitedError);
  });

  it('runs without a limiter', () => {
    const s = setup();
    const sourceId = s.seedSource();
    const service = new PresentationCopyService({
      repository: s.repository,
      workspaces: createWorkspaceRepository(s.db),
      images: s.images,
      logger: s.log.logger,
    });

    const summary = service.duplicate(CONTEXT, WORKSPACE_ID, sourceId);

    expect(summary.title).toBe('Copy of Quiz');
  });
});

describe('PresentationCopyService.copy', () => {
  it('copies the presentation and its image file to the target, then releases', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });

    const result = await copyTo(s, sourceId);

    expect(result.workspaceId).toBe(OTHER_WORKSPACE_ID);
    expect(result.presentation).toMatchObject({
      title: 'Quiz',
      slideCount: 2,
      version: 1,
      archivedAt: null,
      updatedBy: { id: ADA, displayName: 'Ada' },
    });
    const targetImage = imageIdOf(101);
    expect(s.store.copy).toHaveBeenCalledWith(
      WORKSPACE_ID,
      SOURCE_IMAGE,
      OTHER_WORKSPACE_ID,
      targetImage,
    );
    expect(s.slidesOf(result.presentation.id)[0]?.imageId).toBe(targetImage);
    expect(s.slidesOf(result.presentation.id)[1]?.imageId).toBeNull();
    expect(s.imageRows(OTHER_WORKSPACE_ID)).toBe(1);
    expect(s.store.remove).not.toHaveBeenCalled();
    expect(
      rowOf<{ workspace_id: string; settings: string }>(
        s.sqlite,
        'SELECT workspace_id, settings FROM presentations WHERE id = ?',
        result.presentation.id,
      ),
    ).toEqual({ workspace_id: OTHER_WORKSPACE_ID, settings: '{"theme":"dark"}' });
  });

  it('keeps the other slide columns and leaves the source untouched', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    const sourceSlides = s.slidesOf(sourceId);

    const { presentation } = await copyTo(s, sourceId);

    const copied = s.slidesOf(presentation.id);
    const withoutImage = (rows: typeof copied) => rows.map((row) => ({ ...row, imageId: null }));
    expect(withoutImage(copied)).toEqual(withoutImage(sourceSlides));
    expect(s.slidesOf(sourceId)).toEqual(sourceSlides);
    expect(s.presentationsIn(WORKSPACE_ID)).toBe(1);
  });

  it('copies an archived source as an active presentation', async () => {
    const s = setup();
    const sourceId = s.seedSource();
    s.sqlite.prepare('UPDATE presentations SET archived_at = ? WHERE id = ?').run(AT, sourceId);

    const { presentation } = await copyTo(s, sourceId);

    expect(presentation.archivedAt).toBeNull();
  });

  it('skips prepareCopy and writes no file for a source without images', async () => {
    const s = setup();
    const sourceId = s.seedSource();

    await copyTo(s, sourceId);

    expect(s.images.prepareCopy).not.toHaveBeenCalled();
    expect(s.store.copy).not.toHaveBeenCalled();
    expect(s.imageRows(OTHER_WORKSPACE_ID)).toBe(0);
  });

  it('prepares the distinct image ids of the source for the target', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.sqlite
      .prepare('UPDATE slides SET image_id = ? WHERE presentation_id = ?')
      .run(SOURCE_IMAGE, sourceId);

    await copyTo(s, sourceId);

    expect(s.images.prepareCopy).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SOURCE_IMAGE],
      OTHER_WORKSPACE_ID,
      ADA,
    );
  });

  it('reuses the image of the same workspace when copying into the source workspace', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });

    const { presentation } = await copyTo(s, sourceId, WORKSPACE_ID);

    expect(s.slidesOf(presentation.id)[0]?.imageId).toBe(SOURCE_IMAGE);
    expect(s.store.copy).not.toHaveBeenCalled();
    expect(s.log.entries('presentation_copied')[0]).toMatchObject({
      imagesCopied: 0,
      imagesReused: 1,
    });
  });

  it('logs one info entry with ids and image counts only', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });

    const { presentation } = await copyTo(s, sourceId);

    const entries = s.log.entries('presentation_copied');
    expect(entries).toHaveLength(1);
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual(
      [
        'imagesCopied',
        'imagesReused',
        'level',
        'msg',
        'presentationId',
        'requestId',
        'sourcePresentationId',
        'targetWorkspaceId',
        'time',
        'userId',
        'workspaceId',
      ].sort(),
    );
    expect(entries[0]).toMatchObject({
      requestId: 'req-1',
      userId: ADA,
      workspaceId: WORKSPACE_ID,
      sourcePresentationId: sourceId,
      presentationId: presentation.id,
      targetWorkspaceId: OTHER_WORKSPACE_ID,
      imagesCopied: 1,
      imagesReused: 0,
    });
  });

  it('answers workspace_not_found for a target without membership, before anything else', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.sqlite.prepare('DELETE FROM memberships WHERE workspace_id = ?').run(OTHER_WORKSPACE_ID);

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(WorkspaceNotFoundError);
    expect(s.count).not.toHaveBeenCalled();
    expect(s.images.prepareCopy).not.toHaveBeenCalled();
  });

  it('checks the target before the source presentation', async () => {
    const s = setup();
    s.sqlite.prepare('DELETE FROM memberships WHERE workspace_id = ?').run(OTHER_WORKSPACE_ID);

    const error = await thrown(() => copyTo(s, '50000000-0000-4000-8000-00000000ffff'));

    expect(error).toBeInstanceOf(WorkspaceNotFoundError);
  });

  it('answers workspace_not_found for an unknown target id', async () => {
    const s = setup();
    const sourceId = s.seedSource();

    const error = await thrown(() => copyTo(s, sourceId, '50000000-0000-4000-8000-00000000eeee'));

    expect(error).toBeInstanceOf(WorkspaceNotFoundError);
  });

  it('answers forbidden for a target where the caller is a viewer', async () => {
    const s = setup();
    const sourceId = s.seedSource();
    s.setRole(OTHER_WORKSPACE_ID, 'viewer');

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(0);
  });

  it('answers presentation_not_found before counting the request', async () => {
    const s = setup();

    const error = await thrown(() => copyTo(s, '50000000-0000-4000-8000-00000000ffff'));

    expect(error).toBeInstanceOf(PresentationNotFoundError);
    expect(s.count).not.toHaveBeenCalled();
  });

  it('refuses with rate_limited before the presentation limit and writes no file', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.seedMany(OTHER_WORKSPACE_ID, MAX_PRESENTATIONS_PER_WORKSPACE);
    for (let i = 0; i < COPY_MAX_PER_HOUR; i += 1) s.limiter.count(ADA);

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(RateLimitedError);
    expect(s.log.entries('presentation_copy_limited')).toHaveLength(1);
    expect(s.images.prepareCopy).not.toHaveBeenCalled();
  });

  it('refuses at the target presentation limit before writing any file', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.seedMany(OTHER_WORKSPACE_ID, MAX_PRESENTATIONS_PER_WORKSPACE);

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(PresentationLimitReachedError);
    expect(s.images.prepareCopy).not.toHaveBeenCalled();
    expect(s.store.copy).not.toHaveBeenCalled();
  });

  it('rethrows a prepareCopy failure and calls neither discard nor release', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    const disk = new Error('disk');
    s.images.prepareCopy.mockRejectedValueOnce(disk);

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBe(disk);
    expect(s.store.remove).not.toHaveBeenCalled();
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(0);
  });

  it('runs the target recheck in the write transaction: removed member, nothing written, files discarded', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    const real = s.images.prepareCopy.getMockImplementation();
    s.images.prepareCopy.mockImplementationOnce(async (...args) => {
      const prepared = await real?.(...args);
      s.sqlite.prepare('DELETE FROM memberships WHERE workspace_id = ?').run(OTHER_WORKSPACE_ID);
      return prepared as PreparedCopy;
    });

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(WorkspaceNotFoundError);
    expect(s.store.remove).toHaveBeenCalledWith(OTHER_WORKSPACE_ID, imageIdOf(101));
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(0);
    expect(s.imageRows(OTHER_WORKSPACE_ID)).toBe(0);
    expect(s.count).toHaveBeenCalledTimes(1);
  });

  it('answers forbidden when the role dropped to viewer before the write transaction', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    const real = s.images.prepareCopy.getMockImplementation();
    s.images.prepareCopy.mockImplementationOnce(async (...args) => {
      const prepared = await real?.(...args);
      s.setRole(OTHER_WORKSPACE_ID, 'viewer');
      return prepared as PreparedCopy;
    });

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(s.store.remove).toHaveBeenCalledTimes(1);
  });

  it('recounts the target in the write transaction and discards the files', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.seedMany(OTHER_WORKSPACE_ID, MAX_PRESENTATIONS_PER_WORKSPACE - 1);
    const real = s.images.prepareCopy.getMockImplementation();
    s.images.prepareCopy.mockImplementationOnce(async (...args) => {
      const prepared = await real?.(...args);
      seedPresentation(s.sqlite, {
        id: '70000000-0000-4000-8000-00000000ffff',
        workspaceId: OTHER_WORKSPACE_ID,
        title: 't',
        titleSearch: 't',
      });
      return prepared as PreparedCopy;
    });

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(PresentationLimitReachedError);
    expect(s.store.remove).toHaveBeenCalledWith(OTHER_WORKSPACE_ID, imageIdOf(101));
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(MAX_PRESENTATIONS_PER_WORKSPACE);
  });

  it('retries once after a stale prepared copy, discarding the first, and counts the request once', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.images.insertPrepared.mockImplementationOnce(() => {
      throw new PreparedCopyStaleError();
    });

    const { presentation } = await copyTo(s, sourceId);

    expect(s.images.prepareCopy).toHaveBeenCalledTimes(2);
    expect(s.store.remove).toHaveBeenCalledWith(OTHER_WORKSPACE_ID, imageIdOf(101));
    expect(s.count).toHaveBeenCalledTimes(1);
    expect(s.slidesOf(presentation.id)[0]?.imageId).toBe(imageIdOf(102));
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(1);
  });

  it('retries once after prepareCopy finds a source image missing', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.images.prepareCopy.mockRejectedValueOnce(new ImageNotFoundError());

    const { presentation } = await copyTo(s, sourceId);

    expect(s.images.prepareCopy).toHaveBeenCalledTimes(2);
    expect(s.count).toHaveBeenCalledTimes(1);
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(1);
    expect(presentation.title).toBe('Quiz');
  });

  it('fails with an unexpected error after a second stale prepared copy and leaves nothing', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.images.insertPrepared.mockImplementation(() => {
      throw new PreparedCopyStaleError();
    });

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AppError);
    expect(s.images.prepareCopy).toHaveBeenCalledTimes(2);
    expect(s.store.remove).toHaveBeenCalledTimes(2);
    expect(s.presentationsIn(OTHER_WORKSPACE_ID)).toBe(0);
    expect(s.imageRows(OTHER_WORKSPACE_ID)).toBe(0);
    expect(s.count).toHaveBeenCalledTimes(1);
  });

  it('does not let a second missing image leak as image_not_found', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.images.prepareCopy.mockRejectedValue(new ImageNotFoundError());

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).not.toBeInstanceOf(AppError);
    expect(s.images.prepareCopy).toHaveBeenCalledTimes(2);
    expect(s.count).toHaveBeenCalledTimes(1);
  });

  it('returns the own answer of a second attempt that fails differently', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.images.prepareCopy.mockImplementationOnce(() => {
      s.sqlite.prepare('DELETE FROM presentations WHERE id = ?').run(sourceId);
      return Promise.reject(new ImageNotFoundError());
    });

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(PresentationNotFoundError);
  });

  it('keeps the 201 answer and warns with ids only when release throws', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    const real = s.images.prepareCopy.getMockImplementation();
    s.images.prepareCopy.mockImplementationOnce(async (...args) => {
      const prepared = (await real?.(...args)) as PreparedCopy;
      vi.spyOn(prepared, 'release').mockRejectedValue(new Error('unlink /secret/path failed'));
      return prepared;
    });

    const { presentation } = await copyTo(s, sourceId);

    expect(presentation.title).toBe('Quiz');
    const warnings = s.log.entries('presentation_copy_cleanup_failed');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toEqual({
      time: expect.any(String),
      level: 'warn',
      msg: 'presentation_copy_cleanup_failed',
      requestId: 'req-1',
      workspaceId: WORKSPACE_ID,
      targetWorkspaceId: OTHER_WORKSPACE_ID,
    });
  });

  it('keeps the original error and warns when discard throws after a rollback', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    s.seedMany(OTHER_WORKSPACE_ID, MAX_PRESENTATIONS_PER_WORKSPACE - 1);
    const real = s.images.prepareCopy.getMockImplementation();
    s.images.prepareCopy.mockImplementationOnce(async (...args) => {
      const prepared = (await real?.(...args)) as PreparedCopy;
      vi.spyOn(prepared, 'discard').mockRejectedValue(new Error('unlink failed'));
      seedPresentation(s.sqlite, {
        id: '70000000-0000-4000-8000-00000000ffff',
        workspaceId: OTHER_WORKSPACE_ID,
        title: 't',
        titleSearch: 't',
      });
      return prepared;
    });

    const error = await thrown(() => copyTo(s, sourceId));

    expect(error).toBeInstanceOf(PresentationLimitReachedError);
    expect(s.log.entries('presentation_copy_cleanup_failed')).toHaveLength(1);
  });

  it('uses the row insertPrepared maps to when the target gained the same image meanwhile', async () => {
    const s = setup();
    const sourceId = s.seedSource({ image: true });
    const real = s.images.prepareCopy.getMockImplementation();
    s.images.prepareCopy.mockImplementationOnce(async (...args) => {
      const prepared = await real?.(...args);
      s.addImage(imageIdOf(50), OTHER_WORKSPACE_ID, 'source');
      return prepared as PreparedCopy;
    });

    const { presentation } = await copyTo(s, sourceId);

    expect(s.slidesOf(presentation.id)[0]?.imageId).toBe(imageIdOf(50));
    expect(s.imageRows(OTHER_WORKSPACE_ID)).toBe(1);
    expect(s.store.remove).toHaveBeenCalledWith(OTHER_WORKSPACE_ID, imageIdOf(101));
    expect(s.log.entries('presentation_copied')[0]).toMatchObject({
      imagesCopied: 0,
      imagesReused: 1,
    });
  });
});
