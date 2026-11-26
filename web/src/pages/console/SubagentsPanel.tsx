import { useEffect, useMemo, useState } from 'react';
import type { SessionInfo, SubagentDetail, SubagentInfo, SubagentStatus, SubagentsResponse } from '../../../../shared/api.js';
import type { MessageKey } from '../../../../shared/i18n/index.js';
import { get } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { fmtDateTime, fmtRelative } from '../../format';
import { Icon } from '../../icons';
import { useI18n } from '../../i18n';
import { History, type ViewContext } from './Transcript';
import './subagents.css';

const STATUS_ORDER: SubagentStatus[] = ['running', 'completed', 'idle', 'interrupted', 'failed', 'unknown'];
const STATUS: Record<SubagentStatus, MessageKey> = {
  running: 'status.running',
  completed: 'status.completed',
  idle: 'subagents.idle',
  interrupted: 'status.interrupted',
  failed: 'status.failed',
  unknown: 'subagents.unknown',
};

function useUpdates<T>(url: string | null, interval: number, revision: number) {
  const [state, setState] = useState<{ url: string; data: T | null; error: unknown } | null>(null);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (document.hidden && interval) return;
        const data = await get<T>(url);
        if (!cancelled) setState({ url, data, error: null });
      } catch (error) {
        if (!cancelled) setState(previous => ({ url, data: previous?.url === url ? previous.data : null, error }));
      } finally {
        if (!cancelled && interval) timer = setTimeout(refresh, interval);
      }
    };
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [url, interval, revision]);
  return state?.url === url ? state : null;
}

function AgentList({ agents, onSelect }: { agents: SubagentInfo[]; onSelect: (agent: SubagentInfo) => void }) {
  const { lang, t } = useI18n();
  if (agents.length === 0) return <p className="subagents-empty">{t('subagents.empty')}</p>;
  return <div className="subagent-groups">
    {STATUS_ORDER.map(status => {
      const group = agents.filter(agent => agent.status === status);
      if (group.length === 0) return null;
      return <section key={status}>
        <h3>{t(STATUS[status])} · {group.length}</h3>
        <ul className="subagent-list">
          {group.map(agent => <li key={agent.id}>
            <button type="button" className="subagent-row" onClick={() => onSelect(agent)}>
              <span className={`subagent-avatar ${agent.status}`} aria-hidden="true"><Icon name="user" size={18} /></span>
              <span className="subagent-labels">
                <strong>{agent.name}</strong>
                <span className="muted subagent-meta">
                  {[agent.model, agent.effort, agent.depth > 1 ? t('subagents.depth', { n: agent.depth }) : null].filter(Boolean).join(' · ') || t('turn.modelUnconfirmed')}
                </span>
              </span>
              {agent.updatedAt > 0 ? <span className="muted subagent-recency" title={fmtDateTime(lang, agent.updatedAt)}>
                {fmtRelative(lang, t, agent.updatedAt)}
              </span> : null}
              <Icon name="chevronRight" size={14} />
            </button>
          </li>)}
        </ul>
      </section>;
    })}
  </div>;
}

function AgentDetail({ agent, session, workspaceRoot, revision }: {
  agent: SubagentInfo; session: SessionInfo; workspaceRoot: string | null; revision: number;
}) {
  const { t, lang } = useI18n();
  const refresh = agent.status === 'running' || agent.status === 'unknown';
  const state = useUpdates<SubagentDetail>(`/api/sessions/${session.id}/subagents/${encodeURIComponent(agent.id)}`, refresh ? 5000 : 0, revision);
  const current = state?.data?.agent ?? agent;
  const entries = state?.data?.entries;
  const context = useMemo<ViewContext>(() => ({
    session: { ...session, workspacePath: current.workspacePath, cwd: workspaceRoot === null ? session.cwd : [workspaceRoot, current.workspacePath].filter(Boolean).join('/') },
    workspaceRoot,
    endedTurnKeys: new Set(entries?.flatMap(entry => entry.turnId ? [`t:${entry.turnId}`] : [])),
  }), [session, current.workspacePath, workspaceRoot, entries]);
  return <>
    <header className="subagent-detail-head">
      <div className="subagent-detail-title">
        <h3>{current.name}</h3>
        {current.status === 'running' ? <Spinner label={t(STATUS.running)} /> : <span className="badge">{t(STATUS[current.status])}</span>}
      </div>
      <p className="muted subagent-meta">
        {[current.model ?? t('turn.modelUnconfirmed'), current.effort, current.updatedAt > 0 ? fmtDateTime(lang, current.updatedAt) : null].filter(Boolean).join(' · ')}
      </p>
    </header>
    <ErrorAlert error={state?.error} />
    {!state ? <Spinner label={t('common.loading')} /> : null}
    {state?.data?.hasMore ? <p className="muted subagent-meta">{t('subagents.historyBound')}</p> : null}
    {entries?.length ? <div className="subagent-transcript"><History entries={entries} ctx={context} /></div>
      : state?.data ? <p className="subagents-empty">{t('subagents.noHistory')}</p> : null}
  </>;
}

export function SubagentsButton({ session, workspaceRoot, running }: { session: SessionInfo; workspaceRoot: string | null; running: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<SubagentInfo | null>(null);
  const [revision, setRevision] = useState(0);
  const base = session.threadId ? `/api/sessions/${session.id}/subagents` : null;
  const summary = useUpdates<SubagentsResponse>(!open && base ? base + '?summary=1' : null, running ? 15000 : 0, revision);
  const list = useUpdates<SubagentsResponse>(open ? base : null, 6000, revision);
  const agents = list?.data?.agents ?? [];
  const tally = open ? list : summary;
  const count = tally?.error ? null : tally?.data?.count ?? null;
  const label = t('subagents.title');
  return <>
    <button type="button" className="btn small subagents-toggle" aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      title={count === null ? label : `${label} · ${tally?.data?.truncated ? '≥' : ''}${count}`}
      onClick={() => { setSelected(null); setOpen(true); }}>
      <Icon name="user" size={16} />
      <span className="hide-mobile">{label}</span>
      {count !== null && count > 0 ? <span className="subagents-count">{tally?.data?.truncated ? '≥' : ''}{count}</span> : null}
    </button>
    {open ? <Modal title={label} className="subagents-panel" onClose={() => setOpen(false)}>
      <div className="subagents-toolbar">
        {selected ? <button className="btn ghost small" type="button" onClick={() => setSelected(null)}>
          <Icon name="chevronRight" size={14} className="subagent-back-icon" />{t('common.back')}
        </button> : null}
        <button className="btn ghost small icon" type="button" aria-label={t('common.refresh')} title={t('common.refresh')}
          onClick={() => setRevision(value => value + 1)}><Icon name="refresh" size={16} /></button>
      </div>
      {selected
        ? <AgentDetail key={selected.id} agent={agents.find(agent => agent.id === selected.id) ?? selected}
            session={session} workspaceRoot={workspaceRoot} revision={revision} />
        : <>
            <ErrorAlert error={list?.error} />
            {list?.data?.truncated ? <p className="muted subagent-meta">{t('subagents.listBound')}</p> : null}
            {base && !list ? <Spinner label={t('common.loading')} /> : list?.data || !base ? <AgentList agents={agents} onSelect={setSelected} /> : null}
          </>}
    </Modal> : null}
  </>;
}
