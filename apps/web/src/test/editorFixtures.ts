import type { PresentationDetail, Slide } from '@synapse/shared';
import { vi, type Mock } from 'vitest';
import { jsonResponse, meResponseBody, apiErrorResponse } from './fetchMock';
import { summary, QUIZ_ID } from './presentationFixtures';
import { ACME_ID, workspace } from './workspaceFixtures';

export const SLIDE_A = '55555555-5555-4555-8555-55555555555a';
export const SLIDE_B = '55555555-5555-4555-8555-55555555555b';
export const SLIDE_C = '55555555-5555-4555-8555-55555555555c';
export const NEW_SLIDE = '55555555-5555-4555-8555-555555555599';
export const IMAGE_ID = '66666666-6666-4666-8666-666666666661';
export const NEW_IMAGE_ID = '66666666-6666-4666-8666-666666666662';

export const EDITOR_BASE = `/api/workspaces/${ACME_ID}/presentations/${QUIZ_ID}`;
export const START_VERSION = 41;

export const imagePath = (id: string) => `/api/workspaces/${ACME_ID}/images/${id}`;

export function image(id = IMAGE_ID, overrides: Partial<NonNullable<Slide['image']>> = {}) {
  return {
    id,
    url: imagePath(id),
    width: 100,
    height: 50,
    alt: '',
    decorative: false,
    ...overrides,
  };
}

export function slide(id: string, overrides: Partial<Slide> = {}): Slide {
  return {
    id,
    position: 0,
    type: 'content',
    configVersion: 1,
    config: { title: `Slide ${id.slice(-1).toUpperCase()}`, body: '' },
    ready: true,
    issues: [],
    notes: '',
    image: null,
    ...overrides,
  };
}

export function presentation(
  slides: Slide[] = [slide(SLIDE_A), slide(SLIDE_B), slide(SLIDE_C)],
  overrides: Partial<PresentationDetail> = {},
): PresentationDetail {
  const positioned = slides.map((item, position) => ({ ...item, position }));
  return {
    ...summary({ version: START_VERSION, slideCount: slides.length }),
    slides: positioned,
    ...overrides,
  };
}

export interface Call {
  readonly method: string;
  /** The path below the presentation, `''` for the presentation itself; `/images` for an upload. */
  readonly path: string;
  readonly ifMatch: string | undefined;
  readonly body: unknown;
  readonly init: RequestInit | undefined;
}

type Reply = () => Response | Promise<Response>;

/** A response the test releases when it wants to. */
export function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { reply: () => promise, resolve };
}

/**
 * A small stand-in for the presentation routes: it keeps the slides, counts the version and logs
 * every write. `next(...)` replaces the answers of the following writes, in order.
 */
export function fakeEditorApi(
  initial: PresentationDetail = presentation(),
  { role = 'editor' }: { role?: 'editor' | 'viewer' } = {},
) {
  let version = initial.version;
  let title = initial.title;
  let added = 0;
  const slides = new Map(initial.slides.map((item) => [item.id, item]));
  const calls: Call[] = [];
  const queued: Reply[] = [];

  function saved(id: string, change: Partial<Slide> = {}): Response {
    const next = { ...(slides.get(id) ?? slide(id)), ...change };
    slides.set(id, next);
    version += 1;
    return jsonResponse(200, { slide: next, version });
  }

  function respond(method: string, path: string, body: unknown): Response {
    const [, first, id, action] = path.split('/');
    const fields = (body ?? {}) as Record<string, unknown>;
    if (method === 'PATCH' && path === '') {
      title = String(fields.title);
      version += 1;
      return jsonResponse(200, { presentation: summary({ title, version }) });
    }
    if (first === 'slide-order' || method === 'DELETE') {
      version += 1;
      return jsonResponse(200, { version });
    }
    if (method === 'POST' && first === 'slides') {
      added += 1;
      const newId = added === 1 ? NEW_SLIDE : NEW_SLIDE.replace(/99$/, `9${added}`);
      const source = action === 'duplicate' ? slides.get(id as string) : undefined;
      const position = source ? source.position + 1 : Number(fields.position);
      return saved(newId, { ...(source ?? slide(newId, { config: {} })), id: newId, position });
    }
    if (method === 'PATCH') {
      const current = slides.get(id as string) ?? slide(id as string);
      const { imageId, imageAlt, imageDecorative, config, notes } = fields;
      let nextImage = current.image;
      if (imageId !== undefined) nextImage = imageId === null ? null : image(imageId as string);
      if (nextImage && imageAlt !== undefined) {
        nextImage = { ...nextImage, alt: String(imageAlt).trim() };
      }
      if (nextImage && imageDecorative !== undefined) {
        nextImage = { ...nextImage, decorative: Boolean(imageDecorative) };
      }
      return saved(id as string, {
        image: nextImage,
        ...(config ? { config: config as Slide['config'] } : {}),
        ...(notes !== undefined ? { notes: String(notes) } : {}),
      });
    }
    return apiErrorResponse(404, 'not_found');
  }

  let detail: Reply = () => jsonResponse(200, { presentation: initial });
  let upload: Reply = () =>
    jsonResponse(201, {
      image: { id: NEW_IMAGE_ID, url: imagePath(NEW_IMAGE_ID), width: 10, height: 10 },
    });

  const fetchMock: Mock<typeof fetch> = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === '/api/me') return jsonResponse(200, meResponseBody('Ada'));
    if (url === `/api/workspaces/${ACME_ID}`) {
      return jsonResponse(200, { workspace: workspace({ role }) });
    }
    if (url === '/api/workspaces') {
      return jsonResponse(200, { workspaces: [workspace({ role })] });
    }
    if (url.startsWith(`/api/workspaces/${ACME_ID}/presentations?`)) {
      return jsonResponse(200, { presentations: [], nextCursor: null });
    }
    if (url === EDITOR_BASE && method === 'GET') return detail();
    // Uploads go to the workspace, every other write below the presentation.
    const isUpload = url === `/api/workspaces/${ACME_ID}/images`;
    if (!isUpload && !url.startsWith(EDITOR_BASE)) {
      throw new Error(`Unexpected request: ${method} ${url}`);
    }
    const path = isUpload ? '/images' : url.slice(EDITOR_BASE.length);
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as unknown)
        : (init?.body ?? undefined);
    calls.push({
      method,
      path,
      body,
      init,
      ifMatch: (init?.headers as Record<string, string>)['If-Match'],
    });
    if (isUpload) return upload();
    const reply = queued.shift();
    return reply ? reply() : respond(method, path, body);
  });
  vi.stubGlobal('fetch', fetchMock);

  return {
    fetchMock,
    calls,
    /** `"METHOD path"` of every write, in order. */
    sent: () => calls.map((call) => `${call.method} ${call.path}`),
    next: (...replies: Reply[]) => queued.push(...replies),
    detail: (reply: Reply) => {
      detail = reply;
    },
    upload: (reply: Reply) => {
      upload = reply;
    },
  };
}
