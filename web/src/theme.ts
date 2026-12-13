import { useSyncExternalStore } from 'react';

export type Theme = 'system' | 'light' | 'paper' | 'dark';
const KEY = 'cc.theme';
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'paper' || v === 'dark') return v;
  } catch {
    // storage unavailable
  }
  return 'system';
}

/** Applies the theme to <html>; "system" follows the OS setting. */
export function applyTheme(theme: Theme = getTheme()): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function setTheme(theme: Theme): void {
  try {
    if (theme === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // storage unavailable
  }
  applyTheme(theme);
  notify();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): [Theme, (next: Theme) => void] {
  const theme = useSyncExternalStore(subscribeTheme, getTheme, () => 'system' as Theme);
  return [theme, setTheme];
}
