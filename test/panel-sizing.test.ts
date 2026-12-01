import { describe, expect, it } from 'vitest';
import { clampPanelWidth, panelWidthFromPointer, panelWidthLimit } from '../web/src/components/panelSizing';

describe('persistent panel sizing', () => {
  it('bounds invalid or stale stored widths', () => {
    expect(clampPanelWidth(null, 290, 220, 480)).toBe(290);
    expect(clampPanelWidth('not-a-number', 290, 220, 480)).toBe(290);
    expect(clampPanelWidth('999999', 290, 220, 480)).toBe(480);
    expect(clampPanelWidth('-1', 290, 220, 480)).toBe(220);
    expect(clampPanelWidth('333.5', 290, 220, 480)).toBe(334);
  });
  it('moves opposite physical panel edges in the correct direction', () => {
    expect(panelWidthFromPointer(290, 70, 'right', 220, 480)).toBe(360);
    expect(panelWidthFromPointer(380, -70, 'left', 260, 640)).toBe(450);
    expect(panelWidthFromPointer(380, 1000, 'left', 260, 640)).toBe(260);
  });
  it('preserves reading space between two maximized desktop panels', () => {
    for (const viewport of [1101, 1280, 1440, 1920]) {
      const total = Math.floor(panelWidthLimit('sessions', viewport)) + Math.floor(panelWidthLimit('files', viewport));
      expect(viewport - total).toBeGreaterThanOrEqual(360);
    }
  });
  it('limits the drawer to the viewport while leaving the workspace reachable', () => {
    expect(panelWidthLimit('settings', 850)).toBe(754);
    expect(panelWidthLimit('settings', 1440)).toBe(1200);
    expect(panelWidthFromPointer(460, -400, 'left', 360, 754)).toBe(754);
    expect(panelWidthFromPointer(460, 400, 'left', 360, 754)).toBe(360);
  });
});
