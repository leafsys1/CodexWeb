import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useI18n } from '../i18n';
import { panelWidthFromPointer } from './panelSizing';

export function PanelResizer({ edge, controls, label, width, min, max, onChange, onReset }: {
  edge: 'left' | 'right'; controls: string; label: string; width: number; min: number; max: number;
  onChange: (width: number) => void; onReset: () => void;
}) {
  const { t } = useI18n();
  const drag = useRef<{ startX: number; width: number; pointer: number } | null>(null);
  const pending = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    document.documentElement.classList.remove('resizing-panels');
  }, []);
  const flush = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    if (pending.current !== null) onChange(pending.current);
    pending.current = null;
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const pointer = drag.current.pointer;
    drag.current = null;
    flush();
    setDragging(false);
    document.documentElement.classList.remove('resizing-panels');
    if (event.currentTarget.hasPointerCapture(pointer)) event.currentTarget.releasePointerCapture(pointer);
  };
  return <div role="separator" className={`panel-resizer panel-resizer-${edge}`} tabIndex={0}
    aria-label={label} title={label} aria-controls={controls} aria-orientation="vertical"
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} aria-valuetext={t('layout.panelWidth', { width })}
    data-dragging={dragging}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      drag.current = { startX: event.clientX, width, pointer: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
      document.documentElement.classList.add('resizing-panels');
      setDragging(true);
    }}
    onPointerMove={(event) => {
      if (!drag.current || event.pointerId !== drag.current.pointer) return;
      pending.current = panelWidthFromPointer(drag.current.width, event.clientX - drag.current.startX, edge, min, max);
      if (frame.current === null) frame.current = requestAnimationFrame(() => { frame.current = null; if (pending.current !== null) onChange(pending.current); });
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onDoubleClick={(event) => { event.preventDefault(); onReset(); }}
    onKeyDown={(event) => {
      const step = event.shiftKey ? 40 : 16;
      if (event.key === 'Home') { event.preventDefault(); onChange(min); }
      else if (event.key === 'End') { event.preventDefault(); onChange(max); }
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        onChange(panelWidthFromPointer(width, event.key === 'ArrowRight' ? step : -step, edge, min, max));
      }
    }} />;
}
