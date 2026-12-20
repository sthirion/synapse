import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { en } from './en';
import { FALLBACK_LANGUAGE, resolveLanguage } from './language';

const language = resolveLanguage(globalThis.navigator?.languages);

// Inline resources and `initAsync: false`: the first render is already translated.
void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: language,
  fallbackLng: FALLBACK_LANGUAGE,
  initAsync: false,
  interpolation: { escapeValue: false },
});

document.documentElement.lang = language;

export { i18n };
