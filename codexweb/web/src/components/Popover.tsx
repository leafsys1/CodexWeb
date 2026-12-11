import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** A button that opens a floating panel; closes on outside tap/click or Escape, and adapts smoothly to visualViewport. */
export function Popover({
  trigger,
  label,
  triggerLabel = label,
  className,
  align = 'left',
  placement = 'bottom',
  children,
}: {
  trigger: ReactNode;
  label: string;
  triggerLabel?: string;
  className?: string;
  align?: 'left' | 'right';
  placement?: 'top' | 'bottom';
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current!;
    const anchor = ref.current!;
    const place = () => {
      const box = anchor.getBoundingClientRect();
      const vv = window.visualViewport;
      const vw = vv?.width ?? document.documentElement.clientWidth;
      const vh = vv?.height ?? window.innerHeight;
      const vTop = vv?.offsetTop ?? 0;
      const left = align === 'left' ? box.left : box.right - panel.offsetWidth;
      const rightLimit = vw - 8 - panel.offsetWidth;
      panel.style.left = `${Math.max(8, Math.min(left, rightLimit)) - box.left}px`;
      panel.style.right = 'auto';
      const space = placement === 'top' ? (box.top - vTop) : ((vTop + vh) - box.bottom);
      panel.style.maxHeight = `${Math.max(120, space - 14)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(anchor);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
    };
  }, [open, align, placement]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDoc, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDoc, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={`popover ${className ?? ''}`} ref={ref}>
      <button type="button" className="chip-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={triggerLabel} title={triggerLabel} onClick={() => setOpen((v) => !v)}>
        {trigger}
      </button>
      {open ? (
        <div ref={panelRef} className={`popover-panel ${align} ${placement}`} role="dialog" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
