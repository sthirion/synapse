import { randomUUID } from 'node:crypto';
import {
  LIBRARY_PAGE_SIZE,
  MAX_SLIDES_PER_PRESENTATION,
  type AddSlideRequest,
  type ListPresentationsQuery,
  type PresentationDetail,
  type PresentationSummary,
  type Slide,
  type SlideRegistry,
  type UpdateSlideRequest,
} from '@synapse/shared';
import { ZodError } from 'zod';
import {
  ImageNotFoundError,
  NotArchivedError,
  PresentationNotFoundError,
  SlideLimitReachedError,
  SlideNotFoundError,
  UnknownSlideTypeRequestError,
  ValidationError,
  toDetails,
} from '../errors.js';
import { slideRegistry } from '../slides/registry.js';
import { decodeCursor, encodeCursor } from './library-cursor.js';
import type {
  PresentationRepository,
  PresentationRow,
  SlideDbRow,
} from './presentation-repository.js';
import { escapeLike, toTitleSearch } from './presentation-text.js';
import { toSlide } from './slide-mapper.js';
import { assertPresentationLimit, versionedWrite } from './versioned-write.js';

export const DEFAULT_PRESENTATION_TITLE = 'Untitled presentation';
const FIRST_SLIDE_TYPE = 'content';

export interface PresentationServiceOptions {
  newId?: () => string;
  now?: () => Date;
  registry?: SlideRegistry;
}

export interface Caller {
  id: string;
}

export interface PresentationPage {
  presentations: PresentationSummary[];
  nextCursor: string | null;
}

export interface SlideMutation {
  slide: Slide;
  version: number;
}

export interface SnapshotSlide extends Omit<Slide, 'image'> {
  image: { id: string; width: number; height: number; alt: string; decorative: boolean } | null;
}

/** What the live engine reads: plain data of one version, no URLs. */
export interface PresentationSnapshot {
  presentationId: string;
  title: string;
  version: number;
  archivedAt: string | null;
  slides: SnapshotSlide[];
}

/** Ids are compared and stored in lowercase. */
const normalizeId = (id: string): string => id.toLowerCase();

function toSnapshotSlide(slide: Slide): SnapshotSlide {
  const { image, config, issues, ...rest } = slide;
  return {
    ...rest,
    config: structuredClone(config),
    issues: issues.map((issue) => ({ ...issue })),
    image: image
      ? {
          id: image.id,
          width: image.width,
          height: image.height,
          alt: image.alt,
          decorative: image.decorative,
        }
      : null,
  };
}

export function toPresentationSummary(row: PresentationRow): PresentationSummary {
  return {
    id: row.id,
    title: row.title,
    slideCount: row.slideCount,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy:
      row.updatedById !== null && row.updatedByName !== null
        ? { id: row.updatedById, displayName: row.updatedByName }
        : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  };
}

export class PresentationService {
  private readonly newId: () => string;
  private readonly now: () => Date;
  private readonly registry: SlideRegistry;

  constructor(
    private readonly repository: PresentationRepository,
    options: PresentationServiceOptions = {},
  ) {
    this.newId = options.newId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
    this.registry = options.registry ?? slideRegistry;
  }

  list(workspaceId: string, query: ListPresentationsQuery): PresentationPage {
    const { sort } = query;
    let after: { cursor: ReturnType<typeof decodeCursor>; titleSearch?: string } | undefined;
    if (query.cursor !== undefined) {
      const cursor = decodeCursor(query.cursor, sort);
      if (cursor.sort === 'title') {
        const titleSearch = this.repository.findTitleSearch(workspaceId, cursor.id);
        if (titleSearch === undefined) {
          throw new ValidationError([{ path: 'cursor', message: 'Cursor is invalid.' }]);
        }
        after = { cursor, titleSearch };
      } else {
        after = { cursor };
      }
    }
    const rows = this.repository.list({
      workspaceId,
      archived: query.archived,
      sort,
      escapedSearch: query.q === undefined ? undefined : escapeLike(toTitleSearch(query.q)),
      after,
      limit: LIBRARY_PAGE_SIZE + 1,
    });
    const page = rows.slice(0, LIBRARY_PAGE_SIZE);
    const last = page.at(-1);
    const hasMore = rows.length > LIBRARY_PAGE_SIZE;
    return {
      presentations: page.map(toPresentationSummary),
      nextCursor:
        hasMore && last
          ? encodeCursor(
              sort === 'title'
                ? { sort, id: last.id }
                : {
                    sort,
                    at: (sort === 'updated' ? last.updatedAt : last.createdAt).getTime(),
                    id: last.id,
                  },
            )
          : null,
    };
  }

  create(workspaceId: string, caller: Caller, title: string | undefined): PresentationDetail {
    const presentationId = this.newId();
    const at = this.now();
    const text = title ?? DEFAULT_PRESENTATION_TITLE;
    const definition = this.registry.get(FIRST_SLIDE_TYPE);
    if (!definition) throw new Error(`Slide type ${FIRST_SLIDE_TYPE} is not registered.`);
    const draft = this.registry.parseDraft(
      FIRST_SLIDE_TYPE,
      definition.configVersion,
      definition.defaultConfig(),
    );
    this.repository.transaction((tx) => {
      assertPresentationLimit(tx.count(workspaceId));
      tx.insert(
        {
          id: presentationId,
          workspaceId,
          title: text,
          titleSearch: toTitleSearch(text),
          userId: caller.id,
          at,
        },
        {
          id: this.newId(),
          type: FIRST_SLIDE_TYPE,
          config: draft.config,
          configVersion: draft.configVersion,
          ready: draft.ready,
        },
      );
    });
    return this.get(workspaceId, presentationId);
  }

  get(workspaceId: string, presentationId: string): PresentationDetail {
    const row = this.repository.find(workspaceId, presentationId);
    if (!row) throw new PresentationNotFoundError();
    return {
      ...toPresentationSummary(row),
      slides: this.repository
        .listSlides(presentationId)
        .map((slideRow) => toSlide(slideRow, workspaceId, this.registry)),
    };
  }

  rename(
    workspaceId: string,
    caller: Caller,
    presentationId: string,
    expectedVersion: number,
    title: string,
  ): PresentationSummary {
    versionedWrite(this.repository, {
      workspaceId,
      presentationId,
      expectedVersion,
      userId: caller.id,
      at: this.now(),
      title,
      titleSearch: toTitleSearch(title),
    });
    return this.summaryOf(workspaceId, presentationId);
  }

  archive(workspaceId: string, caller: Caller, presentationId: string): PresentationSummary {
    return this.setArchived(workspaceId, caller, presentationId, true);
  }

  restore(workspaceId: string, caller: Caller, presentationId: string): PresentationSummary {
    return this.setArchived(workspaceId, caller, presentationId, false);
  }

  /** The add route's type check, run before `If-Match` is read. */
  assertSlideType(type: string): void {
    if (!this.registry.get(type)) throw new UnknownSlideTypeRequestError();
  }

  addSlide(
    workspaceId: string,
    caller: Caller,
    presentationId: string,
    expectedVersion: number,
    request: AddSlideRequest,
  ): SlideMutation {
    const definition = this.registry.get(request.type);
    if (!definition) throw new UnknownSlideTypeRequestError();
    const draft = this.registry.parseDraft(
      request.type,
      definition.configVersion,
      definition.defaultConfig(),
    );
    const at = this.now();
    const slideId = this.newId();
    let slide!: Slide;
    const { version } = versionedWrite(
      this.repository,
      { workspaceId, presentationId, expectedVersion, userId: caller.id, at },
      (tx) => {
        const count = tx.countSlides(presentationId);
        const position = request.position ?? count;
        if (position > count) {
          throw new ValidationError([{ path: 'position', message: 'Position is past the end.' }]);
        }
        if (count >= MAX_SLIDES_PER_PRESENTATION) throw new SlideLimitReachedError();
        tx.shiftSlides(presentationId, position, 1);
        slide = this.insertSlide(tx, workspaceId, presentationId, at, {
          id: slideId,
          position,
          type: request.type,
          config: draft.config,
          configVersion: draft.configVersion,
          notes: '',
          imageId: null,
          imageAlt: '',
          imageDecorative: false,
          imageWidth: null,
          imageHeight: null,
        });
      },
    );
    return { slide, version };
  }

  updateSlide(
    workspaceId: string,
    caller: Caller,
    presentationId: string,
    expectedVersion: number,
    slideId: string,
    request: UpdateSlideRequest,
  ): SlideMutation {
    const at = this.now();
    let slide!: Slide;
    const { version } = versionedWrite(
      this.repository,
      { workspaceId, presentationId, expectedVersion, userId: caller.id, at },
      (tx) => {
        const row = tx.findSlide(presentationId, normalizeId(slideId));
        if (!row) throw new SlideNotFoundError();
        const imageId =
          request.imageId === undefined
            ? row.imageId
            : request.imageId === null
              ? null
              : normalizeId(request.imageId);
        const imageChanged = imageId !== row.imageId;
        const size = imageId === null ? undefined : tx.findImageSize(workspaceId, imageId);
        if (imageId !== null && !size) throw new ImageNotFoundError();
        const stored =
          request.config === undefined
            ? { config: row.config, configVersion: row.configVersion }
            : this.checkedConfig(row.type, request.config);
        const candidate: SlideDbRow = {
          ...row,
          ...stored,
          notes: request.notes ?? row.notes,
          imageId,
          imageAlt: request.imageAlt ?? (imageChanged ? '' : row.imageAlt),
          imageDecorative: request.imageDecorative ?? (imageChanged ? false : row.imageDecorative),
          imageWidth: size?.width ?? null,
          imageHeight: size?.height ?? null,
        };
        slide = toSlide(candidate, workspaceId, this.registry);
        tx.updateSlide(presentationId, row.id, {
          config: slide.config,
          configVersion: slide.configVersion,
          ready: slide.ready,
          notes: candidate.notes,
          imageId,
          imageAlt: candidate.imageAlt,
          imageDecorative: candidate.imageDecorative,
          at,
        });
      },
    );
    return { slide, version };
  }

  deleteSlide(
    workspaceId: string,
    caller: Caller,
    presentationId: string,
    expectedVersion: number,
    slideId: string,
  ): { version: number } {
    const { version } = versionedWrite(
      this.repository,
      { workspaceId, presentationId, expectedVersion, userId: caller.id, at: this.now() },
      (tx) => {
        const row = tx.findSlide(presentationId, normalizeId(slideId));
        if (!row) throw new SlideNotFoundError();
        tx.deleteSlide(presentationId, row.id);
        tx.shiftSlides(presentationId, row.position + 1, -1);
      },
    );
    return { version };
  }

  duplicateSlide(
    workspaceId: string,
    caller: Caller,
    presentationId: string,
    expectedVersion: number,
    slideId: string,
  ): SlideMutation {
    const at = this.now();
    const copyId = this.newId();
    let slide!: Slide;
    const { version } = versionedWrite(
      this.repository,
      { workspaceId, presentationId, expectedVersion, userId: caller.id, at },
      (tx) => {
        const source = tx.findSlide(presentationId, normalizeId(slideId));
        if (!source) throw new SlideNotFoundError();
        if (tx.countSlides(presentationId) >= MAX_SLIDES_PER_PRESENTATION) {
          throw new SlideLimitReachedError();
        }
        const position = source.position + 1;
        tx.shiftSlides(presentationId, position, 1);
        slide = this.insertSlide(tx, workspaceId, presentationId, at, {
          ...source,
          id: copyId,
          position,
        });
      },
    );
    return { slide, version };
  }

  /** Ids compare lowercased, like the schema's repeat check; stored ids are lowercase. */
  reorderSlides(
    workspaceId: string,
    caller: Caller,
    presentationId: string,
    expectedVersion: number,
    slideIds: string[],
  ): { version: number } {
    const { version } = versionedWrite(
      this.repository,
      { workspaceId, presentationId, expectedVersion, userId: caller.id, at: this.now() },
      (tx) => {
        const stored = new Set(tx.listSlides(presentationId).map((row) => row.id));
        const wanted = slideIds.map(normalizeId);
        if (wanted.length !== stored.size || !wanted.every((id) => stored.has(id))) {
          throw new ValidationError([
            { path: 'slideIds', message: 'Must list every slide of the presentation once.' },
          ]);
        }
        wanted.forEach((id, position) => tx.setSlidePosition(presentationId, id, position));
      },
    );
    return { version };
  }

  /**
   * Plain, workspace-scoped data of one version for the live engine, read in one transaction. It
   * checks no permission and throws what the mapper throws for an unreadable stored slide.
   */
  snapshot(workspaceId: string, presentationId: string): PresentationSnapshot {
    return this.repository.transaction((tx) => {
      const row = tx.find(workspaceId, presentationId);
      if (!row) throw new PresentationNotFoundError();
      const slides = tx
        .listSlides(presentationId)
        .map((slideRow) => toSnapshotSlide(toSlide(slideRow, workspaceId, this.registry)));
      return {
        presentationId: row.id,
        title: row.title,
        version: row.version,
        archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
        slides,
      };
    });
  }

  private insertSlide(
    tx: PresentationRepository,
    workspaceId: string,
    presentationId: string,
    at: Date,
    row: SlideDbRow,
  ): Slide {
    const slide = toSlide(row, workspaceId, this.registry);
    tx.insertSlide(presentationId, {
      id: row.id,
      position: row.position,
      type: row.type,
      config: slide.config,
      configVersion: slide.configVersion,
      ready: slide.ready,
      notes: row.notes,
      imageId: row.imageId,
      imageAlt: row.imageAlt,
      imageDecorative: row.imageDecorative,
      at,
    });
    return slide;
  }

  /** A config the draft schema refuses is `validation_failed` with `config.`-prefixed paths. */
  private checkedConfig(type: string, config: unknown): { config: unknown; configVersion: number } {
    const currentVersion = this.registry.get(type)?.configVersion ?? 1;
    try {
      const draft = this.registry.parseDraft(type, currentVersion, config);
      return { config: draft.config, configVersion: draft.configVersion };
    } catch (error) {
      if (!(error instanceof ZodError)) throw error;
      throw new ValidationError(
        toDetails(error).map(({ path, message }) => ({
          path: path === '' ? 'config' : `config.${path}`,
          message,
        })),
      );
    }
  }

  /** Only an archived presentation can be deleted; its slides go with it. */
  remove(workspaceId: string, presentationId: string): void {
    this.repository.transaction((tx) => {
      const row = tx.find(workspaceId, presentationId);
      if (!row) throw new PresentationNotFoundError();
      if (row.archivedAt === null) throw new NotArchivedError();
      tx.delete(workspaceId, presentationId);
    });
  }

  private summaryOf(workspaceId: string, presentationId: string): PresentationSummary {
    const row = this.repository.find(workspaceId, presentationId);
    if (!row) throw new PresentationNotFoundError();
    return toPresentationSummary(row);
  }

  /** Idempotent: the state it asks for already holds, so nothing is written. */
  private setArchived(
    workspaceId: string,
    caller: Caller,
    presentationId: string,
    archived: boolean,
  ): PresentationSummary {
    return this.repository.transaction((tx) => {
      const row = tx.find(workspaceId, presentationId);
      if (!row) throw new PresentationNotFoundError();
      if ((row.archivedAt !== null) === archived) return toPresentationSummary(row);
      const at = this.now();
      tx.bumpVersion({
        workspaceId,
        presentationId,
        userId: caller.id,
        at,
        archivedAt: archived ? at : null,
      });
      const updated = tx.find(workspaceId, presentationId);
      if (!updated) throw new PresentationNotFoundError();
      return toPresentationSummary(updated);
    });
  }
}
