import { and, asc, desc, eq, gte, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { images, presentations, slides, users } from '../db/schema.js';
import {
  createImageRepository,
  findImageSize,
  type ImageRepository,
} from '../images/image-repository.js';
import {
  createWorkspaceRepository,
  type WorkspaceRepository,
} from '../workspaces/workspace-repository.js';
import type { LibraryCursor, LibrarySort } from './library-cursor.js';

/** A presentation as the library shows it, with the slide count and the last editor joined in. */
export interface PresentationRow {
  id: string;
  title: string;
  slideCount: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  updatedById: string | null;
  updatedByName: string | null;
}

/** A slide row with the size of its image, when it has one. */
export interface SlideDbRow {
  id: string;
  position: number;
  type: string;
  config: unknown;
  configVersion: number;
  notes: string;
  imageId: string | null;
  imageAlt: string;
  imageDecorative: boolean;
  imageWidth: number | null;
  imageHeight: number | null;
}

export interface NewPresentation {
  id: string;
  workspaceId: string;
  title: string;
  titleSearch: string;
  userId: string;
  at: Date;
}

/** A presentation row to insert with the given settings (a duplicate or a copy). */
export interface NewPresentationCopy extends NewPresentation {
  settings: unknown;
}

/** The stored columns of a slide a copy carries over (the image size is not needed). */
export interface CopySlideRow {
  position: number;
  type: string;
  config: unknown;
  configVersion: number;
  ready: boolean;
  notes: string;
  imageId: string | null;
  imageAlt: string;
  imageDecorative: boolean;
}

/** The repositories of one synchronous transaction, for the copy that spans three tables. */
export interface CopyTransaction {
  presentations: PresentationRepository;
  images: ImageRepository;
  memberships: Pick<WorkspaceRepository, 'findMembership'>;
}

export interface NewSlide {
  id: string;
  type: string;
  config: unknown;
  configVersion: number;
  ready: boolean;
}

/** A slide row to insert at a position (the caller has made room for it). */
export interface NewSlideRow extends NewSlide {
  position: number;
  notes: string;
  imageId: string | null;
  imageAlt: string;
  imageDecorative: boolean;
  at: Date;
}

/** The whole mutable part of a slide: an update replaces every one of these columns. */
export interface SlideChange {
  config: unknown;
  configVersion: number;
  ready: boolean;
  notes: string;
  imageId: string | null;
  imageAlt: string;
  imageDecorative: boolean;
  at: Date;
}

export interface ListQuery {
  workspaceId: string;
  archived: boolean;
  sort: LibrarySort;
  /** The normalised, LIKE-escaped search text, absent for no filter. */
  escapedSearch?: string | undefined;
  after?: { cursor: LibraryCursor; titleSearch?: string } | undefined;
  limit: number;
}

export interface VersionBump {
  workspaceId: string;
  presentationId: string;
  /** The version the caller holds; absent for archive and restore, which do not check it. */
  expectedVersion?: number | undefined;
  userId: string;
  at: Date;
  title?: string;
  titleSearch?: string;
  /** `undefined` leaves `archived_at` as it is. */
  archivedAt?: Date | null;
}

export interface ConflictRow {
  currentVersion: number;
  updatedBy: string | null;
  updatedAt: Date;
}

/** The only code that touches the presentation and slide tables. */
export interface PresentationRepository {
  list(query: ListQuery): PresentationRow[];
  count(workspaceId: string): number;
  find(workspaceId: string, presentationId: string): PresentationRow | undefined;
  /** The title search text of a row in the workspace, whether archived or not. */
  findTitleSearch(workspaceId: string, presentationId: string): string | undefined;
  /** Ordered by position. The caller has already scoped the presentation to its workspace. */
  listSlides(presentationId: string): SlideDbRow[];
  countSlides(presentationId: string): number;
  /** A slide of this presentation only, with its image size; `undefined` for any other id. */
  findSlide(presentationId: string, slideId: string): SlideDbRow | undefined;
  /** The size of an image of this workspace; `undefined` when unknown or of another workspace. */
  findImageSize(
    workspaceId: string,
    imageId: string,
  ): { width: number; height: number } | undefined;
  /** Moves every slide at or after `fromPosition` by `delta` (positions are not unique-indexed). */
  shiftSlides(presentationId: string, fromPosition: number, delta: number): void;
  insertSlide(presentationId: string, slide: NewSlideRow): void;
  updateSlide(presentationId: string, slideId: string, change: SlideChange): void;
  deleteSlide(presentationId: string, slideId: string): void;
  setSlidePosition(presentationId: string, slideId: string, position: number): void;
  /** Inserts the presentation (version 1, no settings) and its first slide. */
  insert(presentation: NewPresentation, slide: NewSlide): void;
  /** The title and settings of a presentation of the workspace, archived or not. */
  findForCopy(
    workspaceId: string,
    presentationId: string,
  ): { title: string; settings: unknown } | undefined;
  /** Ordered by position; the stored columns, `ready` included. */
  listSlidesForCopy(presentationId: string): CopySlideRow[];
  /** Inserts an active presentation (version 1) and all its slides; `slides[].at` is the time. */
  insertCopy(presentation: NewPresentationCopy, slides: NewSlideRow[]): void;
  /**
   * Runs `work` on repositories of presentations, images and memberships bound to one synchronous
   * transaction: all of it or none.
   */
  copyTransaction<Result>(work: (tx: CopyTransaction) => Result): Result;
  /** Number of rows changed: 0 when the row is missing here or the version condition fails. */
  bumpVersion(bump: VersionBump): number;
  findConflict(workspaceId: string, presentationId: string): ConflictRow | undefined;
  /** Slides go with it (foreign key cascade). */
  delete(workspaceId: string, presentationId: string): void;
  /** Runs `work` on a repository bound to one synchronous transaction: all of it or none. */
  transaction<Result>(work: (tx: PresentationRepository) => Result): Result;
}

function build(db: Database): PresentationRepository {
  const summaryQuery = (condition: SQL | undefined) =>
    db
      .select({
        id: presentations.id,
        title: presentations.title,
        slideCount: sql<number>`(SELECT count(*) FROM slides WHERE slides.presentation_id = ${presentations.id})`,
        version: presentations.version,
        createdAt: presentations.createdAt,
        updatedAt: presentations.updatedAt,
        archivedAt: presentations.archivedAt,
        updatedById: users.id,
        updatedByName: users.displayName,
      })
      .from(presentations)
      .leftJoin(users, eq(users.id, presentations.updatedBy))
      .where(condition);

  const slideQuery = (condition: SQL | undefined) =>
    db
      .select({
        id: slides.id,
        position: slides.position,
        type: slides.type,
        config: slides.config,
        configVersion: slides.configVersion,
        notes: slides.notes,
        imageId: slides.imageId,
        imageAlt: slides.imageAlt,
        imageDecorative: slides.imageDecorative,
        imageWidth: images.width,
        imageHeight: images.height,
      })
      .from(slides)
      .leftJoin(images, eq(images.id, slides.imageId))
      .where(condition);

  const keyset = (after: NonNullable<ListQuery['after']>): SQL | undefined => {
    const { cursor } = after;
    if (cursor.sort === 'title') {
      const titleSearch = after.titleSearch ?? '';
      return sql`(${presentations.titleSearch} > ${titleSearch} OR (${presentations.titleSearch} = ${titleSearch} AND ${presentations.id} > ${cursor.id}))`;
    }
    const column = cursor.sort === 'updated' ? presentations.updatedAt : presentations.createdAt;
    return sql`(${column} < ${cursor.at} OR (${column} = ${cursor.at} AND ${presentations.id} < ${cursor.id}))`;
  };

  return {
    list(query) {
      const conditions: (SQL | undefined)[] = [
        eq(presentations.workspaceId, query.workspaceId),
        query.archived
          ? sql`${presentations.archivedAt} IS NOT NULL`
          : sql`${presentations.archivedAt} IS NULL`,
      ];
      if (query.escapedSearch !== undefined) {
        conditions.push(
          sql`${presentations.titleSearch} LIKE ${`%${query.escapedSearch}%`} ESCAPE '\\'`,
        );
      }
      if (query.after) conditions.push(keyset(query.after));
      const order =
        query.sort === 'title'
          ? [asc(presentations.titleSearch), asc(presentations.id)]
          : [
              desc(query.sort === 'updated' ? presentations.updatedAt : presentations.createdAt),
              desc(presentations.id),
            ];
      return summaryQuery(and(...conditions))
        .orderBy(...order)
        .limit(query.limit)
        .all();
    },

    count(workspaceId) {
      const row = db
        .select({ total: sql<number>`count(*)` })
        .from(presentations)
        .where(eq(presentations.workspaceId, workspaceId))
        .get();
      return row?.total ?? 0;
    },

    find(workspaceId, presentationId) {
      return summaryQuery(
        and(eq(presentations.workspaceId, workspaceId), eq(presentations.id, presentationId)),
      ).get();
    },

    findTitleSearch(workspaceId, presentationId) {
      return db
        .select({ titleSearch: presentations.titleSearch })
        .from(presentations)
        .where(
          and(eq(presentations.workspaceId, workspaceId), eq(presentations.id, presentationId)),
        )
        .get()?.titleSearch;
    },

    listSlides(presentationId) {
      return slideQuery(eq(slides.presentationId, presentationId))
        .orderBy(asc(slides.position))
        .all();
    },

    countSlides(presentationId) {
      const row = db
        .select({ total: sql<number>`count(*)` })
        .from(slides)
        .where(eq(slides.presentationId, presentationId))
        .get();
      return row?.total ?? 0;
    },

    findSlide(presentationId, slideId) {
      return slideQuery(
        and(eq(slides.presentationId, presentationId), eq(slides.id, slideId)),
      ).get();
    },

    // Takes the handle this repository is bound to, so inside a transaction it stays in it.
    findImageSize: (workspaceId, imageId) => findImageSize(db, workspaceId, imageId),

    shiftSlides(presentationId, fromPosition, delta) {
      db.update(slides)
        .set({ position: sql`${slides.position} + ${delta}` })
        .where(and(eq(slides.presentationId, presentationId), gte(slides.position, fromPosition)))
        .run();
    },

    insertSlide(presentationId, slide) {
      db.insert(slides)
        .values({
          id: slide.id,
          presentationId,
          position: slide.position,
          type: slide.type,
          config: slide.config,
          configVersion: slide.configVersion,
          ready: slide.ready,
          notes: slide.notes,
          imageId: slide.imageId,
          imageAlt: slide.imageAlt,
          imageDecorative: slide.imageDecorative,
          createdAt: slide.at,
          updatedAt: slide.at,
        })
        .run();
    },

    updateSlide(presentationId, slideId, change) {
      db.update(slides)
        .set({
          config: change.config,
          configVersion: change.configVersion,
          ready: change.ready,
          notes: change.notes,
          imageId: change.imageId,
          imageAlt: change.imageAlt,
          imageDecorative: change.imageDecorative,
          updatedAt: change.at,
        })
        .where(and(eq(slides.presentationId, presentationId), eq(slides.id, slideId)))
        .run();
    },

    deleteSlide(presentationId, slideId) {
      db.delete(slides)
        .where(and(eq(slides.presentationId, presentationId), eq(slides.id, slideId)))
        .run();
    },

    setSlidePosition(presentationId, slideId, position) {
      db.update(slides)
        .set({ position })
        .where(and(eq(slides.presentationId, presentationId), eq(slides.id, slideId)))
        .run();
    },

    insert(presentation, slide) {
      db.insert(presentations)
        .values({
          id: presentation.id,
          workspaceId: presentation.workspaceId,
          title: presentation.title,
          titleSearch: presentation.titleSearch,
          settings: {},
          version: 1,
          createdBy: presentation.userId,
          updatedBy: presentation.userId,
          createdAt: presentation.at,
          updatedAt: presentation.at,
          archivedAt: null,
        })
        .run();
      db.insert(slides)
        .values({
          id: slide.id,
          presentationId: presentation.id,
          position: 0,
          type: slide.type,
          config: slide.config,
          configVersion: slide.configVersion,
          ready: slide.ready,
          notes: '',
          imageId: null,
          imageAlt: '',
          imageDecorative: false,
          createdAt: presentation.at,
          updatedAt: presentation.at,
        })
        .run();
    },

    findForCopy(workspaceId, presentationId) {
      return db
        .select({ title: presentations.title, settings: presentations.settings })
        .from(presentations)
        .where(
          and(eq(presentations.workspaceId, workspaceId), eq(presentations.id, presentationId)),
        )
        .get();
    },

    listSlidesForCopy(presentationId) {
      return db
        .select({
          position: slides.position,
          type: slides.type,
          config: slides.config,
          configVersion: slides.configVersion,
          ready: slides.ready,
          notes: slides.notes,
          imageId: slides.imageId,
          imageAlt: slides.imageAlt,
          imageDecorative: slides.imageDecorative,
        })
        .from(slides)
        .where(eq(slides.presentationId, presentationId))
        .orderBy(asc(slides.position))
        .all();
    },

    insertCopy(presentation, slideRows) {
      db.insert(presentations)
        .values({
          id: presentation.id,
          workspaceId: presentation.workspaceId,
          title: presentation.title,
          titleSearch: presentation.titleSearch,
          settings: presentation.settings,
          version: 1,
          createdBy: presentation.userId,
          updatedBy: presentation.userId,
          createdAt: presentation.at,
          updatedAt: presentation.at,
          archivedAt: null,
        })
        .run();
      for (const slide of slideRows) {
        db.insert(slides)
          .values({
            id: slide.id,
            presentationId: presentation.id,
            position: slide.position,
            type: slide.type,
            config: slide.config,
            configVersion: slide.configVersion,
            ready: slide.ready,
            notes: slide.notes,
            imageId: slide.imageId,
            imageAlt: slide.imageAlt,
            imageDecorative: slide.imageDecorative,
            createdAt: slide.at,
            updatedAt: slide.at,
          })
          .run();
      }
    },

    copyTransaction(work) {
      // better-sqlite3 transactions are synchronous: no await inside.
      return db.transaction((tx) =>
        work({
          presentations: build(tx),
          images: createImageRepository(tx),
          memberships: createWorkspaceRepository(tx),
        }),
      );
    },

    bumpVersion(bump) {
      const conditions = [
        eq(presentations.id, bump.presentationId),
        eq(presentations.workspaceId, bump.workspaceId),
      ];
      if (bump.expectedVersion !== undefined) {
        conditions.push(eq(presentations.version, bump.expectedVersion));
      }
      return db
        .update(presentations)
        .set({
          version: sql`${presentations.version} + 1`,
          updatedAt: bump.at,
          updatedBy: bump.userId,
          ...(bump.title !== undefined ? { title: bump.title } : {}),
          ...(bump.titleSearch !== undefined ? { titleSearch: bump.titleSearch } : {}),
          ...(bump.archivedAt !== undefined ? { archivedAt: bump.archivedAt } : {}),
        })
        .where(and(...conditions))
        .run().changes;
    },

    findConflict(workspaceId, presentationId) {
      const row = db
        .select({
          currentVersion: presentations.version,
          updatedBy: users.displayName,
          updatedAt: presentations.updatedAt,
        })
        .from(presentations)
        .leftJoin(users, eq(users.id, presentations.updatedBy))
        .where(
          and(eq(presentations.workspaceId, workspaceId), eq(presentations.id, presentationId)),
        )
        .get();
      return row;
    },

    delete(workspaceId, presentationId) {
      db.delete(presentations)
        .where(
          and(eq(presentations.workspaceId, workspaceId), eq(presentations.id, presentationId)),
        )
        .run();
    },

    transaction(work) {
      // better-sqlite3 transactions are synchronous: no await inside.
      return db.transaction((tx) => work(build(tx)));
    },
  };
}

export function createPresentationRepository(db: Database): PresentationRepository {
  return build(db);
}
