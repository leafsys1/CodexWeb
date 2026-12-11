import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAppActive } from '../../router';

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
  const active = useAppActive();
  const [saved] = useState(() => initialJump ? null : getPosition(id));
  const [resumeEntryId, setResumeEntryId] = useState(saved?.entryId);
  const [following, setFollowing] = useState(!saved && !initialJump);
  const scroller = useRef<HTMLDivElement>(null);
  const restoring = useRef(Boolean(saved));
  const jumpingToLatest = useRef(false);
  const atBottom = useRef(!saved && !initialJump);
  const hasNewerPage = useRef(false);
  const saveTimer = useRef(0);
  const smoothJumpUntil = useRef(0);

  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  const follow = useCallback((value: boolean) => {
    if (atBottom.current === value) return;
    atBottom.current = value;
    setFollowing(value);
  }, []);
  const pauseFollowing = useCallback(() => follow(false), [follow]);

  function onScroll(el: HTMLDivElement, hasNewer: boolean, transientJump = false) {
    if (!active || !el.clientHeight || restoring.current || jumpingToLatest.current || transientJump) return;
    const reachedLatest = !hasNewer && el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    if (reachedLatest) smoothJumpUntil.current = 0;
    if (Date.now() < smoothJumpUntil.current) return;
    follow(reachedLatest);
    if (reachedLatest) {
      window.clearTimeout(saveTimer.current);
      if (positions.get(id) !== null) savePosition(id, null);
      if (resumeEntryId !== undefined) setResumeEntryId(undefined);
      return;
    }
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      if (!el.isConnected || !el.clientHeight || restoring.current || jumpingToLatest.current) return;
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
    }, 180);
  }

  const resetToLatest = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    restoring.current = false;
    jumpingToLatest.current = true;
    follow(true);
    savePosition(id, null);
    setResumeEntryId(undefined);
    const el = scroller.current;
    if (el?.clientHeight && !hasNewerPage.current) {
      jumpingToLatest.current = false;
      const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const dist = Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
      if (!reduceMotion && dist > 0 && dist < 2400 && typeof el.scrollTo === 'function') {
        smoothJumpUntil.current = Date.now() + 1000;
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        smoothJumpUntil.current = 0;
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [follow, id]);

  function sync(loaded: boolean, hasNewer: boolean, transientJump = false) {
    hasNewerPage.current = hasNewer;
    const el = scroller.current;
    if (!loaded || !active || !el?.clientHeight) return;
    if (transientJump) {
      restoring.current = false;
      return;
    }
    if (jumpingToLatest.current) {
      if (hasNewer) return;
      jumpingToLatest.current = false;
      follow(true);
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
      if (active && el.clientHeight && atBottom.current && !restoring.current && !hasNewerPage.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [active]);

  return { scroller, following, onScroll, sync, resetToLatest, pauseFollowing, resumeEntryId };
}
