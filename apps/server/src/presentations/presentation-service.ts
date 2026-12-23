import { randomUUID } from 'node:crypto';
import {
  LIBRARY_PAGE_SIZE,
  type ListPresentationsQuery,
  type PresentationDetail,
  type PresentationSummary,
  type SlideRegistry,
} from '@synapse/shared';
import { NotArchivedError, PresentationNotFoundError, ValidationError } from '../errors.js';
import { slideRegistry } from '../slides/registry.js';
import { decodeCursor, encodeCursor } from './library-cursor.js';
import type { PresentationRepository, PresentationRow } from './presentation-repository.js';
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
