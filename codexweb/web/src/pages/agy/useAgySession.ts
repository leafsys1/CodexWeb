import { useCallback, useEffect, useRef, useState } from 'react';
import { AGY_API, agyRequest, agySessionPath, type AgyMessage, type AgySnapshot } from './api';

const MAX_CACHED_SNAPSHOTS = 30;
const snapshotCache = new Map<string, AgySnapshot>();
const prefetchInFlight = new Map<string, Promise<void>>();
const prefetchAt = new Map<string, number>();

function rememberSnapshot(next: AgySnapshot) {
  if (snapshotCache.has(next.sessionId)) snapshotCache.delete(next.sessionId);
  snapshotCache.set(next.sessionId, next);
  if (snapshotCache.size > MAX_CACHED_SNAPSHOTS) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest) snapshotCache.delete(oldest);
  }
}

export function forgetAgySnapshot(id: string) {
  snapshotCache.delete(id);
  prefetchAt.delete(id);
}

/** Quietly warm a session snapshot into cache on hover/pointerdown so switching feels instant. */
export function prefetchAgySession(id: string) {
  if (!id || prefetchInFlight.has(id)) return;
  const now = Date.now();
  const last = prefetchAt.get(id) ?? 0;
  const cached = snapshotCache.get(id);
  if (cached?.loaded && now - last < 8_000) return;
  prefetchAt.set(id, now);
  const task = agyRequest<OpenResponse>(
    agySessionPath(id, 'open'),
    { slim: true, ...(cached?.loaded ? { since: cached.revision } : {}) },
  ).then(res => {
    if (res && !('unchanged' in res) && res.sessionId === id) {
      const prev = snapshotCache.get(id);
      if (!prev || res.revision >= prev.revision) rememberSnapshot(res);
    }
  }).catch(() => { /* best-effort prefetch */ })
    .finally(() => { prefetchInFlight.delete(id); });
  prefetchInFlight.set(id, task);
}

type DeltaItem =
  | { kind?: 'text'; id: string; role: AgyMessage['role']; delta: string; isNew?: boolean; timestamp?: number | null }
  | { kind: 'tool'; item: AgyMessage }
  | { kind: 'usage'; usage: { used: number; size: number } };

type OpenResponse = AgySnapshot | { unchanged: true; sessionId: string; revision: number; loaded: boolean; busy: boolean };

function sameTool(a: AgyMessage['tool'], b: AgyMessage['tool']): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.title !== b.title || a.status !== b.status || a.kind !== b.kind || Boolean(a.hasDetails) !== Boolean(b.hasDetails)) return false;
  if (a.content === b.content && a.input === b.input && a.locations === b.locations) return true;
  if ((a.content == null) !== (b.content == null) || (a.input == null) !== (b.input == null) || (a.locations == null) !== (b.locations == null)) {
    return false;
  }
  // Avoid multi-MB JSON.stringify loops on main thread; treat non-identical full payloads as changed.
  return false;
}

function sameMessage(a: AgyMessage, b: AgyMessage): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.role !== b.role || a.text !== b.text || a.timestamp !== b.timestamp) return false;
  if ((a.images?.length ?? 0) !== (b.images?.length ?? 0)) return false;
  if (a.images && b.images && a.images.some((img, i) => img.id !== b.images![i]?.id)) return false;
  if (a.role === 'tool') return sameTool(a.tool, b.tool);
  return true;
}

/** Structural sharing: reuse unchanged message objects across full state snapshots so React.memo hits ~100%. */
function reconcileMessages(prev: AgyMessage[], next: AgyMessage[]): AgyMessage[] {
  if (!prev.length) return next;
  const byId = new Map<string, AgyMessage>();
  for (const m of prev) byId.set(m.id, m);
  let allSame = prev.length === next.length;
  const out = new Array<AgyMessage>(next.length);
  for (let i = 0; i < next.length; i++) {
    const incoming = next[i]!;
    const existing = byId.get(incoming.id);
    if (existing && sameMessage(existing, incoming)) {
      out[i] = existing;
      if (prev[i] !== existing) allSame = false;
    } else {
      out[i] = incoming;
      allSame = false;
    }
  }
  return allSame ? prev : out;
}

function applyDeltas(prev: AgySnapshot, revision: number, deltas: DeltaItem[]): AgySnapshot {
  if (!deltas.length || revision <= prev.revision) return prev;
  let messages: AgyMessage[] | null = null;
  let usage = prev.usage;
  const ensureMessages = () => {
    if (!messages) messages = prev.messages.slice();
    return messages;
  };
  for (const d of deltas) {
    if (!d || typeof d !== 'object') continue;
    if (d.kind === 'usage') {
      if (d.usage && typeof d.usage.used === 'number' && typeof d.usage.size === 'number') usage = d.usage;
      continue;
    }
    if (d.kind === 'tool') {
      if (!d.item || d.item.role !== 'tool' || typeof d.item.id !== 'string') continue;
      const list = ensureMessages();
      const idx = list.findIndex(m => m.role === 'tool' && m.id === d.item.id);
      if (idx >= 0) list[idx] = d.item;
      else list.push(d.item);
      continue;
    }
    if (d.kind && d.kind !== 'text') continue;
    if (typeof d.id !== 'string' || typeof d.role !== 'string' || typeof d.delta !== 'string' || !d.delta) continue;
    const list = ensureMessages();
    const last = list.at(-1);
    if (!d.isNew && last && last.id === d.id && last.role === d.role) {
      list[list.length - 1] = { ...last, text: (last.text || '') + d.delta };
    } else {
      const idx = list.findIndex(m => m.id === d.id && m.role === d.role);
      if (idx >= 0) {
        const existing = list[idx]!;
        list[idx] = { ...existing, text: (existing.text || '') + d.delta };
      } else {
        list.push({ id: d.id, role: d.role, text: d.delta, timestamp: d.timestamp ?? null });
      }
    }
  }
  return { ...prev, revision, usage, messages: messages ?? prev.messages };
}

export function useAgySession(
  id: string,
  onChange: (state: AgySnapshot) => void,
  onError: (error: unknown) => void,
  subscribed = true,
) {
  const cached = snapshotCache.get(id) ?? null;
  const [snapshot, setSnapshot] = useState<AgySnapshot | null>(cached);
  const [error, setError] = useState<unknown>(null);
  const [connected, setConnected] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<AgySnapshot | null>(cached);
  const generation = useRef(0);
  const callbacks = useRef({ onChange, onError });
  callbacks.current = { onChange, onError };

  const update = useCallback((rawNext: AgySnapshot, fresh = false) => {
    if (rawNext.sessionId !== id || (!fresh && current.current && current.current.revision > rawNext.revision)) return;
    const prev = current.current;
    const messages = prev ? reconcileMessages(prev.messages, rawNext.messages) : rawNext.messages;
    const next: AgySnapshot = messages === rawNext.messages ? rawNext : { ...rawNext, messages };
    current.current = next;
    rememberSnapshot(next);
    setSnapshot(next);
    callbacks.current.onChange(next);
  }, [id]);

  const appendOptimistic = useCallback((text: string) => {
    const optimisticId = 'optimistic-' + crypto.randomUUID();
    setSnapshot(prev => {
      if (!prev) return prev;
      const optimistic: AgyMessage = {
        id: optimisticId,
        role: 'user',
        text,
        timestamp: Date.now(),
      };
      const next: AgySnapshot = {
        ...prev,
        busy: true,
        messages: [...prev.messages, optimistic],
      };
      current.current = next;
      return next;
    });
    return optimisticId;
  }, []);

  const rollbackOptimistic = useCallback((optimisticId: string) => {
    setSnapshot(prev => {
      if (!prev || !prev.messages.some(m => m.id === optimisticId)) return prev;
      const next: AgySnapshot = {
        ...prev,
        busy: false,
        messages: prev.messages.filter(m => m.id !== optimisticId),
      };
      current.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    // Only hold an EventSource socket when this conversation is actively visible.
    // Avoids HTTP/1.1 6-connection per-origin pool starvation across retained sessions.
    if (!subscribed) {
      setConnected(false);
      return;
    }
    const controller = new AbortController();
    let source: EventSource | null = null;
    let reconnect: number | undefined;
    let pendingDeltas: DeltaItem[] = [];
    let pendingRev = 0;
    let flushTimer: number | null = null;
    let rafId: number | null = null;
    let lastFlushAt = 0;
    setError(null);

    const flushDeltas = () => {
      flushTimer = null;
      rafId = null;
      if (!pendingDeltas.length || controller.signal.aborted) return;
      const batch = pendingDeltas;
      const rev = pendingRev;
      pendingDeltas = [];
      lastFlushAt = performance.now();
      setSnapshot(prev => {
        if (!prev) return prev;
        const next = applyDeltas(prev, rev, batch);
        current.current = next;
        rememberSnapshot(next);
        return next;
      });
    };

    const scheduleFlush = (immediate = false) => {
      if (immediate) {
        if (flushTimer !== null) { window.clearTimeout(flushTimer); flushTimer = null; }
        if (rafId === null) rafId = requestAnimationFrame(flushDeltas);
        return;
      }
      if (flushTimer !== null || rafId !== null) return;
      const elapsed = performance.now() - lastFlushAt;
      if (elapsed >= 55) {
        rafId = requestAnimationFrame(flushDeltas);
      } else {
        flushTimer = window.setTimeout(() => {
          flushTimer = null;
          rafId = requestAnimationFrame(flushDeltas);
        }, Math.max(16, 55 - elapsed));
      }
    };

    const clearPending = () => {
      pendingDeltas = [];
      if (flushTimer !== null) { window.clearTimeout(flushTimer); flushTimer = null; }
      if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    };

    async function open() {
      generation.current++;
      try {
        const known = current.current?.loaded ? current.current.revision : undefined;
        const initial = await agyRequest<OpenResponse>(
          agySessionPath(id, 'open'),
          known !== undefined ? { since: known, slim: true } : { slim: true },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if ('unchanged' in initial && initial.unchanged) {
          setConnected(true);
          setError(null);
        } else {
          update(initial as AgySnapshot, true);
        }
        const sinceRev = current.current?.loaded ? current.current.revision : null;
        const streamQuery = new URLSearchParams({ slim: '1' });
        if (sinceRev !== null) streamQuery.set('since', String(sinceRev));
        const streamUrl = AGY_API + agySessionPath(id, 'stream') + '?' + streamQuery.toString();
        source = new EventSource(streamUrl);
        source.addEventListener('sync', () => {
          if (controller.signal.aborted) return;
          setConnected(true);
          setError(null);
        });
        source.addEventListener('state', event => {
          if (controller.signal.aborted) return;
          try {
            clearPending();
            const next = JSON.parse(event.data) as AgySnapshot;
            update(next);
            if (!next.loaded && !next.loading) {
              source?.close();
              setConnected(false);
              reconnect = window.setTimeout(() => void open(), 600);
              return;
            }
            setConnected(true);
            setError(null);
          } catch (cause) {
            setError(cause);
          }
        });
        source.addEventListener('delta', event => {
          if (controller.signal.aborted) return;
          try {
            const payload = JSON.parse(event.data) as { revision: number; deltas?: DeltaItem[] };
            if (!Array.isArray(payload.deltas)) return;
            if (payload.revision > pendingRev) pendingRev = payload.revision;
            let hasStructural = false;
            for (const item of payload.deltas) {
              if (!item || typeof item !== 'object') continue;
              pendingDeltas.push(item);
              if (item.kind === 'tool' || item.kind === 'usage' || ('isNew' in item && item.isNew)) hasStructural = true;
            }
            scheduleFlush(hasStructural);
            setConnected(true);
            setError(null);
          } catch { /* fallback to next state event */ }
        });
        source.addEventListener('tool_delta', event => {
          if (controller.signal.aborted) return;
          try {
            const payload = JSON.parse(event.data) as { revision: number; tools?: AgyMessage[] };
            if (!Array.isArray(payload.tools) || !payload.tools.length) return;
            if (payload.revision > pendingRev) pendingRev = payload.revision;
            for (const item of payload.tools) {
              if (item && item.role === 'tool' && typeof item.id === 'string') {
                pendingDeltas.push({ kind: 'tool', item });
              }
            }
            scheduleFlush(true);
            setConnected(true);
            setError(null);
          } catch { /* fallback to next state event */ }
        });
        source.addEventListener('usage_delta', event => {
          if (controller.signal.aborted) return;
          try {
            const payload = JSON.parse(event.data) as { revision: number; usage?: { used: number; size: number } };
            if (!payload.usage) return;
            if (payload.revision > pendingRev) pendingRev = payload.revision;
            pendingDeltas.push({ kind: 'usage', usage: payload.usage });
            scheduleFlush(false);
            setConnected(true);
            setError(null);
          } catch { /* fallback to next state event */ }
        });
        source.onerror = () => {
          source?.close();
          setConnected(false);
          if (!controller.signal.aborted) reconnect = window.setTimeout(() => void open(), 1500);
        };
      } catch (cause) {
        if (controller.signal.aborted) return;
        callbacks.current.onError(cause);
        setError(cause);
      }
    }
    void open();
    return () => {
      generation.current++;
      controller.abort();
      clearPending();
      source?.close();
      window.clearTimeout(reconnect);
    };
  }, [id, attempt, subscribed, update]);

  const action = useCallback(async (name: string, body: unknown = {}) => {
    const started = generation.current;
    const next = await agyRequest<AgySnapshot>(agySessionPath(id, name), body);
    if (started === generation.current) update(next);
    return next;
  }, [id, update]);

  return { snapshot, error, connected, action, appendOptimistic, rollbackOptimistic, retry: () => setAttempt(value => value + 1) };
}
