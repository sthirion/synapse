import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyTheme, nextTheme, readStoredTheme, writeStoredTheme } from '../services/theme';
import { MenuIcon } from './MenuIcon';

export function ThemeToggle() {
  const { t } = useTranslation();
  const [theme, setTheme] = useState(readStoredTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  function cycle() {
    const next = nextTheme(theme);
    writeStoredTheme(next);
    setTheme(next);
  }

  // The visible text is the accessible name and states the current setting; no aria-pressed (three states).
  return (
    <button type="button" className="theme-toggle" onClick={cycle}>
      <MenuIcon name={theme} />
      <span className="menu-text">{t(`theme.${theme}`)}</span>
    </button>
  );
}
