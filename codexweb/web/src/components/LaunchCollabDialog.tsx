import { useState } from 'react';
import { Modal } from './ui';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { navigate } from '../router';
import {
  createServerCollabTask,
  dispatchWorkerSession,
  type CollabLeadEngine,
  type CollabWorkerEngine,
} from '../pages/collab/collabHubApi';
import '../pages/collab/collabHub.css';

export function LaunchCollabDialog({
  source,
  sessionId,
  defaultTitle,
  cwd,
  projectName,
  workspaceRoot,
  onClose,
}: {
  source: CollabLeadEngine;
  sessionId: string;
  defaultTitle: string;
  cwd: string;
  projectName: string;
  workspaceRoot: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState(defaultTitle || t('collab.untitled'));
  const [workerTarget, setWorkerTarget] = useState<'none' | 'codex' | 'agy' | 'orca-codex' | 'orca-agy'>(
    source === 'agy' ? 'codex' : 'agy',
  );
  const [orcaWorktree, setOrcaWorktree] = useState<'current' | 'new-child'>('current');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLaunch = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const workers: Array<{ id: string; engine: CollabWorkerEngine; title: string; role: string; runId?: string | null }> = [];
      if (workerTarget !== 'none' && instruction.trim()) {
        const w = await dispatchWorkerSession({
          target: workerTarget,
          title: title.trim() || defaultTitle,
          prompt: instruction.trim(),
          cwd,
          workspaceRoot,
          orcaWorktree,
        });
        workers.push({ id: w.id, engine: w.engine, title: w.title, role: 'worker', runId: w.runId ?? null });
      }
      const created = await createServerCollabTask({
        title: title.trim() || defaultTitle,
        goal: instruction.trim(),
        cwd,
        projectName,
        source,
        leadEngine: source,
        leadSessionId: sessionId,
        workers,
      });
      onClose();
      navigate(`/?view=collab&task=${encodeURIComponent(created.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('hub.launch.title')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void handleLaunch()}>
            <Icon name="play" size={14} />
            <span>{busy ? t('collab.orca.dispatching') : t('hub.launch.submit')}</span>
          </button>
        </>
      }
    >
      <div className="hub-launch-body">
        <p className="muted">{t('hub.launch.desc')}</p>
        <label className="hub-field">
          <span>{t('hub.create.taskTitle')}</span>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="hub-field">
          <span>{t('hub.launch.firstWorker')}</span>
          <select value={workerTarget} onChange={(e) => setWorkerTarget(e.target.value as typeof workerTarget)}>
            <option value="none">{t('hub.create.workerNone')}</option>
            <option value="codex">{t('coord.target.codex')}</option>
            <option value="agy">{t('coord.target.agy')}</option>
            <option value="orca-codex">{t('coord.target.orcaCodex')}</option>
            <option value="orca-agy">{t('coord.target.orcaAgy')}</option>
          </select>
        </label>
        {workerTarget.startsWith('orca-') ? (
          <div className="hub-wt-row">
            <label>
              <input type="radio" checked={orcaWorktree === 'current'} onChange={() => setOrcaWorktree('current')} />
              <span>{t('coord.wt.current')}</span>
            </label>
            <label>
              <input type="radio" checked={orcaWorktree === 'new-child'} onChange={() => setOrcaWorktree('new-child')} />
              <span>{t('coord.wt.child')}</span>
            </label>
          </div>
        ) : null}
        {workerTarget !== 'none' ? (
          <label className="hub-field">
            <span>{t('hub.launch.workerInstruction')}</span>
            <textarea
              className="hub-goal-input"
              rows={4}
              value={instruction}
              placeholder={t('hub.launch.instructionPlaceholder')}
              onChange={(e) => setInstruction(e.target.value)}
            />
          </label>
        ) : null}
        {error ? <p className="hub-error">{error}</p> : null}
      </div>
    </Modal>
  );
}
