import { useCallback, useLayoutEffect, useRef, useState } from 'react';

type ReadingPosition = { entryId?: number; offset: number; top: number };
type SidePanelState = { open: boolean; childId: string | null };
const positions = new Map<string, ReadingPosition | null>();
const sidePanels = new Map<string, SidePanelState>();

function read<T>(key: string, fallback: T): T {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? fallback; }
  catch { return fallback; }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* In-memory state still survives navigation. */ }
}

const positionKey = (id: string) => `cc.reading-position.${id}`;
const panelKey = (id: string) => `cc.side-panel.${id}`;
const processKey = (id: string) => `cc.open-process.${id}`;

export function sidePanelState(id: string): SidePanelState {
  return sidePanels.get(id) ?? read(panelKey(id), { open: false, childId: null });
}

export function saveSidePanel(id: string, patch: Partial<SidePanelState>) {
  const next = { ...sidePanelState(id), ...patch };
  sidePanels.set(id, next);
  write(panelKey(id), next);
}

export function isProcessOpen(id: string, block: string) {
  return read<string[]>(processKey(id), []).includes(block);
}

export function saveProcessOpen(id: string, block: string, open: boolean) {
  const existing = read<string[]>(processKey(id), []).filter(value => value !== block);
  if (open) existing.push(block);
  write(processKey(id), existing.length ? existing.slice(-100) : null);
}

function getPosition(id: string): ReadingPosition | null {
  if (positions.has(id)) return positions.get(id) ?? null;
  const saved = read<ReadingPosition | null>(positionKey(id), null);
  return saved && Number.isFinite(saved.top) && Number.isFinite(saved.offset) ? saved : null;
}

function savePosition(id: string, value: ReadingPosition | null) {
  positions.set(id, value);
  write(positionKey(id), value);
}

export function forgetConversationView(id: string) {
  savePosition(id, null);
  sidePanels.delete(id);
  write(panelKey(id), null);
  write(processKey(id), null);
}

export function useConversationPosition(id: string, initialJump = false) {
  const [saved] = useState(() => initialJump ? null : getPosition(id));
  const [resumeEntryId, setResumeEntryId] = useState(saved?.entryId);
  const scroller = useRef<HTMLDivElement>(null);
  const restoring = useRef(Boolean(saved));
  const jumpingToLatest = useRef(false);
  const atBottom = useRef(!saved && !initialJump);

  function onScroll(el: HTMLDivElement, hasNewer: boolean, transientJump = false) {
    if (restoring.current || jumpingToLatest.current || transientJump) return;
    atBottom.current = !hasNewer && el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    if (atBottom.current) {
      savePosition(id, null);
      return;
    }
    const top = el.getBoundingClientRect().top;
    const anchor = Array.from(el.querySelectorAll<HTMLElement>('[data-entry-id]')).find(node => {
      const rect = node.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > top && rect.top < top + el.clientHeight;
    });
    const entryId = Number(anchor?.dataset.entryId);
    savePosition(id, {
      entryId: Number.isSafeInteger(entryId) && entryId > 0 ? entryId : undefined,
      offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
      top: el.scrollTop,
    });
  }

  const resetToLatest = useCallback(() => {
    restoring.current = false;
    jumpingToLatest.current = true;
    atBottom.current = true;
    savePosition(id, null);
    setResumeEntryId(undefined);
  }, [id]);

  function sync(loaded: boolean, hasNewer: boolean, transientJump = false) {
    const el = scroller.current;
    if (!el || !loaded) return;
    if (transientJump) {
      restoring.current = false;
      return;
    }
    if (jumpingToLatest.current) {
      if (hasNewer) return;
      jumpingToLatest.current = false;
      atBottom.current = true;
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (restoring.current && saved) {
      restoring.current = false;
      const anchor = saved.entryId && el.querySelector<HTMLElement>(`[data-entry-id="${saved.entryId}"]`);
      el.scrollTop = anchor ? el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset : saved.top;
      return;
    }
    if (atBottom.current && !hasNewer) el.scrollTop = el.scrollHeight;
  }

  useLayoutEffect(() => {
    const el = scroller.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current && !restoring.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return { scroller, atBottom, onScroll, sync, resetToLatest, resumeEntryId };
}
