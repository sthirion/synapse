import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { EditorSlide } from '../../services/editorModel';
import type { PreviewVariant, SlideEditorModule } from '../../slides/defineSlideEditor';

const VARIANTS = ['screen', 'phone'] as const;
const LABELS = { screen: 'editor.preview.screen', phone: 'editor.preview.phone' } as const;

interface SlidePreviewProps {
  readonly slide: EditorSlide;
  readonly module: SlideEditorModule;
}

export function SlidePreview({ slide, module }: SlidePreviewProps) {
  const { t } = useTranslation();
  const id = useId();
  const [variant, setVariant] = useState<PreviewVariant>('screen');
  const tabs = useRef<Partial<Record<PreviewVariant, HTMLButtonElement | null>>>({});

  function onKeyDown(event: KeyboardEvent) {
    const index = VARIANTS.indexOf(variant);
    const steps: Readonly<Record<string, number>> = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: VARIANTS.length - 1,
    };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = VARIANTS[(step + VARIANTS.length) % VARIANTS.length] as PreviewVariant;
    setVariant(next);
    tabs.current[next]?.focus();
  }

  return (
    <section className="slide-preview" aria-label={t('editor.preview.title')}>
      <div role="tablist" aria-label={t('editor.preview.title')} className="slide-preview__tabs">
        {VARIANTS.map((item) => (
          <button
            key={item}
            ref={(element) => {
              tabs.current[item] = element;
            }}
            type="button"
            role="tab"
            id={`${id}-${item}`}
            aria-selected={variant === item}
            aria-controls={variant === item ? `${id}-panel` : undefined}
            tabIndex={variant === item ? 0 : -1}
            className="button button--secondary"
            onClick={() => setVariant(item)}
            onKeyDown={onKeyDown}
          >
            {t(LABELS[item])}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${variant}`}>
        <module.Preview
          config={slide.config}
          image={
            slide.image
              ? {
                  url: slide.image.url,
                  alt: slide.imageDecorative ? '' : slide.imageAlt.trim(),
                }
              : null
          }
          variant={variant}
        />
      </div>
    </section>
  );
}
