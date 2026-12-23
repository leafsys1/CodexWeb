import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '../../clipboard';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { navigate } from '../../router';
import {
  fetchResearchBoard,
  fetchTaskDocument,
  type HarnessId,
  type ProgressTaskRecord,
  type ResearchBoardSnapshot,
  type TaskStatusKind,
} from './overviewApi';
import './overview.css';

type StatusFilter = 'active' | 'running' | 'attention' | 'done' | 'all';
type DocTab = 'result' | 'research';

const HARNESS_ORDER: readonly HarnessId[] = ['codex', 'agy', 'dsh'];
const ACTIVE_WINDOW_MS = 72 * 60 * 60 * 1000;

export function OverviewPage({ active, admin }: { active: boolean; admin: boolean }) {
  const { t, lang } = useI18n();
  const [board, setBoard] = useState<ResearchBoardSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [query, setQuery] = useState<string>('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState<boolean>(false);
  const [docTab, setDocTab] = useState<DocTab>('result');
  const [docCache, setDocCache] = useState<Record<string, string>>({});
  const [docLoading, setDocLoading] = useState<boolean>(false);
  const [copiedPath, setCopiedPath] = useState<boolean>(false);
  const inFlight = useRef<boolean>(false);

  const load = useCallback(async (force = false, silent = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const next = await fetchResearchBoard(admin, force);
      setBoard(next);
      setSelectedTaskId((cur) => {
        if (cur && next.tasks.some((item) => item.id === cur)) return cur;
        return next.tasks[0]?.id ?? null;
      });
    } finally {
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, [admin]);

  useEffect(() => {
    if (!active || !admin) return;
    void load(false, Boolean(board));
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(false, true);
    }, 15000);
    const onDsh = () => { void load(false, true); };
    window.addEventListener('cc:dsh-catalog', onDsh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('cc:dsh-catalog', onDsh);
    };
  }, [active, admin, load]);

  const harnessShortName = useCallback((id: HarnessId) => {
    if (id === 'codex') return t('nav.console');
    if (id === 'agy') return t('nav.agy');
    if (id === 'dsh') return t('nav.dsh');
    return t('overview.harness.orca');
  }, [t]);

  const statusTextLabel = useCallback((kind: TaskStatusKind) => {
    if (kind === 'running') return t('overview.state.running');
    if (kind === 'blocked') return t('overview.state.blocked');
    if (kind === 'review') return t('overview.state.review');
    if (kind === 'done') return t('overview.state.done');
    return t('overview.state.idle');
  }, [t]);

  const filteredTasks = useMemo(() => {
    if (!board) return [];
    const now = Date.now();
    const q = query.trim().toLowerCase();
    return board.tasks.filter((task) => {
      if (projectFilter !== 'all' && task.projectRel !== projectFilter) return false;
      if (statusFilter === 'running' && task.status !== 'running' && !task.hasLiveRunning) return false;
      if (statusFilter === 'attention' && task.status !== 'blocked' && task.status !== 'review' && !task.hasLiveApproval) return false;
      if (statusFilter === 'done' && task.status !== 'done') return false;
      if (statusFilter === 'active') {
        const recent = now - task.updatedAt <= ACTIVE_WINDOW_MS;
        if (!recent && task.status !== 'running' && task.status !== 'blocked' && !task.hasLiveRunning) return false;
      }
      if (q) {
        const hay = `${task.title} ${task.taskId} ${task.projectName} ${task.resultSummary} ${task.researchLatestHeading ?? ''} ${task.researchLatestSnippet ?? ''} ${task.highlights.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [board, projectFilter, statusFilter, query]);

  const selectedTask: ProgressTaskRecord | null = useMemo(() => {
    if (!board) return null;
    return filteredTasks.find((t) => t.id === selectedTaskId)
      ?? board.tasks.find((t) => t.id === selectedTaskId)
      ?? filteredTasks[0]
      ?? null;
  }, [board, filteredTasks, selectedTaskId]);

  const activeDocPath = useMemo(() => {
    if (!selectedTask) return null;
    if (docTab === 'result') return selectedTask.resultPath ?? selectedTask.researchPath;
    return selectedTask.researchPath ?? selectedTask.resultPath;
  }, [selectedTask, docTab]);

  useEffect(() => {
    if (!active || !activeDocPath || docCache[activeDocPath] !== undefined) return;
    let cancelled = false;
    setDocLoading(true);
    void fetchTaskDocument(activeDocPath)
      .then((res) => {
        if (!cancelled) {
          setDocCache((prev) => ({ ...prev, [activeDocPath]: res.text }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDocCache((prev) => ({ ...prev, [activeDocPath]: '' }));
        }
      })
      .finally(() => {
        if (!cancelled) setDocLoading(false);
      });
    return () => { cancelled = true; };
  }, [active, activeDocPath, docCache]);

  const mdWorkspace = useMemo(
    () => ({
      root: board?.workspaceRoot ?? '',
      base: selectedTask && board?.workspaceRoot ? `${board.workspaceRoot}/${selectedTask.dirRel}` : (board?.workspaceRoot ?? ''),
    }),
    [board?.workspaceRoot, selectedTask],
  );

  return (
    <div className="rb-page" data-detail-open={mobileDetailOpen}>
      {/* Single crisp topbar */}
      <header className="rb-topbar">
        <div className="rb-topbar-left">
          <h1 className="rb-title">{t('overview.boardTitle')}</h1>
          {board ? (
            <div className="rb-pulse-bar" aria-label={t('overview.harnessesAria')}>
              {HARNESS_ORDER.map((id) => {
                const p = board.pulses[id];
                return (
                  <button
                    key={id}
                    type="button"
                    className={`rb-pulse-pill ${p.runningCount > 0 ? 'is-live' : ''} ${p.approvalCount > 0 ? 'is-warn' : ''}`}
                    onClick={() => navigate(p.homeHref)}
                  >
                    <span className={`rb-dot rb-dot-${p.health} ${p.runningCount > 0 ? 'is-live' : ''}`} aria-hidden="true" />
                    <span>{harnessShortName(id)}</span>
                    {p.runningCount > 0 ? <strong>{p.runningCount}</strong> : null}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="rb-topbar-right">
          <div className="rb-search">
            <Icon name="search" size={14} className="muted" />
            <input
              type="search"
              value={query}
              placeholder={t('overview.searchPlaceholder')}
              aria-label={t('overview.searchPlaceholder')}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="icon-btn"
            title={t('overview.refresh')}
            aria-label={t('overview.refresh')}
            disabled={refreshing}
            onClick={() => {
              setDocCache({});
              void load(true, true);
            }}
          >
            <Icon name="refresh" size={15} />
          </button>
        </div>
      </header>

      {/* Filter strip */}
      <div className="rb-subbar">
        <div className="rb-project-pills" role="tablist" aria-label={t('overview.projectFilterAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={projectFilter === 'all'}
            className={`rb-proj-pill ${projectFilter === 'all' ? 'is-active' : ''}`}
            onClick={() => setProjectFilter('all')}
          >
            <span>{t('overview.allProjects')}</span>
            {board ? <span className="rb-num">{board.tasks.length}</span> : null}
          </button>
          {(board?.projects ?? []).map((proj) => (
            <button
              key={proj.rel}
              type="button"
              role="tab"
              aria-selected={projectFilter === proj.rel}
              className={`rb-proj-pill ${projectFilter === proj.rel ? 'is-active' : ''}`}
              onClick={() => setProjectFilter(proj.rel)}
            >
              <span>{proj.name}</span>
              <span className="rb-num">{proj.count}</span>
            </button>
          ))}
        </div>

        <div className="rb-status-seg" role="tablist" aria-label={t('overview.statusFilterAria')}>
          {([
            ['active', t('overview.filter.active')],
            ['running', t('overview.filter.running')],
            ['attention', t('overview.filter.attention')],
            ['done', t('overview.filter.done')],
            ['all', t('overview.filter.all')],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={statusFilter === key}
              className={`rb-seg-btn ${statusFilter === key ? 'is-active' : ''}`}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Master-Detail Stage */}
      {admin && loading && !board ? (
        <div className="rb-center">
          <Spinner label={t('common.loading')} />
        </div>
      ) : !admin || board?.adminLocked ? (
        <div className="rb-center">
          <div className="rb-empty-card">
            <Icon name="lock" size={24} />
            <h3>{t('overview.adminTitle')}</h3>
            <p className="muted">{t('overview.adminDesc')}</p>
            <button type="button" className="btn primary" onClick={() => navigate('/admin')}>
              {t('agy.unlockAdmin')}
            </button>
          </div>
        </div>
      ) : (
        <div className="rb-split">
          {/* Left Master List */}
          <section className="rb-list-pane" aria-label={t('overview.taskListAria')}>
            {/* Pending Approvals Strip */}
            {(board?.pendingApprovals.length ?? 0) > 0 ? (
              <div className="rb-alert-strip">
                <div className="rb-alert-head">
                  <Icon name="alert" size={14} />
                  <span>{t('overview.attentionSection')}</span>
                </div>
                <div className="rb-alert-items">
                  {board!.pendingApprovals.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      className="rb-alert-chip"
                      onClick={() => { if (s.href) navigate(s.href); }}
                    >
                      <span>{`${harnessShortName(s.harness)} · ${s.title}`}</span>
                      <Icon name="chevronRight" size={12} />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Unlinked Live Running Sessions Strip */}
            {(board?.unlinkedRunning.length ?? 0) > 0 ? (
              <div className="rb-live-strip">
                <span className="rb-live-label">{t('overview.otherRunning')}</span>
                <div className="rb-live-chips">
                  {board!.unlinkedRunning.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      className="rb-live-chip"
                      onClick={() => {
                        if (s.href) navigate(s.href);
                      }}
                    >
                      <span className="rb-dot is-live" aria-hidden="true" />
                      <span>{`${harnessShortName(s.harness)} · ${s.title}`}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="rb-list-scroll">
              {filteredTasks.length === 0 ? (
                <div className="rb-empty-list">
                  <p className="muted">{t('overview.emptyBoard')}</p>
                  {statusFilter !== 'all' ? (
                    <button type="button" className="btn" onClick={() => setStatusFilter('all')}>
                      {t('overview.showAll')}
                    </button>
                  ) : null}
                </div>
              ) : (
                filteredTasks.map((task) => {
                  const isSelected = selectedTask?.id === task.id;
                  return (
                    <article
                      key={task.id}
                      className={`rb-row ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => {
                        setSelectedTaskId(task.id);
                        setMobileDetailOpen(true);
                        if (!task.resultPath && task.researchPath) setDocTab('research');
                        else setDocTab('result');
                      }}
                    >
                      <div className="rb-row-top">
                        <span className={`rb-state-dot rb-st-${task.status}`} aria-hidden="true" />
                        <h2 className="rb-row-title">{task.title}</h2>
                        <span className="rb-row-time">
                          {task.updatedAt ? fmtRelative(lang, t, task.updatedAt) : '—'}
                        </span>
                      </div>

                      <div className="rb-row-meta">
                        <span className="rb-row-path">{`${task.projectName} · ${task.taskId}`}</span>
                        <span className={`rb-state-tag rb-tag-${task.status}`}>
                          {statusTextLabel(task.status)}
                        </span>
                        {task.highlights.map((h) => (
                          <span key={h} className="rb-metric-tag">{h}</span>
                        ))}
                      </div>

                      {task.resultSummary ? (
                        <p className="rb-row-result">
                          <span className="rb-kicker">{t('overview.kicker.result')}</span>
                          {task.resultSummary}
                        </p>
                      ) : null}

                      {(task.researchLatestHeading || task.researchLatestSnippet) ? (
                        <p className="rb-row-research">
                          <span className="rb-kicker">{t('overview.kicker.research')}</span>
                          {task.researchMilestones > 0
                            ? t('overview.researchDigest', {
                                count: task.researchMilestones,
                                latest: task.researchLatestHeading || task.researchLatestSnippet || '',
                              })
                            : (task.researchLatestSnippet || '')}
                        </p>
                      ) : null}

                      {task.linkedSessions.length > 0 ? (
                        <div className="rb-row-links">
                          {task.linkedSessions.slice(0, 3).map((s) => (
                            <button
                              key={s.key}
                              type="button"
                              className={`rb-session-link ${s.running ? 'is-running' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (s.href) navigate(s.href);
                              }}
                            >
                              <span className={`rb-dot ${s.running ? 'is-live' : ''}`} aria-hidden="true" />
                              <span>{`${harnessShortName(s.harness)} · ${s.title}`}</span>
                              <Icon name="chevronRight" size={11} />
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </article>
                  );
                })
              )}
            </div>
          </section>

          {/* Right Detail Reader */}
          <section className="rb-detail-pane" aria-label={t('overview.detailAria')}>
            {selectedTask ? (
              <>
                <header className="rb-detail-head">
                  <div className="rb-detail-title-row">
                    <button
                      type="button"
                      className="icon-btn rb-mobile-back"
                      aria-label={t('overview.backToList')}
                      onClick={() => setMobileDetailOpen(false)}
                    >
                      <Icon name="chevronLeft" size={18} />
                    </button>
                    <div className="rb-detail-titles">
                      <h2>{selectedTask.title}</h2>
                      <div className="rb-detail-sub">
                        <span className={`rb-state-tag rb-tag-${selectedTask.status}`}>
                          {statusTextLabel(selectedTask.status)}
                        </span>
                        <span className="rb-mono-path">{selectedTask.dirRel}</span>
                        <button
                          type="button"
                          className="icon-btn rb-copy-path"
                          title={t('common.copy')}
                          onClick={() => {
                            void copyToClipboard(activeDocPath || selectedTask.dirRel).then((ok) => {
                              if (!ok) return;
                              setCopiedPath(true);
                              setTimeout(() => setCopiedPath(false), 1400);
                            });
                          }}
                        >
                          <Icon name={copiedPath ? 'check' : 'copy'} size={13} />
                        </button>
                      </div>
                    </div>
                  </div>

                  {selectedTask.linkedSessions.length > 0 ? (
                    <div className="rb-detail-sessions">
                      {selectedTask.linkedSessions.map((s) => (
                        <button
                          key={s.key}
                          type="button"
                          className={`rb-session-link ${s.running ? 'is-running' : ''}`}
                          onClick={() => {
                            if (s.href) navigate(s.href);
                          }}
                        >
                          <span className={`rb-dot ${s.running ? 'is-live' : ''}`} aria-hidden="true" />
                          <span>{`${harnessShortName(s.harness)} · ${s.title}`}</span>
                          <Icon name="chevronRight" size={11} />
                        </button>
                      ))}
                    </div>
                  ) : null}
                </header>

                <div className="rb-detail-scroll">
                  {/* Structured Dual Executive Summary */}
                  <div className="rb-summary-grid">
                    <div className="rb-sum-card">
                      <div className="rb-sum-head">
                        <strong>{t('overview.sum.resultTitle')}</strong>
                        <span className="muted">
                          {selectedTask.resultUpdatedAt ? fmtRelative(lang, t, selectedTask.resultUpdatedAt) : '—'}
                        </span>
                      </div>
                      <p className="rb-sum-text">
                        {selectedTask.resultSummary || selectedTask.statusText || t('overview.sum.noResult')}
                      </p>
                      {selectedTask.highlights.length > 0 ? (
                        <div className="rb-sum-tags">
                          {selectedTask.highlights.map((h) => (
                            <span key={h} className="rb-metric-tag">{h}</span>
                          ))}
                        </div>
                      ) : null}
                      {selectedTask.blocker ? (
                        <div className="rb-sum-note is-warn">
                          <strong>{t('overview.sum.blocker')}</strong>
                          <span>{selectedTask.blocker}</span>
                        </div>
                      ) : null}
                      {selectedTask.nextStep ? (
                        <div className="rb-sum-note">
                          <strong>{t('overview.sum.nextStep')}</strong>
                          <span>{selectedTask.nextStep}</span>
                        </div>
                      ) : null}
                    </div>

                    <div className="rb-sum-card">
                      <div className="rb-sum-head">
                        <strong>{t('overview.sum.researchTitle')}</strong>
                        <span className="muted">
                          {t('overview.sum.milestoneCount', { count: selectedTask.researchMilestones })}
                        </span>
                      </div>
                      {selectedTask.milestones.length > 0 ? (
                        <ul className="rb-milestones">
                          {selectedTask.milestones.slice(0, 4).map((m, idx) => (
                            <li key={idx}>
                              <span className="rb-ms-head">{m.heading}</span>
                              {m.snippet ? <span className="rb-ms-snip">{m.snippet}</span> : null}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="rb-sum-text muted">
                          {selectedTask.researchLatestSnippet || t('overview.sum.noResearch')}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Full Document Switcher */}
                  <div className="rb-doc-bar">
                    <div className="rb-status-seg" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={docTab === 'result'}
                        disabled={!selectedTask.resultPath}
                        className={`rb-seg-btn ${docTab === 'result' ? 'is-active' : ''}`}
                        onClick={() => setDocTab('result')}
                      >
                        {t('overview.doc.result')}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={docTab === 'research'}
                        disabled={!selectedTask.researchPath}
                        className={`rb-seg-btn ${docTab === 'research' ? 'is-active' : ''}`}
                        onClick={() => setDocTab('research')}
                      >
                        {t('overview.doc.research')}
                      </button>
                    </div>
                    {activeDocPath ? <span className="rb-mono-path">{activeDocPath}</span> : null}
                  </div>

                  <div className="rb-doc-body">
                    {docLoading && activeDocPath && docCache[activeDocPath] === undefined ? (
                      <div className="rb-center">
                        <Spinner label={t('common.loading')} />
                      </div>
                    ) : activeDocPath && docCache[activeDocPath] ? (
                      <ConversationMarkdown text={docCache[activeDocPath]} workspace={mdWorkspace} />
                    ) : (
                      <p className="muted">{t('overview.doc.empty')}</p>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="rb-center">
                <p className="muted">{t('overview.selectHint')}</p>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
