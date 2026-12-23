import { useCollaborationAccess } from './access';
import { useCallback, useEffect, useState } from 'react';
import { fetchLinkedCollabSessions, type LinkedCollabSessionMeta } from './collabHubApi';

function storageKey(engine: 'agy' | 'codex'): string {
  return `codexweb.sidebar.hideCollabWorkers.${engine}`;
}

function readFlag(engine: 'agy' | 'codex'): boolean {
  try {
    return localStorage.getItem(storageKey(engine)) === '1';
  } catch {
    return false;
  }
}

export function useCollabSidebarFilter(engine: 'agy' | 'codex', active: boolean) {
  const allowed = useCollaborationAccess();
  const [linkedMap, setLinkedMap] = useState<Record<string, LinkedCollabSessionMeta>>({});
  const [hideWorkers, setHideWorkers] = useState<boolean>(() => readFlag(engine));

  useEffect(() => {
    if (!allowed) {
      setLinkedMap({});
      return;
    }
    if (!active) return;
    let cancelled = false;
    const load = () => {
      void fetchLinkedCollabSessions().then((res) => {
        if (cancelled || !res) return;
        setLinkedMap(engine === 'codex' ? (res.codex ?? {}) : (res.agy ?? {}));
      }).catch(() => undefined);
    };
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 25_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [engine, active, allowed]);

  const toggleHideWorkers = useCallback(() => {
    setHideWorkers((prev) => {
      const next = !prev;
      try { localStorage.setItem(storageKey(engine), next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, [engine]);

  /** Never hide sessions awaiting user approval or currently selected; only hide linked worker sub-chats. */
  const shouldHide = useCallback((sessionId: string, needsApproval: boolean, isCurrent: boolean): boolean => {
    if (!hideWorkers) return false;
    if (needsApproval || isCurrent) return false;
    const meta = linkedMap[sessionId];
    return Boolean(meta && !meta.isLead);
  }, [hideWorkers, linkedMap]);

  return { linkedMap, hideWorkers, toggleHideWorkers, shouldHide };
}
