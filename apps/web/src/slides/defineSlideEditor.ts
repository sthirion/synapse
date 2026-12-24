import type { ComponentType } from 'react';
import type { MessageKey } from '../services/validation';

export interface EditorPanelProps {
  readonly config: Readonly<Record<string, unknown>>;
  /** Issue texts to show at a field, by config field name. */
  readonly issues: Readonly<Record<string, string>>;
  readonly onChange: (name: string, value: string) => void;
  readonly onFocus: (name: string) => void;
  readonly onBlur: (name: string) => void;
}

export type PreviewVariant = 'screen' | 'phone';

export interface PreviewProps {
  readonly config: Readonly<Record<string, unknown>>;
  readonly image: { readonly url: string; readonly alt: string } | null;
  readonly variant: PreviewVariant;
}

export interface SlideEditorModule {
  readonly type: string;
  readonly labelKey: MessageKey;
  readonly icon: ComponentType;
  readonly EditorPanel: ComponentType<EditorPanelProps>;
  readonly Preview: ComponentType<PreviewProps>;
  /** Maximum length of each text field of the config; an issue on one of them shows there. */
  readonly fields?: Readonly<Record<string, number>>;
  /** Message of each config issue code the panel knows. */
  readonly issueMessages?: Readonly<Record<string, MessageKey>>;
}

export function defineSlideEditor(module: SlideEditorModule): SlideEditorModule {
  return module;
}
