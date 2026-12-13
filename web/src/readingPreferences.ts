import { useSyncExternalStore } from 'react';
import { getFontSize } from './fontSize';

export const READING_SIZES = ['14', '16', '18', '20', '22', '24', '28', '32'] as const;
export const READING_MODES = ['adaptive', 'wide', 'reading'] as const;
export const READING_DENSITIES = ['compact', 'standard', 'relaxed'] as const;
export type ReadingPreferences = {
  size: typeof READING_SIZES[number];
  mode: typeof READING_MODES[number];
  density: typeof READING_DENSITIES[number];
  pureReading: boolean;
};
const KEY = 'cc.readingPreferences';
const listeners = new Set<() => void>();
let cached: ReadingPreferences | null = null;

function notify() {
  for (const fn of listeners) fn();
}

export function defaultReadingPreferences(): ReadingPreferences {
  return { size: '16', mode: 'adaptive', density: 'standard', pureReading: false };
}

export function getReadingPreferences(): ReadingPreferences {
  if (cached) return cached;
  const defaults = defaultReadingPreferences();
  try {
    const stored = localStorage.getItem(KEY);
    if (!stored) {
      const prior = { '100': '16', '115': '18', '130': '20', '145': '22' } as const;
      cached = { ...defaults, size: prior[getFontSize()] };
      return cached;
    }
    const value = JSON.parse(stored) as Partial<ReadingPreferences>;
    cached = {
      size: value.size && READING_SIZES.includes(value.size) ? value.size : defaults.size,
      mode: value.mode && READING_MODES.includes(value.mode) ? value.mode : defaults.mode,
      density: value.density && READING_DENSITIES.includes(value.density) ? value.density : defaults.density,
      pureReading: Boolean(value.pureReading),
    };
    return cached;
  } catch {
    cached = defaults;
    return cached;
  }
}

export function applyReadingPreferences(value = getReadingPreferences()): void {
  const root = document.documentElement;
  root.dataset.readingSize = value.size;
  root.dataset.readingMode = value.mode;
  root.dataset.readingDensity = value.density;
  if (value.pureReading) root.dataset.pureReading = '1';
  else delete root.dataset.pureReading;
}

export function setReadingPreferences(value: ReadingPreferences): void {
  cached = value;
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* storage unavailable */ }
  applyReadingPreferences(value);
  notify();
}

export function subscribeReadingPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useReadingPreferences(): [ReadingPreferences, (patch: Partial<ReadingPreferences>) => void] {
  const prefs = useSyncExternalStore(subscribeReadingPreferences, getReadingPreferences, defaultReadingPreferences);
  const update = (patch: Partial<ReadingPreferences>) => setReadingPreferences({ ...getReadingPreferences(), ...patch });
  return [prefs, update];
}
