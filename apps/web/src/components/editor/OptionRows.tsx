import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EditorTextField } from './EditorTextField';

export interface OptionValue {
  readonly id: string;
  readonly text: string;
  /** Present when options can be marked as correct. */
  readonly correct?: boolean;
}

interface OptionRowsProps<Option extends OptionValue> {
  readonly options: readonly Option[];
  /** Whether each row has a "Correct" checkbox. */
  readonly markable?: boolean;
  readonly min: number;
  readonly max: number;
  readonly textMax: number;
  /** Messages by config path: `options` and `options.N.text`. */
  readonly issues: Readonly<Record<string, string>>;
  readonly createOption: () => Option;
  /** Always a new list, never a mutated one. */
  readonly onChange: (options: Option[]) => void;
  readonly onFocus: (path: string) => void;
  readonly onBlur: (path: string) => void;
}

interface FocusRequest {
  readonly id: string;
  readonly target: 'text' | 'up' | 'down';
}

function Arrow({ path }: { readonly path: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

/** The answer options of a slide: one row each, with adding, moving and removing by button. */
export function OptionRows<Option extends OptionValue>({
  options,
  markable = false,
  min,
  max,
  textMax,
  issues,
  createOption,
  onChange,
  onFocus,
  onBlur,
}: OptionRowsProps<Option>) {
  const { t } = useTranslation();
  const id = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [announcement, setAnnouncement] = useState({ count: 0, text: '' });
  const count = options.length;
  const full = count >= max;

  useEffect(() => {
    if (!focusRequest) return;
    const row = listRef.current?.querySelector(`[data-option="${focusRequest.id}"]`);
    const { target } = focusRequest;
    if (target === 'text') {
      row?.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
      return;
    }
    const find = (key: string) => row?.querySelector<HTMLButtonElement>(`[data-focus="${key}"]`);
    const pressed = find(target);
    (pressed?.disabled ? find(target === 'up' ? 'down' : 'up') : pressed)?.focus();
  }, [focusRequest]);

  function announce(text: string) {
    setAnnouncement((previous) => ({ count: previous.count + 1, text }));
  }

  function add() {
    const option = createOption();
    onChange([...options, option]);
    announce(t('editor.options.added', { n: count + 1 }));
    setFocusRequest({ id: option.id, target: 'text' });
  }

  function remove(index: number) {
    const next = options.toSpliced(index, 1);
    onChange(next);
    announce(t('editor.options.removed', { n: index + 1 }));
    const neighbor = next[index] ?? next.at(-1);
    if (neighbor) setFocusRequest({ id: neighbor.id, target: 'text' });
  }

  function move(option: Option, from: number, target: 'up' | 'down') {
    const to = target === 'up' ? from - 1 : from + 1;
    onChange(options.toSpliced(from, 1).toSpliced(to, 0, option));
    announce(t('editor.options.moved', { from: from + 1, to: to + 1, count }));
    setFocusRequest({ id: option.id, target });
  }

  const describedBy = [issues.options ? `${id}-issue` : null, full ? `${id}-max` : null]
    .filter(Boolean)
    .join(' ');

  return (
    <fieldset className="option-rows" aria-describedby={describedBy || undefined}>
      <legend>{t('editor.options.legend')}</legend>
      {markable ? <p className="editor-field__hint">{t('editor.options.correctHint')}</p> : null}
      <ol ref={listRef} className="option-rows__list">
        {options.map((option, index) => {
          const number = index + 1;
          const path = `options.${index}.text`;
          return (
            <li key={option.id} data-option={option.id} className="option-row">
              <EditorTextField
                label={t('editor.options.text', { n: number })}
                value={option.text}
                max={textMax}
                tooLong={t('editor.options.tooLong', { max: textMax })}
                issue={issues[path]}
                onChange={(text) => onChange(options.with(index, { ...option, text }))}
                onFocus={() => onFocus(path)}
                onBlur={() => onBlur(path)}
              />
              <div className="option-row__actions">
                {markable ? (
                  <label className="option-row__correct">
                    <input
                      type="checkbox"
                      aria-label={t('editor.options.correctLabel', { n: number })}
                      checked={option.correct === true}
                      onChange={(event) =>
                        onChange(options.with(index, { ...option, correct: event.target.checked }))
                      }
                    />
                    <span className="compact-text">{t('editor.options.correct')}</span>
                  </label>
                ) : null}
                <button
                  type="button"
                  className="icon-button"
                  data-focus="up"
                  aria-label={t('editor.options.moveUp', { n: number })}
                  disabled={index === 0}
                  onClick={() => move(option, index, 'up')}
                >
                  <Arrow path="m12 6-7 7 1.4 1.4L12 8.8l5.6 5.6L19 13z" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  data-focus="down"
                  aria-label={t('editor.options.moveDown', { n: number })}
                  disabled={index === count - 1}
                  onClick={() => move(option, index, 'down')}
                >
                  <Arrow path="m12 18 7-7-1.4-1.4L12 15.2 6.4 9.6 5 11z" />
                </button>
                <button
                  type="button"
                  className="button button--secondary"
                  aria-label={t('editor.options.removeLabel', { n: number })}
                  disabled={count <= min}
                  onClick={() => remove(index)}
                >
                  <Arrow path="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z" />
                  <span className="compact-text">{t('editor.options.remove')}</span>
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      {issues.options ? (
        <p id={`${id}-issue`} className="editor-field__issue">
          {issues.options}
        </p>
      ) : null}
      <button
        type="button"
        className="button button--secondary"
        aria-describedby={full ? `${id}-max` : undefined}
        disabled={full}
        onClick={add}
      >
        {t('editor.options.add')}
      </button>
      {full ? (
        <p id={`${id}-max`} className="editor-field__hint">
          {t('editor.options.max', { max })}
        </p>
      ) : null}
      <p role="status" className="visually-hidden">
        {/* A new node per change, so the same sentence twice in a row is read twice. */}
        <span key={announcement.count}>{announcement.text}</span>
      </p>
    </fieldset>
  );
}
