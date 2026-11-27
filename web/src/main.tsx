import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { I18nProvider } from './i18n';
import './styles.css';
import { applyTheme } from './theme';
import { applyFontSize } from './fontSize';
import { getReadingPreferences, setReadingPreferences } from './readingPreferences';

applyTheme();
applyFontSize();
setReadingPreferences(getReadingPreferences());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
