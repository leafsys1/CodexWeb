import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { Modal, Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { orcaRequest } from './collabApi';
import {
  fetchCollabTaskDoc,
  patchServerCollabTask,
  type CollabTaskDocPayload,
  type CollabTaskRecord,
} from './collabHubApi';

interface ScannedDocCandidate {
  id: string;
  title: string;
  projectName: string;
  dirRel: string;
  resultPath: string | null;
  researchPath: string | null;
  updatedAt: number;
  resultSummary?: string;
}

export function CollabOverviewDocStage({
  task,
  workspaceRoot,
  active,
  onToggleSidebar,
  onTaskUpdated,
}: {
  task: CollabTaskRecord;
  workspaceRoot: string;
  active: boolean;
  onToggleSidebar: () => void;
  onTaskUpdated: (task: CollabTaskRecord) => void;
}) {
  const { t, lang } = useI18n();
  const effectiveResult = task.effectiveResultFile || task.resultFile || null;
  const effectiveResearch = task.effectiveResearchFile || task.researchFile || null;
  const hasResult = Boolean(effectiveResult);
  const hasResearch = Boolean(effectiveResearch);
  const [docKind, setDocKind] = useState<'result' | 'research'>(() => (hasResult ? 'result' : 'research'));
  const [doc, setDoc] = useState<CollabTaskDocPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(hasResult || hasResearch);
  const [error, setError] = useState<string | null>(null);
  const lastMtimeRef = useRef<number>(0);
  const lastBytesRef = useRef<number>(-1);

  // Picker modal state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [candidates, setCandidates] = useState<ScannedDocCandidate[]>([]);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [manualResult, setManualResult] = useState('');
  const [manualResearch, setManualResearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Reset to available doc when task or bound files change
  useEffect(() => {
    const nextKind: 'result' | 'research' = hasResult ? 'result' : 'research';
    setDocKind(nextKind);
    setDoc(null);
    lastMtimeRef.current = 0;
    lastBytesRef.current = -1;
  }, [task.id, effectiveResult, effectiveResearch, hasResult]);

  const loadVersion = useRef(0);
  const loadDoc = useCallback(async (silent = false) => {
    const version = ++loadVersion.current;
    if (!hasResult && !hasResearch) {
      setDoc(null);
      setError(null);
      setLoading(false);
      return;
    }
    // A new binding may select a different tab on the next React render.
    if (docKind === 'result' ? !hasResult : !hasResearch) return;
    if (!silent) setLoading(true);
    try {
      const next = await fetchCollabTaskDoc(task.id, docKind);
      if (version !== loadVersion.current) return;
      setError(null);
      if (!silent || next.updatedAt !== lastMtimeRef.current || next.bytes !== lastBytesRef.current) {
        lastMtimeRef.current = next.updatedAt;
        lastBytesRef.current = next.bytes;
        setDoc(next);
      }
    } catch (err) {
      if (!silent && version === loadVersion.current) {
        setDoc(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!silent && version === loadVersion.current) setLoading(false);
    }
  }, [task.id, docKind, hasResult, hasResearch]);

  useEffect(() => {
    if (!active) return;
    lastMtimeRef.current = 0;
    lastBytesRef.current = -1;
    void loadDoc(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadDoc(true);
    }, 10_000);
    return () => { loadVersion.current++; window.clearInterval(timer); };
  }, [active, loadDoc, effectiveResult, effectiveResearch]);

  const openPicker = useCallback(() => {
    setManualResult(effectiveResult || '');
    setManualResearch(effectiveResearch || '');
    setFilterText('');
    setSaveError(null);
    setScanError(null);
    setPickerOpen(true);
    setScanLoading(true);
    void orcaRequest<{ tasks?: ScannedDocCandidate[] }>('/progress?refresh=1')
      .then((res) => {
        const list = (res.tasks ?? [])
          .filter((item) => item && (item.resultPath || item.researchPath))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        setCandidates(list);
      })
      .catch((err) => {
        setScanError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setScanLoading(false));
  }, [effectiveResult, effectiveResearch]);

  const applyBinding = useCallback(async (nextResult: string | null, nextResearch: string | null) => {
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await patchServerCollabTask(task.id, {
        resultFile: nextResult && nextResult.trim() ? nextResult.trim() : null,
        researchFile: nextResearch && nextResearch.trim() ? nextResearch.trim() : null,
      });
      onTaskUpdated(updated);
      setPickerOpen(false);
      lastMtimeRef.current = 0;
      lastBytesRef.current = -1;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [task.id, onTaskUpdated]);

  const filteredCandidates = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((c) => {
      const hay = `${c.title} ${c.projectName} ${c.dirRel} ${c.resultPath || ''} ${c.researchPath || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [candidates, filterText]);

  const isCurrentCandidate = useCallback((c: ScannedDocCandidate) => {
    const curRes = effectiveResult || '';
    const curRsh = effectiveResearch || '';
    if (c.resultPath && curRes && (curRes === c.resultPath || curRes.endsWith('/' + c.resultPath))) return true;
    if (c.researchPath && curRsh && (curRsh === c.researchPath || curRsh.endsWith('/' + c.researchPath))) return true;
    return false;
  }, [effectiveResult, effectiveResearch]);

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
              {doc?.path || (docKind === 'result' ? effectiveResult : effectiveResearch) || task.cwd}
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
            className="btn small"
            title={t('hub.overview.pickerTitle')}
            onClick={openPicker}
          >
            <Icon name="folder" size={14} />
            <span>{t('hub.overview.changeDocs')}</span>
          </button>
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
            {!hasResult && !hasResearch ? (
              <div className="hub-empty-doc">
                <p className="muted">{t('hub.overview.unboundHint')}</p>
                <button type="button" className="btn primary small" onClick={openPicker} style={{ marginTop: 12 }}>
                  <Icon name="folder" size={14} />
                  <span>{t('hub.overview.changeDocs')}</span>
                </button>
              </div>
            ) : loading && !doc ? (
              <div className="hub-center"><Spinner label={t('common.loading')} /></div>
            ) : error ? (
              <div className="hub-empty-doc">
                <p className="muted">{t('overview.doc.empty')}</p>
                <p className="muted" style={{ fontSize: 12 }}>{error}</p>
                <button type="button" className="btn small" onClick={openPicker} style={{ marginTop: 12 }}>
                  <Icon name="folder" size={14} />
                  <span>{t('hub.overview.changeDocs')}</span>
                </button>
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

      {pickerOpen ? (
        <Modal
          title={t('hub.overview.pickerTitle')}
          className="hub-doc-picker-modal"
          onClose={() => { if (!saving) setPickerOpen(false); }}
        >
          <p className="muted hub-doc-picker-hint">{t('hub.overview.pickerHint')}</p>
          <div className="hub-doc-picker-search">
            <Icon name="search" size={14} />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={t('hub.overview.pickerSearch')}
              autoFocus
            />
          </div>

          <div className="hub-doc-picker-list">
            {scanLoading ? (
              <div className="hub-doc-picker-empty"><Spinner label={t('common.loading')} /></div>
            ) : scanError ? (
              <div className="hub-doc-picker-empty muted">{scanError}</div>
            ) : filteredCandidates.length === 0 ? (
              <div className="hub-doc-picker-empty muted">{t('hub.overview.pickerEmpty')}</div>
            ) : (
              filteredCandidates.map((c) => {
                const current = isCurrentCandidate(c);
                return (
                  <div key={c.id} className={`hub-doc-picker-item ${current ? 'is-current' : ''}`}>
                    <div className="hub-doc-picker-item-main">
                      <div className="hub-doc-picker-item-head">
                        <span className="hub-doc-picker-item-title" title={c.title}>{c.title || c.dirRel}</span>
                        {current ? <span className="hub-doc-picker-badge">{t('hub.overview.pickerCurrent')}</span> : null}
                      </div>
                      <div className="hub-doc-picker-item-meta mono" title={c.dirRel}>
                        <span>{c.dirRel}</span>
                        {c.updatedAt ? <span>· {fmtRelative(lang, t, c.updatedAt)}</span> : null}
                      </div>
                      <div className="hub-doc-picker-item-files">
                        {c.resultPath ? <span className="hub-doc-file-pill">{c.resultPath.split('/').pop()}</span> : null}
                        {c.researchPath ? <span className="hub-doc-file-pill">{c.researchPath.split('/').pop()}</span> : null}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn small ${current ? '' : 'primary'}`}
                      disabled={saving}
                      onClick={() => void applyBinding(c.resultPath, c.researchPath)}
                    >
                      {current ? <Icon name="check" size={13} /> : null}
                      <span>{t('hub.overview.pickerUse')}</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="hub-doc-picker-manual">
            <div className="hub-doc-picker-manual-title">{t('hub.overview.pickerManual')}</div>
            <label className="hub-doc-picker-field">
              <span>{t('hub.overview.pickerResultLabel')}</span>
              <input
                type="text"
                className="mono"
                value={manualResult}
                onChange={(e) => setManualResult(e.target.value)}
                placeholder={t('hub.overview.pickerResultPlaceholder')}
              />
            </label>
            <label className="hub-doc-picker-field">
              <span>{t('hub.overview.pickerResearchLabel')}</span>
              <input
                type="text"
                className="mono"
                value={manualResearch}
                onChange={(e) => setManualResearch(e.target.value)}
                placeholder={t('hub.overview.pickerResearchPlaceholder')}
              />
            </label>
          </div>

          {saveError ? <p className="hub-doc-picker-error" role="alert">{saveError}</p> : null}

          <div className="hub-doc-picker-footer">
            <button
              type="button"
              className="btn small"
              disabled={saving}
              onClick={() => void applyBinding(null, null)}
            >
              {t('hub.overview.pickerResetAuto')}
            </button>
            <span className="spacer" />
            <button
              type="button"
              className="btn small"
              disabled={saving}
              onClick={() => setPickerOpen(false)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn primary small"
              disabled={saving}
              onClick={() => void applyBinding(manualResult || null, manualResearch || null)}
            >
              {t('hub.overview.pickerSave')}
            </button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
