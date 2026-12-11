import { useEffect, useState } from 'react';
import type { SessionAttentionLabel } from '../../../../shared/api.js';
import { sidebarStorageKey } from './sidebarState';

type Labels = Record<string, SessionAttentionLabel>;

function readLabels(key: string): Labels {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, label]) =>
      label && typeof label.emoji === 'string' && typeof label.text === 'string',
    ));
  } catch {
    return {};
  }
}

export function useLocalAttentionLabels(owner: string) {
  const key = sidebarStorageKey(owner, 'attention-labels');
  const [snapshot, setSnapshot] = useState(() => ({ key, labels: readLabels(key) }));
  useEffect(() => {
    setSnapshot({ key, labels: readLabels(key) });
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setSnapshot({ key, labels: readLabels(key) });
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);

  return {
    labels: snapshot.key === key ? snapshot.labels : {},
    save(id: string, label: SessionAttentionLabel | null) {
      const labels = readLabels(key);
      if (label) labels[id] = label;
      else delete labels[id];
      localStorage.setItem(key, JSON.stringify(labels));
      setSnapshot({ key, labels });
    },
  };
}
