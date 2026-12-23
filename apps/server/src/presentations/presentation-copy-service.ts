import { randomUUID } from 'node:crypto';
import { can, type PresentationSummary } from '@synapse/shared';
import {
  ForbiddenError,
  ImageNotFoundError,
  PresentationNotFoundError,
  PreparedCopyStaleError,
  RateLimitedError,
  WorkspaceNotFoundError,
} from '../errors.js';
import type { ImageService, PreparedCopy } from '../images/image-service.js';
import type { Logger } from '../logger.js';
import type { WorkspaceRepository } from '../workspaces/workspace-repository.js';
import type { PresentationCopyLimiter } from './presentation-copy-limiter.js';
import type {
  CopySlideRow,
  NewSlideRow,
  PresentationRepository,
} from './presentation-repository.js';
import { toPresentationSummary } from './presentation-service.js';
import { duplicateTitle, toTitleSearch } from './presentation-text.js';
import { assertPresentationLimit } from './versioned-write.js';

export interface CopyContext {
  requestId: string;
  userId: string;
}

export interface PresentationCopyServiceOptions {
  repository: PresentationRepository;
  workspaces: Pick<WorkspaceRepository, 'findMembership'>;
  images: Pick<ImageService, 'prepareCopy' | 'insertPrepared'>;
  /** Absent: no rate limit (tests). */
  limiter?: PresentationCopyLimiter | undefined;
  logger: Logger;
  newId?: () => string;
  now?: () => Date;
}

interface SourceRead {
  title: string;
  settings: unknown;
  slides: CopySlideRow[];
}

interface Written {
  summary: PresentationSummary;
  imagesCopied: number;
  imagesReused: number;
}

/** A source image that vanished after the read, or a prepared copy that went stale. */
const isRetryable = (error: unknown): boolean =>
  error instanceof PreparedCopyStaleError || error instanceof ImageNotFoundError;

/** Duplicates a presentation in its workspace and copies it to another workspace. */
export class PresentationCopyService {
  private readonly repository: PresentationRepository;
  private readonly workspaces: Pick<WorkspaceRepository, 'findMembership'>;
  private readonly images: Pick<ImageService, 'prepareCopy' | 'insertPrepared'>;
  private readonly limiter: PresentationCopyLimiter | undefined;
  private readonly logger: Logger;
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(options: PresentationCopyServiceOptions) {
    this.repository = options.repository;
    this.workspaces = options.workspaces;
    this.images = options.images;
    this.limiter = options.limiter;
    this.logger = options.logger;
    this.newId = options.newId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * One synchronous transaction: the source is read, the request counted by the limiter, the limit
   * checked and the copy inserted, so the duplicate matches the source at one version. Images are
   * shared, so no file is written.
   */
  duplicate(
    context: CopyContext,
    workspaceId: string,
    presentationId: string,
  ): PresentationSummary {
    const newPresentationId = this.newId();
    const summary = this.repository.transaction((tx) => {
      const source = this.readSource(tx, workspaceId, presentationId);
      this.countRequest(context);
      assertPresentationLimit(tx.count(workspaceId));
      const at = this.now();
      const title = duplicateTitle(source.title);
      tx.insertCopy(
        {
          id: newPresentationId,
          workspaceId,
          title,
          titleSearch: toTitleSearch(title),
          userId: context.userId,
          at,
          settings: source.settings,
        },
        this.slideRows(source.slides, at, (imageId) => imageId),
      );
      return this.summaryOf(tx, workspaceId, newPresentationId);
    });
    this.logger.info('presentation_duplicated', {
      requestId: context.requestId,
      userId: context.userId,
      workspaceId,
      sourcePresentationId: presentationId,
      presentationId: summary.id,
    });
    return summary;
  }

  /**
   * Copies to a workspace where the caller may edit. Order: target check, source read, limiter,
   * limit, `prepareCopy`, one write transaction (target recheck, recount, `insertPrepared`, rows),
   * then `release()` after a commit or `discard()` after a rollback. A stale or missing image is
   * retried once; the same failure twice is an unexpected error (`500`). Nothing here takes an
   * abort signal, so a client that disconnects does not stop it half way.
   */
  async copy(
    context: CopyContext,
    workspaceId: string,
    presentationId: string,
    targetWorkspaceId: string,
  ): Promise<{ presentation: PresentationSummary; workspaceId: string }> {
    const target = this.checkTarget(this.workspaces, targetWorkspaceId, context.userId);
    let counted = false;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const written = await this.attemptCopy(
          context,
          workspaceId,
          presentationId,
          target,
          !counted,
          () => {
            counted = true;
          },
        );
        this.logger.info('presentation_copied', {
          requestId: context.requestId,
          userId: context.userId,
          workspaceId,
          sourcePresentationId: presentationId,
          presentationId: written.summary.id,
          targetWorkspaceId: target,
          imagesCopied: written.imagesCopied,
          imagesReused: written.imagesReused,
        });
        return { presentation: written.summary, workspaceId: target };
      } catch (error) {
        if (!isRetryable(error)) throw error;
        // A plain error: an `ImageNotFoundError` here would leak as `404 image_not_found`.
        if (attempt >= 2) throw new Error('The presentation copy failed twice.', { cause: error });
      }
    }
  }

  private async attemptCopy(
    context: CopyContext,
    workspaceId: string,
    presentationId: string,
    target: string,
    mustCount: boolean,
    markCounted: () => void,
  ): Promise<Written> {
    const source = this.repository.transaction((tx) => {
      const read = this.readSource(tx, workspaceId, presentationId);
      if (mustCount) {
        this.countRequest(context);
        markCounted();
      }
      assertPresentationLimit(tx.count(target));
      return read;
    });

    const imageIds = [
      ...new Set(source.slides.flatMap((slide) => (slide.imageId === null ? [] : [slide.imageId]))),
    ];
    const prepared =
      imageIds.length === 0
        ? undefined
        : await this.images.prepareCopy(workspaceId, imageIds, target, context.userId);

    let written: Written;
    try {
      written = this.write(context, source, target, prepared);
    } catch (error) {
      if (prepared) await this.cleanUp(context, workspaceId, target, () => prepared.discard());
      throw error;
    }
    if (prepared) await this.cleanUp(context, workspaceId, target, () => prepared.release());
    return written;
  }

  /** Step 4: one synchronous transaction across the three tables. */
  private write(
    context: CopyContext,
    source: SourceRead,
    target: string,
    prepared: PreparedCopy | undefined,
  ): Written {
    const presentationId = this.newId();
    return this.repository.copyTransaction((tx) => {
      this.checkTarget(tx.memberships, target, context.userId);
      assertPresentationLimit(tx.presentations.count(target));
      const idMap: ReadonlyMap<string, string> = prepared
        ? this.images.insertPrepared(tx.images, prepared)
        : new Map<string, string>();
      const at = this.now();
      tx.presentations.insertCopy(
        {
          id: presentationId,
          workspaceId: target,
          title: source.title,
          titleSearch: toTitleSearch(source.title),
          userId: context.userId,
          at,
          settings: source.settings,
        },
        this.slideRows(source.slides, at, (imageId) => {
          const mapped = idMap.get(imageId);
          if (mapped === undefined) throw new Error('A copied slide has no mapped image.');
          return mapped;
        }),
      );
      const copied =
        prepared?.newRows.filter((row) => idMap.get(row.sourceImageId) === row.id).length ?? 0;
      return {
        summary: this.summaryOf(tx.presentations, target, presentationId),
        imagesCopied: copied,
        imagesReused: idMap.size - copied,
      };
    });
  }

  /**
   * The target is read as given, like the guard reads the path id: no membership and an unknown
   * workspace are one answer, a role that cannot edit is `403`.
   */
  private checkTarget(
    memberships: Pick<WorkspaceRepository, 'findMembership'>,
    targetWorkspaceId: string,
    userId: string,
  ): string {
    const membership = memberships.findMembership(targetWorkspaceId, userId);
    if (!membership) throw new WorkspaceNotFoundError();
    if (!can(membership.role, 'content.edit', membership.kind)) throw new ForbiddenError();
    return membership.id;
  }

  private readSource(
    tx: PresentationRepository,
    workspaceId: string,
    presentationId: string,
  ): SourceRead {
    const row = tx.findForCopy(workspaceId, presentationId);
    if (!row) throw new PresentationNotFoundError();
    return { ...row, slides: tx.listSlidesForCopy(presentationId) };
  }

  private countRequest(context: CopyContext): void {
    try {
      this.limiter?.count(context.userId);
    } catch (error) {
      if (error instanceof RateLimitedError) {
        this.logger.info('presentation_copy_limited', {
          requestId: context.requestId,
          userId: context.userId,
        });
      }
      throw error;
    }
  }

  private slideRows(
    rows: readonly CopySlideRow[],
    at: Date,
    mapImage: (imageId: string) => string,
  ): NewSlideRow[] {
    return rows.map((row) => ({
      ...row,
      id: this.newId(),
      imageId: row.imageId === null ? null : mapImage(row.imageId),
      at,
    }));
  }

  private summaryOf(
    tx: PresentationRepository,
    workspaceId: string,
    presentationId: string,
  ): PresentationSummary {
    const row = tx.find(workspaceId, presentationId);
    if (!row) throw new PresentationNotFoundError();
    return toPresentationSummary(row);
  }

  /** The answer does not depend on it: a file that stays is a stray the image cleanup removes. */
  private async cleanUp(
    context: CopyContext,
    workspaceId: string,
    targetWorkspaceId: string,
    work: () => Promise<void>,
  ): Promise<void> {
    try {
      await work();
    } catch {
      this.logger.warn('presentation_copy_cleanup_failed', {
        requestId: context.requestId,
        workspaceId,
        targetWorkspaceId,
      });
    }
  }
}
