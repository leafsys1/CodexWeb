import { useCallback, useEffect, useState } from 'react';

export type PanelSide = 'sessions' | 'files' | 'sideChat';
export function clampPanelWidth(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = value === null || value === undefined || value === '' ? fallback : Number(value);
  return Math.round(Math.min(Math.max(min, max), Math.max(min, Number.isFinite(parsed) ? parsed : fallback)));
}
export function panelWidthLimit(side: PanelSide, viewport: number): number {
  const free = Math.max(0, viewport - 360);
  if (side === 'sideChat') return Math.max(330, Math.min(1100, free * .68));
  return side === 'sessions' ? Math.max(220, Math.min(480, viewport > 1100 ? free * .43 : free)) : Math.max(260, Math.min(640, free * .57));
}
export function panelWidthFromPointer(start: number, delta: number, edge: 'left' | 'right', min: number, max: number): number {
  return clampPanelWidth(start + (edge === 'right' ? delta : -delta), start, min, max);
}
export function usePanelWidth(side: PanelSide) {
  const fallback = side === 'sessions' ? 290 : side === 'sideChat' ? 460 : 380;
  const min = side === 'sessions' ? 220 : side === 'sideChat' ? 330 : 260;
  const absoluteMax = side === 'sessions' ? 480 : side === 'sideChat' ? 1100 : 640;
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
