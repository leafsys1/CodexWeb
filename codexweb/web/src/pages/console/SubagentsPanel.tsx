import { useEffect, useMemo, useState } from 'react';
import type { SessionInfo, SubagentDetail, SubagentInfo, SubagentsResponse } from '../../../../shared/api.js';
import type { MessageKey } from '../../../../shared/i18n/index.js';
import { ApiFailure, get } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { fmtDateTime, fmtRelative } from '../../format';
import { Icon } from '../../icons';
import { useI18n } from '../../i18n';
import { History, type ViewContext } from './Transcript';
import './subagents.css';

type PollState<T> = { path: string; data: T | null; error: unknown };

/** Only poll while needed, and never apply a response for a previously selected thread. */
function usePolling<T>(path: string | null, interval: number, revision: number | string) {
  const [state, setState] = useState<PollState<T> | null>(null);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const data = await get<T>(path);
        if (!cancelled) setState({ path, data, error: null });
      } catch (error) {
        if (!cancelled) setState(old => ({ path, data: old?.path === path ? old.data : null, error }));
      } finally {
        if (!cancelled && interval) timer = setTimeout(refresh, interval);
      }
    };
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [path, interval, revision]);
  return state?.path === path ? state : null;
}

const STATUSES = ['running', 'completed', 'idle', 'interrupted', 'failed', 'unknown'] as const;
const STATUS_KEYS: Record<SubagentInfo['status'], MessageKey> = {
  running: 'status.running',
  completed: 'status.completed',
  idle: 'subagents.idle',
  interrupted: 'status.interrupted',
  failed: 'status.failed',
  unknown: 'subagents.unknown',
};

function AgentStatus({ agent }: { agent: SubagentInfo }) {
  const { t } = useI18n();
  return <span className={`subagent-status ${agent.status}`}>
    {agent.status === 'running' ? <span className="spinner" aria-hidden="true" /> :
      <span className="subagent-status-dot" aria-hidden="true" />}
    {t(STATUS_KEYS[agent.status] ?? STATUS_KEYS.unknown)}
  </span>;
}

function AgentListView({ agents, onSelect }: { agents: SubagentInfo[]; onSelect: (id: string) => void }) {
  const { t, lang } = useI18n();
  return <div className="subagents-groups">
    {STATUSES.map(status => {
      const matching = agents.filter(agent => agent.status === status);
      if (matching.length === 0 && status !== 'running' && status !== 'completed') return null;
      return <section key={status} aria-label={t(STATUS_KEYS[status])}>
        <h3 className="subagents-section-title">{t(STATUS_KEYS[status])} · {matching.length}</h3>
        {matching.length === 0 ? <p className="subagents-empty">{t(status === 'running' ? 'subagents.noRunning' : 'subagents.noCompleted')}</p> :
          <ul className="subagents-list">
            {matching.map(agent => <li key={agent.id}>
              <button type="button" className="subagent-row" onClick={() => onSelect(agent.id)}>
                <span className={`subagent-avatar ${agent.status}`} aria-hidden="true"><Icon name="user" size={18}/></span>
                <span className="subagent-description">
                  <span className="subagent-name">{agent.name}</span>
                  {agent.model || agent.effort || agent.depth > 1 ? <span className="subagent-meta">
                    {[agent.model, agent.effort, agent.depth > 1 ? t('subagents.depth', { depth: agent.depth }) : null].filter(Boolean).join(' · ')}
                  </span> : null}
                </span>
                <span className="subagent-time" title={fmtDateTime(lang, agent.updatedAt)}>{fmtRelative(lang, t, agent.updatedAt)}</span>
                <Icon name="chevronRight" size={15} className="subagent-chevron"/>
              </button>
            </li>)}
          </ul>}
      </section>;
    })}
  </div>;
}

function AgentDetail({ agent, session, workspaceRoot, revision }: {
  agent: SubagentInfo;
  session: SessionInfo;
  workspaceRoot: string | null;
  revision: number;
}) {
  const { t, lang } = useI18n();
  const route = `/api/sessions/${session.id}/subagents/${encodeURIComponent(agent.id)}`;
  const terminal = agent.status === 'completed' || agent.status === 'interrupted' || agent.status === 'failed';
  const state = usePolling<SubagentDetail>(route, terminal ? 0 : 4000, terminal ? `${revision}:${agent.updatedAt}` : revision);
  const current = state?.data?.agent ?? agent;
  // Use the owning web session for authorized artifact links, but resolve paths from the child's cwd.
  const context = useMemo<ViewContext>(() => ({
    session: { ...session, cwd: current.cwd, workspacePath: current.workspacePath },
    workspaceRoot,
    readOnly: true,
  }), [session, current.cwd, current.workspacePath, workspaceRoot]);
  return <>
    <header className="subagent-detail-head">
      <div className="subagent-detail-title"><h3>{current.name}</h3><AgentStatus agent={current}/></div>
      <div className="muted subagent-meta">{[current.model, current.effort, fmtDateTime(lang, current.updatedAt)].filter(Boolean).join(' · ')}</div>
    </header>
    {state?.error ? <ErrorAlert error={state.error}/> : null}
    {!state ? <Spinner label={t('common.loading')}/> : null}
    {state?.data?.hasMore ? <div className="subagent-history-note muted">{t('subagents.historyBound')}</div> : null}
    {state?.data?.entries.length ? <div className="subagent-transcript transcript-inner">
      <History entries={state.data.entries} ctx={context}/>
    </div> : state?.data ? <p className="subagents-empty">{t('subagents.noHistory')}</p> : null}
  </>;
}

interface Props {
  session: SessionInfo;
  workspaceRoot: string | null;
  running?: boolean;
  compact?: boolean;
}

/** The main header and the selected side chat both keep their own scoped launcher. */
export function SubagentsButton({ session, workspaceRoot, running = session.running, compact }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const route = session.threadId ? `/api/sessions/${session.id}/subagents` : null;
  const state = usePolling<SubagentsResponse>(route, open ? 5000 : running ? 15000 : 0, revision);
  const agents = state?.data?.agents ?? [];
  // A failed refresh must not imply that the last displayed count is still current.
  const count = !state?.error && state?.data && agents.length ? (state.data.truncated ? '≥' : '') + agents.length : null;
  const runningCount = agents.filter(agent => agent.status === 'running').length;
  const completedCount = agents.filter(agent => agent.status === 'completed').length;
  const selected = agents.find(agent => agent.id === selectedId);
  const unavailable = state?.error instanceof ApiFailure && state.error.status === 404;
  const label = t('subagents.title');
  const title = !state?.error && state?.data && !state.data.truncated
    ? `${label} · ${t('subagents.summary', { running: runningCount, completed: completedCount })}` : label;
  const close = () => { setOpen(false); setSelectedId(null); };
  return <>
    <button type="button" className={`btn small subagents-toggle${compact ? ' subagents-toggle-compact' : ''}`}
      aria-label={label} aria-haspopup="dialog" aria-expanded={open} title={title}
      onClick={() => { setOpen(true); setRevision(value => value + 1); }}>
      <Icon name="user" size={16}/>
      {!compact ? <span className="hide-mobile">{label}</span> : null}
      {count !== null ? <span className={`subagents-count${runningCount ? ' active' : ''}`}>{count}</span> : null}
    </button>
    {open ? <Modal title={label} className="subagents-panel" onClose={close}>
      <div className="subagents-toolbar">
        {selected ? <button type="button" className="btn ghost small" onClick={() => setSelectedId(null)}>
          <Icon name="chevronRight" size={15} className="subagent-back-icon"/>{t('common.back')}
        </button> : <span className="subagent-list-heading">{t('subagents.session')}</span>}
        <button type="button" className="btn ghost icon small" onClick={() => setRevision(value => value + 1)}
          title={t('common.refresh')} aria-label={t('common.refresh')}><Icon name="refresh" size={16}/></button>
      </div>
      {state?.error ? unavailable ?
        <div className="alert warn" role="status">{t('subagents.unavailable')}</div> :
        <ErrorAlert error={state.error}/> : null}
      {selected ? <AgentDetail key={selected.id} agent={selected} session={session} workspaceRoot={workspaceRoot} revision={revision}/> :
        route && !state ? <Spinner label={t('common.loading')}/> :
          state?.data || !route ? <>
            {state?.data?.truncated ? <div className="subagent-history-note muted">{t('subagents.listBound')}</div> : null}
            <AgentListView agents={agents} onSelect={setSelectedId}/>
          </> : null}
    </Modal> : null}
  </>;
}
