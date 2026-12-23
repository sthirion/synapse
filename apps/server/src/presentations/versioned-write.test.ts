import { MAX_PRESENTATIONS_PER_WORKSPACE } from '@synapse/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PresentationLimitReachedError,
  PresentationNotFoundError,
  VersionConflictError,
} from '../errors.js';
import {
  ADA,
  GRACE,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
  createPresentationFixture,
  rowOf,
  type PresentationFixture,
} from './presentation-test-support.js';
import { assertPresentationLimit, versionedWrite } from './versioned-write.js';

let fixture: PresentationFixture;
let presentationId: string;

const WRITE_AT = new Date(1_800_000_000_000);

interface StoredRow {
  version: number;
  title: string;
  title_search: string;
  updated_at: number;
  updated_by: string | null;
}

const stored = () =>
  rowOf<StoredRow>(
    fixture.sqlite,
    'SELECT version, title, title_search, updated_at, updated_by FROM presentations WHERE id = ?',
    presentationId,
  );

const write = (
  overrides: Partial<Parameters<typeof versionedWrite>[1]> = {},
  inside?: () => void,
) =>
  versionedWrite(
    fixture.repository,
    {
      workspaceId: WORKSPACE_ID,
      presentationId,
      expectedVersion: 1,
      userId: GRACE,
      at: WRITE_AT,
      ...overrides,
    },
    inside,
  );

beforeEach(() => {
  fixture = createPresentationFixture();
  presentationId = fixture.service.create(WORKSPACE_ID, { id: ADA }, 'Quiz').id;
});

describe('assertPresentationLimit', () => {
  it('allows 999 presentations', () => {
    expect(() => assertPresentationLimit(MAX_PRESENTATIONS_PER_WORKSPACE - 1)).not.toThrow();
  });

  it('refuses 1,000 presentations', () => {
    expect(() => assertPresentationLimit(MAX_PRESENTATIONS_PER_WORKSPACE)).toThrow(
      PresentationLimitReachedError,
    );
  });
});

describe('versionedWrite', () => {
  it('bumps the version and returns the new version, time and editor', () => {
    const result = write();

    expect(result).toEqual({ version: 2, updatedAt: WRITE_AT, updatedBy: GRACE });
    expect(stored()).toMatchObject({
      version: 2,
      updated_at: WRITE_AT.getTime(),
      updated_by: GRACE,
    });
  });

  it('applies the caller column changes in the same write', () => {
    write({ title: 'New', titleSearch: 'new' });

    expect(stored()).toMatchObject({ title: 'New', title_search: 'new', version: 2 });
  });

  it('answers presentation_not_found for an unknown id', () => {
    expect(() => write({ presentationId: 'missing' })).toThrow(PresentationNotFoundError);
  });

  it('answers presentation_not_found for a presentation of another workspace', () => {
    expect(() => write({ workspaceId: OTHER_WORKSPACE_ID })).toThrow(PresentationNotFoundError);
    expect(stored().version).toBe(1);
  });

  it('answers version_conflict with the current meta for a stale version', () => {
    write({ userId: GRACE });
    let caught: unknown;
    try {
      write({ expectedVersion: 1, userId: ADA });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(VersionConflictError);
    expect((caught as VersionConflictError).details).toEqual([
      {
        path: 'version',
        message: 'conflict',
        meta: {
          currentVersion: 2,
          updatedBy: 'Grace',
          updatedAt: WRITE_AT.toISOString(),
        },
      },
    ]);
    expect(stored().version).toBe(2);
  });

  it('reports a null editor in the conflict meta when the last editor was deleted', () => {
    fixture.sqlite
      .prepare('UPDATE presentations SET updated_by = NULL WHERE id = ?')
      .run(presentationId);

    let caught: unknown;
    try {
      write({ expectedVersion: 5 });
    } catch (error) {
      caught = error;
    }

    expect((caught as VersionConflictError).details?.[0]?.meta).toMatchObject({
      currentVersion: 1,
      updatedBy: null,
    });
  });

  it('runs the callback after the check, inside the same transaction', () => {
    const seen: number[] = [];

    write({}, () => {
      seen.push(stored().version);
    });

    expect(seen).toEqual([2]);
  });

  it('does not run the callback when the version is stale', () => {
    let ran = false;

    expect(() =>
      write({ expectedVersion: 9 }, () => {
        ran = true;
      }),
    ).toThrow(VersionConflictError);
    expect(ran).toBe(false);
  });

  it('refuses an async callback and rolls the version bump back', () => {
    const asyncCallback = (async () => {}) as unknown as () => void;

    expect(() => write({}, asyncCallback)).toThrow(TypeError);
    expect(stored().version).toBe(1);
  });

  it('propagates a callback error and leaves the version and the callback writes undone', () => {
    const boom = new Error('boom');

    expect(() =>
      write({ title: 'Changed', titleSearch: 'changed' }, () => {
        fixture.sqlite.prepare("UPDATE slides SET notes = 'x'").run();
        throw boom;
      }),
    ).toThrow(boom);

    expect(stored()).toMatchObject({ version: 1, title: 'Quiz' });
    expect(rowOf<{ notes: string }>(fixture.sqlite, 'SELECT notes FROM slides').notes).toBe('');
  });
});
