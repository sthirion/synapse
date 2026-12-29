import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { slideEditors } from '../../slides/registry';

/** Room for one type in the menu, and for the space around them, in px. */
const ITEM_HEIGHT = 48;
const MENU_SPACE = 32;

interface AddSlideMenuProps {
  readonly adding: boolean;
  /** No slide can be added; the element with `hintId` says why. */
  readonly full: boolean;
  readonly hintId: string;
  readonly onAdd: (type: string, trigger: HTMLButtonElement) => void;
}

/** "Add slide" with a menu of the slide types that floats over the page, below or above the button. */
export function AddSlideMenu({ adding, full, hintId, onAdd }: AddSlideMenuProps) {
  const { t } = useTranslation();
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const modules = slideEditors.list();
  const shown = open && !full && !adding;

  useEffect(() => {
    if (!shown) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    /** A press or the focus somewhere else. */
    function handleOutside(event: Event) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('focusin', handleOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('focusin', handleOutside);
    };
  }, [shown]);

  function toggle(button: HTMLButtonElement) {
    const { top, bottom } = button.getBoundingClientRect();
    const needed = modules.length * ITEM_HEIGHT + MENU_SPACE;
    setAbove(window.innerHeight - bottom < needed && top > needed);
    setOpen(!shown);
  }

  return (
    <div ref={containerRef} className="slide-add__menu">
      <button
        ref={buttonRef}
        type="button"
        className="button button--primary slide-add__button"
        data-focus="add"
        aria-expanded={shown}
        aria-controls={shown ? menuId : undefined}
        aria-describedby={full ? hintId : undefined}
        aria-disabled={adding ? 'true' : undefined}
        disabled={full && !adding}
        onClick={(event) => {
          if (!adding) toggle(event.currentTarget);
        }}
      >
        {adding ? t('editor.list.adding') : t('editor.list.add')}
        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="m12 16 6-6-1.4-1.4L12 13.2 7.4 8.6 6 10z" />
        </svg>
      </button>
      {shown ? (
        <ul id={menuId} className={`slide-add__types${above ? ' slide-add__types--above' : ''}`}>
          {modules.map((module) => (
            <li key={module.type}>
              <button
                type="button"
                className="slide-add__type"
                onClick={() => {
                  setOpen(false);
                  const trigger = buttonRef.current;
                  if (!trigger) return;
                  trigger.focus();
                  onAdd(module.type, trigger);
                }}
              >
                <module.icon /> {t(module.labelKey)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
