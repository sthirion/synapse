import { describe, expect, it } from 'vitest';
import { findImageSize } from './image-repository.js';
import { AT, WS1, WS2, createImageFixture, imageIdOf, sha256Of } from './image-test-support.js';

describe('image repository lookups', () => {
  it('finds the size of an image of the workspace', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1), width: 640, height: 480 });

    expect(f.repository.findImageSize(WS1, imageIdOf(1))).toEqual({ width: 640, height: 480 });
  });

  it('finds no size for an unknown image or one of another workspace', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1) });

    expect([
      f.repository.findImageSize(WS1, imageIdOf(2)),
      f.repository.findImageSize(WS2, imageIdOf(1)),
    ]).toEqual([undefined, undefined]);
  });

  it('reads an image inserted in the same transaction (the handle is the transaction)', () => {
    const f = createImageFixture();

    const size = f.repository.transaction((tx) => {
      tx.insert({
        id: imageIdOf(1),
        workspaceId: WS1,
        sha256: sha256Of('a'),
        width: 7,
        height: 9,
        bytes: 10,
        createdBy: null,
        createdAt: new Date(AT),
      });
      return tx.findImageSize(WS1, imageIdOf(1));
    });

    expect(size).toEqual({ width: 7, height: 9 });
  });

  it('exports a lookup that takes the database', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1), width: 3, height: 4 });

    expect(findImageSize(f.db, WS1, imageIdOf(1))).toEqual({ width: 3, height: 4 });
  });

  it('finds the full row by id and by hash, only in its workspace', () => {
    const f = createImageFixture();
    const row = f.addImage({ id: imageIdOf(1), sha256: sha256Of('x') });

    expect([
      f.repository.find(WS1, imageIdOf(1)),
      f.repository.findBySha256(WS1, sha256Of('x')),
      f.repository.find(WS2, imageIdOf(1)),
      f.repository.findBySha256(WS2, sha256Of('x')),
    ]).toEqual([row, row, undefined, undefined]);
  });

  it('finds many by id within the workspace and answers nothing for no ids', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1) });
    f.addImage({ id: imageIdOf(2) });
    f.addImage({ id: imageIdOf(3), workspaceId: WS2 });

    const found = f.repository.findMany(WS1, [imageIdOf(1), imageIdOf(3), imageIdOf(4)]);

    expect([found.map((row) => row.id), f.repository.findMany(WS1, [])]).toEqual([
      [imageIdOf(1)],
      [],
    ]);
  });

  it('sums the bytes of the workspace, orphans included, and answers 0 for an empty one', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1), bytes: 100 });
    f.addImage({ id: imageIdOf(2), bytes: 250 });
    f.addImage({ id: imageIdOf(3), workspaceId: WS2, bytes: 999 });

    expect([f.repository.sumBytes(WS1), f.repository.sumBytes(WS2 + 'x')]).toEqual([350, 0]);
  });

  it('refuses a second row with the same hash in a workspace', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1), sha256: sha256Of('same') });

    expect(() => f.addImage({ id: imageIdOf(2), sha256: sha256Of('same') })).toThrow();
  });

  it('allows the same hash in another workspace', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1), sha256: sha256Of('same') });

    expect(() =>
      f.addImage({ id: imageIdOf(2), workspaceId: WS2, sha256: sha256Of('same') }),
    ).not.toThrow();
  });

  it('touches created_at', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1) });

    f.repository.touch(imageIdOf(1), new Date(AT + 5000));

    expect(f.repository.find(WS1, imageIdOf(1))?.createdAt).toEqual(new Date(AT + 5000));
  });
});

describe('image repository cleanup queries', () => {
  it('lists the unused images created at or before the cutoff, inclusive', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1), createdAt: new Date(AT) });
    f.addImage({ id: imageIdOf(2), createdAt: new Date(AT + 1) });

    const rows = f.repository.listUnusedBefore(WS1, new Date(AT));

    expect(rows.map((row) => row.id)).toEqual([imageIdOf(1)]);
  });

  it('leaves out an image used by a slide of an active or an archived presentation', () => {
    const f = createImageFixture();
    for (const n of [1, 2, 3]) f.addImage({ id: imageIdOf(n) });
    f.addSlideUsing(imageIdOf(1));
    f.addSlideUsing(imageIdOf(2), WS1, true);

    const rows = f.repository.listUnusedBefore(WS1, new Date(AT));

    expect(rows.map((row) => row.id)).toEqual([imageIdOf(3)]);
  });

  it('lists only the given workspace', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1), workspaceId: WS2 });

    expect(f.repository.listUnusedBefore(WS1, new Date(AT))).toEqual([]);
  });

  it('deletes the given rows of the workspace only', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1) });
    f.addImage({ id: imageIdOf(2) });
    f.addImage({ id: imageIdOf(3), workspaceId: WS2 });

    f.repository.deleteMany(WS1, [imageIdOf(1), imageIdOf(3)]);
    f.repository.deleteMany(WS1, []);

    expect([f.repository.listIds(WS1), f.repository.listIds(WS2)]).toEqual([
      [imageIdOf(2)],
      [imageIdOf(3)],
    ]);
  });

  it('knows which workspaces exist', () => {
    const f = createImageFixture();

    expect([
      f.repository.workspaceExists(WS1),
      f.repository.workspaceExists(imageIdOf(1)),
      [...f.repository.listWorkspaceIds()].sort(),
    ]).toEqual([true, false, [WS1, WS2].sort()]);
  });

  it('rolls a transaction back when the work throws', () => {
    const f = createImageFixture();

    expect(() =>
      f.repository.transaction((tx) => {
        tx.insert({
          id: imageIdOf(1),
          workspaceId: WS1,
          sha256: sha256Of('a'),
          width: 1,
          height: 1,
          bytes: 1,
          createdBy: null,
          createdAt: new Date(AT),
        });
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(f.repository.listIds(WS1)).toEqual([]);
  });

  it('sets a slide image to null when its image row is deleted (the foreign key)', () => {
    const f = createImageFixture();
    f.addImage({ id: imageIdOf(1) });
    f.addSlideUsing(imageIdOf(1));

    f.repository.deleteMany(WS1, [imageIdOf(1)]);

    expect(f.sqlite.prepare('SELECT image_id FROM slides').get()).toEqual({ image_id: null });
  });
});
