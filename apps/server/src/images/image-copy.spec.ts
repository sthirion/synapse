import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createImageStore } from './image-store.js';
import { ImageService } from './image-service.js';
import {
  ADA,
  AT,
  WS1,
  WS2,
  createImageFixture,
  echoPipeline,
  imageIdOf,
  recordingLogger,
  sha256Of,
  useTempDirs,
} from './image-test-support.js';

const tempDir = useTempDirs();

/** The copy building blocks on a real migrated database and real files (the way story 30 uses them). */
function setup() {
  const f = createImageFixture();
  const dataDir = tempDir();
  const store = createImageStore(dataDir);
  let counter = 500;
  const service = new ImageService(f.repository, store, echoPipeline(), recordingLogger().logger, {
    now: () => new Date(AT + 1000),
    newId: () => imageIdOf((counter += 1)),
  });
  const filesOf = (workspaceId: string): string[] => {
    const folder = path.join(dataDir, 'images', workspaceId);
    return existsSync(folder) ? readdirSync(folder).sort() : [];
  };
  const seed = async (n: number, content: string, workspaceId = WS1) => {
    await store.write(workspaceId, imageIdOf(n), Buffer.from(content));
    return f.addImage({
      id: imageIdOf(n),
      workspaceId,
      sha256: sha256Of(content),
      bytes: content.length,
    });
  };
  return { f, service, filesOf, seed };
}

describe('prepareCopy, insertPrepared and release on a real database', () => {
  it('copies a file, inserts its row in the transaction and keeps the file after release', async () => {
    // Given
    const s = setup();
    await s.seed(1, 'first bytes');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);

    // When
    const map = s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));
    await prepared.release();

    // Then
    const target = map.get(imageIdOf(1)) ?? '';
    expect(s.f.repository.find(WS2, target)).toMatchObject({ sha256: sha256Of('first bytes') });
    expect(s.filesOf(WS2)).toEqual([`${target}.webp`]);
  });

  it('lets a slide of the target workspace point at the mapped image without breaking the foreign key', async () => {
    // Given
    const s = setup();
    await s.seed(2, 'second bytes');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(2)], WS2, ADA);

    // When
    const map = s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));
    s.f.addSlideUsing(map.get(imageIdOf(2)) ?? '', WS2);

    // Then
    expect(s.f.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('maps to the row that won the race, never violates the unique index and removes the unused file on release', async () => {
    // Given
    const s = setup();
    await s.seed(3, 'third bytes');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(3)], WS2, ADA);
    const winner = s.f.addImage({
      id: imageIdOf(900),
      workspaceId: WS2,
      sha256: sha256Of('third bytes'),
      bytes: 11,
    });

    // When
    const map = s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));
    await prepared.release();

    // Then
    expect(map.get(imageIdOf(3))).toBe(winner.id);
    expect(s.f.repository.listIds(WS2)).toEqual([winner.id]);
    expect(s.filesOf(WS2)).toEqual([]);
  });

  it('removes every written file on discard after a rollback and leaves no row behind', async () => {
    // Given
    const s = setup();
    await s.seed(4, 'fourth bytes');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(4)], WS2, ADA);
    expect(s.filesOf(WS2)).toHaveLength(1);

    // When
    expect(() =>
      s.f.repository.transaction((tx) => {
        s.service.insertPrepared(tx, prepared);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    await prepared.discard();

    // Then
    expect([s.f.repository.listIds(WS2), s.filesOf(WS2)]).toEqual([[], []]);
  });
});
