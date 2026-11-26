import { useEffect, useState, type FormEvent } from 'react';
import type { ModelInfo } from '../../../../shared/api.js';
import type { MessageKey } from '../../../../shared/i18n/index.js';
import { get, post, put } from '../../api';
import { useCodexStatus } from '../../codexStatus';
import { CopyButton, ErrorAlert, InfoTip, Modal, Spinner } from '../../components/ui';
import { fmtCompact, fmtDuration, fmtNumber } from '../../format';
import { useI18n } from '../../i18n';
import { Icon, type IconName } from '../../icons';
import { effortLabel } from '../console/ModelPicker';
import { FeedbackDialog } from '../console/SessionTools';
import { useAdminData } from './common';
import './codex-panels.css';

type Any = Record<string, any>;

function Card({ id, icon, title, actions, className = '', children }: { id?: string; icon: IconName; title: string; actions?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={`card codex-card ${className}`} id={id}>
      <h2 className="section-title">
        <Icon name={icon} /> {title}
        <span className="spacer" />
        {actions}
      </h2>
      {children}
    </section>
  );
}

function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="knob" />
    </button>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function Unavailable({ data }: { data: Any | null }) {
  const { t } = useI18n();
  if (!data?.unavailable) return null;
  return (
    <p className="muted small-text">
      {t('codexAdmin.unavailable')} <InfoTip text={String(data.unavailable)} />
    </p>
  );
}

// ---- account ----

function AccountCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t, lang } = useI18n();
  const status = useCodexStatus();
  const acct = useAdminData<Any>('/api/admin/codex/account', onAdminLost, 30_000);
  const [login, setLogin] = useState<{ url: string | null; userCode: string | null; loginId: string | null } | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const a = acct.data;
  const usage = a?.usage && !a.usage.unavailable ? a.usage : null;
  const days: Array<{ startDate: string; tokens: number }> = usage?.dailyUsageBuckets ?? [];
  const peak = Math.max(1, ...days.map((d) => d.tokens));
  const refresh = async () => {
    await acct.reload();
    await status.refresh();
  };
  return (
    <Card icon="user" title={t('codexAdmin.account')}>
      {!a ? (
        <ErrorAlert error={acct.error} />
      ) : (
        <>
          <div className="account-row">
            <div className="avatar">
              <Icon name="user" size={18} />
            </div>
            <div className="grow">
              <div className="strong">{a.account?.email ?? (a.signedIn ? t('overview.accountChatgpt', { plan: a.account?.planType ?? '' }) : t('overview.accountNone'))}</div>
              <div className="muted small-text">{a.account?.planType ? t('codex.plan', { plan: a.account.planType }) : null}</div>
            </div>
            {a.signedIn ? (
              <button type="button" className="btn small" disabled={busy} onClick={() => void run(async () => {
                await post('/api/admin/codex/logout');
                await refresh();
              })}>
                {t('codexAdmin.signOut')}
              </button>
            ) : (
              <button type="button" className="btn small primary" disabled={busy} onClick={() => void run(async () => setLogin(await post('/api/admin/codex/login', { mode: 'deviceCode' })))}>
                {t('codexAdmin.signIn')}
              </button>
            )}
          </div>
          {usage ? (
            <>
              <div className="kpis compact">
                <div className="kpi">
                  <div className="k-label">{t('codexAdmin.lifetime')}</div>
                  <div className="k-value">{fmtCompact(lang, usage.summary?.lifetimeTokens ?? 0)}</div>
                </div>
                <div className="kpi">
                  <div className="k-label">{t('codexAdmin.peakDay')}</div>
                  <div className="k-value">{fmtCompact(lang, usage.summary?.peakDailyTokens ?? 0)}</div>
                </div>
                <div className="kpi">
                  <div className="k-label">{t('codexAdmin.streak')}</div>
                  <div className="k-value">{fmtNumber(lang, usage.summary?.currentStreakDays ?? 0)}</div>
                </div>
                <div className="kpi">
                  <div className="k-label">{t('codexAdmin.longestTurn')}</div>
                  <div className="k-value">{fmtDuration(t, (usage.summary?.longestRunningTurnSec ?? 0) * 1000)}</div>
                </div>
              </div>
              {days.length ? (
                <div className="spark" role="img" aria-label={t('codexAdmin.daily')}>
                  {[...days].reverse().map((d) => (
                    <span key={d.startDate} title={`${d.startDate}: ${fmtNumber(lang, d.tokens)}`} style={{ height: `${Math.max(6, (d.tokens / peak) * 100)}%` }} />
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
          {a.signedIn ? (
            <div className="row" style={{ marginTop: 12 }}>
              <button type="button" className="btn small" disabled={busy} onClick={() => void run(async () => {
                setOutcome((await post<{ outcome: string | null }>('/api/admin/codex/limit-reset')).outcome);
                await refresh();
              })}>
                <Icon name="refresh" size={14} />
                {t('codexAdmin.useReset')}
              </button>
              {outcome ? <span className="muted small-text">{t(`codexAdmin.reset.${outcome}` as MessageKey)}</span> : null}
            </div>
          ) : null}
          <ErrorAlert error={error} />
        </>
      )}
      {login ? (
        <Modal
          title={t('codexAdmin.signIn')}
          onClose={() => {
            setLogin(null);
            void refresh();
          }}
        >
          {login.userCode ? <div className="pair-code">{login.userCode}</div> : null}
          {login.url ? (
            <div className="row" style={{ marginTop: 12 }}>
              <code className="url-box">{login.url}</code>
              <CopyButton text={login.url} />
              <a className="btn small primary" href={login.url} target="_blank" rel="noopener noreferrer">
                <Icon name="link" size={14} />
                {t('question.openLink')}
              </a>
            </div>
          ) : null}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
            <button type="button" className="btn" onClick={() => void refresh().then(() => setLogin(null))}>
              {t('codexAdmin.done')}
            </button>
          </div>
        </Modal>
      ) : null}
    </Card>
  );
}

// ---- defaults (config.toml) ----

const DEFAULT_KEYS = ['model', 'model_reasoning_effort', 'model_reasoning_summary', 'service_tier', 'web_search', 'approvals_reviewer'] as const;

function DefaultsCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const cfg = useAdminData<Any>('/api/admin/codex/config', onAdminLost);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    get<{ models: ModelInfo[] }>('/api/codex/models')
      .then((r) => setModels(r.models))
      .catch(() => setModels([]));
  }, []);
  useEffect(() => {
    if (!cfg.data) return;
    const c = cfg.data.config ?? {};
    setForm(Object.fromEntries(DEFAULT_KEYS.map((k) => [k, typeof c[k] === 'string' ? c[k] : ''])));
  }, [cfg.data]);
  const model = models.find((m) => m.id === form.model) ?? models.find((m) => m.isDefault);
  const select = (key: string, label: string, options: Array<[string, string]>) => (
    <div className="field">
      <label htmlFor={`cd-${key}`}>{label}</label>
      <select id={`cd-${key}`} value={form[key] ?? ''} onChange={(e) => setForm({ ...form, [key]: e.target.value, ...(key === 'model' ? { model_reasoning_effort: '', service_tier: '' } : {}) })}>
        <option value="">{t('settings.codexChooses')}</option>
        {form[key] && !options.some(([v]) => v === form[key]) ? <option value={form[key]}>{form[key]}</option> : null}
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await put('/api/admin/codex/config', { edits: DEFAULT_KEYS.map((k) => ({ keyPath: k, value: form[k] || null })) });
      await cfg.reload();
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    });
  };
  return (
    <Card icon="sliders" title={t('settings.codexDefaults')}>
      {!cfg.data ? (
        cfg.error ? <ErrorAlert error={cfg.error} /> : <Spinner />
      ) : (
        <form onSubmit={save}>
          <div className="grid-2 tight">
            {select('model', t('session.model'), models.map((m) => [m.id, m.displayName]))}
            {select('model_reasoning_effort', t('picker.reasoning'), (model?.efforts ?? []).map((x) => [x, effortLabel(t, x)]))}
            {select('model_reasoning_summary', t('picker.summary'), (['auto', 'concise', 'detailed', 'none'] as const).map((x) => [x, t(`summary.${x}`)]))}
            {select('service_tier', t('picker.speed'), (model?.serviceTiers ?? []).map((x) => [x.id, x.name]))}
            {select('web_search', t('settings.webSearch'), (['disabled', 'cached', 'live'] as const).map((x) => [x, t(`webSearch.${x}`)]))}
            {select('approvals_reviewer', t('settings.reviewer'), [['user', t('reviewer.user')], ['auto_review', t('reviewer.auto')]])}
          </div>
          <ErrorAlert error={error} />
          <div className="row">
            <button type="submit" className="btn primary" disabled={busy}>
              {t('common.save')}
            </button>
            {saved ? (
              <span className="muted" role="status">
                <Icon name="check" size={14} /> {t('common.saved')}
              </span>
            ) : null}
          </div>
        </form>
      )}
    </Card>
  );
}

// Local filtering never writes configuration or refetches a catalog.
function matchesCatalog(query: string, ...fields: unknown[]) {
  const needle = query.trim().toLocaleLowerCase();
  return !needle || fields.some((value) => typeof value === 'string' && value.toLocaleLowerCase().includes(needle));
}

function CatalogSearch({ id, label, query, onChange, shown, total }: { id: string; label: string; query: string; onChange: (query: string) => void; shown: number; total: number }) {
  const { t } = useI18n();
  return (
    <div className="codex-catalog-toolbar">
      <input id={id} type="search" aria-label={label} placeholder={label} value={query} onChange={(e) => onChange(e.target.value)} aria-controls={`${id}-results`} />
      <span id={`${id}-count`} className="muted small-text codex-catalog-count" role="status" aria-live="polite" aria-atomic="true">
        {t('codexAdmin.catalogCount' as MessageKey, { shown, total })}
      </span>
    </div>
  );
}

function CatalogResults({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return <div id={`${id}-results`} className="codex-catalog-results" role="region" aria-label={label} aria-describedby={`${id}-count`} tabIndex={0}>{children}</div>;
}

function CatalogDescription({ text, label }: { text: string; label: string }) {
  return <div className="muted small-text codex-catalog-description" role="region" aria-label={label} tabIndex={0}>{text}</div>;
}

// ---- features ----

function FeaturesCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const data = useAdminData<{ features: Any[] }>('/api/admin/codex/features', onAdminLost);
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const { busy, error, run } = useAction();
  const features = (data.data?.features ?? []).filter((f) => f.stage !== 'removed' && (showAll || f.stage !== 'underDevelopment'));
  const list = features.filter((f) => matchesCatalog(query, f.name, f.id, f.displayName, f.description));
  return (
    <Card
      id="experimental"
      className="codex-catalog"
      icon="flask"
      title={t('codexAdmin.features')}
      actions={
        <label className="checkbox small-text">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
          {t('codexAdmin.showInDevelopment')}
        </label>
      }
    >
      <ErrorAlert error={data.error ?? error} />
      <CatalogSearch id="codex-features" label={t('codexAdmin.searchFeatures' as MessageKey)} query={query} onChange={setQuery} shown={list.length} total={features.length} />
      <CatalogResults id="codex-features" label={t('codexAdmin.features')}>
        {!data.data ? (
          <Spinner />
        ) : list.length === 0 ? (
          <p className="empty compact">{t('codexAdmin.noMatches' as MessageKey)}</p>
        ) : (
          <ul className="list-rows">
            {list.map((f) => (
              <li key={f.name}>
                <div className="grow">
                  <div className="strong">
                    {f.displayName || f.name} <span className={`badge ${f.stage === 'stable' ? '' : 'info'}`}>{t(`stage.${f.stage}` as MessageKey)}</span>
                  </div>
                  {f.description ? <CatalogDescription text={f.description} label={f.displayName || f.name} /> : <div className="muted small-text mono">{f.name}</div>}
                </div>
                <Switch
                  checked={Boolean(f.enabled)}
                  label={f.displayName || f.name}
                  disabled={busy}
                  onChange={(v) => void run(async () => {
                    await put('/api/admin/codex/features', { enablement: { [f.name]: v } });
                    await data.reload();
                  })}
                />
              </li>
            ))}
          </ul>
        )}
      </CatalogResults>
    </Card>
  );
}

// ---- plugins & apps ----

function PluginsCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const data = useAdminData<Any>('/api/admin/codex/plugins', onAdminLost);
  const { busy, error, run } = useAction();
  const [query, setQuery] = useState('');
  const markets: Any[] = data.data?.marketplaces ?? [];
  const filteredMarkets = markets.map((m): Any & { plugins: Any[] } => ({ ...m, plugins: (m.plugins ?? []).filter((p: Any) => matchesCatalog(query, p.name, p.id, p.description, p.interface?.displayName, p.interface?.shortDescription, p.interface?.description, m.name, m.interface?.displayName)) }));
  const total = markets.reduce((count, m) => count + (m.plugins?.length ?? 0), 0);
  const shown = filteredMarkets.reduce((count, m) => count + m.plugins.length, 0);
  return (
    <Card id="plugins" className="codex-catalog" icon="puzzle" title={t('codexAdmin.plugins')}>
      <ErrorAlert error={data.error ?? error} />
      <Unavailable data={data.data} />
      <CatalogSearch id="codex-plugins" label={t('codexAdmin.searchPlugins' as MessageKey)} query={query} onChange={setQuery} shown={shown} total={total} />
      <CatalogResults id="codex-plugins" label={t('codexAdmin.plugins')}>
        {!data.data ? (
          <Spinner />
        ) : total === 0 ? (
          <p className="empty compact">{t('codexAdmin.noPlugins')}</p>
        ) : shown === 0 ? (
          <p className="empty compact">{t('codexAdmin.noMatches' as MessageKey)}</p>
        ) : (
          filteredMarkets.filter((m) => m.plugins.length > 0).map((m) => (
            <div key={m.name}>
              <div className="picker-section">{m.interface?.displayName ?? m.name}</div>
              <ul className="list-rows">
                {(m.plugins ?? []).map((p: Any) => (
                  <li key={p.id}>
                    <div className="grow">
                      <div className="strong">{p.interface?.displayName ?? p.name}</div>
                      {p.interface?.shortDescription || p.interface?.description || p.description ? <CatalogDescription text={p.interface?.shortDescription || p.interface?.description || p.description} label={p.interface?.displayName ?? p.name} /> : null}
                    </div>
                    {p.installed ? (
                      <button type="button" className="btn small" disabled={busy} onClick={() => void run(async () => {
                        await post('/api/admin/codex/plugins/uninstall', { pluginId: p.id });
                        await data.reload();
                      })}>
                        {t('codexAdmin.uninstall')}
                      </button>
                    ) : (
                      <button type="button" className="btn small primary" disabled={busy} onClick={() => void run(async () => {
                        await post('/api/admin/codex/plugins/install', { pluginName: p.name, marketplacePath: m.path ?? null, remoteMarketplaceName: m.path ? null : m.name });
                        await data.reload();
                      })}>
                        {t('codexAdmin.install')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </CatalogResults>
    </Card>
  );
}

function AppsCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const data = useAdminData<Any>('/api/admin/codex/apps', onAdminLost);
  const [query, setQuery] = useState('');
  const apps: Any[] = data.data?.data ?? [];
  const filteredApps = apps.filter((a) => matchesCatalog(query, a.name, a.id, a.description));
  return (
    <Card id="apps" className="codex-catalog" icon="layers" title={t('codexAdmin.apps')}>
      <ErrorAlert error={data.error} />
      <Unavailable data={data.data} />
      <CatalogSearch id="codex-apps" label={t('codexAdmin.searchApps' as MessageKey)} query={query} onChange={setQuery} shown={filteredApps.length} total={apps.length} />
      <CatalogResults id="codex-apps" label={t('codexAdmin.apps')}>
        {!data.data ? (
          <Spinner />
        ) : apps.length === 0 && !data.data.unavailable ? (
          <p className="empty compact">{t('codexAdmin.noApps')}</p>
        ) : apps.length > 0 && filteredApps.length === 0 ? (
          <p className="empty compact">{t('codexAdmin.noMatches' as MessageKey)}</p>
        ) : (
          <ul className="list-rows">
            {filteredApps.map((a) => (
              <li key={a.id}>
                <div className="grow">
                  <div className="strong">{a.name}</div>
                  {a.description ? <CatalogDescription text={a.description} label={a.name} /> : null}
                </div>
                <span className={`badge ${a.isEnabled ? 'good' : ''}`}>{a.isEnabled ? t('common.on') : t('common.off')}</span>
              </li>
            ))}
          </ul>
        )}
      </CatalogResults>
    </Card>
  );
}

// ---- skills, hooks, memories, import ----

function SkillsCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const data = useAdminData<{ skills: Any[] }>('/api/admin/codex/skills', onAdminLost);
  const { busy, error, run } = useAction();
  const [query, setQuery] = useState('');
  const skills = data.data?.skills ?? [];
  const list = skills.filter((skill) => matchesCatalog(query, skill.name, skill.description, skill.path, skill.scope));
  return (
    <Card id="skills" className="codex-catalog" icon="sparkle" title={t('skills.title')}>
      <ErrorAlert error={data.error ?? error} />
      <CatalogSearch id="codex-skills" label={t('codexAdmin.searchSkills')} query={query} onChange={setQuery} shown={list.length} total={skills.length} />
      <CatalogResults id="codex-skills" label={t('skills.title')}>
        {!data.data ? <Spinner /> : list.length === 0 ? (
          <p className="empty compact">{t(skills.length ? 'codexAdmin.noMatches' : 'skills.none')}</p>
        ) : (
          <ul className="list-rows">
            {list.map((skill) => (
              <li key={skill.path}>
                <div className="grow">
                  <div className="strong">{skill.name} <span className="badge">{skill.scope}</span></div>
                  <CatalogDescription text={skill.description || skill.path || ''} label={skill.name} />
                </div>
                <Switch checked={Boolean(skill.enabled)} label={skill.name} disabled={busy} onChange={(enabled) => void run(async () => {
                  await post('/api/admin/codex/skills', { path: skill.path, enabled });
                  await data.reload();
                })} />
              </li>
            ))}
          </ul>
        )}
      </CatalogResults>
    </Card>
  );
}

function HooksCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const data = useAdminData<{ data: Any[] }>('/api/admin/codex/hooks', onAdminLost);
  const [query, setQuery] = useState('');
  const hooks = (data.data?.data ?? []).flatMap((entry) => (entry.hooks ?? []).map((hook: Any) => ({ ...hook, cwd: entry.cwd })));
  const problems = (data.data?.data ?? []).flatMap((entry) => [...(entry.errors ?? []), ...(entry.warnings ?? [])]);
  const list = hooks.filter((hook) => matchesCatalog(query, hook.event, hook.handlerType, hook.command, hook.tool, hook.server, hook.cwd));
  return (
    <Card id="hooks" className="codex-catalog" icon="link" title={t('codexAdmin.hooks')}>
      <ErrorAlert error={data.error} />
      <CatalogSearch id="codex-hooks" label={t('codexAdmin.searchHooks')} query={query} onChange={setQuery} shown={list.length} total={hooks.length} />
      <CatalogResults id="codex-hooks" label={t('codexAdmin.hooks')}>
        {!data.data ? <Spinner /> : list.length === 0 ? (
          <p className="empty compact">{t(hooks.length ? 'codexAdmin.noMatches' : 'codexAdmin.noHooks')}</p>
        ) : (
          <ul className="list-rows">
            {list.map((hook, index) => (
              <li key={index}>
                <div className="grow">
                  <div className="strong">{hook.event ?? hook.handlerType}</div>
                  <div className="mono"><CatalogDescription text={hook.command ?? hook.tool ?? hook.server ?? JSON.stringify(hook)} label={hook.event ?? hook.handlerType ?? t('codexAdmin.hooks')} /></div>
                </div>
                <span className="badge">{hook.handlerType}</span>
              </li>
            ))}
          </ul>
        )}
        {problems.length ? <pre className="log">{problems.map((problem) => typeof problem === 'string' ? problem : JSON.stringify(problem)).join('\n')}</pre> : null}
      </CatalogResults>
    </Card>
  );
}

function MemoriesCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t, lang } = useI18n();
  const data = useAdminData<Any>('/api/admin/codex/memory', onAdminLost);
  const [confirm, setConfirm] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Card id="memories" icon="brain" title={t('codexAdmin.memories')}>
      <ErrorAlert error={data.error ?? error} />
      <Unavailable data={data.data} />
      {data.data && !data.data.unavailable ? (
        <div className="account-row">
          <div className="grow">
            <div className="k-value">{fmtNumber(lang, data.data.v2ConsolidatedThreads ?? 0)}</div>
            <div className="muted small-text">{t('codexAdmin.memoryThreads')}</div>
          </div>
          <span className={`badge ${data.data.v2Ready ? 'good' : ''}`}>{data.data.v2Ready ? t('codexAdmin.ready') : t('codexAdmin.notReady')}</span>
          {confirm ? (
            <button type="button" className="btn small danger solid" disabled={busy} onClick={() => void run(async () => {
              await post('/api/admin/codex/memory/reset');
              setConfirm(false);
              await data.reload();
            })}>
              {t('codexAdmin.confirmReset')}
            </button>
          ) : (
            <button type="button" className="btn small danger" onClick={() => setConfirm(true)}>
              {t('codexAdmin.resetMemories')}
            </button>
          )}
        </div>
      ) : null}
    </Card>
  );
}

function ImportCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const data = useAdminData<Any>('/api/admin/codex/import', onAdminLost);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  const items: Any[] = data.data?.items ?? [];
  return (
    <Card id="import" icon="download" title={t('codexAdmin.import')}>
      <ErrorAlert error={data.error ?? error} />
      <Unavailable data={data.data} />
      {!data.data ? (
        <Spinner />
      ) : items.length === 0 ? (
        <p className="empty compact">{t('codexAdmin.nothingToImport')}</p>
      ) : (
        <>
          <ul className="list-rows">
            {items.map((it, i) => (
              <li key={i}>
                <label className="checkbox grow">
                  <input type="checkbox" checked={picked.has(i)} onChange={(e) => setPicked((p) => {
                    const n = new Set(p);
                    if (e.target.checked) n.add(i);
                    else n.delete(i);
                    return n;
                  })} />
                  <span>{it.description}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" className="btn small primary" disabled={busy || picked.size === 0} onClick={() => void run(async () => {
              await post('/api/admin/codex/import', { items: items.filter((_, i) => picked.has(i)) });
              setDone(true);
              setPicked(new Set());
            })}>
              {t('codexAdmin.importSelected')}
            </button>
            {done ? (
              <span className="muted small-text">
                <Icon name="check" size={13} /> {t('codexAdmin.imported')}
              </span>
            ) : null}
          </div>
        </>
      )}
    </Card>
  );
}

// ---- config & diagnostics ----

function ConfigCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const cfg = useAdminData<Any>('/api/admin/codex/config', onAdminLost);
  const [query, setQuery] = useState('');
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const { busy, error, run } = useAction();
  const [parseError, setParseError] = useState(false);
  const layers: Any[] = cfg.data?.layers ?? [];
  const lines = cfg.data ? JSON.stringify(cfg.data.config ?? {}, null, 2).split('\n') : [];
  const needle = query.trim().toLocaleLowerCase();
  const matched = lines.map((line, index) => ({ line, index })).filter(({ line }) => !needle || line.toLocaleLowerCase().includes(needle));
  return (
    <Card id="config" className="codex-catalog" icon="file" title={t('codexAdmin.config')}>
      <ErrorAlert error={cfg.error ?? error} />
      <CatalogSearch id="codex-config" label={t('codexAdmin.searchConfig')} query={query} onChange={setQuery} shown={matched.length} total={lines.length} />
      <CatalogResults id="codex-config" label={t('codexAdmin.effectiveConfig')}>
        {!cfg.data ? cfg.error ? null : <Spinner /> : matched.length === 0 ? <p className="empty compact">{t('codexAdmin.noMatches')}</p> : (
          <pre className="codex-config-view mono">{needle ? matched.map(({ line, index }) => `${index + 1}  ${line}`).join('\n') : lines.join('\n')}</pre>
        )}
      </CatalogResults>
      {cfg.data ? (
        <details className="advanced config-editor">
          <summary>{t('codexAdmin.editConfig')}</summary>
          <div className="tag-list" style={{ margin: '10px 0' }}>
            {layers.map((layer, index) => <span key={index} className={`badge ${layer.disabledReason ? 'warn' : ''}`} title={layer.name?.file ?? layer.disabledReason ?? undefined}>{layer.name?.type}{layer.name?.profile ? `:${layer.name.profile}` : ''}</span>)}
          </div>
          <form className="config-edit" onSubmit={(event) => {
            event.preventDefault();
            let parsed: unknown;
            try { parsed = value.trim() === '' ? null : JSON.parse(value); } catch { parsed = value; }
            setParseError(false);
            void run(async () => {
              await put('/api/admin/codex/config', { edits: [{ keyPath: key.trim(), value: parsed }] });
              await cfg.reload(); setValue('');
            });
          }}>
            <input aria-label={t('codexAdmin.keyPath')} className="mono" value={key} onChange={(event) => setKey(event.target.value)} placeholder={t('codexAdmin.keyPathPlaceholder')} spellCheck={false} />
            <input aria-label={t('codexAdmin.value')} className="mono grow" value={value} onChange={(event) => setValue(event.target.value)} placeholder={t('codexAdmin.valuePlaceholder')} spellCheck={false} aria-invalid={parseError} />
            <button type="submit" className="btn primary" disabled={busy || !/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(key.trim())}>{t('common.save')}</button>
          </form>
        </details>
      ) : null}
    </Card>
  );
}

function DiagnosticsCard({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  const warnings = useAdminData<{ warnings: Array<{ at: number; kind: string; message: string }> }>('/api/admin/codex/warnings', onAdminLost, 30_000);
  const [report, setReport] = useState<{ ok: boolean; output: string } | null>(null);
  const [feedback, setFeedback] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Card
      id="diagnostics"
      icon="activity"
      title={t('codexAdmin.diagnostics')}
      actions={
        <>
          <button type="button" className="btn small" onClick={() => setFeedback(true)}>
            <Icon name="message" size={14} />
            {t('session.feedback')}
          </button>
          <button type="button" className="btn small primary" disabled={busy} onClick={() => void run(async () => setReport(await post('/api/admin/codex/doctor')))}>
            {busy ? <span className="spinner" /> : <Icon name="activity" size={14} />}
            {t('codexAdmin.runDoctor')}
          </button>
        </>
      }
    >
      <ErrorAlert error={error} />
      {report ? <pre className={`log doctor ${report.ok ? '' : 'bad'}`}>{report.output}</pre> : null}
      {warnings.data?.warnings.length ? (
        <ul className="list-rows">
          {warnings.data.warnings.map((w, i) => (
            <li key={i}>
              <Icon name="alert" size={14} />
              <div className="grow">
                <div className="small-text">{w.message}</div>
                <div className="muted small-text mono">{w.kind}</div>
              </div>
            </li>
          ))}
        </ul>
      ) : !report ? (
        <p className="empty compact">{t('codexAdmin.noWarnings')}</p>
      ) : null}
      {feedback ? <FeedbackDialog url="/api/admin/codex/feedback" onClose={() => setFeedback(false)} /> : null}
    </Card>
  );
}

export function CodexTab({ onAdminLost }: { onAdminLost: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const revealHash = () => {
      clearTimeout(timer);
      let id: string;
      try {
        id = decodeURIComponent(location.hash.slice(1));
      } catch {
        return;
      }
      const target = id ? document.getElementById(id) : null;
      if (!target) return;
      // Keep cards mounted inside native details so forms and action state survive folding.
      const tools = target.closest<HTMLDetailsElement>('details.codex-more-tools');
      if (tools) tools.open = true;
      timer = setTimeout(() => target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }), 150);
    };
    revealHash();
    window.addEventListener('hashchange', revealHash);
    window.addEventListener('popstate', revealHash);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('hashchange', revealHash);
      window.removeEventListener('popstate', revealHash);
    };
  }, []);
  return (
    <div className="codex-admin">
      <div className="grid-2 codex-primary">
        <AccountCard onAdminLost={onAdminLost} />
        <DefaultsCard onAdminLost={onAdminLost} />
      </div>
      <div className="codex-catalogs codex-workbench">
        <SkillsCard onAdminLost={onAdminLost} />
        <HooksCard onAdminLost={onAdminLost} />
        <ConfigCard onAdminLost={onAdminLost} />
      </div>
      <details className="codex-more-tools">
        <summary>
          <span className="strong">{t('codexAdmin.moreTools' as MessageKey)}</span>
          <span className="muted small-text codex-more-tools-hint">{t('codexAdmin.moreToolsHint' as MessageKey)}</span>
        </summary>
        <div className="codex-more-tools-content">
          <div className="codex-catalogs">
            <FeaturesCard onAdminLost={onAdminLost} />
            <PluginsCard onAdminLost={onAdminLost} />
            <AppsCard onAdminLost={onAdminLost} />
          </div>
          <div className="grid-2">
            <MemoriesCard onAdminLost={onAdminLost} />
            <ImportCard onAdminLost={onAdminLost} />
          </div>
          <DiagnosticsCard onAdminLost={onAdminLost} />
        </div>
      </details>
    </div>
  );
}
