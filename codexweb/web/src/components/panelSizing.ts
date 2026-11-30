import { useCallback, useEffect, useState } from 'react';

const panelSizes = {
  sessions: { fallback: 290, min: 220, absoluteMax: 480 },
  files: { fallback: 380, min: 260, absoluteMax: 640 },
  sideChat: { fallback: 460, min: 330, absoluteMax: 1100 },
  settings: { fallback: 460, min: 360, absoluteMax: 1200 },
} as const;

export type PanelSide = keyof typeof panelSizes;
export function clampPanelWidth(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = value === null || value === undefined || value === '' ? fallback : Number(value);
  return Math.round(Math.min(Math.max(min, max), Math.max(min, Number.isFinite(parsed) ? parsed : fallback)));
}
export function panelWidthLimit(side: PanelSide, viewport: number): number {
  const { min, absoluteMax } = panelSizes[side];
  if (side === 'settings') return Math.max(min, Math.min(absoluteMax, viewport - 96));
  const free = Math.max(0, viewport - 360);
  const available = side === 'sideChat' ? free * .68 : side === 'sessions' ? (viewport > 1100 ? free * .43 : free) : free * .57;
  return Math.max(min, Math.min(absoluteMax, available));
}
export function panelWidthFromPointer(start: number, delta: number, edge: 'left' | 'right', min: number, max: number): number {
  return clampPanelWidth(start + (edge === 'right' ? delta : -delta), start, min, max);
}
export function usePanelWidth(side: PanelSide) {
  const { fallback, min, absoluteMax } = panelSizes[side];
  const key = `codexweb.panel.${side}.width`;
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const [preferred, setPreferred] = useState(() => {
    try { return clampPanelWidth(localStorage.getItem(key), fallback, min, absoluteMax); } catch { return fallback; }
  });
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const max = Math.floor(panelWidthLimit(side, viewport));
  const width = clampPanelWidth(preferred, fallback, min, max);
  const setWidth = useCallback((next: number) => {
    const safe = clampPanelWidth(next, fallback, min, max);
    setPreferred(safe);
    try { localStorage.setItem(key, String(safe)); } catch { /* layout still works without persistent storage */ }
  }, [key, fallback, min, max]);
  return { width, min, max, setWidth, reset: () => setWidth(fallback) };
}
