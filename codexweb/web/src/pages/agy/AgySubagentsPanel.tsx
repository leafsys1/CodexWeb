import { useEffect, useState } from 'react';
import type { MessageKey } from '../../../../shared/i18n/index.js';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { fmtDateTime, fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import '../console/subagents.css';
import { agyRequest, agySessionPath, type AgySubagentDetail, type AgySubagentInfo } from './api';

const STATUSES = ['running', 'completed', 'idle', 'interrupted', 'failed', 'unknown'] as const;
const STATUS_KEYS: Record<AgySubagentInfo['status'], MessageKey> = {
  running: 'status.running',
  completed: 'status.completed',
  idle: 'subagents.idle',
  interrupted: 'status.interrupted',
  failed: 'status.failed',
  unknown: 'subagents.unknown',
};

function AgentStatus({ status }: { status: AgySubagentInfo['status'] }) {
  const { t } = useI18n();
  return <span className={`subagent-status ${status}`}>
    {status === 'running' ? <span className="spinner" aria-hidden="true" /> : <span className="subagent-status-dot" aria-hidden="true" />}
    {t(STATUS_KEYS[status] ?? STATUS_KEYS.unknown)}
  </span>;
}

function SubagentDetailView({ sessionId, agent, root, folder }: {
  sessionId: string;
  agent: AgySubagentInfo;
  root: string | null;
  folder: string | null;
}) {
  const { t, lang } = useI18n();
  const [detail, setDetail] = useState<AgySubagentDetail | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const res = await agyRequest<AgySubagentDetail>(agySessionPath(sessionId, 'subagents/' + encodeURIComponent(agent.id)));
        if (!alive) return;
        setDetail(res);
        setError(null);
        if (res.agent.status === 'running') timer = setTimeout(() => void poll(), 4000);
      } catch (err) {
        if (alive) setError(err);
      }
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [sessionId, agent.id]);

  const current = detail?.agent ?? agent;
  return <>
    <header className="subagent-detail-head">
      <div className="subagent-detail-title"><h3>{current.name}</h3><AgentStatus status={current.status} /></div>
      <div className="muted subagent-meta">{[current.typeName, current.model, fmtDateTime(lang, current.updatedAt)].filter(Boolean).join(' · ')}</div>
    </header>
    <ErrorAlert error={error} />
    {!detail && !error ? <Spinner label={t('common.loading')} /> : null}
    {detail?.hasMore ? <div className="subagent-history-note muted">{t('subagents.historyBound')}</div> : null}
    {detail?.entries.length ? <div className="subagent-transcript transcript-inner">
      {detail.entries.map(item => {
        if (item.role === 'user') return <div className="msg-user-block agy-user" key={item.id}><div className="msg-user agy-plain">{item.text}</div></div>;
        if (item.role === 'tool' && item.tool) {
          return <details className="agy-process" key={item.id}>
            <summary><Icon name="terminal" size={14} />{item.tool.title} <small>{item.tool.status}</small></summary>
            {item.tool.content ? <pre className="agy-tool-data">{typeof item.tool.content === 'string' ? item.tool.content : JSON.stringify(item.tool.content, null, 2)}</pre> : null}
          </details>;
        }
        return <div className="msg-agent" key={item.id}>
          {item.text ? <ConversationMarkdown text={item.text} workspace={{ root, base: folder }} /> : null}
        </div>;
      })}
    </div> : detail ? <p className="subagents-empty">{t('subagents.noHistory')}</p> : null}
  </>;
}

export function AgySubagentsButton({ sessionId, running, root, folder, active = true, hasHint = false }: {
  sessionId: string;
  running: boolean;
  root: string | null;
  folder: string | null;
  active?: boolean;
  hasHint?: boolean;
}) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [agents, setAgents] = useState<AgySubagentInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    // Only poll subagents when modal is open OR this is the active conversation and it actually invoked subagents.
    if (!open && !(active && hasHint)) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (open) setLoading(true);
      try {
        const res = await agyRequest<{ subagents: AgySubagentInfo[] }>(agySessionPath(sessionId, 'subagents'));
        if (!alive) return;
        setAgents(res.subagents);
        setError(null);
      } catch (err) {
        if (alive && open) setError(err);
      } finally {
        if (alive) {
          setLoading(false);
          if (open || (active && running && hasHint)) timer = setTimeout(() => void poll(), open ? 4000 : 15000);
        }
      }
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [sessionId, running, open, active, hasHint]);

  const runningCount = agents.filter(a => a.status === 'running').length;
  const completedCount = agents.filter(a => a.status === 'completed').length;
  const selected = selectedId ? agents.find(a => a.id === selectedId) ?? null : null;

  return <>
    <button type="button" className="btn small" onClick={() => setOpen(true)}
      aria-label={t('subagents.title')} title={agents.length ? t('subagents.summary', { running: runningCount, completed: completedCount }) : t('subagents.title')}>
      <Icon name="user" size={15} />
      <span className="hide-mobile">{t('subagents.title')}</span>
      {agents.length > 0 ? <span className="badge">{agents.length}</span> : null}
    </button>
    {open ? <Modal title={t('subagents.session')} wide onClose={() => { setOpen(false); setSelectedId(null); }}
      headerNavigation={selected ? <button type="button" className="btn ghost small" onClick={() => setSelectedId(null)}>
        <Icon name="chevronLeft" size={15} />{t('common.back')}
      </button> : null}>
      <ErrorAlert error={error} />
      {selected ? <SubagentDetailView sessionId={sessionId} agent={selected} root={root} folder={folder} /> : (
        loading && !agents.length ? <Spinner label={t('common.loading')} /> : !agents.length ? <p className="subagents-empty">{t('agy.subagents.none')}</p> : (
          <div className="subagents-groups">
            {STATUSES.map(status => {
              const matching = agents.filter(a => a.status === status);
              if (!matching.length && status !== 'running' && status !== 'completed') return null;
              return <section key={status} aria-label={t(STATUS_KEYS[status])}>
                <h3 className="subagents-section-title">{t(STATUS_KEYS[status])} · {matching.length}</h3>
                {!matching.length ? <p className="subagents-empty">{t(status === 'running' ? 'subagents.noRunning' : 'subagents.noCompleted')}</p> : (
                  <ul className="subagents-list">
                    {matching.map(agent => <li key={agent.id}>
                      <button type="button" className="subagent-row" onClick={() => setSelectedId(agent.id)}>
                        <span className={`subagent-avatar ${agent.status}`} aria-hidden="true"><Icon name="user" size={18} /></span>
                        <span className="subagent-description">
                          <span className="subagent-name">{agent.name}</span>
                          {agent.typeName || agent.model || agent.depth > 1 ? <span className="subagent-meta">
                            {[agent.typeName, agent.model, agent.depth > 1 ? t('subagents.depth', { depth: agent.depth }) : null].filter(Boolean).join(' · ')}
                          </span> : null}
                        </span>
                        <span className="subagent-time" title={fmtDateTime(lang, agent.updatedAt)}>{fmtRelative(lang, t, agent.updatedAt)}</span>
                        <Icon name="chevronRight" size={15} className="subagent-chevron" />
                      </button>
                    </li>)}
                  </ul>
                )}
              </section>;
            })}
          </div>
        )
      )}
    </Modal> : null}
  </>;
}
