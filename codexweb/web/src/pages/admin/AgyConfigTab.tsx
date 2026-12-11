import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiFailure } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { fmtDateTime, fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import {
  agyRequest, type AgyAccountUsage, type AgyAdminConfig, type AgyMcpServer, type AgyPluginInfo,
} from '../agy/api';

function AddMcpModal({ onClose, onSaved }: {
  onClose: () => void;
  onSaved: (servers: AgyMcpServer[]) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [type, setType] = useState<'http' | 'stdio'>('http');
  const [url, setUrl] = useState('');
  const [headersRaw, setHeadersRaw] = useState('');
  const [command, setCommand] = useState('');
  const [argsRaw, setArgsRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      for (const line of headersRaw.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim();
          if (k) headers[k] = v;
        }
      }
      const args = argsRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const res = await agyRequest<{ mcpServers: AgyMcpServer[] }>('/admin/mcp', {
        action: 'upsert',
        name: name.trim(),
        type,
        ...(type === 'http' ? { url: url.trim(), headers } : { command: command.trim(), args }),
      });
      onSaved(res.mcpServers);
      onClose();
    } catch (cause) {
      setError(cause);
      setBusy(false);
    }
  }

  return <Modal title={t('agy.config.mcpAdd')} onClose={busy ? () => {} : onClose}>
    <form className="agy-form" onSubmit={submit}>
      <div className="field">
        <label htmlFor="agy-mcp-name">{t('mcp.name')}</label>
        <input id="agy-mcp-name" className="mono" value={name} onChange={e => setName(e.target.value)} required maxLength={80} spellCheck={false} autoFocus />
      </div>
      <div className="field">
        <label htmlFor="agy-mcp-type">{t('agy.config.mcpType')}</label>
        <select id="agy-mcp-type" value={type} onChange={e => setType(e.target.value === 'stdio' ? 'stdio' : 'http')}>
          <option value="http">{t('mcp.transport.http')}</option>
          <option value="stdio">{t('mcp.transport.stdio')}</option>
        </select>
      </div>
      {type === 'http' ? <>
        <div className="field">
          <label htmlFor="agy-mcp-url">{t('mcp.url')}</label>
          <input id="agy-mcp-url" className="mono" type="url" value={url} onChange={e => setUrl(e.target.value)} required spellCheck={false} />
        </div>
        <div className="field">
          <label htmlFor="agy-mcp-headers">{t('agy.config.mcpHeaders')}</label>
          <textarea id="agy-mcp-headers" className="mono" rows={3} value={headersRaw} onChange={e => setHeadersRaw(e.target.value)} spellCheck={false} />
        </div>
      </> : <>
        <div className="field">
          <label htmlFor="agy-mcp-command">{t('mcp.command')}</label>
          <input id="agy-mcp-command" className="mono" value={command} onChange={e => setCommand(e.target.value)} required spellCheck={false} />
        </div>
        <div className="field">
          <label htmlFor="agy-mcp-args">{t('mcp.args')}</label>
          <textarea id="agy-mcp-args" className="mono" rows={3} value={argsRaw} onChange={e => setArgsRaw(e.target.value)} spellCheck={false} />
          <span className="hint">{t('mcp.argsHint')}</span>
        </div>
      </>}
      <ErrorAlert error={error} />
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className="btn primary" disabled={busy || !name.trim()}>{t('common.save')}</button>
      </div>
    </form>
  </Modal>;
}

export function AgyConfigTab({ onAdminLost }: { onAdminLost: () => void }) {
  const { t, lang } = useI18n();
  const [data, setData] = useState<AgyAdminConfig | null>(null);
  const [account, setAccount] = useState<AgyAccountUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [addingMcp, setAddingMcp] = useState(false);

  const load = useCallback(async (forceQuota = false) => {
    setLoading(true);
    setError(null);
    try {
      const [cfg, acct] = await Promise.all([
        agyRequest<AgyAdminConfig>('/admin/config'),
        agyRequest<AgyAccountUsage>(forceQuota ? '/account?refresh=1' : '/account').catch(() => null),
      ]);
      setData(cfg);
      if (acct) setAccount(acct);
    } catch (cause) {
      if (cause instanceof ApiFailure && (cause.status === 401 || cause.code === 'admin_required')) {
        onAdminLost();
        return;
      }
      setError(cause);
    } finally {
      setLoading(false);
    }
  }, [onAdminLost]);

  useEffect(() => { void load(false); }, [load]);

  async function toggleMcp(server: AgyMcpServer) {
    setBusyKey(`mcp:${server.name}`);
    setError(null);
    try {
      const res = await agyRequest<{ mcpServers: AgyMcpServer[] }>('/admin/mcp', { action: 'toggle', name: server.name, enabled: !server.enabled });
      setData(prev => prev ? { ...prev, mcpServers: res.mcpServers } : prev);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusyKey(null);
    }
  }

  async function removeMcp(server: AgyMcpServer) {
    setBusyKey(`mcp:${server.name}`);
    setError(null);
    try {
      const res = await agyRequest<{ mcpServers: AgyMcpServer[] }>('/admin/mcp', { action: 'remove', name: server.name });
      setData(prev => prev ? { ...prev, mcpServers: res.mcpServers } : prev);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusyKey(null);
    }
  }

  async function togglePlugin(plugin: AgyPluginInfo) {
    setBusyKey(`plugin:${plugin.name}`);
    setError(null);
    try {
      const res = await agyRequest<{ plugins: AgyPluginInfo[] }>('/admin/plugins', { name: plugin.name, enabled: !plugin.enabled });
      setData(prev => prev ? { ...prev, plugins: res.plugins } : prev);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusyKey(null);
    }
  }

  return <div className="agy-admin-config">
    <div className="row" style={{ alignItems: 'center', gap: 8 }}>
      <h2 className="section-title" style={{ margin: 0 }}><Icon name="sparkle" /> {t('agy.config.title')}</h2>
      <span className="spacer" />
      <button type="button" className="btn ghost small" disabled={loading} onClick={() => void load(true)}>
        <Icon name="refresh" size={14} />{t('common.refresh')}
      </button>
    </div>
    {data ? <p className="muted mono" style={{ margin: 0, fontSize: 12 }}>{t('agy.config.configDir')}: {data.configDir}</p> : null}
    <ErrorAlert error={error} />
    {loading && !data ? <Spinner label={t('common.loading')} /> : null}

    {account ? <section className="card">
      <div className="agy-admin-card-head">
        <Icon name="user" size={16} />
        <strong>{t('agy.account.title')}</strong>
        <span className="spacer" />
        {account.updatedAt ? <small className="muted">{t('overview.updatedAt', { time: fmtRelative(lang, t, account.updatedAt) })}</small> : null}
      </div>
      <dl className="agy-account-kv">
        <div><dt>{t('agy.account.email')}</dt><dd className="mono">{account.account.email || t('agy.account.unknownEmail')}</dd></div>
        {account.account.authMethod ? <div><dt>{t('agy.account.authMethod')}</dt><dd className="mono">{account.account.authMethod}</dd></div> : null}
        {account.version ? <div><dt>{t('agy.account.version')}</dt><dd className="mono">{account.version}</dd></div> : null}
        {account.credits && account.credits.remaining !== null ? <div><dt>{t('agy.account.credits')}</dt><dd><strong>{account.credits.remaining}</strong></dd></div> : null}
      </dl>
      {account.usage?.groups.length ? <div className="agy-quota-groups">
        {account.usage.groups.map(group => <div className="agy-quota-group" key={group.name}>
          <div className="agy-quota-group-title">{group.name}</div>
          {group.description ? <p className="hint" style={{ margin: '0 0 6px' }}>{group.description}</p> : null}
          {group.buckets.map(bucket => {
            const label = bucket.window === '5h'
              ? t('agy.account.window5h')
              : bucket.window === 'weekly'
                ? t('agy.account.windowWeekly')
                : bucket.name;
            const severity = bucket.remainingPercent <= 10 ? 'bad' : bucket.remainingPercent <= 25 ? 'warn' : '';
            const resetMs = bucket.resetTime ? Date.parse(bucket.resetTime) : NaN;
            const resetText = Number.isFinite(resetMs) ? fmtDateTime(lang, resetMs) : null;
            return <div className="agy-quota-bucket" key={bucket.id}>
              <div className="agy-quota-bucket-head">
                <span>{label}</span>
                <strong className={severity ? `agy-quota-${severity}` : undefined}>
                  {t('agy.account.remaining', { percent: Math.round(bucket.remainingPercent) })}
                </strong>
              </div>
              <div className="agy-quota-track" aria-hidden="true">
                <span className={severity ? `agy-quota-fill-${severity}` : undefined}
                  style={{ width: `${Math.max(0, Math.min(100, bucket.remainingPercent))}%` }} />
              </div>
              {resetText ? <small className="muted">{t('agy.account.resetsAt', { time: resetText })}</small> : null}
            </div>;
          })}
        </div>)}
      </div> : <p className="muted" style={{ marginBottom: 0 }}>{t('agy.account.quotaUnavailable')}</p>}
    </section> : null}

    {data ? <>
      <section className="card">
        <div className="agy-admin-card-head">
          <Icon name="plug" size={16} />
          <strong>{t('agy.config.mcp')}</strong>
          <span className="spacer" />
          <button type="button" className="btn small primary" onClick={() => setAddingMcp(true)}>
            <Icon name="plus" size={14} />{t('agy.config.mcpAdd')}
          </button>
        </div>
        <p className="hint" style={{ marginTop: 0 }}>{t('agy.config.mcpHint')}</p>
        {!data.mcpServers.length ? <p className="muted">{t('agy.config.mcpEmpty')}</p> : (
          <ul className="agy-admin-list">
            {data.mcpServers.map(server => <li className="agy-admin-row" key={server.name}>
              <div className="agy-admin-row-info">
                <strong className="mono">{server.name}</strong>
                <span className="agy-admin-row-meta mono">
                  {server.type === 'http' ? server.url : [server.command, ...server.args].filter(Boolean).join(' ')}
                </span>
              </div>
              <button type="button" className="btn small" disabled={busyKey === `mcp:${server.name}`}
                onClick={() => void toggleMcp(server)}>
                {t(server.enabled ? 'common.on' : 'common.off')}
              </button>
              <button type="button" className="btn ghost small danger-text" disabled={busyKey === `mcp:${server.name}`}
                aria-label={t('mcp.remove')} title={t('mcp.remove')} onClick={() => void removeMcp(server)}>
                <Icon name="trash" size={14} />
              </button>
            </li>)}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="agy-admin-card-head">
          <Icon name="sparkle" size={16} />
          <strong>{t('agy.config.skills')}</strong>
          <span className="badge">{data.skills.length}</span>
        </div>
        {!data.skills.length ? <p className="muted">{t('agy.config.skillsEmpty')}</p> : (
          <ul className="agy-admin-list">
            {data.skills.map(skill => <li className="agy-admin-row" key={skill.path}>
              <div className="agy-admin-row-info">
                <span><strong>{skill.name}</strong> <span className="muted">({skill.scope})</span></span>
                {skill.description ? <span className="agy-admin-row-meta">{skill.description}</span> : null}
              </div>
            </li>)}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="agy-admin-card-head">
          <Icon name="puzzle" size={16} />
          <strong>{t('agy.config.plugins')}</strong>
          <span className="badge">{data.plugins.length}</span>
        </div>
        {!data.plugins.length ? <p className="muted">{t('agy.config.pluginsEmpty')}</p> : (
          <ul className="agy-admin-list">
            {data.plugins.map(plugin => <li className="agy-admin-row" key={plugin.name}>
              <div className="agy-admin-row-info">
                <strong className="mono">{plugin.name}</strong>
              </div>
              <button type="button" className="btn small" disabled={busyKey === `plugin:${plugin.name}`}
                onClick={() => void togglePlugin(plugin)}>
                {t(plugin.enabled ? 'common.on' : 'common.off')}
              </button>
            </li>)}
          </ul>
        )}
      </section>
    </> : null}

    {addingMcp ? <AddMcpModal onClose={() => setAddingMcp(false)} onSaved={mcpServers => {
      setData(prev => prev ? { ...prev, mcpServers } : prev);
    }} /> : null}
  </div>;
}
