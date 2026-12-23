import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Lang } from '../../../shared/i18n/index.js';
import { copyPreviewSource, copyToClipboard } from '../clipboard';
import { errorDetail, errorText } from '../format';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { useAppActive } from '../router';

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="working" role="status">
      <span className="spinner" />
      {label}
    </span>
  );
}

/** A small ⓘ whose explanation shows on hover, so forms stay free of hint text. */
export function InfoTip({ text }: { text: string }) {
  return (
    <span className="info-tip" title={text} aria-label={text} role="img">
      <Icon name="info" size={13} />
    </span>
  );
}

export function ErrorAlert({ error, onDismiss }: { error: unknown; onDismiss?: () => void }) {
  const { t } = useI18n();
  if (!error) return null;
  const detail = errorDetail(error);
  return (
    <div className="alert error" role="alert">
      <Icon name="alert" />
      <div className="alert-body">
        {errorText(t, error)}
        {detail ? <div className="mono muted">{detail}</div> : null}
      </div>
      {onDismiss ? (
        <button type="button" className="btn ghost icon small alert-close" onClick={onDismiss} aria-label={t('common.close')} title={t('common.close')}>
          <Icon name="x" size={14} />
        </button>
      ) : null}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
  className,
  style,
  headerNavigation,
  resizeHandle,
  closeOnBackdropClick = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  className?: string;
  style?: CSSProperties;
  headerNavigation?: ReactNode;
  resizeHandle?: ReactNode;
  closeOnBackdropClick?: boolean;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const active = useAppActive();
  useLayoutEffect(() => {
    const d = ref.current;
    if (!active) return;
    if (d && !d.open) d.showModal();
    // showModal() focuses the first focusable element (the close button); prefer the first field.
    d?.querySelector<HTMLElement>('.dialog-body input:not([type=hidden]):not([readonly]), .dialog-body select, .dialog-body textarea')?.focus();
    return () => d?.close();
  }, [active]);
  return (
    <dialog
      ref={ref}
      className={[wide ? 'wide' : '', className].filter(Boolean).join(' ') || undefined}
      style={style}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (closeOnBackdropClick && e.target === ref.current) onClose();
      }}
      aria-label={title}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <button type="button" className="btn ghost icon small" onClick={onClose} aria-label={t('common.close')}>
          <Icon name="x" />
        </button>
      </div>
      {headerNavigation ? <div className="dialog-navigation">{headerNavigation}</div> : null}
      <div className="dialog-body">{children}</div>
      {footer ? <div className="dialog-foot">{footer}</div> : null}
      {resizeHandle}
    </dialog>
  );
}

/** A confirm dialog that resolves the action itself, showing errors inline. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'danger solid' : 'primary'}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
                onClose();
              } catch (err) {
                setError(err);
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <p style={{ marginTop: 0 }}>{message}</p>
      {children}
      <ErrorAlert error={error} />
    </Modal>
  );
}

export function LangSwitch() {
  const { lang, setLang, t } = useI18n();
  const next: Lang = lang === 'en' ? 'zh-CN' : 'en';
  return (
    <button type="button" className="btn ghost small" onClick={() => setLang(next)} aria-label={`${t('lang.label')}: ${t(`lang.${next}`)}`}>
      <Icon name="globe" size={16} />
      <span>{next === 'zh-CN' ? '中文' : 'EN'}</span>
    </button>
  );
}

export function CopyButton({ text, preview = false }: { text: string | null; preview?: boolean }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  const action = t(preview ? 'preview.copySource' : 'common.copy');
  return (
    <button
      type="button"
      className="btn small"
      disabled={!text}
      title={action}
      onClick={async (event) => {
        if (preview) event.stopPropagation();
        if (!text) return;
        const copy = preview ? copyPreviewSource : copyToClipboard;
        setStatus((await copy(text)) ? 'copied' : 'failed');
      }}
    >
      <Icon name={status === 'copied' ? 'check' : status === 'failed' ? 'alert' : 'copy'} size={15} />
      <span className={preview ? 'preview-copy-label' : undefined} data-action={preview ? action : undefined}
        data-failure={preview ? t('common.copyFailed') : undefined}>
        <span aria-live="polite">
          {status === 'copied' ? t('common.copied') : status === 'failed' ? t('common.copyFailed') : action}
        </span>
      </span>
    </button>
  );
}
