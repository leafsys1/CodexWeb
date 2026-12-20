import { useCallback, useEffect, useRef, useState } from 'react';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { fetchCollabTaskDoc, type CollabTaskDocPayload, type CollabTaskRecord } from './collabHubApi';

export function CollabOverviewDocStage({
  task,
  workspaceRoot,
  active,
  onToggleSidebar,
}: {
  task: CollabTaskRecord;
  workspaceRoot: string;
  active: boolean;
  onToggleSidebar: () => void;
}) {
  const { t, lang } = useI18n();
  const hasResult = Boolean(task.effectiveResultFile || task.resultFile);
  const hasResearch = Boolean(task.effectiveResearchFile || task.researchFile);
  const [docKind, setDocKind] = useState<'result' | 'research'>(() => (hasResult ? 'result' : 'research'));
  const [doc, setDoc] = useState<CollabTaskDocPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const lastMtimeRef = useRef<number>(0);
  const lastBytesRef = useRef<number>(-1);

  // Reset to available doc when task changes
  useEffect(() => {
    const nextKind: 'result' | 'research' = hasResult ? 'result' : 'research';
    setDocKind(nextKind);
    setDoc(null);
    lastMtimeRef.current = 0;
    lastBytesRef.current = -1;
  }, [task.id, hasResult]);

  const loadDoc = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const next = await fetchCollabTaskDoc(task.id, docKind);
      setError(null);
      if (!silent || next.updatedAt !== lastMtimeRef.current || next.bytes !== lastBytesRef.current) {
        lastMtimeRef.current = next.updatedAt;
        lastBytesRef.current = next.bytes;
        setDoc(next);
      }
    } catch (err) {
      if (!silent) {
        setDoc(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [task.id, docKind]);

  useEffect(() => {
    if (!active) return;
    lastMtimeRef.current = 0;
    lastBytesRef.current = -1;
    void loadDoc(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadDoc(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [active, loadDoc]);

  const mdBase = doc?.path ? doc.path.split('/').slice(0, -1).join('/') : '';

  return (
    <section className="main hub-doc-stage">
      <header className="session-head hub-doc-head">
        <button
          type="button"
          className="btn ghost icon small"
          title={t('sessions.showSidebar')}
          aria-label={t('sessions.showSidebar')}
          onClick={onToggleSidebar}
        >
          <Icon name="panelLeft" />
        </button>
        <div className="titles">
          <div className="hub-doc-title-row">
            <h2 title={task.title}>{task.title}</h2>
            {task.versionTag ? <span className="hub-ver-badge">{task.versionTag}</span> : null}
            {task.runLabel ? <span className="hub-run-badge">{task.runLabel}</span> : null}
          </div>
          <div className="folder">
            <Icon name="file" size={13} />
            <span className="session-workdir" title={doc?.path || task.cwd}>
              {doc?.path || (docKind === 'result' ? (task.effectiveResultFile || task.resultFile) : (task.effectiveResearchFile || task.researchFile)) || task.cwd}
            </span>
            {doc?.updatedAt ? <span className="muted">· {fmtRelative(lang, t, doc.updatedAt)}</span> : null}
          </div>
        </div>
        <div className="session-header-actions hub-doc-actions">
          <div className="hub-seg" role="tablist" aria-label={t('hub.overview.switchAria')}>
            <button
              type="button"
              role="tab"
              aria-selected={docKind === 'result'}
              className={`hub-seg-btn ${docKind === 'result' ? 'is-active' : ''}`}
              disabled={!hasResult && docKind !== 'result'}
              onClick={() => setDocKind('result')}
            >
              {t('overview.doc.result')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={docKind === 'research'}
              className={`hub-seg-btn ${docKind === 'research' ? 'is-active' : ''}`}
              disabled={!hasResearch && docKind !== 'research'}
              onClick={() => setDocKind('research')}
            >
              {t('overview.doc.research')}
            </button>
          </div>
          <button
            type="button"
            className="btn ghost icon small"
            title={t('overview.refresh')}
            aria-label={t('overview.refresh')}
            onClick={() => void loadDoc(false)}
          >
            <Icon name="refresh" size={15} />
          </button>
        </div>
      </header>

      {task.headline ? (
        <div className="hub-doc-headline">
          <Icon name="activity" size={14} />
          <span>{task.headline}</span>
        </div>
      ) : null}

      <div className="transcript-area">
        <div className="transcript hub-doc-transcript">
          <div className="transcript-inner hub-doc-inner">
            {loading && !doc ? (
              <div className="hub-center"><Spinner label={t('common.loading')} /></div>
            ) : error ? (
              <div className="hub-empty-doc">
                <p className="muted">{t('overview.doc.empty')}</p>
                <p className="muted" style={{ fontSize: 12 }}>{error}</p>
              </div>
            ) : doc && doc.text.trim() ? (
              <article className="msg-agent hub-doc-article">
                <ConversationMarkdown
                  text={doc.text}
                  workspace={{ root: workspaceRoot || null, base: mdBase || null }}
                />
              </article>
            ) : (
              <div className="hub-empty-doc">
                <p className="muted">{t('overview.doc.empty')}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
