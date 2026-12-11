import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { copyToClipboard } from '../clipboard';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { READING_SIZES, useReadingPreferences } from '../readingPreferences';
import {
  applyTranscriptHighlights,
  flashReadingTarget,
  makeCardId,
  removeHighlight,
  removeKnowledgeCard,
  toggleKnowledgeCard,
  useAllHighlights,
  useKnowledgeCards,
  useKnowledgeCardSaved,
  useSessionHighlights,
  type SavedKnowledgeCard,
} from '../readingKnowledge';
import { navigate } from '../router';
import { useTheme, type Theme } from '../theme';
import { ConversationMarkdown } from './ConversationMarkdown';
import { Popover } from './Popover';
import { Modal } from './ui';

export interface ReadingTurnItem {
  key: string;
  index: number;
  prompt: string;
  response?: string;
  createdAt?: number | null;
  onJump: () => void;
}

interface HeadingItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
  node: HTMLElement;
}

/**
 * Tracks scroll progress inside a transcript container via a GPU-composited hairline bar
 * and gently tucks the mobile top app-switcher bar while scrolling down to read.
 */
export function useImmersiveReadingScroll(
  scroller: RefObject<HTMLDivElement | null>,
  progressRef: RefObject<HTMLDivElement | null>,
  active: boolean,
) {
  useEffect(() => {
    const root = document.documentElement;
    if (!active) {
      delete root.dataset.readingImmersive;
      return;
    }
    const el = scroller.current;
    if (!el) return;
    let lastTop = el.scrollTop;
    let downAccum = 0;
    let upAccum = 0;
    let frame = 0;
    const mobileMq = window.matchMedia('(max-width: 640px)');

    const update = () => {
      frame = 0;
      const top = el.scrollTop;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const bar = progressRef.current;
      if (bar) {
        if (maxScroll > 140) {
          const ratio = Math.max(0, Math.min(1, top / maxScroll));
          bar.style.opacity = '1';
          bar.style.transform = `scaleX(${ratio.toFixed(4)})`;
        } else {
          bar.style.opacity = '0';
          bar.style.transform = 'scaleX(0)';
        }
      }
      const delta = top - lastTop;
      lastTop = top;
      if (!mobileMq.matches) {
        if (root.dataset.readingImmersive) delete root.dataset.readingImmersive;
        return;
      }
      if (top < 48 || maxScroll < 200) {
        downAccum = 0;
        upAccum = 0;
        delete root.dataset.readingImmersive;
        return;
      }
      if (delta > 0) {
        downAccum += delta;
        upAccum = 0;
        if (downAccum > 56 && top > 110) root.dataset.readingImmersive = '1';
      } else if (delta < 0) {
        upAccum += -delta;
        downAccum = 0;
        if (upAccum > 28) delete root.dataset.readingImmersive;
      }
    };

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
      delete root.dataset.readingImmersive;
    };
  }, [scroller, progressRef, active]);
}

export function ReadingProgressBar({ barRef }: { barRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div className="reading-progress-track" aria-hidden="true">
      <div ref={barRef} className="reading-progress-bar" />
    </div>
  );
}

/** Keeps saved DOM highlights synchronized inside the active transcript container. */
export function useTranscriptHighlights(
  scroller: RefObject<HTMLDivElement | null>,
  sessionKey: string,
  revision: number,
) {
  const highlights = useSessionHighlights(sessionKey);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      applyTranscriptHighlights(scroller.current, highlights);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [scroller, highlights, revision]);
  return highlights;
}

export function SaveKnowledgeButton({
  app,
  sessionId,
  sessionTitle,
  messageKey,
  markdown,
}: {
  app: 'codex' | 'agy';
  sessionId: string;
  sessionTitle: string;
  messageKey: string;
  markdown: string;
}) {
  const { t } = useI18n();
  const id = makeCardId(app, sessionId, messageKey);
  const saved = useKnowledgeCardSaved(id);
  return (
    <button
      type="button"
      className={`btn ghost small msg-copy-pill msg-save-pill${saved ? ' saved' : ''}`}
      aria-pressed={saved}
      aria-label={t(saved ? 'reading.savedCard' : 'reading.saveCard')}
      title={t(saved ? 'reading.savedCard' : 'reading.saveCard')}
      onClick={() => toggleKnowledgeCard({ app, sessionId, sessionTitle, messageKey, markdown })}
    >
      <Icon name="bookmark" size={13} />
      <span>{t(saved ? 'reading.savedCard' : 'reading.saveCard')}</span>
    </button>
  );
}

export function ReadingStudioButton({ onOpenLibrary }: { onOpenLibrary: () => void }) {
  const { t } = useI18n();
  const [theme, setTheme] = useTheme();
  const [prefs, updatePrefs] = useReadingPreferences();
  const cards = useKnowledgeCards();
  const highlights = useAllHighlights();
  const savedTotal = cards.length + highlights.length;
  const sizeIdx = READING_SIZES.indexOf(prefs.size);
  const isReadingEnhanced = prefs.pureReading || theme === 'paper';

  return (
    <Popover
      align="right"
      placement="bottom"
      label={t('reading.studio')}
      triggerLabel={t('reading.studio')}
      className={`reading-studio-popover${isReadingEnhanced ? ' active' : ''}`}
      trigger={<Icon name="bookOpen" size={16} />}
    >
      {(close) => (
        <div className="reading-studio-panel">
          <div className="reading-studio-row">
            <div className="reading-studio-copy">
              <strong>{t('reading.pureMode')}</strong>
              <span>{t('reading.pureModeHint')}</span>
            </div>
            <button
              type="button"
              role="switch"
              className="switch"
              aria-checked={prefs.pureReading}
              aria-label={t('reading.pureMode')}
              onClick={() => updatePrefs({ pureReading: !prefs.pureReading })}
            >
              <span className="knob" />
            </button>
          </div>

          <div className="reading-studio-section">
            <span className="reading-studio-label">{t('reading.themeQuick')}</span>
            <div className="reading-theme-pills" role="radiogroup" aria-label={t('reading.themeQuick')}>
              {(['system', 'light', 'paper', 'dark'] as const).map((value: Theme) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme === value}
                  className={`reading-theme-pill theme-${value}`}
                  onClick={() => setTheme(value)}
                >
                  <span className="reading-theme-swatch" aria-hidden="true" />
                  <span>{t(`theme.${value}`)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="reading-studio-section reading-size-row">
            <span className="reading-studio-label">{t('reading.sizeQuick')}</span>
            <div className="reading-size-stepper">
              <button
                type="button"
                className="btn ghost small"
                disabled={sizeIdx <= 0}
                aria-label={t('reading.size')}
                onClick={() => { if (sizeIdx > 0) updatePrefs({ size: READING_SIZES[sizeIdx - 1]! }); }}
              >
                <Icon name="chevronDown" size={14} />
              </button>
              <span className="reading-size-value">{t('reading.sizeOption', { size: prefs.size })}</span>
              <button
                type="button"
                className="btn ghost small"
                disabled={sizeIdx < 0 || sizeIdx >= READING_SIZES.length - 1}
                aria-label={t('reading.size')}
                onClick={() => { if (sizeIdx >= 0 && sizeIdx < READING_SIZES.length - 1) updatePrefs({ size: READING_SIZES[sizeIdx + 1]! }); }}
              >
                <Icon name="chevronUp" size={14} />
              </button>
            </div>
          </div>

          <button
            type="button"
            className="btn reading-library-launch"
            onClick={() => {
              close();
              onOpenLibrary();
            }}
          >
            <Icon name="bookmark" size={15} />
            <span>{t('reading.library')}</span>
            {savedTotal > 0 ? <span className="badge">{savedTotal}</span> : null}
          </button>
        </div>
      )}
    </Popover>
  );
}

export function ReadingNavigatorButton({
  scroller,
  sessionKey,
  turns,
  onOpenLibrary,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  sessionKey: string;
  turns: ReadingTurnItem[];
  onOpenLibrary?: () => void;
}) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'turns' | 'headings' | 'highlights'>('turns');
  const [query, setQuery] = useState('');
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  const highlights = useSessionHighlights(sessionKey);

  useEffect(() => {
    if (!open) return;
    const root = scroller.current;
    if (!root) {
      setHeadings([]);
      return;
    }
    const found: HeadingItem[] = [];
    const nodes = root.querySelectorAll<HTMLElement>('.msg-agent > .markdown h1, .msg-agent > .markdown h2, .msg-agent > .markdown h3');
    nodes.forEach((node, idx) => {
      const text = (node.textContent ?? '').trim();
      if (!text) return;
      const tag = node.tagName.toLowerCase();
      const level = tag === 'h1' ? 1 : tag === 'h2' ? 2 : 3;
      found.push({ id: `h-${idx}`, level, text, node });
    });
    setHeadings(found);
  }, [open, scroller, turns.length]);

  const q = query.trim().toLowerCase();
  const filteredTurns = useMemo(() => (
    q ? turns.filter(item => item.prompt.toLowerCase().includes(q) || (item.response ?? '').toLowerCase().includes(q)) : turns
  ), [turns, q]);
  const filteredHeadings = useMemo(() => (
    q ? headings.filter(item => item.text.toLowerCase().includes(q)) : headings
  ), [headings, q]);
  const filteredHighlights = useMemo(() => (
    q ? highlights.filter(item => item.text.toLowerCase().includes(q)) : highlights
  ), [highlights, q]);

  const jumpToNode = (node: HTMLElement | null) => {
    if (!node) return;
    setOpen(false);
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashReadingTarget(node);
  };

  return (
    <>
      <button
        type="button"
        className="btn ghost icon small"
        title={t('reading.navigator')}
        aria-label={t('reading.navigator')}
        aria-expanded={open}
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
      >
        <Icon name="listTree" size={16} />
      </button>
      {open ? (
        <Modal
          title={t('reading.navigator')}
          className="reading-navigator-dialog"
          onClose={() => setOpen(false)}
          footer={onOpenLibrary ? (
            <>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setOpen(false);
                  onOpenLibrary();
                }}
              >
                <Icon name="bookmark" size={14} />
                <span>{t('reading.library')}</span>
              </button>
              <span className="spacer" />
              <button type="button" className="btn small" onClick={() => setOpen(false)}>{t('common.close')}</button>
            </>
          ) : undefined}
        >
          <div className="reading-nav-head">
            <div className="seg" role="tablist" aria-label={t('reading.navigator')}>
              <button type="button" role="tab" aria-pressed={tab === 'turns'} onClick={() => setTab('turns')}>
                {t('reading.navTurns')} ({turns.length})
              </button>
              <button type="button" role="tab" aria-pressed={tab === 'headings'} onClick={() => setTab('headings')}>
                {t('reading.navHeadings')} ({headings.length})
              </button>
              <button type="button" role="tab" aria-pressed={tab === 'highlights'} onClick={() => setTab('highlights')}>
                {t('reading.navHighlights')} ({highlights.length})
              </button>
            </div>
            <div className="search">
              <Icon name="search" size={15} />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={t('reading.navSearch')}
                aria-label={t('reading.navSearch')}
              />
            </div>
          </div>

          <div className="reading-nav-list">
            {tab === 'turns' ? (
              filteredTurns.length ? filteredTurns.map(item => (
                <button
                  key={item.key}
                  type="button"
                  className="reading-nav-item"
                  onClick={() => {
                    setOpen(false);
                    item.onJump();
                  }}
                >
                  <span className="reading-nav-meta">
                    <span className="reading-nav-index">{t('reading.turnNumber', { n: item.index + 1 })}</span>
                    {item.createdAt ? (
                      <span className="muted">
                        {new Date(item.createdAt).toLocaleString(lang === 'zh-CN' ? 'zh-CN' : 'en', {
                          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
                        })}
                      </span>
                    ) : null}
                  </span>
                  <strong className="reading-nav-title">{item.prompt}</strong>
                  {item.response ? <span className="reading-nav-excerpt">{item.response}</span> : null}
                </button>
              )) : <p className="empty compact">{t('reading.navEmptyTurns')}</p>
            ) : tab === 'headings' ? (
              filteredHeadings.length ? filteredHeadings.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className={`reading-nav-heading level-${item.level}`}
                  onClick={() => jumpToNode(item.node)}
                >
                  <span>{item.text}</span>
                </button>
              )) : <p className="empty compact">{t('reading.navEmptyHeadings')}</p>
            ) : (
              filteredHighlights.length ? filteredHighlights.map(item => (
                <div key={item.id} className="reading-hl-row">
                  <button
                    type="button"
                    className="reading-hl-jump"
                    onClick={() => {
                      const mark = scroller.current?.querySelector<HTMLElement>(`mark.reading-highlight[data-highlight-id="${CSS.escape(item.id)}"]`) ?? null;
                      jumpToNode(mark);
                    }}
                  >
                    <mark className="reading-highlight-sample">{item.text}</mark>
                  </button>
                  <button
                    type="button"
                    className="btn ghost icon small"
                    aria-label={t('reading.removeHighlight')}
                    title={t('reading.removeHighlight')}
                    onClick={() => removeHighlight(item.id)}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              )) : <p className="empty compact">{t('reading.navEmptyHighlights')}</p>
            )}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export function KnowledgeLibraryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, lang } = useI18n();
  const cards = useKnowledgeCards();
  const highlights = useAllHighlights();
  const [tab, setTab] = useState<'cards' | 'highlights'>('cards');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<SavedKnowledgeCard | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const filteredCards = useMemo(() => (
    q ? cards.filter(c => c.sessionTitle.toLowerCase().includes(q) || c.markdown.toLowerCase().includes(q)) : cards
  ), [cards, q]);
  const filteredHighlights = useMemo(() => (
    q ? highlights.filter(h => h.sessionTitle.toLowerCase().includes(q) || h.text.toLowerCase().includes(q)) : highlights
  ), [highlights, q]);

  if (!open) return null;

  const openSession = (app: 'codex' | 'agy', sessionId: string) => {
    onClose();
    navigate(app === 'agy' ? `/agy/s/${encodeURIComponent(sessionId)}` : `/s/${encodeURIComponent(sessionId)}`);
  };

  return (
    <Modal
      title={selected ? selected.sessionTitle : t('reading.library')}
      className="knowledge-library-dialog wide"
      onClose={() => {
        setSelected(null);
        onClose();
      }}
      footer={selected ? (
        <>
          <button type="button" className="btn small" onClick={() => setSelected(null)}>
            <Icon name="chevronLeft" size={14} />
            <span>{t('reading.libraryBack')}</span>
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="btn small"
            onClick={() => openSession(selected.app, selected.sessionId)}
          >
            <span>{t('reading.libraryOpenSession')}</span>
          </button>
          <button
            type="button"
            className={`btn primary small${copiedId === selected.id ? ' copied' : ''}`}
            onClick={() => {
              void copyToClipboard(selected.markdown).then(ok => {
                if (!ok) return;
                setCopiedId(selected.id);
                window.setTimeout(() => setCopiedId(null), 1400);
              });
            }}
          >
            <Icon name={copiedId === selected.id ? 'check' : 'copy'} size={14} />
            <span>{t(copiedId === selected.id ? 'common.copied' : 'common.copy')}</span>
          </button>
        </>
      ) : undefined}
    >
      {selected ? (
        <article className="knowledge-reader">
          <div className="msg-agent">
            <ConversationMarkdown text={selected.markdown} workspace={{ root: null, base: null }} />
          </div>
        </article>
      ) : (
        <div className="knowledge-library-body">
          <div className="reading-nav-head">
            <div className="seg" role="tablist" aria-label={t('reading.library')}>
              <button type="button" role="tab" aria-pressed={tab === 'cards'} onClick={() => setTab('cards')}>
                {t('reading.libraryCards')} ({cards.length})
              </button>
              <button type="button" role="tab" aria-pressed={tab === 'highlights'} onClick={() => setTab('highlights')}>
                {t('reading.libraryHighlights')} ({highlights.length})
              </button>
            </div>
            <div className="search">
              <Icon name="search" size={15} />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={t('reading.librarySearch')}
                aria-label={t('reading.librarySearch')}
              />
            </div>
          </div>

          <div className="knowledge-card-grid">
            {tab === 'cards' ? (
              filteredCards.length ? filteredCards.map(card => (
                <div key={card.id} className="knowledge-card">
                  <button type="button" className="knowledge-card-main" onClick={() => setSelected(card)}>
                    <div className="knowledge-card-meta">
                      <span className="badge">{card.app === 'agy' ? t('nav.agy') : t('nav.console')}</span>
                      <span className="knowledge-card-session">{card.sessionTitle}</span>
                      <span className="muted">
                        {new Date(card.createdAt).toLocaleDateString(lang === 'zh-CN' ? 'zh-CN' : 'en')}
                      </span>
                    </div>
                    <p className="knowledge-card-excerpt">{card.excerpt}</p>
                  </button>
                  <div className="knowledge-card-actions">
                    <button
                      type="button"
                      className="btn ghost icon small"
                      aria-label={t('common.copy')}
                      title={t('common.copy')}
                      onClick={() => {
                        void copyToClipboard(card.markdown).then(ok => {
                          if (!ok) return;
                          setCopiedId(card.id);
                          window.setTimeout(() => setCopiedId(null), 1400);
                        });
                      }}
                    >
                      <Icon name={copiedId === card.id ? 'check' : 'copy'} size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn ghost icon small"
                      aria-label={t('common.delete')}
                      title={t('common.delete')}
                      onClick={() => removeKnowledgeCard(card.id)}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              )) : <p className="empty">{t('reading.libraryEmpty')}</p>
            ) : (
              filteredHighlights.length ? filteredHighlights.map(hl => (
                <div key={hl.id} className="knowledge-card">
                  <button
                    type="button"
                    className="knowledge-card-main"
                    onClick={() => openSession(hl.app, hl.sessionId)}
                  >
                    <div className="knowledge-card-meta">
                      <span className="badge">{hl.app === 'agy' ? t('nav.agy') : t('nav.console')}</span>
                      <span className="knowledge-card-session">{hl.sessionTitle}</span>
                      <span className="muted">
                        {new Date(hl.createdAt).toLocaleDateString(lang === 'zh-CN' ? 'zh-CN' : 'en')}
                      </span>
                    </div>
                    <p className="knowledge-card-excerpt">
                      <mark className="reading-highlight-sample">{hl.text}</mark>
                    </p>
                  </button>
                  <div className="knowledge-card-actions">
                    <button
                      type="button"
                      className="btn ghost icon small"
                      aria-label={t('common.copy')}
                      title={t('common.copy')}
                      onClick={() => void copyToClipboard(hl.text)}
                    >
                      <Icon name="copy" size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn ghost icon small"
                      aria-label={t('reading.removeHighlight')}
                      title={t('reading.removeHighlight')}
                      onClick={() => removeHighlight(hl.id)}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              )) : <p className="empty">{t('reading.navEmptyHighlights')}</p>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
