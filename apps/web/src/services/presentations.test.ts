import { describe, expect, it } from 'vitest';
import { bodiesSentTo, installFetch, jsonResponse } from '../test/fetchMock';
import { NEW_ID, QUIZ_ID, summary } from '../test/presentationFixtures';
import { ApiRequestError } from './api';
import {
  archivePresentation,
  copyPresentation,
  createPresentation,
  deletePresentation,
  duplicatePresentation,
  fetchPresentation,
  fetchPresentations,
  renamePresentation,
  restorePresentation,
} from './presentations';

const BASE = '/api/workspaces/w%2F1/presentations';
const ONE = `${BASE}/p%3F1`;
const quiz = summary();
const detail = { ...quiz, slides: [] };
const one = () => jsonResponse(200, { presentation: quiz });

describe('presentation client functions', () => {
  it('lists with every parameter and encodes the workspace id', async () => {
    installFetch({
      [`GET ${BASE}?archived=true&q=a+b&sort=title&cursor=c%3D1`]: () =>
        jsonResponse(200, { presentations: [quiz], nextCursor: null }),
    });

    const page = await fetchPresentations('w/1', {
      archived: true,
      q: 'a b',
      sort: 'title',
      cursor: 'c=1',
    });

    expect(page.presentations).toEqual([quiz]);
  });

  it('creates and reads a presentation with its slides', async () => {
    const fetchMock = installFetch({
      [`POST ${BASE}`]: () => jsonResponse(201, { presentation: detail }),
      [`GET ${ONE}`]: () => jsonResponse(200, { presentation: detail }),
    });

    await expect(createPresentation('w/1')).resolves.toEqual(detail);
    await expect(fetchPresentation('w/1', 'p?1')).resolves.toEqual(detail);
    expect(bodiesSentTo(fetchMock, `POST ${BASE}`)).toEqual([{}]);
  });

  it('renames with If-Match', async () => {
    const fetchMock = installFetch({ [`PATCH ${ONE}`]: one });

    await expect(renamePresentation('w/1', 'p?1', 'New', 3)).resolves.toEqual(quiz);

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ 'If-Match': '3' });
    expect(bodiesSentTo(fetchMock, `PATCH ${ONE}`)).toEqual([{ title: 'New' }]);
  });

  it.each([
    ['archive', archivePresentation],
    ['restore', restorePresentation],
    ['duplicate', duplicatePresentation],
  ] as const)('posts %s without a body', async (path, run) => {
    const fetchMock = installFetch({ [`POST ${ONE}/${path}`]: one });

    await expect(run('w/1', 'p?1')).resolves.toEqual(quiz);

    expect(bodiesSentTo(fetchMock, `POST ${ONE}/${path}`)).toEqual([undefined]);
  });

  it('deletes', async () => {
    const fetchMock = installFetch({
      [`DELETE ${ONE}`]: () => new Response(null, { status: 204 }),
    });

    await deletePresentation('w/1', 'p?1');

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('copies to the target', async () => {
    const response = { presentation: summary({ id: NEW_ID }), workspaceId: QUIZ_ID };
    const fetchMock = installFetch({ [`POST ${ONE}/copy`]: () => jsonResponse(201, response) });

    await expect(copyPresentation('w/1', 'p?1', QUIZ_ID)).resolves.toEqual(response);

    expect(bodiesSentTo(fetchMock, `POST ${ONE}/copy`)).toEqual([{ targetWorkspaceId: QUIZ_ID }]);
  });

  it('throws on a 200 body that does not match the schema', async () => {
    installFetch({ [`POST ${ONE}/archive`]: () => jsonResponse(200, { presentation: {} }) });

    const failure = await archivePresentation('w/1', 'p?1').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(ApiRequestError);
  });
});
