import { SLIDE_NOTES_MAX_LENGTH, type ConfigIssue } from '@synapse/shared';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { notesTooLong, type EditorSlide } from '../../services/editorModel';
import type { EditorSnapshot, EditorStore } from '../../services/editorStore';
import type { MessageKey } from '../../services/validation';
import type { SlideEditorModule } from '../../slides/defineSlideEditor';
import { EditorTextField } from './EditorTextField';
import { ImageField } from './ImageField';

const IMAGE_PATHS = new Set(['imageId', 'imageAlt', 'imageDecorative']);
const IMAGE_ISSUES: Readonly<Record<string, MessageKey>> = {
  image_alt_required: 'editor.issues.imageAlt',
};

interface PlacedIssues {
  readonly config: Record<string, string>;
  readonly notes: string | undefined;
  readonly image: string | undefined;
  readonly unknown: boolean;
}

/** Each issue goes to exactly one place; one with an unknown path or code goes to the top. */
function placeIssues(
  issues: readonly ConfigIssue[],
  module: SlideEditorModule | undefined,
  t: TFunction,
): PlacedIssues {
  const config: Record<string, string> = {};
  const notes: string[] = [];
  const image: string[] = [];
  let unknown = false;
  const known = { ...IMAGE_ISSUES, ...module?.issueMessages };
  for (const { path, code } of issues) {
    const key = Object.hasOwn(known, code) ? known[code] : undefined;
    if (!key) unknown = true;
    else if (path === 'notes') notes.push(t(key));
    else if (IMAGE_PATHS.has(path)) image.push(t(key));
    else if (module?.fields && Object.hasOwn(module.fields, path)) config[path] = t(key);
    else unknown = true;
  }
  return {
    config,
    notes: notes.join(' ') || undefined,
    image: image.join(' ') || undefined,
    unknown,
  };
}

interface SlideEditorProps {
  readonly store: EditorStore;
  readonly slide: EditorSlide;
  readonly module: SlideEditorModule | undefined;
  readonly uploading: boolean;
  readonly uploadError: EditorSnapshot['uploadError'];
}

export function SlideEditor({ store, slide, module, uploading, uploadError }: SlideEditorProps) {
  const { t } = useTranslation();
  const issues = placeIssues(slide.issues, module, t);
  return (
    <div className="slide-editor">
      {issues.unknown ? <p className="editor-field__issue">{t('editor.issues.unknown')}</p> : null}
      {module ? (
        <module.EditorPanel
          config={slide.config}
          issues={issues.config}
          onChange={(name, value) => store.setConfig(slide.id, name, value)}
          onFocus={(name) => store.focus(`${slide.id}:config.${name}`)}
          onBlur={(name) => store.blur(`${slide.id}:config.${name}`)}
        />
      ) : (
        <p>{t('editor.unsupportedType')}</p>
      )}
      <EditorTextField
        multiline
        label={t('editor.notes.label')}
        value={slide.notes}
        max={SLIDE_NOTES_MAX_LENGTH}
        tooLong={t('editor.notes.tooLong', { max: SLIDE_NOTES_MAX_LENGTH })}
        issue={notesTooLong(slide.notes) ? undefined : issues.notes}
        onChange={(value) => store.setNotes(slide.id, value)}
        onFocus={() => store.focus(`${slide.id}:notes`)}
        onBlur={() => store.blur(`${slide.id}:notes`)}
      />
      <ImageField
        store={store}
        slide={slide}
        uploading={uploading}
        error={uploadError}
        issue={issues.image}
      />
    </div>
  );
}
