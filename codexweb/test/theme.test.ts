import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, getTheme, setTheme } from '../web/src/theme';

const favicon = { href: '/codexweb-favicon-contrast-32.png' };
const storage = new Map<string, string>();
let html: { dataset: Record<string, string> };
beforeEach(() => {
  html = { dataset: {} }; storage.clear();
  vi.stubGlobal('document', { documentElement: html, querySelector: vi.fn(() => favicon) });
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

describe('page theme is independent of browser-tab contrast', () => {
  it.each(['light', 'dark', 'system'] as const)('%s does not replace the contrasting favicon', (theme) => {
    applyTheme(theme);
    expect(html.dataset.theme).toBe(theme === 'system' ? undefined : theme);
    expect(document.querySelector).not.toHaveBeenCalled();
    expect(favicon.href).toBe('/codexweb-favicon-contrast-32.png');
  });
  it('still persists and restores page theme preferences', () => {
    setTheme('dark'); expect(getTheme()).toBe('dark');
    setTheme('light'); expect(getTheme()).toBe('light');
    setTheme('system'); expect(getTheme()).toBe('system'); expect(html.dataset.theme).toBeUndefined();
  });
  it('ships a fixed PNG and ICO rather than a transparent white-only tab icon', () => {
    const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    expect(html).toContain('href="/codexweb-favicon-contrast-32.png"');
    expect(html).toContain('href="/codexweb-favicon-contrast.ico"');
    const png = fs.readFileSync(new URL('../web/public/codexweb-favicon-contrast-32.png', import.meta.url));
    expect(png.subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));
    expect(png.readUInt32BE(16)).toBe(32); expect(png.readUInt32BE(20)).toBe(32);
  });
});
