import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** A button that opens a floating panel; closes on outside click or Escape. */
export function Popover({
  trigger,
  label,
  className,
  align = 'left',
  placement = 'bottom',
  children,
}: {
  trigger: ReactNode;
  label: string;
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
      const left = align === 'left' ? box.left : box.right - panel.offsetWidth;
      const rightLimit = document.documentElement.clientWidth - 8 - panel.offsetWidth;
      panel.style.left = `${Math.max(8, Math.min(left, rightLimit)) - box.left}px`;
      panel.style.right = 'auto';
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const space = placement === 'top' ? box.top - top : bottom - box.bottom;
      panel.style.maxHeight = `${Math.max(0, space - 16)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(anchor);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
  }, [open, align, placement]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className={`popover ${className ?? ''}`} ref={ref}>
      <button type="button" className="chip-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((v) => !v)}>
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
