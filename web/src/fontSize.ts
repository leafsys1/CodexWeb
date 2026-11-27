export const FONT_SIZES = ['100', '115', '130', '145'] as const;
export type FontSize = typeof FONT_SIZES[number];
const KEY = 'cc.fontSize';

export function getFontSize(): FontSize {
  try {
    const value = localStorage.getItem(KEY);
    if (FONT_SIZES.includes(value as FontSize)) return value as FontSize;
  } catch { /* storage unavailable */ }
  return '100';
}

export function applyFontSize(size: FontSize = getFontSize()): void {
  document.documentElement.dataset.fontSize = size;
}

export function setFontSize(size: FontSize): void {
  try { localStorage.setItem(KEY, size); } catch { /* storage unavailable */ }
  applyFontSize(size);
}
