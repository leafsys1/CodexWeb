import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ConsoleProject, ProjectDirectoryListing, ProjectSettings } from '../../../../shared/api.js';
import { ApiFailure, del, get, post, put, qs, uploadProjectSkill } from '../../api';
import { ConfirmDialog, ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { clearProjectNameOverride, renameProject } from './projectRename';
import './projects.css';

const recommendedDirectory = 'projects';
const rulesFilename = 'AGENTS.md';

function folderName(name: string): string {
  const sanitized = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '-').replace(/^\.+/, '').trim();
  const encoder = new TextEncoder();
  let length = 0;
  let result = '';
  for (const char of sanitized) {
    length += encoder.encode(char).length;
    if (length > 240) break;
    result += char;
  }
  return result;
}

type ProjectLocation =
  | { kind: 'recommended' }
  | { kind: 'existing' | 'parent'; path: string };

export function AddProjectDialog({ parentProject, onClose, onAdded }: { parentProject?: ConsoleProject; onClose: () => void; onAdded: (value: ConsoleProject) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [location, setLocation] = useState<ProjectLocation>(parentProject ? { kind: 'parent', path: parentProject.path } : { kind: 'recommended' });
  const [directory, setDirectory] = useState(parentProject?.path ?? '');
  const [root, setRoot] = useState('');
  const [listing, setListing] = useState<ProjectDirectoryListing | null>(null);
  const [directoryError, setDirectoryError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const folder = folderName(name);
  const currentListing = listing?.path === directory ? listing : null;
  const recommended = location.kind === 'recommended';
  const existing = location.kind === 'existing';
  const label = name.trim() || (existing ? location.path.split('/').at(-1)?.slice(0, 120) ?? '' : '');
  const parent = location.kind === 'parent' ? location.path : recommendedDirectory;
  const path = existing ? location.path : folder ? [parent, folder].filter(Boolean).join('/') : '';
  const allowSubmit = Boolean(root && path && label && path.length <= 1000);
  const fullPath = (relative: string) => relative ? `${root.replace(/\/$/, '')}/${relative}` : root;
  const segments = directory ? directory.split('/') : [];

  useEffect(() => {
    let active = true;
    get<ProjectDirectoryListing>('/api/projects/directories' + qs({ path: directory }))
      .then(result => {
        if (active) { setRoot(result.root); setListing(result); setDirectoryError(null); }
      })
      .catch(err => { if (active) { setListing(null); setDirectoryError(err); } });
    return () => { active = false; };
  }, [directory, reload]);

  const browse = (next: string) => {
    if (next === directory || (parentProject && next !== parentProject.path)) return;
    setListing(null);
    setDirectoryError(null);
    setDirectory(next);
  };

  const choose = (next: ProjectLocation) => {
    setLocation(next);
    setError(null);
    setConflict(false);
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !allowSubmit) return;
    setBusy(true);
    setError(null);
    setConflict(false);
    try {
      const { project } = await post<{ project: ConsoleProject }>('/api/projects', { name: label, path, mode: existing ? 'existing' : 'new', ...(parentProject ? { parentId: parentProject.id } : {}) });
      onAdded(project);
    } catch (err) {
      if (!existing && err instanceof ApiFailure && err.code === 'file_exists') setConflict(true);
      else setError(err);
      setBusy(false);
    }
  };
  return <Modal title={t(parentProject ? 'projects.addSubproject' : 'projects.add')} onClose={busy ? () => undefined : onClose}>
    <form onSubmit={add}>
      <div className="field">
        <label htmlFor="project-name">{t('projects.name')}</label>
        <input id="project-name" required={!existing} placeholder={existing ? label : undefined}
          maxLength={120} value={name} onChange={event => { setName(event.target.value); setConflict(false); }} autoFocus disabled={busy} />
      </div>
      <div className="field">
        {!parentProject ? <button type="button" className="btn project-recommended" aria-pressed={recommended} disabled={busy}
          onClick={() => choose({ kind: 'recommended' })}>
          <Icon name={recommended ? 'check' : 'folder'} size={16} />
          <span>{t('projects.suggested')} <small className="mono muted">{recommendedDirectory}/</small></span>
        </button> : <p className="hint">{t('projects.underParent', { name: parentProject.name })}</p>}
        <div className="project-destination">
          <label htmlFor="project-destination">{t(existing ? 'projects.selectedDirectory' : 'projects.destination')}</label>
          <output id="project-destination" className="mono" aria-live="polite">{root && path ? fullPath(path) : t('projects.nameForPath')}</output>
        </div>
        <div className="project-directory-browser">
          <p className="hint">{t('projects.clickLocation')}</p>
          <nav className="project-directory-nav" aria-label={t('projects.list')}>
            <button type="button" className="btn small ghost" disabled={busy || !directory || !!parentProject} onClick={() => browse('')}>{t('projects.workspaceRoot')}</button>
            {segments.map((segment, index) => <button type="button" className="btn small ghost" key={index}
              disabled={busy || !!parentProject || index === segments.length - 1} onClick={() => browse(segments.slice(0, index + 1).join('/'))}>
              <Icon name="chevronRight" size={12} />{segment}
            </button>)}
          </nav>
          {currentListing ? <>
            <ul className="project-directories" aria-label={t('projects.list')}>
              {currentListing.directories.map(entry => {
                const selected = existing && location.path === entry.path;
                return <li className="project-dir-row" key={entry.path}>
                  <button type="button" className="btn ghost project-dir-button" aria-pressed={selected} disabled={busy}
                    onClick={() => choose({ kind: 'existing', path: entry.path })}>
                    <Icon name={selected ? 'check' : 'folder'} size={16} /><span>{entry.name}</span>
                  </button>
                  {!parentProject ? <button type="button" className="btn ghost icon project-dir-open" aria-label={t('projects.openSubdirectories', { name: entry.name })}
                    title={t('projects.openSubdirectories', { name: entry.name })} disabled={busy} onClick={() => browse(entry.path)}>
                    <Icon name="chevronRight" size={16} />
                  </button> : null}
                </li>;
              })}
              {!currentListing.directories.length ? <li className="hint">{t('projects.noDirectories')}</li> : null}
              {currentListing.truncated ? <li className="hint">{t('projects.directoryLimit')}</li> : null}
            </ul>
            <div className="project-directory-actions">
              {directory && !parentProject ? <button type="button" className="btn small" disabled={busy} aria-pressed={existing && location.path === directory}
                onClick={() => choose({ kind: 'existing', path: directory })}>{t('projects.useCurrent')}</button> : null}
              <button type="button" className="btn small" disabled={busy} aria-pressed={location.kind === 'parent' && location.path === directory}
                onClick={() => choose({ kind: 'parent', path: directory })}>{t('projects.createHere')}</button>
            </div>
          </> : !directoryError ? <Spinner label={t('common.loading')} /> : null}
        </div>
        {directoryError ? <>
          <ErrorAlert error={directoryError} />
          <button type="button" className="btn small" onClick={() => { setDirectoryError(null); setReload(value => value + 1); }}>{t('common.retry')}</button>
        </> : null}
      </div>
      {conflict ? <div className="alert error" role="alert">
        <span>{t('projects.usedDirectory')}</span>
        <button type="button" className="btn small" onClick={() => { browse(path.split('/').slice(0, -1).join('/')); choose({ kind: 'existing', path }); }}>{t('projects.useConflictingFolder')}</button>
      </div> : null}
      <ErrorAlert error={error} />
      <div className="row project-dialog-actions">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
        <button type="submit" className="btn primary" disabled={busy || !allowSubmit}>{t(parentProject ? 'projects.addSubproject' : 'projects.add')}</button>
      </div>
    </form>
  </Modal>;
}

export function RenameProjectDialog({ project, onClose, onRenamed }: {
  project: ConsoleProject;
  onClose: () => void;
  onRenamed: (updated: ConsoleProject) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const trimmed = name.trim();
  const unchanged = trimmed === project.name;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !trimmed) return;
    if (unchanged) { onClose(); return; }
    setBusy(true);
    setError(null);
    try {
      const { project: updated } = await renameProject(project, trimmed);
      onRenamed(updated);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return <Modal title={t('projects.rename')} onClose={busy ? () => undefined : onClose}>
    <form onSubmit={submit}>
      <div className="field">
        <label htmlFor="rename-project-name">{t('projects.name')}</label>
        <input id="rename-project-name" required maxLength={120} value={name}
          onChange={event => setName(event.target.value)} autoFocus disabled={busy} />
        <span className="hint mono">{project.path}</span>
        <span className="hint">{t('projects.renameHint')}</span>
      </div>
      <ErrorAlert error={error} />
      <div className="row project-dialog-actions">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
        <button type="submit" className="btn primary" disabled={busy || !trimmed}>{t('common.save')}</button>
      </div>
    </form>
  </Modal>;
}

export function ProjectSettingsDialog({ project, onClose, onRemoved, onRenamed, onAddSubproject }: {
  project: ConsoleProject;
  onClose: () => void;
  onRemoved: () => void;
  onRenamed?: (updated: ConsoleProject) => void;
  onAddSubproject?: () => void;
}) {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(project.name);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(project.name);
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [panel, setPanel] = useState<'skills' | 'rules'>('skills');
  const [removing, setRemoving] = useState<{ kind: 'project' } | { kind: 'skill'; name: string } | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const url = `/api/projects/${project.id}`;
  useEffect(() => {
    setDisplayName(project.name);
    setNameDraft(project.name);
    setEditingName(false);
  }, [project.id, project.name]);
  useEffect(() => {
    let active = true;
    get<ProjectSettings>(url + '/settings').then(value => {
      if (active) { setSettings(value); setDraft(value.agents); }
    }).catch(err => { if (active) setError(err); });
    return () => { active = false; };
  }, [url]);

  async function saveName(event: FormEvent) {
    event.preventDefault();
    const next = nameDraft.trim();
    if (!next || busy) return;
    if (next === displayName) { setEditingName(false); return; }
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const { project: updated } = await renameProject({ ...project, name: displayName }, next);
      setDisplayName(updated.name);
      setNameDraft(updated.name);
      setEditingName(false);
      setNotice(t('projects.renamed', { name: updated.name }));
      onRenamed?.(updated);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || busy) return;
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const saved = await put<Omit<ProjectSettings, 'skills'>>(url + '/agents', { text: draft, revision: settings.revision });
      setSettings(previous => previous && { ...previous, ...saved });
      setNotice(t('common.saved'));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function upload(files: File[]) {
    if (!files.length || !settings || busy) return;
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const { name } = await uploadProjectSkill(project.id, files);
      setSettings(previous => previous && { ...previous, skills: [...new Set([...previous.skills, name])].sort() });
      setNotice(t('projects.uploaded', { name }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Modal title={t('projects.manage')} onClose={busy ? () => undefined : onClose} wide>
      <div className="project-settings-content">
        <div className="project-settings-banner">
          <div className="project-settings-emblem"><Icon name="folder" size={22} /></div>
          <div className="project-settings-name">
            {editingName ? (
              <form className="project-rename-inline" onSubmit={saveName}>
                <input aria-label={t('projects.name')} maxLength={120} value={nameDraft}
                  onChange={event => setNameDraft(event.target.value)} autoFocus disabled={busy} />
                <button type="submit" className="btn primary small" disabled={busy || !nameDraft.trim()}>{t('common.save')}</button>
                <button type="button" className="btn ghost small" disabled={busy} onClick={() => { setNameDraft(displayName); setEditingName(false); }}>{t('common.cancel')}</button>
              </form>
            ) : (
              <div className="project-settings-title-row">
                <strong>{displayName}</strong>
                <button type="button" className="btn ghost icon small" disabled={busy}
                  aria-label={t('projects.rename')} title={t('projects.rename')}
                  onClick={() => { setNameDraft(displayName); setEditingName(true); }}>
                  <Icon name="edit" size={14} />
                </button>
              </div>
            )}
            <div className="mono">{project.path}</div>
          </div>
        </div>
        {onAddSubproject ? <div className="row"><button type="button" className="btn primary" disabled={busy} onClick={onAddSubproject}><Icon name="folderPlus" size={16} />{t('projects.addSubproject')}</button></div> : null}
        <div className="project-settings-nav" role="group" aria-label={t('projects.manage')}>
          <button type="button" className="btn ghost" aria-pressed={panel === 'skills'} onClick={() => setPanel('skills')}>
            <Icon name="sparkle" size={16} />{t('projects.skills')}
          </button>
          <button type="button" className="btn ghost" aria-pressed={panel === 'rules'} onClick={() => setPanel('rules')}>
            <Icon name="file" size={16} />{t('projects.rules')}
          </button>
        </div>
        <ErrorAlert error={error} />
        {settings?.inherited?.length ? <p className="hint">{t('projects.inheritanceHint')}</p> : null}
        {!settings && !error ? <Spinner label={t('common.loading')} /> : null}
        {settings && panel === 'skills' ? <section className="project-skills" aria-label={t('projects.skills')}>
          <div className="project-skills-head">
            <div><h3>{t('projects.skills')}</h3><p className="hint">{t('projects.skillHint')}</p></div>
            <button type="button" className="btn small project-upload-skill" disabled={busy} onClick={() => uploadInput.current?.click()}>
              <Icon name="plus" size={16} />{t('projects.uploadSkill')}
            </button>
            <input hidden type="file" ref={element => { uploadInput.current = element; element?.setAttribute('webkitdirectory', ''); }} multiple disabled={busy}
              onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void upload(files); }} />
          </div>
          {settings.inherited?.map(layer => <div className="project-inherited" key={layer.project.id}><h4>{t('projects.inheritedFrom', { name: layer.project.name })}</h4>{layer.skills.length ? <ul className="project-skill-list">{layer.skills.map(name => <li key={name}><Icon name="sparkle" size={15} /><span className="project-skill-name">{name}</span></li>)}</ul> : <p className="hint">{t('projects.noSkills')}</p>}</div>)}
          {settings.skills.length ? <ul className="project-skill-list">
            {settings.skills.map(name => <li key={name}>
              <span className="project-skill-icon"><Icon name="sparkle" size={16} /></span>
              <span className="project-skill-name">{name}</span>
              <button type="button" className="btn ghost small icon project-skill-remove" disabled={busy}
                aria-label={t('projects.removeSkillNamed', { name })} title={t('projects.removeSkillNamed', { name })}
                onClick={() => setRemoving({ kind: 'skill', name })}><Icon name="trash" size={16} /></button>
            </li>)}
          </ul> : <p className="project-skills-empty">{t('projects.noSkills')}</p>}
        </section> : null}
        {settings && panel === 'rules' ? <form className="project-rules-form" onSubmit={save}>
          {settings.inherited?.map(layer => <div className="field project-inherited" key={layer.project.id}><label>{t('projects.inheritedFrom', { name: layer.project.name })}</label><textarea className="mono" aria-label={t('projects.inheritedFrom', { name: layer.project.name })} value={layer.agents} readOnly rows={5} /></div>)}
          <div className="field">
            <label htmlFor="project-agents">{rulesFilename}</label>
            <textarea id="project-agents" className="mono" rows={9} value={draft} onChange={event => setDraft(event.target.value)} disabled={busy} spellCheck={false} />
            <span className="hint">{t('projects.rulesHint')}</span>
          </div>
          <button className="btn primary" type="submit" disabled={busy || draft === settings.agents}>{t('common.save')}</button>
        </form> : null}
        {notice ? <p className="project-settings-notice" role="status"><Icon name="check" size={15} />{notice}</p> : null}
        <div className="project-settings-footer">
          <button type="button" className="btn ghost small project-skill-remove" disabled={busy}
            onClick={() => setRemoving({ kind: 'project' })}><Icon name="trash" size={15} />{t('projects.remove')}</button>
        </div>
      </div>
    </Modal>
    {removing ? <ConfirmDialog
      title={t(removing.kind === 'project' ? 'projects.remove' : 'projects.removeSkill')}
      message={removing.kind === 'project'
        ? t('projects.removeConfirm', { name: displayName })
        : t('projects.removeSkillConfirm', { name: removing.name })}
      confirmLabel={t('projects.removeAction')}
      danger onClose={() => setRemoving(null)}
      onConfirm={async () => {
        if (removing.kind === 'project') {
          await del(url);
          clearProjectNameOverride(project.id);
          onRemoved();
          return;
        }
        const name = removing.name;
        await del(url + '/skills/' + encodeURIComponent(name));
        setSettings(previous => previous && { ...previous, skills: previous.skills.filter(item => item !== name) });
        setNotice(t('projects.skillRemoved', { name }));
      }} /> : null}
  </>;
}
