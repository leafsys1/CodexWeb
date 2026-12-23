import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConsoleProject } from '../../../../shared/api.js';
import { Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { navigate } from '../../router';
import {
  fetchWorkspaceProjects,
  orcaRequest,
  probeOrcaIntegration,
  type OrcaBridgeStatus,
  type OrcaInboxMessage,
  type OrcaProjectRow,
  type OrcaRunRow,
  type OrcaTaskRow,
  type OrcaWorkerRow,
} from './collabApi';
import './collab.css';

type ProbeState =
  | { kind: 'loading' }
  | { kind: 'ready'; appVersion: string | null }
  | { kind: 'proxy_pending_restart' }
  | { kind: 'admin_required' }
  | { kind: 'offline'; message: string };

export function OrcaWorkbench({
  active,
  admin,
  onSwitchToDuo,
}: {
  active: boolean;
  admin: boolean;
  onSwitchToDuo: () => void;
}) {
  const { t } = useI18n();
  const [probe, setProbe] = useState<ProbeState>({ kind: 'loading' });
  const [status, setStatus] = useState<OrcaBridgeStatus | null>(null);
  const [projects, setProjects] = useState<OrcaProjectRow[]>([]);
  const [workspaceProjects, setWorkspaceProjects] = useState<ConsoleProject[]>([]);
  const [runs, setRuns] = useState<OrcaRunRow[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runTasks, setRunTasks] = useState<OrcaTaskRow[]>([]);
  const [runWorkers, setRunWorkers] = useState<OrcaWorkerRow[]>([]);
  const [runMessages, setRunMessages] = useState<OrcaInboxMessage[]>([]);
  const [selectedDispatchId, setSelectedDispatchId] = useState<string | null>(null);
  const [workerOutput, setWorkerOutput] = useState<string>('');
  const [workerLoading, setWorkerLoading] = useState<boolean>(false);

  // Forms
  const [importPath, setImportPath] = useState<string>('');
  const [importing, setImporting] = useState<boolean>(false);
  const [newRunObjective, setNewRunObjective] = useState<string>('');
  const [creatingRun, setCreatingRun] = useState<boolean>(false);
  const [workerAgent, setWorkerAgent] = useState<'antigravity' | 'codex' | 'dsh'>('antigravity');
  const [workerTitle, setWorkerTitle] = useState<string>('');
  const [workerSpec, setWorkerSpec] = useState<string>('');
  const [workerWorktree, setWorkerWorktree] = useState<string>('current');
  const [workerModel, setWorkerModel] = useState<string>('');
  const [workerEffort, setWorkerEffort] = useState<string>('');
  const [dispatching, setDispatching] = useState<boolean>(false);
  const [mailBody, setMailBody] = useState<string>('');
  const [sendingMail, setSendingMail] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerInfo, setBannerInfo] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [st, proj, runData] = await Promise.all([
      orcaRequest<OrcaBridgeStatus>('/status'),
      orcaRequest<{ projects: OrcaProjectRow[] }>('/projects'),
      orcaRequest<{ runs: OrcaRunRow[]; workers: OrcaWorkerRow[] }>('/runs'),
    ]);
    setStatus(st);
    setProjects(proj.projects ?? []);
    const list = runData.runs ?? [];
    setRuns(list);
    setSelectedRunId((cur) => {
      if (cur && list.some((r) => r.id === cur)) return cur;
      const nonLegacy = list.find((r) => !r.legacy);
      return nonLegacy?.id ?? list[0]?.id ?? null;
    });
  }, []);

  const checkConnection = useCallback(async () => {
    setProbe({ kind: 'loading' });
    setBannerError(null);
    const res = await probeOrcaIntegration();
    if (res.state === 'ready') {
      setProbe({ kind: 'ready', appVersion: res.info.appVersion ?? null });
      try {
        await loadAll();
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (res.state === 'proxy_pending_restart') {
      setProbe({ kind: 'proxy_pending_restart' });
      return;
    }
    if (res.state === 'admin_required') {
      setProbe({ kind: 'admin_required' });
      return;
    }
    setProbe({ kind: 'offline', message: res.state === 'error' ? res.message : res.state });
  }, [loadAll]);

  useEffect(() => {
    if (!active) return;
    void checkConnection();
    void fetchWorkspaceProjects().then(({ projects: list }) => setWorkspaceProjects(list)).catch(() => undefined);
  }, [active, admin, checkConnection]);

  const loadRunDetails = useCallback(async (runId: string) => {
    try {
      const data = await orcaRequest<{
        tasks: OrcaTaskRow[];
        workers: OrcaWorkerRow[];
        messages: OrcaInboxMessage[];
      }>(`/runs/${encodeURIComponent(runId)}`);
      setRunTasks(data.tasks ?? []);
      setRunWorkers(data.workers ?? []);
      setRunMessages(data.messages ?? []);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!active || probe.kind !== 'ready' || !selectedRunId) return;
    void loadRunDetails(selectedRunId);
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadRunDetails(selectedRunId);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [active, probe.kind, selectedRunId, loadRunDetails]);

  const loadWorkerOutput = useCallback(async (dispatchId: string) => {
    setWorkerLoading(true);
    setSelectedDispatchId(dispatchId);
    try {
      const data = await orcaRequest<{ output?: unknown; outputError?: { message?: string } | null }>(
        `/workers/${encodeURIComponent(dispatchId)}?limit=160`,
      );
      if (data.outputError?.message) {
        setWorkerOutput(`(${data.outputError.message})`);
      } else if (typeof data.output === 'string') {
        setWorkerOutput(data.output);
      } else {
        setWorkerOutput(JSON.stringify(data.output ?? {}, null, 2));
      }
    } catch (err) {
      setWorkerOutput(err instanceof Error ? err.message : String(err));
    } finally {
      setWorkerLoading(false);
    }
  }, []);

  const handleImportProject = async () => {
    if (!importPath || importing) return;
    setImporting(true);
    setBannerError(null);
    setBannerInfo(null);
    try {
      const chosen = workspaceProjects.find((p) => p.path === importPath);
      await orcaRequest('/projects/import', {
        path: importPath,
        displayName: chosen?.name,
      });
      setBannerInfo(t('collab.orca.importedOk', { name: chosen?.name || importPath }));
      await loadAll();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleCreateRun = async () => {
    const objective = newRunObjective.trim();
    if (!objective || creatingRun) return;
    setCreatingRun(true);
    setBannerError(null);
    try {
      const created = await orcaRequest<{ result?: { run?: { id?: string }; id?: string } }>('/runs', { objective });
      const newId = created.result?.run?.id || created.result?.id || null;
      setNewRunObjective('');
      await loadAll();
      if (newId) setSelectedRunId(newId);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingRun(false);
    }
  };

  const handleDispatchWorker = async () => {
    if (!selectedRunId || !workerSpec.trim() || dispatching) return;
    setDispatching(true);
    setBannerError(null);
    setBannerInfo(null);
    try {
      await orcaRequest(`/runs/${encodeURIComponent(selectedRunId)}/workers`, {
        agent: workerAgent,
        taskTitle: workerTitle.trim() || `${workerAgent} task`,
        displayName: `${workerAgent === 'antigravity' ? 'Gemini' : workerAgent === 'codex' ? 'Codex' : 'DSH'} · ${workerTitle.trim() || 'Worker'}`,
        spec: workerSpec.trim(),
        worktree: workerWorktree || 'current',
        model: workerModel.trim() || undefined,
        effort: workerModel.trim() && workerEffort.trim() ? workerEffort.trim() : undefined,
        keepOpen: true,
      });
      setWorkerTitle('');
      setWorkerSpec('');
      setBannerInfo(t('collab.orca.dispatchedOk', { agent: workerAgent }));
      await loadRunDetails(selectedRunId);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setDispatching(false);
    }
  };

  const handleWorkerAction = async (dispatchId: string, action: 'stop' | 'release') => {
    setBannerError(null);
    try {
      await orcaRequest(`/workers/${encodeURIComponent(dispatchId)}/${action}`, {});
      if (selectedRunId) await loadRunDetails(selectedRunId);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSendMail = async () => {
    if (!selectedDispatchId || !mailBody.trim() || sendingMail) return;
    setSendingMail(true);
    setBannerError(null);
    try {
      await orcaRequest(`/workers/${encodeURIComponent(selectedDispatchId)}/send`, {
        body: mailBody.trim(),
      });
      setMailBody('');
      if (selectedRunId) await loadRunDetails(selectedRunId);
      await loadWorkerOutput(selectedDispatchId);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingMail(false);
    }
  };

  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) ?? null,
    [runs, selectedRunId],
  );

  if (probe.kind === 'loading') {
    return (
      <div className="collab-orca-center">
        <Spinner label={t('collab.orca.connecting')} />
      </div>
    );
  }

  if (probe.kind === 'admin_required') {
    return (
      <div className="collab-orca-center">
        <div className="collab-status-card">
          <Icon name="lock" size={26} />
          <h3>{t('collab.orca.adminTitle')}</h3>
          <p className="muted">{t('collab.orca.adminDesc')}</p>
          <div className="collab-status-actions">
            <button type="button" className="btn primary" onClick={() => navigate('/admin')}>
              {t('agy.unlockAdmin')}
            </button>
            <button type="button" className="btn" onClick={onSwitchToDuo}>
              {t('collab.orca.useDuoNow')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (probe.kind === 'proxy_pending_restart') {
    return (
      <div className="collab-orca-center">
        <div className="collab-status-card">
          <div className="collab-hero-badge">
            <Icon name="layers" size={14} />
            <span>{t('collab.compare.orcaTag')}</span>
          </div>
          <h3>{t('collab.orca.pendingTitle')}</h3>
          <p className="muted">{t('collab.orca.pendingDesc')}</p>
          <ul className="collab-check-list">
            <li><Icon name="check" size={14} /> <span>{t('collab.orca.checkServer')}</span></li>
            <li><Icon name="check" size={14} /> <span>{t('collab.orca.checkBridge')}</span></li>
            <li><Icon name="info" size={14} /> <span>{t('collab.orca.checkProxy')}</span></li>
          </ul>
          <div className="collab-status-actions">
            <button type="button" className="btn primary" onClick={onSwitchToDuo}>
              <Icon name="sparkle" size={14} />
              <span>{t('collab.orca.useDuoNow')}</span>
            </button>
            <button type="button" className="btn" onClick={() => void checkConnection()}>
              <Icon name="refresh" size={14} />
              <span>{t('collab.orca.recheck')}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (probe.kind === 'offline') {
    return (
      <div className="collab-orca-center">
        <div className="collab-status-card">
          <Icon name="alert" size={26} />
          <h3>{t('collab.orca.offlineTitle')}</h3>
          <p className="muted">{probe.message}</p>
          <div className="collab-status-actions">
            <button type="button" className="btn primary" onClick={() => void checkConnection()}>
              <Icon name="refresh" size={14} />
              <span>{t('collab.orca.recheck')}</span>
            </button>
            <button type="button" className="btn" onClick={onSwitchToDuo}>
              {t('collab.orca.useDuoNow')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="collab-orca-layout">
      <aside className="collab-orca-rail">
        <div className="collab-orca-section">
          <div className="collab-orca-sec-head">
            <strong>{t('collab.orca.runtimeTitle')}</strong>
            <span className="collab-verdict-pill collab-verdict-pass">
              {`v${status?.appVersion || probe.appVersion || '1.4.311'}`}
            </span>
          </div>
          <p className="muted collab-orca-note">
            {t('collab.orca.runtimeMeta', { graph: status?.graphState || 'ready', pid: String(status?.pid ?? '-') })}
          </p>
        </div>

        <div className="collab-orca-section">
          <div className="collab-orca-sec-head">
            <strong>{t('collab.orca.importTitle')}</strong>
            <span className="muted">{projects.length}</span>
          </div>
          <div className="collab-orca-import-row">
            <select value={importPath} onChange={(e) => setImportPath(e.target.value)}>
              <option value="">{t('collab.orca.importSelect')}</option>
              {workspaceProjects.map((p) => (
                <option key={p.id} value={p.path}>{p.name}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              disabled={!importPath || importing}
              onClick={() => void handleImportProject()}
            >
              {t('collab.orca.importBtn')}
            </button>
          </div>
        </div>

        <div className="collab-orca-section collab-orca-runs-sec">
          <div className="collab-orca-sec-head">
            <strong>{t('collab.orca.runsTitle')}</strong>
            <button type="button" className="icon-btn" title={t('collab.orca.refresh')} onClick={() => void loadAll()}>
              <Icon name="refresh" size={14} />
            </button>
          </div>
          <div className="collab-orca-new-run">
            <input
              type="text"
              value={newRunObjective}
              placeholder={t('collab.orca.newRunPlaceholder')}
              onChange={(e) => setNewRunObjective(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateRun();
              }}
            />
            <button
              type="button"
              className="btn primary"
              disabled={!newRunObjective.trim() || creatingRun}
              onClick={() => void handleCreateRun()}
            >
              <Icon name="plus" size={14} />
            </button>
          </div>

          <div className="collab-orca-run-list">
            {runs.map((run) => (
              <button
                key={run.id}
                type="button"
                className={`collab-orca-run-item ${selectedRunId === run.id ? 'is-selected' : ''}`}
                onClick={() => setSelectedRunId(run.id)}
              >
                <span className="collab-task-title">{run.objective || run.title || run.id}</span>
                <span className="muted collab-orca-run-id">{run.id}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>

      <main className="collab-orca-main">
        {bannerError ? (
          <div className="collab-error-banner">
            <Icon name="alert" size={15} />
            <span>{bannerError}</span>
          </div>
        ) : null}
        {bannerInfo ? (
          <div className="collab-info-banner">
            <Icon name="check" size={15} />
            <span>{bannerInfo}</span>
          </div>
        ) : null}

        {selectedRun ? (
          <div className="collab-orca-scroll">
            <div className="collab-orca-card">
              <div className="collab-orca-card-head">
                <div>
                  <h3>{selectedRun.objective || selectedRun.id}</h3>
                  <span className="muted">{t('collab.orca.runIdLabel', { id: selectedRun.id })}</span>
                </div>
                <button type="button" className="btn" onClick={() => void loadRunDetails(selectedRun.id)}>
                  <Icon name="refresh" size={14} /> {t('collab.orca.refreshStatus')}
                </button>
              </div>

              <div className="collab-orca-dispatch">
                <h4>{t('collab.orca.dispatchTitle')}</h4>
                <div className="collab-form-grid">
                  <label className="collab-field">
                    <span>{t('collab.orca.agentLabel')}</span>
                    <select value={workerAgent} onChange={(e) => setWorkerAgent(e.target.value as 'antigravity' | 'codex' | 'dsh')}>
                      <option value="antigravity">{t('collab.orca.agentAgy')}</option>
                      <option value="codex">{t('collab.orca.agentCodex')}</option>
                      <option value="dsh">{t('collab.orca.agentDsh')}</option>
                    </select>
                  </label>
                  <label className="collab-field">
                    <span>{t('collab.orca.worktreeLabel')}</span>
                    <select value={workerWorktree} onChange={(e) => setWorkerWorktree(e.target.value)}>
                      <option value="current">{t('collab.orca.worktreeCurrent')}</option>
                      <option value="new-child">{t('collab.orca.worktreeChild')}</option>
                      <option value="new-top-level">{t('collab.orca.worktreeTop')}</option>
                    </select>
                  </label>
                  <label className="collab-field">
                    <span>{t('collab.orca.taskTitleLabel')}</span>
                    <input
                      type="text"
                      value={workerTitle}
                      placeholder={t('collab.orca.taskTitlePlaceholder')}
                      onChange={(e) => setWorkerTitle(e.target.value)}
                    />
                  </label>
                  <label className="collab-field">
                    <span>{t('collab.orca.modelLabel')}</span>
                    <input
                      type="text"
                      value={workerModel}
                      placeholder={t('collab.orca.modelPlaceholder')}
                      onChange={(e) => setWorkerModel(e.target.value)}
                    />
                  </label>
                  <label className="collab-field">
                    <span>{t('collab.orca.effortLabel')}</span>
                    <input
                      type="text"
                      value={workerEffort}
                      placeholder={t('collab.orca.effortPlaceholder')}
                      onChange={(e) => setWorkerEffort(e.target.value)}
                    />
                  </label>
                </div>
                <textarea
                  rows={3}
                  value={workerSpec}
                  placeholder={t('collab.orca.specPlaceholder')}
                  onChange={(e) => setWorkerSpec(e.target.value)}
                />
                <div className="collab-goal-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!workerSpec.trim() || dispatching}
                    onClick={() => void handleDispatchWorker()}
                  >
                    <Icon name="play" size={14} />
                    <span>{dispatching ? t('collab.orca.dispatching') : t('collab.orca.dispatchBtn')}</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="collab-orca-grid-2">
              <div className="collab-orca-card">
                <div className="collab-orca-card-head">
                  <h4>{t('collab.orca.workersTitle', { count: runWorkers.length })}</h4>
                  <span className="muted">{t('collab.orca.tasksCount', { count: runTasks.length })}</span>
                </div>
                {runWorkers.length === 0 ? (
                  <p className="muted">{t('collab.orca.noWorkers')}</p>
                ) : (
                  <div className="collab-orca-list">
                    {runWorkers.map((w) => {
                      const id = w.dispatchId || w.id || '';
                      return (
                        <div key={id} className={`collab-orca-row ${selectedDispatchId === id ? 'is-selected' : ''}`}>
                          <div className="collab-orca-row-main">
                            <strong>{w.displayName || w.agent || id}</strong>
                            <span className="collab-mini-tag">{w.agent || 'agent'}</span>
                            <span className="collab-mini-proj">{w.status || 'running'}</span>
                          </div>
                          {w.worktreePath ? <div className="muted collab-orca-path">{w.worktreePath}</div> : null}
                          <div className="collab-orca-row-actions">
                            <button type="button" className="chip-btn" onClick={() => void loadWorkerOutput(id)}>
                              <Icon name="terminal" size={13} /> {t('collab.orca.viewOutput')}
                            </button>
                            <button type="button" className="chip-btn" onClick={() => void handleWorkerAction(id, 'stop')}>
                              <Icon name="stop" size={13} /> {t('collab.orca.stopWorker')}
                            </button>
                            <button type="button" className="chip-btn" onClick={() => void handleWorkerAction(id, 'release')}>
                              {t('collab.orca.releaseWorker')}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="collab-orca-card">
                <div className="collab-orca-card-head">
                  <h4>{t('collab.orca.inboxTitle', { count: runMessages.length })}</h4>
                </div>
                {runMessages.length === 0 ? (
                  <p className="muted">{t('collab.orca.noMessages')}</p>
                ) : (
                  <div className="collab-orca-list">
                    {runMessages.map((m, idx) => (
                      <div key={m.id || idx} className="collab-orca-msg">
                        <div className="collab-orca-row-main">
                          <strong>{m.from || m.from_handle || 'worker'}</strong>
                          {m.subject ? <span className="collab-mini-tag">{m.subject}</span> : null}
                        </div>
                        <pre className="collab-orca-pre">{m.body || ''}</pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {selectedDispatchId ? (
              <div className="collab-orca-card">
                <div className="collab-orca-card-head">
                  <h4>{t('collab.orca.outputTitle', { id: selectedDispatchId })}</h4>
                  <button type="button" className="chip-btn" onClick={() => void loadWorkerOutput(selectedDispatchId)}>
                    <Icon name="refresh" size={13} /> {t('collab.orca.refreshOutput')}
                  </button>
                </div>
                {workerLoading ? (
                  <Spinner label={t('common.loading')} />
                ) : (
                  <pre className="collab-orca-terminal">{workerOutput || '—'}</pre>
                )}
                <div className="collab-orca-mail-bar">
                  <input
                    type="text"
                    value={mailBody}
                    placeholder={t('collab.orca.mailPlaceholder')}
                    onChange={(e) => setMailBody(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSendMail();
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!mailBody.trim() || sendingMail}
                    onClick={() => void handleSendMail()}
                  >
                    <Icon name="send" size={14} /> {t('collab.orca.sendBtn')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="collab-orca-center">
            <p className="muted">{t('collab.orca.emptyRunHint')}</p>
          </div>
        )}
      </main>
    </div>
  );
}
