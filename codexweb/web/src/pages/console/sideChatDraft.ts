import { useCallback, useSyncExternalStore } from 'react';
import type { SessionInfo } from '../../../../shared/api.js';
import { ApiFailure } from '../../api';
import { uploadAttachments, type Attachment, type UploadProgress } from './ComposerAttachments';

interface Draft {
  text: string;
  quote: string;
  attachments: Attachment[];
}

interface UploadBatch {
  controller: AbortController;
  files: File[];
  completed: number;
}

interface ComposerState {
  draft: Draft;
  upload: (UploadProgress & { batch: UploadBatch }) | null;
  sending: boolean;
  error: unknown;
}

export const emptyDraft: Draft = { text: '', quote: '', attachments: [] };
const emptyState: ComposerState = { draft: emptyDraft, upload: null, sending: false, error: null };
// Completion belongs to the originating tab even when its composer is unmounted.
const states = new Map<string, ComposerState>();
const changes = new EventTarget();
const storageKey = (id: string) => `cc.side-draft.${id}`;

export function sideComposer(id: string): ComposerState {
  const cached = states.get(id);
  if (cached) return cached;
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey(id)) ?? 'null');
    if (stored && typeof stored.text === 'string' && typeof stored.quote === 'string') {
      const attachments: Attachment[] = Array.isArray(stored.attachments) ? stored.attachments.filter(
        (a: Attachment | null) => a && typeof a.path === 'string' && typeof a.name === 'string' && typeof a.size === 'number',
      ) : [];
      const state = { ...emptyState, draft: { text: stored.text, quote: stored.quote, attachments } };
      states.set(id, state);
      return state;
    }
  } catch { /* Keep using the in-memory draft if storage is unavailable. */ }
  return emptyState;
}

export function useSideComposer(id: string): ComposerState {
  const subscribe = useCallback((notify: () => void) => {
    changes.addEventListener(id, notify);
    return () => changes.removeEventListener(id, notify);
  }, [id]);
  return useSyncExternalStore(subscribe, () => sideComposer(id));
}

export function updateSideComposer(id: string, patch: Partial<ComposerState>) {
  const state = { ...sideComposer(id), ...patch };
  const { draft } = state;
  const hasDraft = !!(draft.text || draft.quote || draft.attachments.length);
  if (patch.draft) {
    try {
      if (hasDraft) sessionStorage.setItem(storageKey(id), JSON.stringify(draft));
      else sessionStorage.removeItem(storageKey(id));
    } catch { /* The in-memory draft remains usable. */ }
  }
  if (hasDraft || state.upload || state.sending || state.error) states.set(id, state);
  else states.delete(id);
  changes.dispatchEvent(new Event(id));
}

export function discardSideDraft(id: string) {
  sideComposer(id).upload?.batch.controller.abort();
  updateSideComposer(id, emptyState);
}

export async function attachSideFiles(session: SessionInfo, files: File[]) {
  const id = session.id;
  const { draft, upload, sending } = sideComposer(id);
  if (files.length === 0 || sending || session.workspacePath === null) return;
  const outstanding = upload ? upload.batch.files.length - upload.batch.completed : 0;
  if (draft.attachments.length + outstanding + files.length > 20) {
    updateSideComposer(id, { error: new ApiFailure(400, 'too_many_attachments') });
    return;
  }
  if (upload) {
    // The ongoing upload loop consumes files added by subsequent picks, drops, or pastes.
    upload.batch.files.push(...files);
    updateSideComposer(id, { error: null });
    return;
  }
  const batch: UploadBatch = { controller: new AbortController(), files, completed: 0 };
  const { signal } = batch.controller;
  const dir = [session.workspacePath, 'uploads', '.side-chats', id].filter(Boolean).join('/');
  updateSideComposer(id, { upload: { name: files[0]!.name, progress: 0, batch }, error: null });
  try {
    await uploadAttachments(id, dir, batch.files, progress => {
      if (!signal.aborted) updateSideComposer(id, { upload: { ...progress, batch } });
    }, saved => {
      batch.completed++;
      const latest = sideComposer(id).draft;
      updateSideComposer(id, { draft: { ...latest, attachments: [...latest.attachments, ...saved] } });
    }, signal);
  } catch (error) {
    if (!signal.aborted) updateSideComposer(id, { error });
  } finally {
    if (!signal.aborted) updateSideComposer(id, { upload: null });
  }
}
