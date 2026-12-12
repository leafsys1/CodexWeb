import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ConversationOutlineItem, ConversationOutlinePage } from '../../../../shared/api.js';
import { get, qs } from '../../api';
import { useI18n } from '../../i18n';
import type { LiveTurn } from './useSessionStream';

/** Keep the rail's DOM bounded while retaining access to every turn in dense sessions. */
export function ConversationOutline({ sessionId, revision, live, scroller, onJump, onLive, onTurns, onItems, onOpenFullNavigator }: {
  sessionId: string; revision: number; live: LiveTurn | null;
  scroller: RefObject<HTMLDivElement | null>; onJump: (entryId: number) => void; onLive: () => void;
  onTurns?: (turns: ReadonlyMap<string, Pick<ConversationOutlineItem, 'ended' | 'entryId'>>) => void;
  onItems?: (items: OutlineRailItem[]) => void;
  onOpenFullNavigator?: () => void;
}) {
  const [items, setItems] = useState<ConversationOutlineItem[]>([]);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => { setItems([]); }, [sessionId]);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void (async () => {
      const all: ConversationOutlineItem[] = [];
      let after: number | null = 0;
      do {
        const page: ConversationOutlinePage = await get(`/api/sessions/${sessionId}/outline${qs({ after, limit: 500 })}`);
        if (cancelled) return;
        all.push(...page.items);
        if (page.nextCursor !== null && page.nextCursor <= after!) throw new Error('Invalid outline cursor');
        after = page.nextCursor;
      } while (after !== null);
      if (!cancelled) setItems(all);
    })().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [sessionId, revision, live?.requestId, retry]);
  useEffect(() => {
    onTurns?.(new Map(items.map(({ key, ended, entryId }) => [key, { ended, entryId }])));
  }, [items, onTurns]);
  const blocks = useMemo(() => {
    const result = [...items];
    if (live) {
      const response = [...live.items].reverse().find(item => item.item.type === 'agentMessage')?.item;
      const index = items.findIndex(item => item.key === `t:${live.turnId}` || item.key === `r:${live.requestId}`);
      const item: ConversationOutlineItem = { key: `live:${live.requestId}`, entryId: 0, ended: false,
        firstId: index < 0 ? Infinity : items[index]!.firstId, lastId: Infinity,
        prompt: live.prompt.slice(0, 160), response: response && 'text' in response && typeof response.text === 'string' ? response.text.slice(0, 300) : '',
        kind: live.kind, createdAt: live.startedAt };
      if (index < 0) result.push(item); else result[index] = { ...item, key: items[index]!.key };
    }
    return result;
  }, [items, live]);
  useEffect(() => {
    onItems?.(blocks);
  }, [blocks, onItems]);
  return <ConversationOutlineRail key={sessionId} blocks={blocks} revision={revision} scroller={scroller}
    onJump={onJump} onLive={onLive} failed={failed} onRetry={() => setRetry(value => value + 1)}
    onOpenFullNavigator={onOpenFullNavigator} />;
}

export type OutlineRailItem = Pick<ConversationOutlineItem, 'key' | 'entryId' | 'firstId' | 'lastId' | 'prompt' | 'response' | 'kind'>
  & { createdAt: number | null };

/** Shared message navigation for conversations with either stored or streamed history. */
export function ConversationOutlineRail({ blocks, revision, scroller, onJump, onLive, failed = false, onRetry, onOpenFullNavigator }: {
  blocks: OutlineRailItem[]; revision: number;
  scroller: RefObject<HTMLDivElement | null>; onJump: (entryId: number) => void;
  onLive?: () => void; failed?: boolean; onRetry?: () => void;
  onOpenFullNavigator?: () => void;
}) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState<number | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [markBudget, setMarkBudget] = useState(80);
  const [previewY, setPreviewY] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const rail = useRef<HTMLElement>(null);
  const marksRef = useRef<HTMLDivElement>(null);
  const scrubIndexRef = useRef<number | null>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const switchTimer = useRef<number | undefined>(undefined);
  const interacting = useRef(false);
  const mousePoint = useRef<{ x: number; y: number } | null>(null);
  const clearPreviewTimers = () => {
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(switchTimer.current);
  };
  const closePreview = () => {
    clearPreviewTimers();
    mousePoint.current = null;
    scrubIndexRef.current = null;
    setScrubbing(false);
    setOpen(null);
  };
  useEffect(() => {
    if (open === null) return;
    const onOutside = (event: PointerEvent) => {
      if (!rail.current?.contains(event.target as Node)) closePreview();
    };
    document.addEventListener('pointerdown', onOutside, true);
    return () => document.removeEventListener('pointerdown', onOutside, true);
  }, [open]);
  useEffect(() => {
    const release = (event: PointerEvent) => {
      if (!interacting.current) return;
      interacting.current = false;
      // Chromium does not report :hover for native scrollbar gutters. Include
      // their geometry, and keep a scrollbar drag alive until the pointer is released.
      const inside = [rail.current, rail.current?.querySelector('.outline-preview')].some(element => {
        const rect = element?.getBoundingClientRect();
        return rect && event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom;
      });
      if (!inside && window.matchMedia('(hover: hover)').matches) closeTimer.current = window.setTimeout(closePreview, 180);
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      clearPreviewTimers();
    };
  }, []);
  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    const resize = () => setMarkBudget(Math.max(1, Math.min(80, Math.floor(el.clientHeight / 6))));
    resize();
    const observer = new ResizeObserver(resize); observer.observe(el);
    return () => observer.disconnect();
  }, [blocks.length, failed]);
  useEffect(() => { closePreview(); }, [markBudget]);
  const groupSize = Math.max(1, Math.ceil(blocks.length / markBudget));
  const groups = useMemo(() => {
    const result: OutlineRailItem[][] = [];
    for (let i = 0; i < blocks.length; i += groupSize) result.push(blocks.slice(i, i + groupSize));
    return result;
  }, [blocks, groupSize]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!rail.current || rail.current.clientHeight === 0) return;
        const top = el.getBoundingClientRect().top + Math.min(150, el.clientHeight / 3);
        let id: number | null = null; let key: string | null = null; let isLive = false;
        for (const node of el.querySelectorAll<HTMLElement>('[data-outline-entry], [data-live-turn]')) {
          if (node.getBoundingClientRect().top > top && id !== null) break;
          id = Number(node.dataset.outlineEntry); key = node.dataset.outlineKey ?? null; isLive = node.hasAttribute('data-live-turn');
        }
        const index = blocks.findIndex(item => isLive ? item.entryId === 0 : key ? item.key === key : id !== null && item.firstId <= id && id <= item.lastId);
        setActive(index < 0 ? null : Math.floor(index / groupSize));
      });
    };
    update(); el.addEventListener('scroll', update, { passive: true });
    return () => { cancelAnimationFrame(frame); el.removeEventListener('scroll', update); };
  }, [blocks, groupSize, revision, scroller]);
  if (!blocks.length && !failed) return null;
  const title = (item: OutlineRailItem) => item.prompt.trim() || t(item.kind === 'auto' ? 'outline.goal' : 'outline.automatic');
  const jump = (item: OutlineRailItem) => { closePreview(); item.entryId ? onJump(item.entryId) : onLive?.(); };
  const selected = open !== null ? groups[open] : undefined;
  const show = (index: number, button?: HTMLButtonElement | null) => {
    clearPreviewTimers();
    setOpen(index);
    const parent = rail.current?.getBoundingClientRect();
    const target = button ?? marksRef.current?.children.item(index) as HTMLButtonElement | null;
    const rect = target?.getBoundingClientRect();
    if (parent && rect) {
      const pct = ((rect.top + rect.height / 2 - parent.top) / Math.max(1, parent.height)) * 100;
      setPreviewY(Math.max(8, Math.min(92, pct)));
    } else {
      setPreviewY(50);
    }
  };
  const scrubAtY = (clientY: number) => {
    const marksEl = marksRef.current;
    if (!marksEl || !groups.length) return;
    const rect = marksEl.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = Math.max(0, Math.min(0.9999, (clientY - rect.top) / rect.height));
    const idx = Math.floor(ratio * groups.length);
    if (idx !== scrubIndexRef.current) {
      scrubIndexRef.current = idx;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try { navigator.vibrate(6); } catch { /* ignore */ }
      }
      show(idx);
    }
  };
  const hover = (index: number, button: HTMLButtonElement, point: { x: number; y: number }) => {
    const previous = mousePoint.current;
    if (previous?.x === point.x && previous.y === point.y) return;
    mousePoint.current = point;
    if (interacting.current) return;
    clearPreviewTimers();
    if (open === index) return;
    const card = rail.current?.querySelector('.outline-preview')?.getBoundingClientRect();
    // Protect only a trajectory into the current card. Vertical movement along
    // the rail must follow immediately, including when a hover timer was pending.
    const progress = previous && card && previous.x > card.right && point.x < previous.x
      ? (previous.x - point.x) / (previous.x - card.right) : 0;
    const towardsCard = previous && card && progress > 0 && progress < 1
      && point.y >= previous.y + (card.top - 8 - previous.y) * progress
      && point.y <= previous.y + (card.bottom + 8 - previous.y) * progress;
    if (!towardsCard) show(index, button);
    else switchTimer.current = window.setTimeout(() => {
      if (button.isConnected) show(index, button);
    }, 220);
  };
  return <nav className={`conversation-outline${scrubbing ? ' scrubbing' : ''}`} ref={rail} aria-label={t('outline.title')}
    onPointerDownCapture={() => { interacting.current = true; clearPreviewTimers(); }}
    onMouseEnter={() => window.clearTimeout(closeTimer.current)}
    onMouseLeave={() => {
      clearPreviewTimers();
      if (interacting.current) return;
      if (window.matchMedia('(hover: hover)').matches) closeTimer.current = window.setTimeout(closePreview, 180);
    }} onKeyDown={event => {
      if (event.key === 'Escape') { closePreview(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !(event.target as HTMLElement).classList.contains('outline-mark')) return;
      event.preventDefault();
      const marks = Array.from(rail.current?.querySelectorAll<HTMLButtonElement>('.outline-mark') ?? []);
      const current = marks.indexOf(event.target as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? marks.length - 1 : Math.max(0, Math.min(marks.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
      marks[next]?.focus();
    }} onBlur={event => {
      // Native scrollbar presses can move focus to the document while still inside the card.
      if (!interacting.current && !event.currentTarget.contains(event.relatedTarget as Node | null) && !event.currentTarget.matches(':hover')) closePreview();
    }}>
    <div
      ref={marksRef}
      className="outline-marks"
      onTouchStart={event => {
        if (event.touches.length !== 1) return;
        setScrubbing(true);
        scrubAtY(event.touches[0]!.clientY);
      }}
      onTouchMove={event => {
        if (event.touches.length !== 1) return;
        scrubAtY(event.touches[0]!.clientY);
      }}
      onTouchEnd={() => {
        const idx = scrubIndexRef.current;
        setScrubbing(false);
        scrubIndexRef.current = null;
        if (idx !== null) {
          const group = groups[idx];
          if (group && group.length === 1) {
            jump(group[0]!);
          }
        }
      }}
      onTouchCancel={() => {
        setScrubbing(false);
        scrubIndexRef.current = null;
      }}
    >
      {groups.map((group, index) => {
        const focusIdx = open ?? active;
        const near = focusIdx !== null && Math.abs(focusIdx - index) === 1;
        return <button key={group[0]!.key} type="button"
          className={`outline-mark${active === index ? ' active' : ''}${open === index ? ' previewing' : ''}${near ? ' near' : ''}`}
          aria-label={`${t('outline.title')} ${index * groupSize + 1}${group.length > 1 ? `–${index * groupSize + group.length}` : ''}: ${title(group[0]!)}`}
          aria-current={active === index ? 'location' : undefined} aria-expanded={open === index}
          onMouseEnter={event => hover(index, event.currentTarget, { x: event.clientX, y: event.clientY })}
          onMouseMove={event => hover(index, event.currentTarget, { x: event.clientX, y: event.clientY })}
          onFocus={event => { mousePoint.current = null; show(index, event.currentTarget); }}
          onClick={event => { if (group.length === 1 && window.matchMedia('(hover: hover)').matches) jump(group[0]!); else show(index, event.currentTarget); }}><span /></button>;
      })}
    </div>
    {selected ? <div className="outline-preview" onMouseEnter={() => { clearPreviewTimers(); mousePoint.current = null; }}
      style={previewY <= 50 ? { top: `${previewY}%` } : { bottom: `${100 - previewY}%` }}>
      <div className="outline-preview-head">
        <span className="outline-preview-label">{t('outline.title')} · {(open ?? 0) * groupSize + 1}{selected.length > 1 ? `–${(open ?? 0) * groupSize + selected.length}` : ''}</span>
        {onOpenFullNavigator ? (
          <button type="button" className="outline-preview-all" onClick={() => { closePreview(); onOpenFullNavigator(); }}>
            {t('outline.searchAll', { count: blocks.length })}
          </button>
        ) : null}
      </div>
      <div className="outline-preview-list">{selected.map(item => <button className="outline-preview-item" type="button" key={item.key} onClick={() => jump(item)}>
        <span className="outline-prompt">{title(item)}</span>
        {item.response ? <span className="outline-response">{item.response.replace(/\s+/g, ' ').trim()}</span> : null}
        {item.createdAt !== null ? <span className="outline-date">{new Date(item.createdAt).toLocaleString(lang === 'zh-CN' ? 'zh-CN' : 'en', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</span> : null}
      </button>)}</div>
    </div> : null}
    {failed ? <button className="outline-retry" type="button" onClick={onRetry} aria-label={t('outline.retry')} title={t('outline.retry')}>↻</button> : null}
  </nav>;
}
