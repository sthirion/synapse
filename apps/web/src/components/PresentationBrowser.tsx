import type { CopyPresentationResponse, PresentationSummary } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useListParams } from '../hooks/useListParams';
import { usePresent } from '../hooks/usePresent';
import {
  presentationsOf,
  usePresentationList,
  type PresentationPages,
} from '../hooks/usePresentationList';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { ApiRequestError } from '../services/api';
import {
  isPresentationGone,
  presentationErrorKey,
  type PresentationAction,
} from '../services/presentationErrors';
import {
  archivePresentation,
  createPresentation,
  duplicatePresentation,
  restorePresentation,
  type PresentationSort,
} from '../services/presentations';
import { endSessionWhenUnauthenticated } from '../services/session';
import type { CardAction } from './CardActions';
import { CopyPresentationDialog } from './CopyPresentationDialog';
import { DeletePresentationDialog } from './DeletePresentationDialog';
import { PresentationCard } from './PresentationCard';
import { RenamePresentationDialog } from './RenamePresentationDialog';
import { ActiveSessions } from './session/ActiveSessions';
import { PresentDialogs } from './session/PresentDialogs';
import { SessionError, SessionLoading } from './SessionStatus';

const LIBRARY_ACTIONS: readonly CardAction[] = ['rename', 'duplicate', 'copy', 'archive'];
const ARCHIVE_ACTIONS: readonly CardAction[] = ['restore', 'delete'];
const NO_ACTIONS: readonly CardAction[] = [];

interface Announcer {
  readonly status: (content: ReactNode) => void;
  readonly alert: (content: ReactNode) => void;
  readonly clear: () => void;
}

interface Announcement {
  readonly status: ReactNode;
  readonly alert: ReactNode;
}

const SILENT: Announcement = { status: '', alert: '' };

interface OpenDialog {
  readonly kind: 'rename' | 'copy' | 'delete';
  readonly target: PresentationSummary;
  readonly open: boolean;
  /** One per opening; keys the dialog so it starts clean. */
  readonly opening: number;
}

interface ContentProps {
  readonly archived: boolean;
  readonly announce: Announcer;
  readonly focusHeading: () => void;
}

function BrowserContent({ archived, announce, focusHeading }: ContentProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { workspace, can } = useWorkspace();
  const access = useWorkspaceAccess();
  const canEdit = can('content.edit');

  const params = useListParams(announce.clear);
  const { q, sort } = params;
  const { query, items } = usePresentationList(workspace.id, { archived, q, sort });

  const searchId = useId();
  const searchErrorId = useId();
  const sortId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [focusCardId, setFocusCardId] = useState<string | null>(null);
  const busyRef = useRef(new Set<string>());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const creatingRef = useRef(false);
  const [creating, setCreating] = useState(false);
  const loadingMoreRef = useRef(false);
  // Which list is shown now, for work that finishes after a search or sort change.
  const listKey = `${sort}:${q}`;
  const listKeyRef = useRef(listKey);
  useEffect(() => {
    listKeyRef.current = listKey;
  }, [listKey]);

  // The result count of a search is announced once its answer arrived; a new sort says nothing.
  const announcedQ = useRef('');
  const settled = query.data !== undefined && !query.isFetching && !query.isError;
  const count = items.length;
  useEffect(() => {
    if (q === '') {
      announcedQ.current = '';
      return;
    }
    if (q === announcedQ.current || !settled) return;
    announcedQ.current = q;
    announce.status(
      count === 0 ? t('presentations.list.noneFound') : t('presentations.list.found', { count }),
    );
  }, [q, settled, count, announce, t]);

  useEffect(() => {
    if (focusCardId === null) return;
    const link = listRef.current?.querySelector<HTMLElement>(
      `[data-presentation-id="${focusCardId}"] h2 a`,
    );
    if (!link) return;
    link.focus();
    setFocusCardId(null);
  }, [focusCardId, items]);

  function invalidateLists(workspaceId: string = workspace.id) {
    void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.presentations(workspaceId) });
  }

  /** Changes the loaded cards of this page at once; the invalidation then asks the server. */
  function editCards(change: (cards: PresentationSummary[]) => PresentationSummary[]) {
    queryClient.setQueriesData<PresentationPages>(
      {
        queryKey: QUERY_KEYS.presentations(workspace.id),
        predicate: (cached) =>
          (cached.queryKey[2] as { archived: boolean } | undefined)?.archived === archived,
      },
      (data) =>
        data && {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            presentations: change(page.presentations),
          })),
        },
    );
  }

  function removeCard(id: string) {
    editCards((cards) => cards.filter((card) => card.id !== id));
    invalidateLists();
  }

  function fail(error: unknown, action: PresentationAction) {
    if (error instanceof ApiRequestError) {
      endSessionWhenUnauthenticated(queryClient, error);
      access.report(error);
    }
    const key = presentationErrorKey(error, action);
    if (key) announce.alert(t(key));
    if (isPresentationGone(error)) {
      invalidateLists();
      // The card disappears with the refresh: the heading keeps the focus from getting lost.
      focusHeading();
    }
  }

  const presentation = usePresent({
    onAlert: (key) => (key ? announce.alert(t(key)) : announce.clear()),
    onGone: () => {
      invalidateLists();
      focusHeading();
    },
  });
  const canPresent = !archived && can('session.run');

  async function create() {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    announce.clear();
    try {
      const created = await createPresentation(workspace.id);
      queryClient.setQueryData(QUERY_KEYS.presentation(workspace.id, created.id), created);
      invalidateLists();
      void navigate(`/w/${workspace.id}/p/${encodeURIComponent(created.id)}`);
    } catch (error) {
      fail(error, 'create');
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function runOnCard(id: string, action: PresentationAction, run: () => Promise<void>) {
    if (busyRef.current.has(id)) return;
    busyRef.current.add(id);
    setBusyIds(new Set(busyRef.current));
    announce.clear();
    try {
      await run();
    } catch (error) {
      fail(error, action);
    } finally {
      busyRef.current.delete(id);
      setBusyIds(new Set(busyRef.current));
    }
  }

  function choose(
    action: CardAction,
    presentation: PresentationSummary,
    button: HTMLButtonElement,
  ) {
    const { id, title } = presentation;
    if (action === 'duplicate') {
      void runOnCard(id, 'duplicate', async () => {
        const copy = await duplicatePresentation(workspace.id, id);
        invalidateLists();
        announce.status(t('presentations.done.created', { title: copy.title }));
      });
    } else if (action === 'archive' || action === 'restore') {
      void runOnCard(id, action, async () => {
        await (action === 'archive' ? archivePresentation : restorePresentation)(workspace.id, id);
        removeCard(id);
        announce.status(
          t(action === 'archive' ? 'presentations.done.archived' : 'presentations.done.restored', {
            title,
          }),
        );
        focusHeading();
      });
    } else {
      announce.clear();
      openerRef.current = button;
      setDialog((current) => ({
        kind: action,
        target: presentation,
        open: true,
        opening: (current?.opening ?? 0) + 1,
      }));
    }
  }

  const closeDialog = () => setDialog((current) => current && { ...current, open: false });

  function handleCopied(response: CopyPresentationResponse, label: string) {
    invalidateLists(response.workspaceId);
    announce.status(
      <>
        {t('presentations.done.copied', { workspace: label })}{' '}
        <Link
          className="library-status__link"
          to={`/w/${encodeURIComponent(response.workspaceId)}/p/${encodeURIComponent(response.presentation.id)}`}
        >
          {t('presentations.done.openCopy')}
        </Link>
      </>,
    );
  }

  async function loadMore() {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    announce.clear();
    const before = new Set(items.map((item) => item.id));
    const result = await query.fetchNextPage();
    loadingMoreRef.current = false;
    // The answer belongs to a list that is no longer shown: leave the focus where it is.
    if (listKeyRef.current !== listKey) return;
    if (result.isError) {
      const key = presentationErrorKey(result.error, 'loadMore');
      if (key === 'presentationErrors.listChanged') {
        // The cursor is no longer accepted: start over from the first page.
        announce.status(t(key));
        focusHeading();
        await queryClient.resetQueries({
          queryKey: QUERY_KEYS.presentationList(workspace.id, { archived, q, sort }),
          exact: true,
        });
      } else if (key) {
        announce.alert(
          <span className="visually-hidden">{t('presentations.list.loadMoreError')}</span>,
        );
      }
      return;
    }
    const added = presentationsOf(result.data).find((item) => !before.has(item.id));
    if (added) setFocusCardId(added.id);
    else if (!result.hasNextPage) focusHeading();
  }

  const loadMoreKey = query.isFetchNextPageError
    ? presentationErrorKey(query.error, 'loadMore')
    : null;
  const listFailed =
    query.data === undefined && query.isError && presentationErrorKey(query.error, 'list') !== null;
  const actions = canEdit ? (archived ? ARCHIVE_ACTIONS : LIBRARY_ACTIONS) : NO_ACTIONS;

  function createButton(label: string) {
    return (
      <button
        type="button"
        className="button button--primary"
        aria-busy={creating ? 'true' : undefined}
        aria-disabled={creating ? 'true' : undefined}
        onClick={() => void create()}
      >
        {creating ? t('presentations.toolbar.creating') : label}
      </button>
    );
  }

  let body: ReactNode = null;
  if (query.isPending) {
    body = <SessionLoading message={t('presentations.list.loading')} />;
  } else if (listFailed) {
    body = (
      <SessionError
        message={t('presentations.list.loadError')}
        retryLabel={t('presentations.list.retry')}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (query.data && items.length === 0 && !query.hasNextPage) {
    if (q) {
      body = (
        <div className="library-empty">
          <p>{t('presentations.list.noMatch', { q })}</p>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => {
              params.clearSearch();
              searchRef.current?.focus();
            }}
          >
            {t('presentations.list.clearSearch')}
          </button>
        </div>
      );
    } else {
      body = (
        <div className="library-empty">
          <p>{t(archived ? 'presentations.list.archiveEmpty' : 'presentations.list.empty')}</p>
          {!archived && canEdit ? createButton(t('presentations.toolbar.createFirst')) : null}
        </div>
      );
    }
  } else if (query.data) {
    body = (
      <>
        <ul ref={listRef} className="presentation-list">
          {items.map((item) => (
            <PresentationCard
              key={item.id}
              workspaceId={workspace.id}
              presentation={item}
              archived={archived}
              actions={actions}
              busy={busyIds.has(item.id)}
              onChoose={choose}
              onPresent={
                canPresent ? (id, button) => void presentation.present(id, button) : undefined
              }
              presenting={presentation.presenting?.id === item.id ? presentation.presenting : null}
            />
          ))}
        </ul>
        {query.hasNextPage ? (
          <div className="library-more">
            <button
              type="button"
              className="button button--secondary"
              aria-busy={query.isFetchingNextPage ? 'true' : undefined}
              aria-disabled={query.isFetchingNextPage ? 'true' : undefined}
              onClick={() => void loadMore()}
            >
              {query.isFetchingNextPage
                ? t('presentations.list.loadingMore')
                : t('presentations.list.loadMore')}
            </button>
            {loadMoreKey && loadMoreKey !== 'presentationErrors.listChanged' ? (
              <p className="form__error">{t('presentations.list.loadMoreError')}</p>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }

  return (
    <>
      {!archived && canEdit ? (
        <div className="library-create">{createButton(t('presentations.toolbar.create'))}</div>
      ) : null}
      {archived ? null : <ActiveSessions />}
      <PresentDialogs
        shown={presentation.shown}
        openerRef={presentation.openerRef}
        onClose={presentation.close}
      />
      <div className="library sheet">
        <div className="library-toolbar">
          <div className="library-toolbar__field library-toolbar__search">
            <label htmlFor={searchId}>{t('presentations.toolbar.searchLabel')}</label>
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              autoComplete="off"
              value={params.text}
              onChange={(event) => params.setText(event.target.value)}
              aria-invalid={params.tooLong ? 'true' : undefined}
              aria-describedby={params.tooLong ? searchErrorId : undefined}
            />
            <p id={searchErrorId} aria-live="polite" className="form__error">
              {params.tooLong ? t('presentations.toolbar.searchTooLong') : ''}
            </p>
          </div>
          <div className="library-toolbar__field">
            <label htmlFor={sortId}>{t('presentations.toolbar.sortLabel')}</label>
            <select
              id={sortId}
              value={sort}
              onChange={(event) => params.changeSort(event.target.value as PresentationSort)}
            >
              <option value="updated">{t('presentations.toolbar.sortUpdated')}</option>
              <option value="created">{t('presentations.toolbar.sortCreated')}</option>
              <option value="title">{t('presentations.toolbar.sortTitle')}</option>
            </select>
          </div>
        </div>
        {body}
      </div>
      {canEdit && dialog?.kind === 'rename' ? (
        <RenamePresentationDialog
          key={dialog.opening}
          open={dialog.open}
          target={dialog.target}
          listVersion={items.find((item) => item.id === dialog.target.id)?.version}
          openerRef={openerRef}
          onClose={closeDialog}
          onRenamed={(renamed) => {
            editCards((cards) => cards.map((card) => (card.id === renamed.id ? renamed : card)));
            invalidateLists();
            announce.status(t('presentations.done.renamed'));
          }}
          onStale={invalidateLists}
          onGone={() => {
            invalidateLists();
            announce.alert(t('presentationErrors.notFound'));
            focusHeading();
          }}
        />
      ) : null}
      {canEdit && dialog?.kind === 'copy' ? (
        <CopyPresentationDialog
          key={dialog.opening}
          open={dialog.open}
          target={dialog.target}
          openerRef={openerRef}
          onClose={closeDialog}
          onCopied={handleCopied}
          onStale={() => invalidateLists()}
        />
      ) : null}
      {canEdit && dialog?.kind === 'delete' ? (
        <DeletePresentationDialog
          key={dialog.opening}
          open={dialog.open}
          target={dialog.target}
          openerRef={openerRef}
          onClose={closeDialog}
          onDeleted={(deleted) => {
            removeCard(deleted.id);
            announce.status(t('presentations.done.deleted', { title: deleted.title }));
            focusHeading();
          }}
          onRefused={(error) => {
            invalidateLists();
            const key = presentationErrorKey(error, 'delete');
            if (key) announce.alert(t(key));
            focusHeading();
          }}
        />
      ) : null}
    </>
  );
}

interface PresentationBrowserProps {
  readonly archived: boolean;
  readonly heading: string;
}

/** The heading, the announcement regions and the list of a library or archive page. */
export function PresentationBrowser({ archived, heading }: PresentationBrowserProps) {
  const access = useWorkspaceAccess();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [announcement, setAnnouncement] = useState<Announcement>(SILENT);
  const [focusRequests, setFocusRequests] = useState(0);
  const [announce] = useState<Announcer>(() => ({
    status: (content) => setAnnouncement({ status: content, alert: '' }),
    alert: (content) => setAnnouncement({ status: '', alert: content }),
    clear: () => setAnnouncement(SILENT),
  }));
  const focusHeading = useCallback(() => setFocusRequests((value) => value + 1), []);

  // A parent effect runs after a closing dialog returned focus to its (vanishing) opener.
  useHeadingFocus(headingRef, focusRequests);

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1}>
        {heading}
      </h1>
      <p role="status" className="form__status library-status">
        {announcement.status}
      </p>
      <div role="alert" className="form__error library-status">
        {announcement.alert}
      </div>
      {/* A new key drops open dialogs and typed values when the access changed. */}
      <BrowserContent
        key={access.epoch}
        archived={archived}
        announce={announce}
        focusHeading={focusHeading}
      />
    </>
  );
}

function useHeadingFocus(ref: RefObject<HTMLHeadingElement | null>, requests: number) {
  useEffect(() => {
    if (requests > 0) ref.current?.focus();
  }, [ref, requests]);
}
