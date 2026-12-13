import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAppActive } from '../router';

export function ContextMenu({ x, y, label, onClose, children }: { x: number; y: number; label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const active = useAppActive();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const previous = document.activeElement as HTMLElement | null;
    const place = () => {
      const vv = window.visualViewport;
      const vw = vv?.width ?? window.innerWidth;
      const vh = vv?.height ?? window.innerHeight;
      const vTop = vv?.offsetTop ?? 0;
      const rect = el.getBoundingClientRect();
      el.style.left = `${Math.max(8, Math.min(x, vw - rect.width - 8))}px`;
      el.style.top = `${Math.max(vTop + 8, Math.min(y, vTop + vh - rect.height - 8))}px`;
      el.style.maxHeight = `${Math.max(140, vh - 16)}px`;
    };
    place();
    const isCoarse = typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;
    if (!isCoarse) {
      el.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
    }
    const outside = (e: PointerEvent) => { if (!el.contains(e.target as Node)) closeRef.current(); };
    const dismiss = () => closeRef.current();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', dismiss);
      if (el.contains(document.activeElement)) previous?.focus({ preventScroll: true });
    };
  }, [active, x, y]);
  return active ? createPortal(<div ref={ref} className="file-context-menu session-context-menu" role="menu" aria-label={label} style={{left:x,top:y}}
    onContextMenu={e => e.preventDefault()} onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); closeRef.current(); return; }
      if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
      event.preventDefault();
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)')];
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (!items.length) return;
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length-1 : (at+(event.key === 'ArrowDown' ? 1 : items.length-1))%items.length]?.focus();
    }}>{children}</div>, document.body) : null;
}
