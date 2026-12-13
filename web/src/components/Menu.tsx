import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../icons';

export interface MenuItem {
  label: string;
  icon?: IconName;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}

/** A small popover menu attached to a button. Closes on outside tap/click or Escape, and clamps cleanly inside the visual viewport. */
export function Menu({ label, icon = 'more', items, children }: { label: string; icon?: IconName; items: MenuItem[]; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = ref.current;
    const pop = popRef.current;
    if (!anchor || !pop) return;

    const place = () => {
      const box = anchor.getBoundingClientRect();
      const vv = window.visualViewport;
      const vw = vv?.width ?? document.documentElement.clientWidth;
      const vh = vv?.height ?? window.innerHeight;
      const vTop = vv?.offsetTop ?? 0;

      // Reset inline overrides before measuring natural dimensions
      pop.style.left = '';
      pop.style.right = '';
      pop.style.top = '';
      pop.style.bottom = '';
      pop.style.maxHeight = '';

      const inComposer = Boolean(anchor.closest('.composer'));
      const spaceAbove = Math.max(0, box.top - vTop - 12);
      const spaceBelow = Math.max(0, (vTop + vh) - box.bottom - 12);
      const naturalHeight = pop.scrollHeight;
      const openUp = inComposer ? (spaceAbove >= 120 || spaceAbove >= spaceBelow) : (spaceBelow < Math.min(naturalHeight, 220) && spaceAbove > spaceBelow);

      if (openUp) {
        pop.style.top = 'auto';
        pop.style.bottom = 'calc(100% + 6px)';
        pop.style.maxHeight = `${Math.max(110, Math.min(340, spaceAbove))}px`;
        pop.dataset.placement = 'top';
      } else {
        pop.style.bottom = 'auto';
        pop.style.top = 'calc(100% + 6px)';
        pop.style.maxHeight = `${Math.max(110, Math.min(340, spaceBelow))}px`;
        pop.dataset.placement = 'bottom';
      }

      const width = pop.offsetWidth;
      const preferredLeft = inComposer ? box.left : box.right - width;
      const clampedLeft = Math.max(8, Math.min(preferredLeft, vw - width - 8));
      pop.style.left = `${clampedLeft - box.left}px`;
      pop.style.right = 'auto';
    };

    place();
    const observer = new ResizeObserver(place);
    observer.observe(pop);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
    };
  }, [open, items.length]);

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
    <div className="menu" ref={ref}>
      <button type="button" className="btn ghost icon small" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((v) => !v)}>
        {children ?? <Icon name={icon} size={16} />}
      </button>
      {open ? (
        <div
          ref={popRef}
          className="menu-pop"
          role="menu"
          onKeyDown={event => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const btns = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
            if (!btns.length) return;
            const idx = btns.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? btns.length - 1 : (idx + (event.key === 'ArrowDown' ? 1 : btns.length - 1)) % btns.length;
            btns[next]?.focus();
          }}
        >
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className={it.danger ? 'danger' : undefined}
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              {it.icon ? <Icon name={it.icon} size={15} /> : <span className="menu-gap" />}
              <span>{it.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
