import { createContext, useContext, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const readAddress = () => location.pathname + location.search + location.hash;
const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const outsideBrowserRoute = () => () => {};

export function navigate(path: string, replace = false): void {
  if (path === readAddress()) return;
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  notify();
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', notify);
  window.addEventListener('hashchange', notify);
}

export const AppRouteContext = createContext<{
  address: string;
  active: boolean;
  navigate: typeof navigate;
} | null>(null);

export function useBrowserAddress(): string {
  return useSyncExternalStore(subscribe, readAddress);
}

/** A retained application keeps its own address even while another app is visible. */
export function useLocation(): string {
  const route = useContext(AppRouteContext);
  const address = useSyncExternalStore(route ? outsideBrowserRoute : subscribe, readAddress);
  return (route?.address ?? address).split('#', 1)[0]!;
}

export function useNavigate(): typeof navigate {
  return useContext(AppRouteContext)?.navigate ?? navigate;
}

export function useAppActive(): boolean {
  return useContext(AppRouteContext)?.active ?? true;
}

export function usePath(): string {
  return useLocation().split('?', 1)[0]!;
}
