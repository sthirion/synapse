import { ACCEPTED_IMAGE_TYPES, IMAGE_ALT_MAX_LENGTH } from '@synapse/shared';
import { useEffect, useId, useRef, type ChangeEvent, type DragEvent, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { EditorSlide } from '../../services/editorModel';
import type { EditorSnapshot, EditorStore } from '../../services/editorStore';
import { EditorTextField } from './EditorTextField';

interface ImageFieldProps {
  readonly store: EditorStore;
  readonly slide: EditorSlide;
  readonly uploading: boolean;
  readonly error: EditorSnapshot['uploadError'];
  readonly issue?: string | undefined;
}

export function ImageField({ store, slide, uploading, error, issue }: ImageFieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const addRef = useRef<HTMLInputElement>(null);
  const focusAdd = useRef(false);
  const hasImage = slide.image !== null;

  useEffect(() => {
    if (!hasImage && focusAdd.current) addRef.current?.focus();
    focusAdd.current = false;
  }, [hasImage]);

  function pick(files: FileList | null) {
    const file = files?.[0];
    if (file && !uploading) void store.upload(slide.id, file);
  }

  // `aria-disabled` instead of `disabled`, so the focus stays on the control during the upload.
  const fileInput = {
    type: 'file',
    accept: ACCEPTED_IMAGE_TYPES.join(','),
    'aria-disabled': uploading,
    onClick: (event: MouseEvent<HTMLInputElement>) => {
      if (uploading) event.preventDefault();
    },
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      pick(event.target.files);
      // The same file can be picked again after an error.
      event.target.value = '';
    },
  };

  return (
    <fieldset
      className="editor-image"
      onDragOver={(event: DragEvent) => event.preventDefault()}
      onDrop={(event: DragEvent) => {
        event.preventDefault();
        pick(event.dataTransfer.files);
      }}
    >
      <legend>{t('editor.image.legend')}</legend>
      {slide.image ? (
        <>
          <img className="editor-image__thumbnail" src={slide.image.url} alt="" />
          <EditorTextField
            label={t('editor.image.alt')}
            hint={t('editor.image.altHint')}
            value={slide.imageAlt}
            max={IMAGE_ALT_MAX_LENGTH}
            trimmed
            tooLong={t('editor.image.altTooLong', { max: IMAGE_ALT_MAX_LENGTH })}
            issue={issue}
            onChange={(value) => store.setImageAlt(slide.id, value)}
            onFocus={() => store.focus(`${slide.id}:imageAlt`)}
            onBlur={() => store.blur(`${slide.id}:imageAlt`)}
          />
          <label className="editor-image__decorative">
            <input
              type="checkbox"
              checked={slide.imageDecorative}
              onChange={(event) => store.setDecorative(slide.id, event.target.checked)}
            />
            {t('editor.image.decorative')}
          </label>
          <label htmlFor={`${id}-replace`}>{t('editor.image.replace')}</label>
          <input id={`${id}-replace`} {...fileInput} />
          <button
            type="button"
            className="button button--secondary"
            onClick={() => {
              focusAdd.current = true;
              store.removeImage(slide.id);
            }}
          >
            {t('editor.image.remove')}
          </button>
        </>
      ) : (
        <>
          {issue ? <p className="editor-field__issue">{issue}</p> : null}
          <label htmlFor={`${id}-add`}>{t('editor.image.add')}</label>
          <input id={`${id}-add`} ref={addRef} {...fileInput} />
        </>
      )}
      <p role="status" className="form__status">
        {uploading ? t('editor.image.uploading') : ''}
      </p>
      {error?.slideId === slide.id ? (
        <p role="alert" className="form__error">
          {t(error.key, { minutes: error.minutes })}
        </p>
      ) : null}
    </fieldset>
  );
}
