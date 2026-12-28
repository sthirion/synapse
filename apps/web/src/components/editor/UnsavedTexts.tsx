import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnsavedText } from '../../services/editorStore';

const LABELS = {
  title: 'editor.unsaved.title',
  slideTitle: 'editor.unsaved.slideTitle',
  body: 'editor.unsaved.body',
  notes: 'editor.unsaved.notes',
  imageAlt: 'editor.unsaved.imageAlt',
} as const;

const DELETED_LABELS = {
  slideTitle: 'editor.unsaved.deleted.slideTitle',
  body: 'editor.unsaved.deleted.body',
  notes: 'editor.unsaved.deleted.notes',
  imageAlt: 'editor.unsaved.deleted.imageAlt',
} as const;

/** The unsaved text in fields the host can select and copy before reloading. */
export function UnsavedTexts({ texts }: { readonly texts: readonly UnsavedText[] }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="unsaved">
      {texts.map((text) => {
        const name = text.field === 'config' ? `config-${text.path}` : text.field;
        const fieldId = `${id}-${name}-${text.slideId ?? 'presentation'}`;
        const label =
          text.field === 'config'
            ? t(text.label, { item: text.item, n: text.slide })
            : t(
                text.deleted && text.field !== 'title'
                  ? DELETED_LABELS[text.field]
                  : LABELS[text.field],
                { n: text.slide },
              );
        return (
          <div key={fieldId} className="editor-field">
            <label htmlFor={fieldId}>{label}</label>
            <textarea id={fieldId} readOnly rows={3} value={text.value} />
          </div>
        );
      })}
      <p>{t('editor.unsaved.lost')}</p>
    </div>
  );
}
