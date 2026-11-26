import { useEffect, useRef, useState, type ReactNode } from 'react';

/** A button that opens a floating panel; closes on outside click or Escape. */
export function Popover({
  trigger,
  label,
  className,
  align = 'left',
  placement = 'bottom',
  disabled = false,
  children,
}: {
  trigger: ReactNode;
  label: string;
  className?: string;
  align?: 'left' | 'right';
  placement?: 'top' | 'bottom';
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const visible = open && !disabled;
  useEffect(() => {
    if (!visible) return;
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
  }, [visible]);
  return (
    <div className={`popover ${className ?? ''}`} ref={ref}>
      <button type="button" className="chip-btn" aria-haspopup="dialog" aria-expanded={visible} disabled={disabled} aria-label={label} title={label} onClick={() => setOpen((v) => !v)}>
        {trigger}
      </button>
      {visible ? (
        <div className={`popover-panel ${align} ${placement}`} role="dialog" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
