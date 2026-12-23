import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOUR,
  createImageWorld,
  expectError,
  insertFiller,
  type ImageWorld,
} from '../images/image-spec-support.js';
import {
  newLibrary,
  presentationCount,
  seedMany,
  seedPresentation,
  type Library,
} from './presentation-http-test-support.js';
import {
  QUOTA,
  bytesOf,
  copied,
  copyTo,
  expectFilesMatchRows,
  gateCopies,
  insertTwin,
  onCopy,
  seedSource,
  stateOf,
} from './presentation-copy-spec-support.js';

let iw: ImageWorld;

beforeAll(async () => {
  iw = await createImageWorld();
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  iw.clock.now += 2 * HOUR;
  iw.store.reset();
});

const imageBytes = (lib: Library, ids: readonly string[]): number => bytesOf(iw, lib, ids);

describe('presentation limit of the target (AC-9)', () => {
  it.each([
    ['999 presentations, archived ones counted, returns 201', 999, 201],
    ['1,000 presentations returns 409 presentation_limit_reached', 1000, 409],
  ])('POST copy to a workspace with %s', async (_label, total, status) => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const id = seedPresentation(w1, { title: 'Quiz' });
    seedMany(w2, total, (index) => ({
      title: `Filler ${index}`,
      slides: 0,
      archivedAt: index % 2 ? 1 : null,
    }));
    const before = stateOf(iw, w2);

    // When
    const response = await copyTo(w1, 'editor', id, w2.id);

    // Then
    expect(response.status).toBe(status);
    if (status === 409) {
      await expectError(response, 409, 'presentation_limit_reached');
      expect(stateOf(iw, w2)).toBe(before);
    }
    expect(presentationCount(w2)).toBe(1000);
  });
});

describe('image storage quota of the target (AC-9)', () => {
  it('POST copy returns 201 when the image bytes plus the new files fill the quota exactly', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1);
    insertFiller(iw, QUOTA - imageBytes(w1, source.imageIds), w2.id);

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    await copied(response);
    const total = iw.rowsOf(w2.id).reduce((sum, row) => sum + row.bytes, 0);
    expect(total).toBe(QUOTA);
    expect(iw.filesOf(w2.id)).toHaveLength(2);
  });

  it('POST copy returns 409 storage_quota_exceeded for one byte more and writes no file', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1);
    insertFiller(iw, QUOTA - imageBytes(w1, source.imageIds) + 1, w2.id);
    const before = stateOf(iw, w2);
    const spy = onCopy(iw);

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    await expectError(response, 409, 'storage_quota_exceeded');
    expect(spy.calls()).toBe(0);
    expect(stateOf(iw, w2)).toBe(before);
    expect(presentationCount(w2)).toBe(0);
  });

  it('POST copy returns 201 at a full quota when every image already exists in the target by sha256', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1);
    const twins = [
      await insertTwin(iw, w1, source.imageIds[0] ?? '', w2, true),
      await insertTwin(iw, w1, source.imageIds[1] ?? '', w2, true),
    ];
    insertFiller(iw, QUOTA - imageBytes(w1, source.imageIds), w2.id);
    const spy = onCopy(iw);

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    await copied(response);
    expect(spy.calls()).toBe(0);
    expect(iw.rowsOf(w2.id).map((row) => row.id)).toEqual(expect.arrayContaining(twins));
    expect(iw.rowsOf(w2.id)).toHaveLength(3);
  });
});

describe('concurrent copies into the same target (AC-9)', () => {
  it('lets one of two copies into a workspace with 999 presentations win and removes the files of the other', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const first = await seedSource(iw, w1, { title: 'First' });
    const second = await seedSource(iw, w1, { title: 'Second' });
    seedMany(w2, 999, (index) => ({ title: `Filler ${index}`, slides: 0 }));
    const gate = gateCopies(iw);

    // When
    const requests = [
      copyTo(w1, 'editor', first.id, w2.id),
      copyTo(w1, 'editor', second.id, w2.id),
    ];
    await vi.waitFor(() => expect(gate.entered()).toBe(2));
    gate.open();
    const responses = await Promise.all(requests);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const loser = responses.find((response) => response.status === 409);
    await expectError(loser as Response, 409, 'presentation_limit_reached');
    expect(presentationCount(w2)).toBe(1000);
    expect(iw.rowsOf(w2.id)).toHaveLength(2);
    expectFilesMatchRows(iw, w2);
  });

  it('lets one of two copies racing for the last quota win and keeps the quota and the files consistent', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const first = await seedSource(iw, w1, { title: 'First', images: 1 });
    const second = await seedSource(iw, w1, { title: 'Second', images: 1 });
    const room = Math.max(imageBytes(w1, first.imageIds), imageBytes(w1, second.imageIds));
    insertFiller(iw, QUOTA - room, w2.id);
    const gate = gateCopies(iw);

    // When
    const requests = [
      copyTo(w1, 'editor', first.id, w2.id),
      copyTo(w1, 'editor', second.id, w2.id),
    ];
    await vi.waitFor(() => expect(gate.entered()).toBe(2));
    gate.open();
    const responses = await Promise.all(requests);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const loser = responses.find((response) => response.status === 409);
    await expectError(loser as Response, 409, 'storage_quota_exceeded');
    const total = iw.rowsOf(w2.id).reduce((sum, row) => sum + row.bytes, 0);
    expect(total).toBeLessThanOrEqual(QUOTA);
    expect(presentationCount(w2)).toBe(1);
    expect(iw.filesOf(w2.id)).toHaveLength(iw.rowsOf(w2.id).length - 1);
  });
});
