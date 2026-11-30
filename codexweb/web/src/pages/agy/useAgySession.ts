import { useCallback, useEffect, useRef, useState } from 'react';
import { AGY_API, agyRequest, agySessionPath, type AgySnapshot } from './api';

export function useAgySession(id: string, onChange: (state: AgySnapshot) => void, onError: (error: unknown) => void) {
  const [snapshot, setSnapshot] = useState<AgySnapshot | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [connected, setConnected] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<AgySnapshot | null>(null);
  const generation = useRef(0);
  const callbacks = useRef({ onChange, onError });
  callbacks.current = { onChange, onError };
  const update = useCallback((next: AgySnapshot, fresh = false) => {
    if (next.sessionId !== id || (!fresh && current.current && current.current.revision > next.revision)) return;
    current.current = next;
    setSnapshot(next);
    callbacks.current.onChange(next);
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    let source: EventSource | null = null;
    let reconnect: number | undefined;
    setError(null);
    setConnected(false);

    async function open() {
      generation.current++;
      try {
        const initial = await agyRequest<AgySnapshot>(agySessionPath(id, 'open'), {}, controller.signal);
        if (controller.signal.aborted) return;
        update(initial, true);
        source = new EventSource(AGY_API + agySessionPath(id, 'stream'));
        source.addEventListener('state', event => {
          if (controller.signal.aborted) return;
          try {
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
      source?.close();
      window.clearTimeout(reconnect);
    };
  }, [id, attempt, update]);

  const action = useCallback(async (name: string, body: unknown = {}) => {
    const started = generation.current;
    const next = await agyRequest<AgySnapshot>(agySessionPath(id, name), body);
    if (started === generation.current) update(next);
    return next;
  }, [id, update]);

  return { snapshot, error, connected, action, retry: () => setAttempt(value => value + 1) };
}
