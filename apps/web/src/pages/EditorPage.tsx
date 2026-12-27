import { MAX_SLIDES_PER_PRESENTATION, type PresentationDetail } from '@synapse/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ConflictDialog } from '../components/editor/ConflictDialog';
import { LeaveGuard } from '../components/editor/LeaveGuard';
import { SlideEditor } from '../components/editor/SlideEditor';
import { SlideList } from '../components/editor/SlideList';
import { SlidePreview } from '../components/editor/SlidePreview';
import { UnsavedTexts } from '../components/editor/UnsavedTexts';
import { PresentButton } from '../components/session/PresentButton';
import { PresentDialogs } from '../components/session/PresentDialogs';
import { SessionError, SessionLoading } from '../components/SessionStatus';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePresent } from '../hooks/usePresent';
import { useSaveQueue } from '../hooks/useSaveQueue';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { ApiRequestError } from '../services/api';
import { titleProblem } from '../services/editorModel';
import type { SaveStatus } from '../services/editorStore';
import { isPresentationGone } from '../services/presentationErrors';
import { fetchPresentation } from '../services/presentations';
import { endSessionWhenUnauthenticated } from '../services/session';
import type { MessageKey } from '../services/validation';
import { waitUntilSaved } from '../services/waitUntilSaved';
import { slideEditors } from '../slides/registry';

export const EDITING_QUERY = '(min-width: 768px)';

const STATUS = {
  saving: 'editor.status.saving',
  saved: 'editor.status.saved',
  retrying: 'editor.status.retrying',
  held: 'editor.status.held',
  notSaved: 'editor.status.notSaved',
} as const satisfies Record<Exclude<SaveStatus, 'idle'>, string>;

/** `/w/:workspaceId/p/:presentationId`: another presentation starts clean. */
export function EditorPage() {
  const { workspaceId = '', presentationId = '' } = useParams();
  return (
    <EditorLoader
      key={`${workspaceId}/${presentationId}`}
      workspaceId={workspaceId}
      presentationId={presentationId}
    />
  );
}

interface Ids {
  readonly workspaceId: string;
  readonly presentationId: string;
}

/** Reads the presentation once per visit; from then on the editor's own state is shown. */
function EditorLoader({ workspaceId, presentationId }: Ids) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { report } = useWorkspaceAccess();
  const [initial, setInitial] = useState<PresentationDetail | null>(null);
  const query = useQuery({
    queryKey: QUERY_KEYS.presentation(workspaceId, presentationId),
    queryFn: ({ signal }) => fetchPresentation(workspaceId, presentationId, signal),
    enabled: initial === null,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: 'always',
  });
  // Only an answer that arrived after mounting: cached data may carry an old version.
  if (initial === null && query.isFetchedAfterMount && query.isSuccess) setInitial(query.data);

  const { error } = query;
  useEffect(() => {
    if (!(error instanceof ApiRequestError)) return;
    endSessionWhenUnauthenticated(queryClient, error);
    report(error);
  }, [error, queryClient, report]);

  // The library shows the slide count and the edit time, so its lists are read again after leaving.
  useEffect(
    () => () =>
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.presentations(workspaceId) }),
    [queryClient, workspaceId],
  );

  if (initial) return <Editor workspaceId={workspaceId} initial={initial} />;
  if (query.isError && !query.isFetching) {
    if (isPresentationGone(error)) return <PresentationNotFound workspaceId={workspaceId} />;
    return (
      <SessionError
        message={t('editor.load.error')}
        retryLabel={t('editor.load.retry')}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return <Loading />;
}

function Loading() {
  const { t } = useTranslation();
  useDocumentTitle(t('editor.load.documentTitle'));
  return <SessionLoading message={t('editor.load.loading')} />;
}

function PresentationNotFound({ workspaceId }: { readonly workspaceId: string }) {
  const { t } = useTranslation();
  useDocumentTitle(t('editor.notFound.documentTitle'));
  return (
    <>
      <h1>{t('editor.notFound.heading')}</h1>
      <Link to={`/w/${workspaceId}`}>{t('editor.back')}</Link>
    </>
  );
}

interface FocusRequest {
  readonly key: string;
  /** Used when the first target is disabled. */
  readonly fallback?: string;
}

interface EditorProps {
  readonly workspaceId: string;
  readonly initial: PresentationDetail;
}

function Editor({ workspaceId, initial }: EditorProps) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const { can } = useWorkspace();
  const { report } = useWorkspaceAccess();
  const canEdit = can('content.edit');
  const wide = useMediaQuery(EDITING_QUERY);
  const editable = canEdit && wide;
  const { store, state } = useSaveQueue(workspaceId, initial);
  const { slides, stop, title } = state;

  // By id from the start, so reordering does not move the selection to another slide.
  // `?slide=` names the first selection; an unknown id falls back to the first slide below.
  const [searchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(
    () => searchParams.get('slide') ?? initial.slides[0]?.id ?? null,
  );
  const [presentError, setPresentError] = useState<MessageKey | null>(null);
  const presentation = usePresent({ onAlert: setPresentError });
  const selected = slides.find((slide) => slide.id === selectedId) ?? slides[0];
  const module = selected ? slideEditors.get(selected.type) : undefined;
  const [announcement, setAnnouncement] = useState({ count: 0, text: '' });
  const [deleting, setDeleting] = useState<{ id: string; number: number } | null>(null);
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const [archived, setArchived] = useState(initial.archivedAt !== null);
  const [reloading, setReloading] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  // Grows with each Reload: the panel then drops what it kept beside the config.
  const [reloads, setReloads] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  useEffect(() => {
    if (!focusRequest) return;
    const find = (key: string) =>
      rootRef.current?.querySelector<HTMLButtonElement>(`[data-focus="${key}"]`);
    let target = find(focusRequest.key);
    if (target?.disabled && focusRequest.fallback) target = find(focusRequest.fallback);
    target?.focus();
  }, [focusRequest]);

  const heading = title.trim() || t('editor.untitled');
  useDocumentTitle(t('editor.documentTitle', { title: heading }));

  useEffect(() => {
    if (!editable) store.flush();
  }, [editable, store]);

  /** Selects and focuses a new slide, unless the host has moved on to something else meanwhile. */
  function reveal(slideId: string, trigger: Element | null) {
    const active = document.activeElement;
    if (active !== trigger && active !== document.body) return;
    setSelectedId(slideId);
    setFocusRequest({ key: `slide:${slideId}` });
  }

  function selectAndFocus(slideId: string) {
    setSelectedId(slideId);
    setFocusRequest({ key: `slide:${slideId}` });
  }

  function add(type: string, trigger: HTMLButtonElement) {
    void store.add(type, selected?.id ?? null).then((added) => {
      if (added) reveal(added, trigger);
    });
  }

  function duplicate(slideId: string) {
    const trigger = document.activeElement;
    void store.duplicate(slideId).then((copy) => {
      if (copy) reveal(copy, trigger);
    });
  }

  function moved(from: number, to: number) {
    const text = t('editor.list.moved', { from: from + 1, to: to + 1, count: slides.length });
    setAnnouncement((previous) => ({ count: previous.count + 1, text }));
  }

  function move(slideId: string, direction: 'up' | 'down') {
    const from = slides.findIndex((slide) => slide.id === slideId);
    const to = direction === 'up' ? from - 1 : from + 1;
    if (!store.move(slideId, to)) return;
    moved(from, to);
    const other = direction === 'up' ? 'down' : 'up';
    setFocusRequest({ key: `${direction}:${slideId}`, fallback: `${other}:${slideId}` });
  }

  function drop(slideId: string, from: number, to: number) {
    if (!store.move(slideId, to)) return;
    moved(from, to);
    setFocusRequest({ key: `handle:${slideId}` });
  }

  function confirmDelete() {
    if (!deleting) return;
    const index = slides.findIndex((slide) => slide.id === deleting.id);
    const next = slides[index + 1] ?? slides[index - 1];
    setDeleting(null);
    store.remove(deleting.id);
    setSelectedId(next?.id ?? null);
    setFocusRequest({ key: next ? `slide:${next.id}` : 'add' });
  }

  async function reload() {
    setReloading(true);
    setReloadFailed(false);
    const keep = selected?.id;
    try {
      const detail = await fetchPresentation(workspaceId, initial.id);
      queryClient.setQueryData(QUERY_KEYS.presentation(workspaceId, initial.id), detail);
      store.reload(detail);
      setReloads((count) => count + 1);
      // An open delete confirmation refers to the replaced slide list.
      setDeleting(null);
      setArchived(detail.archivedAt !== null);
      const next = detail.slides.find((slide) => slide.id === keep) ?? detail.slides[0];
      setSelectedId(next?.id ?? null);
      setFocusRequest({ key: next ? `slide:${next.id}` : 'add' });
    } catch (error) {
      if (error instanceof ApiRequestError) {
        endSessionWhenUnauthenticated(queryClient, error);
        report(error);
      }
      setReloadFailed(true);
    } finally {
      setReloading(false);
    }
  }

  const problem = titleProblem(title);
  const titleError =
    problem === 'required'
      ? t('editor.title.required')
      : problem === 'tooLong'
        ? t('editor.title.tooLong')
        : stop?.kind === 'failed' && stop.titleError
          ? t(stop.titleError)
          : null;

  return (
    <div className="editor" ref={rootRef}>
      <div className="editor__bar">
        <Link className="editor__back" to={`/w/${workspaceId}`}>
          {t('editor.back')}
        </Link>
        <h1 className={editable ? 'visually-hidden' : 'editor__heading'}>{heading}</h1>
        {editable ? (
          <div className="editor__title">
            <label htmlFor={`${id}-title`}>{t('editor.title.label')}</label>
            <input
              id={`${id}-title`}
              type="text"
              value={title}
              aria-invalid={titleError !== null}
              aria-describedby={titleError ? `${id}-title-error` : undefined}
              onChange={(event) => store.setTitle(event.target.value)}
              onFocus={() => store.focus('title')}
              onBlur={() => store.blur('title')}
            />
            {titleError ? (
              <p id={`${id}-title-error`} role="alert" className="form__error">
                {titleError}
              </p>
            ) : null}
          </div>
        ) : null}
        {editable ? (
          <p role="status" className="editor__status">
            {state.status === 'idle' ? '' : t(STATUS[state.status])}
          </p>
        ) : null}
        {can('session.run') ? (
          <PresentButton
            presenting={presentation.presenting}
            onPresent={(button) => {
              const { pending, uploading, stop } = store.getSnapshot();
              void presentation.present(
                initial.id,
                button,
                pending || uploading || stop ? () => waitUntilSaved(store) : undefined,
              );
            }}
          />
        ) : null}
      </div>

      {presentError ? (
        <p role="alert" className="form__error">
          {t(presentError)}
        </p>
      ) : null}
      <PresentDialogs
        shown={presentation.shown}
        openerRef={presentation.openerRef}
        onClose={presentation.close}
        onSelectSlide={selectAndFocus}
      />
      {archived ? <p>{t('editor.archived')}</p> : null}
      {editable ? null : (
        <p>{canEdit ? t('editor.readOnly.narrow') : t('editor.readOnly.viewer')}</p>
      )}
      {state.limitReached ? (
        <p role="alert" className="form__error">
          {t('editor.limit', { max: MAX_SLIDES_PER_PRESENTATION })}
        </p>
      ) : null}
      {stop?.kind === 'gone' ? (
        <div role="alert" className="editor__alert">
          <p>{t('editor.gone')}</p>
          <Link to={`/w/${workspaceId}`}>{t('editor.back')}</Link>
        </div>
      ) : null}
      {stop?.kind === 'failed' ? (
        <div className="editor__alert">
          <p role="alert" className="form__error">
            {t('editor.failed')}
          </p>
          {state.pending ? <UnsavedTexts texts={store.unsavedTexts()} /> : null}
          {reloadFailed ? (
            <p role="alert" className="form__error">
              {t('editor.load.error')}
            </p>
          ) : null}
          <button
            type="button"
            className="button button--primary"
            aria-disabled={reloading ? 'true' : undefined}
            onClick={() => {
              if (!reloading) void reload();
            }}
          >
            {t('editor.reload')}
          </button>
        </div>
      ) : null}
      <p role="status" className="visually-hidden">
        {/* A new node per move, so the same sentence twice in a row is read twice. */}
        <span key={announcement.count}>{announcement.text}</span>
      </p>

      <div className="editor__columns">
        <SlideList
          slides={slides}
          selectedId={selected?.id ?? null}
          editable={editable}
          adding={state.adding}
          duplicating={state.duplicating}
          onSelect={setSelectedId}
          onAdd={add}
          onDuplicate={duplicate}
          onDelete={(slideId, button) => {
            deleteButton.current = button;
            setDeleting({
              id: slideId,
              number: slides.findIndex((slide) => slide.id === slideId) + 1,
            });
          }}
          onMove={move}
          onDrop={drop}
        />
        {selected ? (
          <>
            <div className="editor__main">
              {editable ? (
                <SlideEditor
                  key={`${selected.id}:${reloads}`}
                  store={store}
                  slide={selected}
                  module={module}
                  uploading={state.uploading}
                  uploadError={state.uploadError}
                />
              ) : (
                <>
                  {module ? null : <p>{t('editor.unsupportedType')}</p>}
                  {selected.notes ? (
                    <section aria-label={t('editor.notes.label')} className="editor__notes">
                      <h2>{t('editor.notes.label')}</h2>
                      <p>{selected.notes}</p>
                    </section>
                  ) : null}
                </>
              )}
            </div>
            {module ? <SlidePreview slide={selected} module={module} /> : null}
          </>
        ) : null}
      </div>

      <ConfirmDialog
        open={deleting !== null && editable}
        title={t('editor.delete.title', { n: deleting?.number ?? 0 })}
        confirmLabel={t('editor.delete.confirm')}
        busyConfirmLabel={t('editor.delete.confirm')}
        cancelLabel={t('editor.delete.cancel')}
        pending={false}
        returnFocusRef={deleteButton}
        onSubmit={(event) => {
          event.preventDefault();
          confirmDelete();
        }}
        onCancel={() => setDeleting(null)}
      />
      {stop?.kind === 'conflict' ? (
        <ConflictDialog
          meta={stop.meta}
          texts={store.unsavedTexts()}
          hasUnsaved={state.pending}
          reloading={reloading}
          failed={reloadFailed}
          onReload={() => void reload()}
        />
      ) : null}
      <LeaveGuard store={store} />
    </div>
  );
}
