import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useI18n } from '../i18n';
import { Icon } from '../icons';

const MOBILE_QUERY = '(max-width: 860px)';

function matchesMobile(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_QUERY).matches
    : false;
}

function hasOpenOverlay(): boolean {
  return Boolean(document.querySelector('.popover-panel, .menu-panel, [role="menu"], dialog[open]'));
}

export interface UseMobileComposerOptions {
  sessionKey: string;
  loaded: boolean;
  isEmpty: boolean;
  transcriptRef: RefObject<HTMLElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Increment to auto-expand on mobile (e.g. external attachment or quote). */
  revealSignal?: number;
}

export interface MobileComposerState {
  isMobile: boolean;
  collapsed: boolean;
  dockRef: RefObject<HTMLDivElement | null>;
  openComposer: (focus?: boolean) => void;
  collapseComposer: () => void;
  collapseAfterSend: () => void;
}

export function useMobileComposer({
  sessionKey,
  loaded,
  isEmpty,
  transcriptRef,
  textareaRef,
  revealSignal = 0,
}: UseMobileComposerOptions): MobileComposerState {
  const [isMobile, setIsMobile] = useState(matchesMobile);
  const [open, setOpen] = useState(() => (loaded ? isEmpty : false));
  const dockRef = useRef<HTMLDivElement | null>(null);
  const manualRef = useRef(false);
  const initializedForKeyRef = useRef<string | null>(loaded ? sessionKey : null);
  const lastRevealRef = useRef(revealSignal);
  const lastComposerInteractRef = useRef(0);
  const openedAtRef = useRef(0);
  const keyboardWasOpenRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Reset per-conversation default when switching chats.
  useEffect(() => {
    manualRef.current = false;
    initializedForKeyRef.current = loaded ? sessionKey : null;
    setOpen(loaded ? isEmpty : false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  // Once the conversation finishes loading, expand automatically only if it is empty
  // and the user hasn't already toggled it manually.
  useEffect(() => {
    if (!loaded || initializedForKeyRef.current === sessionKey) return;
    initializedForKeyRef.current = sessionKey;
    if (!manualRef.current) setOpen(isEmpty);
  }, [loaded, isEmpty, sessionKey]);

  // Expand when external context is pushed into the composer (e.g. quote or file reference).
  useEffect(() => {
    if (revealSignal === lastRevealRef.current) return;
    lastRevealRef.current = revealSignal;
    if (isMobile) {
      manualRef.current = true;
      openedAtRef.current = Date.now();
      setOpen(true);
    }
  }, [revealSignal, isMobile]);

  const openComposer = useCallback((focus = true) => {
    openedAtRef.current = Date.now();
    flushSync(() => {
      manualRef.current = true;
      setOpen(true);
    });
    if (focus) {
      const el = textareaRef.current;
      if (el) {
        el.focus({ preventScroll: true });
        try {
          const len = el.value.length;
          el.setSelectionRange(len, len);
        } catch {
          // Ignore selection errors on read-only/unsupported inputs.
        }
      }
    }
  }, [textareaRef]);

  const collapseComposer = useCallback(() => {
    const el = textareaRef.current;
    if (el && document.activeElement === el) el.blur();
    manualRef.current = true;
    keyboardWasOpenRef.current = false;
    setOpen(false);
  }, [textareaRef]);

  const collapseAfterSend = useCallback(() => {
    if (!isMobile) return;
    const el = textareaRef.current;
    if (el && document.activeElement === el) el.blur();
    manualRef.current = true;
    keyboardWasOpenRef.current = false;
    setOpen(false);
  }, [isMobile, textareaRef]);

  // Track pointer interactions ONLY on non-textarea controls inside the composer
  // (e.g. ModelPicker / + / Attach / Send) so tapping inside <textarea> and then
  // tapping iOS keyboard "Done" NEVER blocks immediate collapse.
  useEffect(() => {
    if (!isMobile || !open) return;
    const composerRoot = textareaRef.current?.closest('.composer');
    if (!composerRoot) return;
    const markInteract = (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.tagName === 'TEXTAREA') return;
      lastComposerInteractRef.current = Date.now();
    };
    composerRoot.addEventListener('pointerdown', markInteract, { capture: true, passive: true });
    composerRoot.addEventListener('touchstart', markInteract, { capture: true, passive: true });
    return () => {
      composerRoot.removeEventListener('pointerdown', markInteract, true);
      composerRoot.removeEventListener('touchstart', markInteract, true);
    };
  }, [isMobile, open, textareaRef]);

  // Collapse immediately on blur/keyboard-close (1 animation frame) so the composer
  // never lingers on screen after the iOS keyboard dismisses.
  useEffect(() => {
    if (!isMobile || !open || isEmpty) return;
    const el = textareaRef.current;
    if (!el) return;
    let blurFrame = 0;

    const tryCollapseIfIdle = () => {
      if (Date.now() - openedAtRef.current < 220) return;
      if (Date.now() - lastComposerInteractRef.current < 450) return;
      if (hasOpenOverlay()) return;
      const active = document.activeElement;
      const composerRoot = el.closest('.composer');
      if (active && composerRoot?.contains(active)) return;
      setOpen(false);
    };

    const onBlur = (event: FocusEvent) => {
      const nextTarget = event.relatedTarget;
      const composerRoot = el.closest('.composer');
      if (nextTarget instanceof Node && composerRoot?.contains(nextTarget)) return;
      cancelAnimationFrame(blurFrame);
      blurFrame = requestAnimationFrame(tryCollapseIfIdle);
    };

    const viewport = window.visualViewport;
    const onViewportResize = () => {
      if (!viewport) return;
      const kbHeight = window.innerHeight - viewport.height;
      if (kbHeight > 100) {
        keyboardWasOpenRef.current = true;
      } else if (keyboardWasOpenRef.current && kbHeight < 60) {
        keyboardWasOpenRef.current = false;
        cancelAnimationFrame(blurFrame);
        blurFrame = requestAnimationFrame(tryCollapseIfIdle);
      }
    };

    el.addEventListener('blur', onBlur);
    viewport?.addEventListener('resize', onViewportResize);
    return () => {
      cancelAnimationFrame(blurFrame);
      el.removeEventListener('blur', onBlur);
      viewport?.removeEventListener('resize', onViewportResize);
    };
  }, [isMobile, open, isEmpty, textareaRef]);

  // Collapse on vertical swipe or tap outside while open, swallowing the dismiss tap so
  // underlying <details>/links/buttons never accidentally activate.
  // The collapsed glass pill stays rock-steady during reading/scrolling (no scroll shrinking/fading).
  const swallowClickUntilRef = useRef(0);
  useEffect(() => {
    if (!isMobile) return;
    const el = transcriptRef.current;
    if (!el) return;
    let startY = 0;
    let startX = 0;
    let tracking = false;
    let wasTap = false;

    const onTouchStart = (event: TouchEvent) => {
      if (!open || isEmpty || event.touches.length !== 1) {
        tracking = false;
        wasTap = false;
        return;
      }
      startY = event.touches[0]!.clientY;
      startX = event.touches[0]!.clientX;
      tracking = true;
      wasTap = true;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || event.touches.length !== 1) return;
      const dy = Math.abs(event.touches[0]!.clientY - startY);
      const dx = Math.abs(event.touches[0]!.clientX - startX);
      if (dy > 10 || dx > 10) wasTap = false;
      if (open && dy > 34 && dy > dx * 1.2) {
        tracking = false;
        collapseComposer();
      }
    };

    const onTouchEnd = () => {
      if (tracking && wasTap && open && !isEmpty) {
        swallowClickUntilRef.current = Date.now() + 450;
        collapseComposer();
      }
      tracking = false;
      wasTap = false;
    };

    const onTouchCancel = () => {
      tracking = false;
      wasTap = false;
    };

    const onClickCapture = (event: MouseEvent) => {
      if (Date.now() < swallowClickUntilRef.current && event.target instanceof Node && el.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        swallowClickUntilRef.current = 0;
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    window.addEventListener('click', onClickCapture, { capture: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      window.removeEventListener('click', onClickCapture, true);
    };
  }, [isMobile, open, isEmpty, transcriptRef, collapseComposer]);

  return {
    isMobile,
    collapsed: isMobile && !open,
    dockRef,
    openComposer,
    collapseComposer,
    collapseAfterSend,
  };
}

export function MobileComposerPill({
  dockRef,
  onOpen,
  draftPreview = '',
  attachmentCount = 0,
  running = false,
  canStop = false,
  stopDisabled = false,
  onStop,
}: {
  dockRef?: RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  draftPreview?: string;
  attachmentCount?: number;
  running?: boolean;
  canStop?: boolean;
  stopDisabled?: boolean;
  onStop?: () => void;
}) {
  const { t } = useI18n();
  const cleanDraft = draftPreview.replace(/\s+/g, ' ').trim();
  const hasDraft = Boolean(cleanDraft || attachmentCount > 0);
  const labelText = cleanDraft
    ? cleanDraft
    : attachmentCount > 0
      ? t('composer.mobileAttachmentCount', { count: attachmentCount })
      : running
        ? t('composer.mobileSteerPlaceholder')
        : t('composer.mobilePlaceholder');

  return (
    <div ref={dockRef} className="mobile-glass-dock">
      <div className={`mobile-glass-pill${running ? ' running' : ''}${hasDraft ? ' has-draft' : ''}`}>
        <button
          type="button"
          className="mobile-glass-trigger"
          onClick={onOpen}
          aria-label={hasDraft ? `${t('composer.mobileOpen')} (${t('composer.mobileDraft')})` : t('composer.mobileOpen')}
        >
          <span className="mobile-glass-label">{labelText}</span>
          {!canStop ? (
            <span className="mobile-glass-trail" aria-hidden="true">
              <Icon name="arrowUp" size={14} />
            </span>
          ) : null}
        </button>
        {canStop && onStop ? (
          <button
            type="button"
            className="mobile-glass-stop"
            disabled={stopDisabled}
            onClick={event => {
              event.stopPropagation();
              onStop();
            }}
            aria-label={t('composer.stop')}
            title={t('composer.stop')}
          >
            <Icon name="stop" size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
