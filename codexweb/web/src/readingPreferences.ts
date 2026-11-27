import { getFontSize } from './fontSize';

export const READING_SIZES = ['14', '16', '18', '20', '22', '24', '28', '32'] as const;
export const READING_MODES = ['adaptive', 'wide', 'reading'] as const;
export const READING_DENSITIES = ['compact', 'standard', 'relaxed'] as const;
export type ReadingPreferences = {
  size: typeof READING_SIZES[number];
  mode: typeof READING_MODES[number];
  density: typeof READING_DENSITIES[number];
};
const KEY = 'cc.readingPreferences';

export function defaultReadingPreferences(): ReadingPreferences {
  return { size: '16', mode: 'adaptive', density: 'standard' };
}

export function getReadingPreferences(): ReadingPreferences {
  const defaults = defaultReadingPreferences();
  try {
    const stored = localStorage.getItem(KEY);
    if (!stored) {
      // Retain the previous font preference when migrating from a single global scale.
      const prior = { '100': '16', '115': '18', '130': '20', '145': '22' } as const;
      return { ...defaults, size: prior[getFontSize()] };
    }
    const value = JSON.parse(stored) as Partial<ReadingPreferences>;
    return {
      size: value.size && READING_SIZES.includes(value.size) ? value.size : defaults.size,
      mode: value.mode && READING_MODES.includes(value.mode) ? value.mode : defaults.mode,
      density: value.density && READING_DENSITIES.includes(value.density) ? value.density : defaults.density,
    };
  } catch { return defaults; }
}

export function applyReadingPreferences(value = getReadingPreferences()): void {
  const root = document.documentElement;
  root.dataset.readingSize = value.size;
  root.dataset.readingMode = value.mode;
  root.dataset.readingDensity = value.density;
}

export function setReadingPreferences(value: ReadingPreferences): void {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* storage unavailable */ }
  applyReadingPreferences(value);
}
