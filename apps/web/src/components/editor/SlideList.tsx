import './dndStyles';
import { Accessibility, Feedback } from '@dnd-kit/dom';
import { DragDropProvider, type DragEndEvent } from '@dnd-kit/react';
import { isSortable, useSortable } from '@dnd-kit/react/sortable';
import { MAX_SLIDES_PER_PRESENTATION } from '@synapse/shared';
import { useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { textOf, type EditorSlide } from '../../services/editorModel';
import { slideEditors } from '../../slides/registry';
import { AddSlideMenu } from './AddSlideMenu';

const TRASH = 'M9 3h6l1 2h4v2H4V5h4zM6 8h12l-1 13H7zm3 2 .5 9H11l-.4-9zm4.4 0L13 19h1.5l.5-9z';

interface SlideActions {
  readonly onSelect: (slideId: string) => void;
  readonly onDuplicate: (slideId: string) => void;
  readonly onDelete: (slideId: string, button: HTMLButtonElement) => void;
  readonly onMove: (slideId: string, direction: 'up' | 'down') => void;
}

/** What the slide looks like, without its texts: only shown where the list has room for it. */
function SlideSketch({ slide }: { readonly slide: EditorSlide }) {
  const Icon = slideEditors.get(slide.type)?.icon;
  const { options } = slide.config;
  return (
    <span className="slide-sketch" aria-hidden="true">
      {slide.image ? <img className="slide-sketch__image" src={slide.image.url} alt="" /> : null}
      {Array.isArray(options)
        ? options.map((_, index) => <span key={index} className="slide-sketch__option" />)
        : null}
      {Icon ? (
        <span className="slide-sketch__type">
          <Icon />
        </span>
      ) : null}
    </span>
  );
}

interface SlideEntryProps extends SlideActions {
  readonly slide: EditorSlide;
  readonly index: number;
  readonly count: number;
  readonly selected: boolean;
  readonly editable: boolean;
  readonly full: boolean;
  readonly duplicating: boolean;
  readonly itemRef?: (element: Element | null) => void;
  readonly handleRef?: (element: Element | null) => void;
  readonly limitHintId: string;
}

function Arrow({ path }: { readonly path: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

function SlideEntry({
  slide,
  index,
  count,
  selected,
  editable,
  full,
  duplicating,
  itemRef,
  handleRef,
  limitHintId,
  onSelect,
  onDuplicate,
  onDelete,
  onMove,
}: SlideEntryProps) {
  const { t } = useTranslation();
  const number = index + 1;
  const label =
    textOf(slide.config.title).trim() ||
    textOf(slide.config.body).trim().split('\n')[0] ||
    t('editor.list.untitled');
  return (
    <li ref={itemRef} className="slide-entry">
      <button
        type="button"
        className="slide-entry__select"
        aria-current={selected ? 'true' : undefined}
        data-focus={`slide:${slide.id}`}
        onClick={() => onSelect(slide.id)}
      >
        <span className="slide-entry__number">{number}</span>{' '}
        <span className="slide-entry__thumb">
          <span className="slide-entry__label">{label}</span>
          <SlideSketch slide={slide} />
        </span>
        {slide.ready ? null : (
          <span className="slide-entry__not-ready">
            <Arrow path="M12 3 2 21h20zm-1 6h2v6h-2zm0 8h2v2h-2z" />{' '}
            <span className="visually-hidden">{t('editor.list.notReady')}</span>
          </span>
        )}
      </button>
      {editable ? (
        <div className="slide-entry__actions">
          <button
            ref={handleRef}
            type="button"
            className="icon-button slide-entry__handle"
            data-focus={`handle:${slide.id}`}
            aria-label={t('editor.list.reorder', { n: number })}
            aria-roledescription={t('editor.dnd.roleDescription')}
          >
            <Arrow path="M9 5h2v2H9zm4 0h2v2h-2zM9 11h2v2H9zm4 0h2v2h-2zm-4 6h2v2H9zm4 0h2v2h-2z" />
          </button>
          <button
            type="button"
            className="icon-button"
            data-focus={`up:${slide.id}`}
            aria-label={t('editor.list.moveUp', { n: number })}
            disabled={index === 0}
            onClick={() => onMove(slide.id, 'up')}
          >
            <Arrow path="m12 6-7 7 1.4 1.4L12 8.8l5.6 5.6L19 13z" />
          </button>
          <button
            type="button"
            className="icon-button"
            data-focus={`down:${slide.id}`}
            aria-label={t('editor.list.moveDown', { n: number })}
            disabled={index === count - 1}
            onClick={() => onMove(slide.id, 'down')}
          >
            <Arrow path="m12 18 7-7-1.4-1.4L12 15.2 6.4 9.6 5 11z" />
          </button>
          <button
            type="button"
            className="button button--secondary slide-entry__action"
            aria-label={
              duplicating
                ? t('editor.list.duplicatingSlide', { n: number })
                : t('editor.list.duplicateSlide', { n: number })
            }
            aria-describedby={full ? limitHintId : undefined}
            aria-disabled={duplicating ? 'true' : undefined}
            disabled={full && !duplicating}
            onClick={() => {
              if (!duplicating) onDuplicate(slide.id);
            }}
          >
            <Arrow path="M9 9h11v11H9zm-2 6H4V4h11v3h-2V6H6v7h1z" />
            <span className="compact-text">
              {duplicating ? t('editor.list.adding') : t('editor.list.duplicate')}
            </span>
          </button>
          <button
            type="button"
            className="button button--secondary slide-entry__action"
            aria-label={t('editor.list.deleteSlide', { n: number })}
            onClick={(event) => onDelete(slide.id, event.currentTarget)}
          >
            <Arrow path={TRASH} />
            <span className="compact-text">{t('editor.list.delete')}</span>
          </button>
        </div>
      ) : null}
    </li>
  );
}

type SortableEntryProps = SlideEntryProps & { readonly animate: boolean };

function SortableEntry({ animate, ...props }: SortableEntryProps) {
  const { ref, handleRef } = useSortable({
    id: props.slide.id,
    index: props.index,
    ...(animate ? {} : { transition: null }),
  });
  return <SlideEntry {...props} itemRef={ref} handleRef={handleRef} />;
}

interface SlideListProps extends SlideActions {
  readonly slides: readonly EditorSlide[];
  readonly selectedId: string | null;
  readonly editable: boolean;
  readonly adding: boolean;
  readonly duplicating: ReadonlySet<string>;
  readonly onAdd: (type: string, trigger: HTMLButtonElement) => void;
  /** A drag ended on another position (0-based). */
  readonly onDrop: (slideId: string, from: number, to: number) => void;
}

export function SlideList({
  slides,
  selectedId,
  editable,
  adding,
  duplicating,
  onAdd,
  onDrop,
  ...actions
}: SlideListProps) {
  const { t } = useTranslation();
  const id = useId();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const count = slides.length;
  // Slides still on their way count against the limit.
  const full = count + (adding ? 1 : 0) + duplicating.size >= MAX_SLIDES_PER_PRESENTATION;
  const hintId = `${id}-limit`;

  // The announcements are read once by the library, so they look up the current count in a ref.
  const countRef = useRef(count);
  countRef.current = count;
  // Whether the dragged slide has left its start position in the current drag.
  const movedRef = useRef(false);
  const announcements = useMemo(() => {
    return {
      dragstart: ({ operation: { source } }: { operation: { source: unknown } }) => {
        movedRef.current = false;
        const slide = sortableOf(source);
        return slide ? t('editor.dnd.pickedUp', { n: slide.initialIndex + 1 }) : undefined;
      },
      dragover: ({
        operation: { source, target },
      }: {
        operation: { source: unknown; target: unknown };
      }) => {
        const slide = sortableOf(source);
        const over = sortableOf(target);
        if (!slide || !over) return undefined;
        // Right after the pick-up the slide is over itself. Announcements of a drag over are
        // debounced and share the pending text, so this one would replace "Picked up".
        if (!movedRef.current && over.index === slide.initialIndex) return undefined;
        movedRef.current = true;
        return t('editor.dnd.over', {
          n: slide.initialIndex + 1,
          to: over.index + 1,
          count: countRef.current,
        });
      },
      dragend: ({
        operation: { source },
        canceled,
      }: {
        operation: { source: unknown };
        canceled: boolean;
      }) => {
        const slide = sortableOf(source);
        if (!slide) return undefined;
        const n = slide.initialIndex + 1;
        if (canceled) return t('editor.dnd.cancelled', { n });
        return t('editor.dnd.dropped', { n });
      },
    };
  }, [t]);

  const instructions = t('editor.dnd.instructions');
  const plugins = useMemo(
    () => ({
      accessibility: Accessibility.configure({
        announcements,
        screenReaderInstructions: { draggable: instructions },
      }),
      feedback: Feedback.configure(
        reducedMotion ? { dropAnimation: null, keyboardTransition: null } : {},
      ),
    }),
    [announcements, instructions, reducedMotion],
  );

  function handleDragEnd(event: Parameters<NonNullable<DragEndHandler>>[0]) {
    if (event.canceled) return;
    const { source } = event.operation;
    if (!isSortable(source)) return;
    const { initialIndex, index } = source;
    if (initialIndex !== index) onDrop(String(source.id), initialIndex, index);
  }

  const shared = (slide: EditorSlide, index: number) => ({
    slide,
    index,
    count,
    selected: slide.id === selectedId,
    editable,
    full,
    duplicating: duplicating.has(slide.id),
    limitHintId: hintId,
    ...actions,
  });

  const list = (
    <ol className="slide-list">
      {slides.map((slide, index) =>
        editable ? (
          <SortableEntry key={slide.id} animate={!reducedMotion} {...shared(slide, index)} />
        ) : (
          <SlideEntry key={slide.id} {...shared(slide, index)} />
        ),
      )}
    </ol>
  );

  return (
    <section className="editor__list" aria-label={t('editor.list.label')}>
      {count === 0 ? <p>{t('editor.list.empty')}</p> : null}
      {editable ? (
        <DragDropProvider
          plugins={(defaults) => [...defaults, plugins.accessibility, plugins.feedback]}
          onDragEnd={handleDragEnd}
        >
          {list}
        </DragDropProvider>
      ) : (
        list
      )}
      {editable ? (
        <div className="slide-add">
          <AddSlideMenu adding={adding} full={full} hintId={hintId} onAdd={onAdd} />
          {full ? (
            <p id={hintId} className="editor-field__hint">
              {t('editor.limit', { max: MAX_SLIDES_PER_PRESENTATION })}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

type DragEndHandler = (event: DragEndEvent) => void;

/** The positions of a sortable drag source or target. */
function sortableOf(entity: unknown): { index: number; initialIndex: number } | null {
  if (!entity || typeof entity !== 'object' || !('index' in entity)) return null;
  const { index, initialIndex } = entity as { index: number; initialIndex?: number };
  return { index, initialIndex: initialIndex ?? index };
}
