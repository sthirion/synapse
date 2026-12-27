import {
  versionConflictMeta,
  type PresentationDetail,
  type Slide,
  type UpdateSlideRequest,
  type VersionConflictMeta,
} from '@synapse/shared';
import type { FieldRules, SlideEditorModule } from '../slides/defineSlideEditor';
import { ApiRequestError } from './api';
import {
  altTooLong,
  notesTooLong,
  overLimitPaths,
  textOf,
  titleProblem,
  toEditorSlide,
  type EditorSlide,
} from './editorModel';
import { fieldValues, ownValue, topField } from './fieldPaths';
import { fileProblem, uploadProblem, type UploadProblem } from './imageUpload';
import { presentationErrorKey, isPresentationGone } from './presentationErrors';
import { renamePresentation } from './presentations';
import { isUnauthenticated } from './session';
import {
  addSlide,
  deleteSlide,
  duplicateSlide,
  reorderSlides,
  updateSlide,
  uploadImage,
} from './slides';
import type { MessageKey } from './validation';
import { isAccessChange } from './workspaces';

export const DEBOUNCE_MS = 800;
/** Waits between retries, in seconds; the last one repeats. */
export const RETRY_STEPS = [1, 2, 4, 8, 16, 30] as const;

/** The dirty-map key of the presentation title; every other key is a slide id. */
const PRESENTATION = '';

export type TextField = 'title' | 'config' | 'notes' | 'imageAlt';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'retrying' | 'held' | 'notSaved';

export type Stop =
  | { readonly kind: 'conflict'; readonly meta: VersionConflictMeta }
  | { readonly kind: 'session' | 'access' | 'gone' }
  | { readonly kind: 'failed'; readonly titleError: MessageKey | null };

export type UnsavedText = UnsavedPlace &
  (
    | { readonly field: 'title' | 'slideTitle' | 'body' | 'notes' | 'imageAlt' }
    | {
        /** A config text the slide type declares. */
        readonly field: 'config';
        readonly path: string;
        /** 1-based position in its list; `null` outside a list. */
        readonly item: number | null;
        readonly label: MessageKey;
      }
  );

interface UnsavedPlace {
  /** Absent for the presentation title, like `slide`. */
  readonly slideId?: string;
  /** 1-based slide number; for a deleted slide, the one it has on the server. */
  readonly slide?: number;
  /** The host deleted the slide, so its number may also belong to a remaining one. */
  readonly deleted?: true;
  readonly value: string;
}

export interface EditorSnapshot {
  readonly title: string;
  readonly slides: readonly EditorSlide[];
  readonly status: SaveStatus;
  readonly stop: Stop | null;
  readonly pending: boolean;
  readonly adding: boolean;
  readonly duplicating: ReadonlySet<string>;
  readonly limitReached: boolean;
  readonly uploading: boolean;
  readonly uploadError: (UploadProblem & { readonly slideId: string }) | null;
}

export interface EditorStoreOptions {
  readonly workspaceId: string;
  readonly presentationId: string;
  /** The declared config fields of a slide type, with the limits of its texts. */
  readonly configLimits: (type: string) => FieldRules;
  /** The unsaved labels of a slide type whose `title` is not called a title. */
  readonly titleLabels?: (type: string) => SlideEditorModule['titleLabels'];
  /** A `401`, `403 forbidden` or `404 workspace_not_found` answer. */
  readonly onAccessError: (error: ApiRequestError) => void;
  /** A request answered after the editor was left. */
  readonly onLateAnswer: () => void;
}

interface Answer {
  readonly version: number;
  readonly slide?: Slide;
  readonly title?: string;
}

type Op = {
  /** Built when the request is first sent; a retry sends the same one. `null`: nothing to send. */
  request?: () => Promise<Answer>;
  /** The order a reorder sent. */
  sentIds?: string[];
} & (
  | { readonly kind: 'rename'; title: string }
  | {
      readonly kind: 'patch';
      readonly slideId: string;
      body: UpdateSlideRequest;
      readonly text: boolean;
      /** The number of the last config change that `body.config` can hold. */
      configChange?: number;
    }
  | {
      readonly kind: 'add';
      readonly slideType: string;
      readonly anchor: string | null;
      readonly resolve: (id: string | null) => void;
    }
  | {
      readonly kind: 'duplicate';
      readonly slideId: string;
      readonly resolve: (id: string | null) => void;
    }
  | { readonly kind: 'delete'; readonly slideId: string }
  | { readonly kind: 'reorder' }
);

interface Dirty {
  readonly fields: Set<TextField>;
  due: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

interface Server {
  version: number;
  title: string;
  order: string[];
  slides: Map<string, Slide>;
}

/** `config` with one field as `source` has it, absent when `source` lacks it. */
function withFieldOf(
  config: EditorSlide['config'],
  source: EditorSlide['config'],
  name: string,
): EditorSlide['config'] {
  if (Object.hasOwn(source, name)) return { ...config, [name]: ownValue(source, name) };
  return Object.fromEntries(Object.entries(config).filter(([key]) => key !== name));
}

/**
 * The editor's state and its save queue: local changes show at once, requests go out one at a time
 * in the order the host made them, each with the latest known version.
 */
export class EditorStore {
  private readonly options: EditorStoreOptions;
  private server!: Server;
  private title = '';
  private order: string[] = [];
  private slides = new Map<string, EditorSlide>();
  private dirty = new Map<string, Dirty>();
  private ops: Op[] = [];
  private stop: Stop | null = null;
  private inFlight = false;
  private retryStep = 0;
  private retryTimer?: ReturnType<typeof setTimeout> | undefined;
  private retrying = false;
  private savedOnce = false;
  private limitReached = false;
  private focused: string | null = null;
  /** Config paths the server refused, by slide id. */
  private refused = new Map<string, readonly string[]>();
  private configChanges = 0;
  /** The number of the last change of each top-level config field, by `{slideId}:{name}`. */
  private changedAt = new Map<string, number>();
  private uploading = false;
  private uploadError: EditorSnapshot['uploadError'] = null;
  /** Changes on Reload and when the editor is left: earlier answers are ignored. */
  private generation = 0;
  private listeners = new Set<() => void>();
  private snapshot!: EditorSnapshot;

  constructor(detail: PresentationDetail, options: EditorStoreOptions) {
    this.options = options;
    this.load(detail);
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): EditorSnapshot => this.snapshot;

  // Text changes (debounced).

  setTitle(value: string): void {
    this.title = value;
    this.schedule(PRESENTATION, 'title');
  }

  setConfig(slideId: string, name: string, value: unknown): void {
    const slide = this.slides.get(slideId);
    if (!slide) return;
    this.patchLocal(slideId, { config: { ...slide.config, [name]: value } });
    this.configChanges += 1;
    this.changedAt.set(`${slideId}:${name}`, this.configChanges);
    const refused = this.refused.get(slideId);
    if (refused) {
      this.refused.set(
        slideId,
        refused.filter((path) => topField(path) !== name),
      );
    }
    this.schedule(slideId, 'config');
  }

  setNotes(slideId: string, notes: string): void {
    this.patchLocal(slideId, { notes });
    this.schedule(slideId, 'notes');
  }

  setImageAlt(slideId: string, imageAlt: string): void {
    this.patchLocal(slideId, { imageAlt });
    this.schedule(slideId, 'imageAlt');
  }

  /** Field keys: `title`, or `{slideId}:config.{path}`, `{slideId}:notes`, `{slideId}:imageAlt`. */
  focus(key: string): void {
    this.focused = key;
  }

  /** A field that loses focus with nothing unsent takes the server's value. */
  blur(key: string): void {
    this.focused = null;
    if (key === 'title') {
      if (titleProblem(this.title) === 'required') {
        this.dropDirty(PRESENTATION);
        const queued = this.ops.findLast((op) => op.kind === 'rename');
        this.title = queued ? queued.title : this.server.title;
      } else if (!this.titlePending()) {
        this.title = this.server.title;
      }
    } else {
      const [slideId = '', field = ''] = key.split(':');
      const server = this.server.slides.get(slideId);
      const slide = this.slides.get(slideId);
      if (server && slide) {
        const from = toEditorSlide(server);
        if (field === 'notes' && !this.fieldPending(slideId, 'notes')) {
          this.patchLocal(slideId, { notes: from.notes });
        } else if (
          field === 'imageAlt' &&
          !this.fieldPending(slideId, 'imageAlt') &&
          // Until the new image is saved, the server's alt text belongs to the old one.
          !this.queued(slideId, 'imageId')
        ) {
          this.patchLocal(slideId, { imageAlt: from.imageAlt });
        } else if (field.startsWith('config.') && !this.fieldPending(slideId, 'config')) {
          const name = topField(field.slice('config.'.length));
          this.patchLocal(slideId, { config: withFieldOf(slide.config, from.config, name) });
        }
      }
    }
    this.emit();
  }

  // Immediate changes and structural operations.

  setDecorative(slideId: string, imageDecorative: boolean): void {
    this.flushDirty();
    this.patchLocal(slideId, { imageDecorative });
    this.ops.push({ kind: 'patch', slideId, body: { imageDecorative }, text: false });
    this.commit();
  }

  removeImage(slideId: string): void {
    this.changeImage(slideId, null);
  }

  add(slideType: string, anchor: string | null): Promise<string | null> {
    this.flushDirty();
    return new Promise((resolve) => {
      this.ops.push({ kind: 'add', slideType, anchor, resolve });
      this.commit();
    });
  }

  duplicate(slideId: string): Promise<string | null> {
    this.flushDirty();
    return new Promise((resolve) => {
      this.ops.push({ kind: 'duplicate', slideId, resolve });
      this.commit();
    });
  }

  remove(slideId: string): void {
    // A Reload may have taken the slide away while its delete was being confirmed.
    if (!this.slides.has(slideId)) return;
    this.flushDirty();
    this.dropDirty(slideId);
    this.slides.delete(slideId);
    this.order = this.order.filter((id) => id !== slideId);
    this.limitReached = false;
    this.ops.push({ kind: 'delete', slideId });
    this.commit();
  }

  /** Moves a slide to the given index; returns `false` when nothing moved. */
  move(slideId: string, to: number): boolean {
    const from = this.order.indexOf(slideId);
    if (from < 0 || to < 0 || to >= this.order.length || from === to) return false;
    this.flushDirty();
    const order = [...this.order];
    order.splice(from, 1);
    order.splice(to, 0, slideId);
    this.order = order;
    const last = this.ops.at(-1);
    // Consecutive reorders are one: the ids are read when the request is sent.
    if (last?.kind !== 'reorder' || last.request) this.ops.push({ kind: 'reorder' });
    this.commit();
    return true;
  }

  // Queue control.

  /** Sends pending debounced edits now. */
  flush(): void {
    this.flushDirty();
    this.commit();
  }

  /** The browser is back online: a waiting retry is sent at once. */
  online(): void {
    if (this.retryTimer === undefined) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.pump();
  }

  /** Replaces the queue and the local state with a freshly read presentation. */
  reload(detail: PresentationDetail): void {
    this.cancel();
    this.load(detail);
    this.emit();
  }

  /** Drops waiting requests and timers. */
  dispose(): void {
    this.cancel();
  }

  async upload(slideId: string, file: File): Promise<void> {
    if (this.uploading) return;
    const refused = fileProblem(file);
    this.uploadError = refused ? { ...refused, slideId } : null;
    if (refused) return this.emit();
    this.uploading = true;
    this.emit();
    const generation = this.generation;
    const { workspaceId } = this.options;
    try {
      const image = await uploadImage(workspaceId, file);
      if (generation !== this.generation) return;
      this.uploading = false;
      const slide = this.slides.get(slideId);
      if (slide && slide.image?.id !== image.id) {
        this.changeImage(slideId, { id: image.id, url: image.url });
      } else {
        this.emit();
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.uploading = false;
      if (error instanceof ApiRequestError && (isUnauthenticated(error) || isAccessChange(error))) {
        this.options.onAccessError(error);
      } else {
        this.uploadError = { ...uploadProblem(error), slideId };
      }
      this.emit();
    }
  }

  /** The config of a slide in the server's last answer. */
  savedConfig(slideId: string): Readonly<Record<string, unknown>> | undefined {
    return this.server.slides.get(slideId)?.config;
  }

  /** The config paths the server refused and the host has not changed since. */
  refusedPaths(slideId: string): readonly string[] {
    return this.refused.get(slideId) ?? [];
  }

  /** Every text the server does not have yet, for the conflict and failure notices. */
  unsavedTexts(): UnsavedText[] {
    const texts: UnsavedText[] = [];
    if (this.titlePending() && this.title !== this.server.title) {
      texts.push({ field: 'title', value: this.title });
    }
    const slideIds = new Set([...this.order, ...this.server.order]);
    for (const slideId of slideIds) {
      const server = this.server.slides.get(slideId);
      const slide = this.slides.get(slideId) ?? this.queuedValues(slideId);
      if (!slide) continue;
      const index = this.order.indexOf(slideId);
      const number = (index >= 0 ? index : this.server.order.indexOf(slideId)) + 1;
      const saved = server ? toEditorSlide(server) : undefined;
      const place = {
        slideId,
        slide: number,
        ...(index < 0 ? ({ deleted: true } as const) : {}),
      };
      const add = (
        field: Exclude<UnsavedText['field'], 'config'>,
        value: string,
        before: string,
      ) => {
        if (value !== before) texts.push({ field, ...place, value });
      };
      if (this.fieldPending(slideId, 'config')) {
        const titleLabels = this.options.titleLabels?.(slide.type);
        const title = textOf(slide.config.title);
        if (!titleLabels) add('slideTitle', title, textOf(saved?.config.title));
        else if (title !== textOf(saved?.config.title)) {
          const label = index < 0 ? titleLabels.deletedLabel : titleLabels.unsavedLabel;
          texts.push({ field: 'config', path: 'title', item: null, label, ...place, value: title });
        }
        add('body', textOf(slide.config.body), textOf(saved?.config.body));
        for (const [pattern, rule] of Object.entries(this.options.configLimits(slide.type))) {
          if (rule === null || typeof rule === 'number') continue;
          const label = index < 0 ? rule.deletedLabel : rule.unsavedLabel;
          for (const found of fieldValues(pattern, slide.config, saved?.config)) {
            const { path, item, value } = found;
            if (typeof value !== 'string') continue;
            // A text the server does not have at all is listed only when it says something.
            if (typeof found.saved === 'string' ? value === found.saved : !value.trim()) continue;
            texts.push({ field: 'config', path, item, label, ...place, value });
          }
        }
      }
      if (this.fieldPending(slideId, 'notes')) add('notes', slide.notes, saved?.notes ?? '');
      if (this.fieldPending(slideId, 'imageAlt')) {
        add('imageAlt', slide.imageAlt, saved?.imageAlt ?? '');
      }
    }
    return texts;
  }

  // Internals.

  private load(detail: PresentationDetail): void {
    this.server = {
      version: detail.version,
      title: detail.title,
      order: detail.slides.map((slide) => slide.id),
      slides: new Map(detail.slides.map((slide) => [slide.id, slide])),
    };
    this.title = detail.title;
    this.order = [...this.server.order];
    this.slides = new Map(detail.slides.map((slide) => [slide.id, toEditorSlide(slide)]));
    this.savedOnce = false;
    this.limitReached = false;
    this.uploadError = null;
    this.refused.clear();
    this.changedAt.clear();
  }

  private cancel(): void {
    this.generation += 1;
    for (const entry of this.dirty.values()) clearTimeout(entry.timer);
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.dirty.clear();
    this.ops = [];
    this.stop = null;
    this.inFlight = false;
    this.retrying = false;
    this.retryStep = 0;
    this.uploading = false;
    this.focused = null;
  }

  private patchLocal(slideId: string, change: Partial<EditorSlide>): void {
    const slide = this.slides.get(slideId);
    if (slide) this.slides.set(slideId, { ...slide, ...change });
  }

  private changeImage(slideId: string, image: EditorSlide['image']): void {
    this.flushDirty();
    // The server resets both on an image change, and so does the editor.
    this.patchLocal(slideId, { image, imageAlt: '', imageDecorative: false });
    const entry = this.dirty.get(slideId);
    entry?.fields.delete('imageAlt');
    if (entry && entry.fields.size === 0) this.dropDirty(slideId);
    this.ops.push({ kind: 'patch', slideId, body: { imageId: image?.id ?? null }, text: false });
    this.commit();
  }

  private schedule(target: string, field: TextField): void {
    const entry = this.dirty.get(target) ?? { fields: new Set<TextField>(), due: false };
    this.dirty.set(target, entry);
    entry.fields.add(field);
    entry.due = false;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.due = true;
      this.sendDue();
    }, DEBOUNCE_MS);
    this.emit();
  }

  /** Due edits go out in the order their targets were first edited. */
  private sendDue(): void {
    for (const [target, entry] of [...this.dirty]) {
      if (entry.due) this.flushTarget(target);
      else if ([...entry.fields].some((field) => this.sendable(target, field))) break;
    }
    this.commit();
  }

  private flushDirty(): void {
    for (const [target, entry] of [...this.dirty]) {
      clearTimeout(entry.timer);
      entry.due = true;
      this.flushTarget(target);
    }
  }

  private dropDirty(target: string): void {
    clearTimeout(this.dirty.get(target)?.timer);
    this.dirty.delete(target);
  }

  /** `false` for a value over its limit (or an empty presentation title): it is held. */
  private sendable(target: string, field: TextField): boolean {
    if (field === 'title') return titleProblem(this.title) === null;
    const slide = this.slides.get(target);
    if (!slide) return false;
    if (field === 'notes') return !notesTooLong(slide.notes);
    if (field === 'imageAlt') return !altTooLong(slide.imageAlt);
    return overLimitPaths(slide.config, this.options.configLimits(slide.type)).size === 0;
  }

  /** Queues the valid fields of one target; held fields stay dirty. */
  private flushTarget(target: string): void {
    const entry = this.dirty.get(target);
    if (!entry) return;
    const fields = [...entry.fields].filter((field) => this.sendable(target, field));
    for (const field of fields) entry.fields.delete(field);
    if (entry.fields.size === 0) this.dirty.delete(target);
    if (fields.length === 0) return;
    if (target === PRESENTATION) {
      this.enqueueRename(this.title.trim());
      return;
    }
    const slide = this.slides.get(target) as EditorSlide;
    const body: UpdateSlideRequest = {};
    if (fields.includes('config'))
      body.config = { ...slide.config } as UpdateSlideRequest['config'];
    if (fields.includes('notes')) body.notes = slide.notes;
    if (fields.includes('imageAlt')) body.imageAlt = slide.imageAlt;
    this.enqueuePatch(target, body);
  }

  /** The unsent text operation a later edit can join: nothing structural may lie between. */
  private mergeTarget(matches: (op: Op) => boolean): Op | undefined {
    for (let index = this.ops.length - 1; index >= 0; index -= 1) {
      const op = this.ops[index] as Op;
      if (op.request || !(op.kind === 'rename' || (op.kind === 'patch' && op.text)))
        return undefined;
      if (matches(op)) return op;
    }
    return undefined;
  }

  private enqueueRename(title: string): void {
    const op = this.mergeTarget((candidate) => candidate.kind === 'rename');
    if (op?.kind === 'rename') op.title = title;
    else this.ops.push({ kind: 'rename', title });
  }

  private enqueuePatch(slideId: string, body: UpdateSlideRequest): void {
    const op = this.mergeTarget(
      (candidate) => candidate.kind === 'patch' && candidate.slideId === slideId,
    );
    const change = body.config === undefined ? {} : { configChange: this.configChanges };
    if (op?.kind === 'patch') {
      op.body = { ...op.body, ...body };
      Object.assign(op, change);
    } else this.ops.push({ kind: 'patch', slideId, body, text: true, ...change });
  }

  /** Remembers the refused config fields, except those changed since the request was built. */
  private refuse(op: Op, error: ApiRequestError): void {
    if (op.kind !== 'patch' || op.body.config === undefined) return;
    if (error.status !== 400 || error.code !== 'validation_failed') return;
    const paths = (error.details ?? [])
      .filter(({ path }) => path.startsWith('config.'))
      .map(({ path }) => path.slice('config.'.length))
      .filter(
        (path) =>
          (this.changedAt.get(`${op.slideId}:${topField(path)}`) ?? 0) <= (op.configChange ?? 0),
      );
    this.refused.set(op.slideId, paths);
  }

  private commit(): void {
    this.pump();
    this.emit();
  }

  private prepare(op: Op): (() => Promise<Answer>) | null {
    const { workspaceId, presentationId } = this.options;
    const version = this.server.version;
    switch (op.kind) {
      case 'rename':
        return () => renamePresentation(workspaceId, presentationId, op.title, version);
      case 'patch':
        return () => updateSlide(workspaceId, presentationId, op.slideId, op.body, version);
      case 'add': {
        const at = op.anchor === null ? -1 : this.server.order.indexOf(op.anchor);
        const position = at >= 0 ? at + 1 : this.server.order.length;
        const body = { type: op.slideType, position };
        return () => addSlide(workspaceId, presentationId, body, version);
      }
      case 'duplicate':
        return () => duplicateSlide(workspaceId, presentationId, op.slideId, version);
      case 'delete':
        return () => deleteSlide(workspaceId, presentationId, op.slideId, version);
      case 'reorder': {
        const kept = this.order.filter((id) => this.server.slides.has(id));
        const ids = [...kept, ...this.server.order.filter((id) => !kept.includes(id))];
        if (ids.every((id, index) => id === this.server.order[index])) return null;
        op.sentIds = ids;
        return () => reorderSlides(workspaceId, presentationId, ids, version);
      }
    }
  }

  private pump(): void {
    if (this.stop || this.inFlight || this.retryTimer !== undefined) return;
    for (let op = this.ops[0]; op; op = this.ops[0]) {
      op.request ??= this.prepare(op) ?? undefined;
      if (op.request) {
        void this.send(op, op.request);
        return;
      }
      this.ops.shift();
    }
  }

  private async send(op: Op, request: () => Promise<Answer>): Promise<void> {
    this.inFlight = true;
    const generation = this.generation;
    let answer: Answer;
    try {
      answer = await request();
    } catch (error) {
      if (generation !== this.generation) return;
      this.inFlight = false;
      this.fail(op, error);
      this.emit();
      return;
    }
    if (generation !== this.generation) {
      this.options.onLateAnswer();
      return;
    }
    this.inFlight = false;
    this.retrying = false;
    this.retryStep = 0;
    this.savedOnce = true;
    this.ops.shift();
    this.apply(op, answer);
    this.commit();
  }

  private apply(op: Op, answer: Answer): void {
    this.server.version = answer.version;
    switch (op.kind) {
      case 'rename':
        this.server.title = answer.title as string;
        if (!this.titlePending() && this.focused !== 'title') this.title = this.server.title;
        break;
      case 'patch': {
        const slide = answer.slide as Slide;
        this.server.slides.set(slide.id, slide);
        this.merge(slide);
        break;
      }
      case 'add':
      case 'duplicate': {
        const slide = answer.slide as Slide;
        this.server.slides.set(slide.id, slide);
        this.server.order.splice(slide.position, 0, slide.id);
        const anchor = op.kind === 'add' ? op.anchor : op.slideId;
        const at = anchor === null ? -1 : this.order.indexOf(anchor);
        this.order = this.order.toSpliced(at >= 0 ? at + 1 : this.order.length, 0, slide.id);
        this.slides.set(slide.id, toEditorSlide(slide));
        this.limitReached = false;
        op.resolve(slide.id);
        break;
      }
      case 'delete':
        this.server.slides.delete(op.slideId);
        this.server.order = this.server.order.filter((id) => id !== op.slideId);
        break;
      case 'reorder':
        this.server.order = [...(op.sentIds as string[])];
        break;
    }
  }

  /** Server values, except where a local change is not acknowledged yet or the field has focus. */
  private merge(slide: Slide): void {
    const local = this.slides.get(slide.id);
    if (!local) return;
    const server = toEditorSlide(slide);
    let config = local.config;
    if (!this.fieldPending(slide.id, 'config')) {
      const focusPrefix = `${slide.id}:config.`;
      const name = this.focused?.startsWith(focusPrefix)
        ? this.focused.slice(focusPrefix.length)
        : null;
      config =
        name === null ? server.config : withFieldOf(server.config, local.config, topField(name));
    }
    const keeps = (field: 'notes' | 'imageAlt') =>
      this.fieldPending(slide.id, field) || this.focused === `${slide.id}:${field}`;
    const imagePending = this.queued(slide.id, 'imageId');
    this.slides.set(slide.id, {
      id: local.id,
      type: server.type,
      configVersion: server.configVersion,
      ready: server.ready,
      issues: server.issues,
      config,
      notes: keeps('notes') ? local.notes : server.notes,
      image: imagePending ? local.image : server.image,
      imageAlt: imagePending || keeps('imageAlt') ? local.imageAlt : server.imageAlt,
      imageDecorative:
        imagePending || this.queued(slide.id, 'imageDecorative')
          ? local.imageDecorative
          : server.imageDecorative,
    });
  }

  private queued(slideId: string, field: keyof UpdateSlideRequest): boolean {
    return this.ops.some(
      (op) => op.kind === 'patch' && op.slideId === slideId && op.body[field] !== undefined,
    );
  }

  private fieldPending(slideId: string, field: 'config' | 'notes' | 'imageAlt'): boolean {
    return (this.dirty.get(slideId)?.fields.has(field) ?? false) || this.queued(slideId, field);
  }

  private titlePending(): boolean {
    return this.dirty.has(PRESENTATION) || this.ops.some((op) => op.kind === 'rename');
  }

  /** The unsent text of a slide deleted locally, so it can still be shown. */
  private queuedValues(slideId: string): EditorSlide | undefined {
    const server = this.server.slides.get(slideId);
    if (!server) return undefined;
    let slide = toEditorSlide(server);
    for (const op of this.ops) {
      if (op.kind !== 'patch' || op.slideId !== slideId) continue;
      const { config, notes, imageAlt } = op.body;
      if (config !== undefined) slide = { ...slide, config: config as EditorSlide['config'] };
      if (notes !== undefined) slide = { ...slide, notes };
      if (imageAlt !== undefined) slide = { ...slide, imageAlt };
    }
    return slide;
  }

  private fail(op: Op, error: unknown): void {
    // `fetch` rejects with a `TypeError`; a bad body throws something else and is not retried.
    if (error instanceof TypeError) return this.retry(null);
    if (!(error instanceof ApiRequestError)) return this.halt({ kind: 'failed', titleError: null });
    if (error.status === 429 || error.status >= 500) return this.retry(error.retryAfterSeconds);
    this.retrying = false;
    // As `unknown`: the guard's false branch would otherwise narrow `error` to `never`.
    if (isUnauthenticated(error) || isAccessChange(error as unknown)) {
      this.halt({ kind: isUnauthenticated(error) ? 'session' : 'access' });
      this.options.onAccessError(error);
      return;
    }
    if (isPresentationGone(error)) return this.halt({ kind: 'gone' });
    if (error.status === 409 && error.code === 'version_conflict') {
      const meta = versionConflictMeta.safeParse(error.details?.[0]?.meta);
      if (meta.success) return this.halt({ kind: 'conflict', meta: meta.data });
    }
    if (
      error.status === 409 &&
      error.code === 'slide_limit_reached' &&
      (op.kind === 'add' || op.kind === 'duplicate')
    ) {
      // The server changed nothing: drop the operation and go on with the same version.
      this.ops.shift();
      this.limitReached = true;
      op.resolve(null);
      this.pump();
      return;
    }
    this.refuse(op, error);
    const titleError =
      op.kind === 'rename' &&
      (error.code === 'validation_failed' || error.code === 'version_required')
        ? presentationErrorKey(error, 'rename')
        : null;
    this.halt({ kind: 'failed', titleError });
  }

  private halt(stop: Stop): void {
    this.retrying = false;
    this.stop = stop;
  }

  private retry(retryAfterSeconds: number | null): void {
    const step = RETRY_STEPS[Math.min(this.retryStep, RETRY_STEPS.length - 1)] as number;
    this.retryStep += 1;
    this.retrying = true;
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined;
        this.pump();
        this.emit();
      },
      Math.max(step, retryAfterSeconds ?? 0) * 1000,
    );
  }

  private status(): SaveStatus {
    if (this.stop) return 'notSaved';
    if (this.retrying) return 'retrying';
    for (const [target, entry] of this.dirty) {
      if ([...entry.fields].some((field) => !this.sendable(target, field))) return 'held';
    }
    if (this.ops.length > 0) return 'saving';
    return this.savedOnce && this.dirty.size === 0 ? 'saved' : 'idle';
  }

  private buildSnapshot(): EditorSnapshot {
    return {
      title: this.title,
      slides: this.order.map((id) => this.slides.get(id) as EditorSlide),
      status: this.status(),
      stop: this.stop,
      pending: this.dirty.size > 0 || this.ops.length > 0,
      adding: this.ops.some((op) => op.kind === 'add'),
      duplicating: new Set(this.ops.flatMap((op) => (op.kind === 'duplicate' ? [op.slideId] : []))),
      limitReached: this.limitReached,
      uploading: this.uploading,
      uploadError: this.uploadError,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of [...this.listeners]) listener();
  }
}
