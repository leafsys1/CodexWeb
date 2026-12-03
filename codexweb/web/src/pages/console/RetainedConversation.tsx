import { useCallback, useMemo, useRef, type ReactNode } from 'react';
import { AppRouteContext, useAppActive, useLocation, useNavigate } from '../../router';

export function RetainedConversation({ address, current, className = 'retained-conversation', children }: {
  address?: string; current: boolean; className?: string; children: ReactNode;
}) {
  const active = useAppActive() && current;
  const inheritedAddress = useLocation();
  const routeAddress = address ?? inheritedAddress;
  const navigate = useNavigate();
  const visible = useRef(active);
  visible.current = active;
  const navigateHere = useCallback<typeof navigate>((next, replace) => {
    if (visible.current) navigate(next, replace);
  }, [navigate]);
  const route = useMemo(() => ({ address: routeAddress, active, navigate: navigateHere }), [routeAddress, active, navigateHere]);
  return <div className={className} data-current={current} aria-hidden={!current || undefined} inert={!current}>
    <AppRouteContext.Provider value={route}>{children}</AppRouteContext.Provider>
  </div>;
}
