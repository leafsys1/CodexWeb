import { useEffect, useState } from 'react';
import { get, qs } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { agyRequest, type AgySkillInfo } from './api';

export function AgyMentionDialog({ basePath, onClose, onPick }: {
  basePath: string;
  onClose: () => void;
  onPick: (file: { path: string; name: string }) => void;
}) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<Array<{ path: string; name: string }>>([]);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!q.trim()) { setFiles([]); return; }
    const timer = setTimeout(() => {
      get<{ entries?: Array<{ path: string; name: string; kind?: string }>; files?: Array<{ path: string; name: string; kind?: string }> }>(
        '/api/files/search' + qs({ path: basePath, q: q.trim() }),
      ).then(res => {
        const list = (res.entries ?? res.files ?? []).filter(item => item.kind !== 'dir');
        setFiles(list.map(item => ({ path: item.path, name: item.name })));
        setError(null);
      }).catch(setError);
    }, 200);
    return () => clearTimeout(timer);
  }, [q, basePath]);

  return <Modal title={t('mention.title')} onClose={onClose}>
    <div className="field">
      <label htmlFor="agy-mention-q">{t('mention.search')}</label>
      <input id="agy-mention-q" value={q} onChange={event => setQ(event.target.value)} autoFocus placeholder={t('mention.placeholder')} />
    </div>
    <ErrorAlert error={error} />
    <ul className="thread-list">
      {files.map(file => <li key={file.path}>
        <div className="info">
          <div>{file.name}</div>
          <div className="muted mono" style={{ fontSize: 12 }}>{file.path}</div>
        </div>
        <button type="button" className="btn small" onClick={() => { onPick(file); onClose(); }}>
          {t('mention.add')}
        </button>
      </li>)}
    </ul>
    {q.trim() && !files.length && !error ? <p className="muted">{t('mention.none')}</p> : null}
  </Modal>;
}

export function AgySkillsDialog({ cwd, projectRoot, onClose, onPick }: {
  cwd: string;
  projectRoot?: string;
  onClose: () => void;
  onPick: (skill: AgySkillInfo) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [skills, setSkills] = useState<AgySkillInfo[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    void agyRequest<{ skills: AgySkillInfo[] }>('/skills' + qs({ cwd })).then(res => {
      if (alive) setSkills(res.skills);
    }).catch(err => {
      if (alive) setError(err);
    });
    return () => { alive = false; };
  }, [cwd]);

  const needle = query.trim().toLowerCase();
  const matches = skills?.filter(s => !needle || [s.name, s.description].some(text => text.toLowerCase().includes(needle))) ?? [];
  const localPrefix = projectRoot ? `${projectRoot.replace(/[/\\]+$/, '')}/.agents/skills/`.replaceAll('\\', '/') : null;
  const inProject = (skill: AgySkillInfo) => Boolean(localPrefix && skill.path.replaceAll('\\', '/').startsWith(localPrefix));
  const groups = projectRoot ? [
    { label: t('projects.skills'), skills: matches.filter(inProject) },
    { label: t('skills.other'), skills: matches.filter(s => !inProject(s)) },
  ] : [{ label: '', skills: matches }];

  return <Modal title={t('skills.title')} onClose={onClose}>
    <div className="field">
      <label htmlFor="agy-skills-search">{t('skills.search')}</label>
      <input id="agy-skills-search" type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder={t('skills.searchPlaceholder')} autoFocus />
    </div>
    <ErrorAlert error={error} />
    {skills === null ? (error ? null : <Spinner />) : !skills.length ? <p className="muted">{t('skills.none')}</p> : !matches.length ? (
      <p className="muted" role="status">{t('skills.noMatches')}</p>
    ) : <div>
      {groups.filter(g => g.skills.length).map(group => <div key={group.label}>
        {group.label ? <div className="skill-group-label">{group.label}</div> : null}
        <ul className="thread-list">
          {group.skills.map(skill => <li key={skill.path}>
            <div className="info">
              <div><strong>{skill.name}</strong> <span className="muted">({skill.scope})</span></div>
              <div className="muted" style={{ fontSize: 12, whiteSpace: 'normal' }}>{skill.description}</div>
            </div>
            <button type="button" className="btn small" onClick={() => { onPick(skill); onClose(); }}>
              {t('skills.use')}
            </button>
          </li>)}
        </ul>
      </div>)}
    </div>}
  </Modal>;
}
