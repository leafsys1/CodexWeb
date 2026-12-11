window.__ModuleLoader__.load({
  id: 'codexweb-dsh-session-navigation',
  factory: () => ({
    inject: ['uiWorkspace', 'sessions', 'workspaces'],
    apply(ctx) {
      if (window.parent === window) return;
      if (window.frameElement?.hasAttribute('data-codexweb-dsh-frame')) {
        ctx.effect(() => {
          const style = document.createElement('style');
          // Scope the two mark wrappers by their DSH sidebar CSS module names,
          // whose generated hashes can change. The conversation branding is separate.
          // Also support cleanly hiding DSH's native left sidebar when CodexWeb's
          // unified project + 2-level group sidebar is active.
          style.textContent = `
            [class$="_brandIdentity"] > [class$="_brandMark"],
            [data-sidebar-toggle] > [class$="_railMark"] { display: none; }
            [data-sidebar-toggle]:has(> [class$="_railMark"]) > [class$="_panelIcon"] { display: inline !important; }
            html[data-codexweb-hide-sidebar="1"] [class$="_frame"]:not([data-sidebar-drawer]) {
              grid-template-columns: 0px minmax(0, 1fr) auto !important;
            }
            html[data-codexweb-hide-sidebar="1"] [class$="_sidebarCol"],
            html[data-codexweb-hide-sidebar="1"] [class$="_handle"],
            html[data-codexweb-hide-sidebar="1"] [class$="_leadingSeat"] {
              display: none !important;
            }
          `;
          document.head.append(style);
          return () => {
            delete document.documentElement.dataset.codexwebHideSidebar;
            style.remove();
          };
        }, 'CodexWeb embedded sidebar branding');

        ctx.effect(() => {
          const mq = window.matchMedia('(max-width: 860px)');
          const mobileStyle = document.createElement('style');
          mobileStyle.textContent = `
            html, body, *, *::before, *::after {
              -webkit-tap-highlight-color: transparent !important;
            }
            button, a, summary, [role="button"] {
              touch-action: manipulation;
            }
            pre, table {
              overscroll-behavior-x: contain;
            }
          `;
          document.head.append(mobileStyle);

          let startY = 0;
          let startX = 0;
          let tracking = false;
          let wasTypingTap = false;
          let swallowClickUntil = 0;

          const isEditorFocused = () => {
            const active = document.activeElement;
            return Boolean(active instanceof Element && active.matches('[contenteditable="true"], textarea'));
          };

          const blurEditor = () => {
            const active = document.activeElement;
            if (active && typeof active.blur === 'function') active.blur();
          };

          const onTouchStart = (event) => {
            if (!mq.matches || event.touches.length !== 1 || !isEditorFocused()) {
              tracking = false;
              wasTypingTap = false;
              return;
            }
            const target = event.target;
            if (!(target instanceof Element) || !target.closest('[class$="_scrollBody"]')) {
              tracking = false;
              wasTypingTap = false;
              return;
            }
            startY = event.touches[0].clientY;
            startX = event.touches[0].clientX;
            tracking = true;
            wasTypingTap = true;
          };
          const onTouchMove = (event) => {
            if (!tracking || event.touches.length !== 1) return;
            const dy = Math.abs(event.touches[0].clientY - startY);
            const dx = Math.abs(event.touches[0].clientX - startX);
            if (dy > 10 || dx > 10) wasTypingTap = false;
            if (dy > 34 && dy > dx * 1.2) {
              tracking = false;
              blurEditor();
            }
          };
          const onTouchEnd = () => {
            if (tracking && wasTypingTap && isEditorFocused()) {
              swallowClickUntil = Date.now() + 450;
              blurEditor();
            }
            tracking = false;
            wasTypingTap = false;
          };
          const onTouchCancel = () => { tracking = false; wasTypingTap = false; };
          const onClickCapture = (event) => {
            if (Date.now() < swallowClickUntil) {
              event.preventDefault();
              event.stopPropagation();
              swallowClickUntil = 0;
            }
          };

          document.addEventListener('touchstart', onTouchStart, { passive: true });
          document.addEventListener('touchmove', onTouchMove, { passive: true });
          document.addEventListener('touchend', onTouchEnd, { passive: true });
          document.addEventListener('touchcancel', onTouchCancel, { passive: true });
          document.addEventListener('click', onClickCapture, true);

          return () => {
            document.removeEventListener('touchstart', onTouchStart);
            document.removeEventListener('touchmove', onTouchMove);
            document.removeEventListener('touchend', onTouchEnd);
            document.removeEventListener('touchcancel', onTouchCancel);
            document.removeEventListener('click', onClickCapture, true);
            mobileStyle.remove();
          };
        }, 'CodexWeb mobile touch polish');
      }
      const navigation = ctx.get('uiWorkspace');
      const sessions = ctx.get('sessions');
      const workspaces = ctx.get('workspaces');
      const origin = window.location.origin;
      ctx.effect(() => {
        let disposed = false;
        let last;
        let requested = null;
        let opening = false;
        let lastCatalogSig = '';
        const send = (event, value) => window.parent.postMessage({ source: 'codexweb-dsh', event, value }, origin);

        const pushCatalog = (force = false) => {
          if (disposed) return;
          const sSnap = sessions.list.getSnapshot();
          const wSnap = workspaces.list.getSnapshot();
          if (sSnap.phase !== 'ready' || wSnap.phase !== 'ready') return;
          const archivedSet = new Set(wSnap.archivedSessionIds || []);
          const pinnedSet = new Set(wSnap.pinnedSessionIds || []);
          const wsBySession = new Map();
          const wsList = [];
          for (const ws of wSnap.items || []) {
            if (!ws || typeof ws.workspaceId !== 'string') continue;
            wsList.push({
              workspaceId: ws.workspaceId,
              path: ws.path || '',
              title: ws.title || '',
              sessionIds: Array.isArray(ws.sessionIds) ? ws.sessionIds : [],
            });
            for (const sid of ws.sessionIds || []) {
              wsBySession.set(sid, ws);
            }
          }
          const current = Object.values(sSnap.byId).find(item => item?.retainedBy?.mainView > 0)?.id ?? null;
          const rows = [];
          const seen = new Set();
          for (const id of sSnap.ids || []) {
            const item = sSnap.byId[id];
            if (!item || seen.has(id)) continue;
            seen.add(id);
            if (item.origin === 'subagent') continue;
            if (item.blank && id !== current) continue;
            const ws = wsBySession.get(id);
            rows.push({
              id,
              title: item.title || item.displayTitle || id,
              cwd: item.cwd || ws?.path || '',
              workspaceId: ws?.workspaceId || null,
              updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
              running: Boolean(item.running),
              blank: Boolean(item.blank),
              archived: archivedSet.has(id),
              pinned: pinnedSet.has(id),
            });
          }
          const sig = JSON.stringify([current, rows, wsList.length]);
          if (!force && sig === lastCatalogSig) return;
          lastCatalogSig = sig;
          send('catalog', { sessions: rows, workspaces: wsList, currentSessionId: current });
        };

        const sync = () => {
          if (disposed) return;
          const snapshot = sessions.list.getSnapshot();
          if (snapshot.phase !== 'ready') return;
          if (requested && !opening) {
            const id = requested;
            requested = null;
            if (!Object.hasOwn(snapshot.byId, id)) send('unavailable', id);
            else {
              try { navigation.openSession(id); } catch { send('unavailable', id); }
              queueMicrotask(sync);
              return;
            }
          }
          if (opening) return;
          const current = Object.values(snapshot.byId).find(session => session?.retainedBy?.mainView > 0)?.id ?? null;
          if (current !== last) {
            last = current;
            send('selection', current);
          }
          pushCatalog();
        };
        const onCatalog = () => queueMicrotask(sync);
        const onMessage = async event => {
          if (event.origin !== origin || event.source !== window.parent || event.data?.source !== 'codexweb') return;
          const { action, value } = event.data;
          if (action === 'hello') {
            send('ready', { catalogBridge: true });
            last = undefined;
            lastCatalogSig = '';
            sync();
            pushCatalog(true);
          } else if (action === 'set-hide-sidebar') {
            if (value) document.documentElement.dataset.codexwebHideSidebar = '1';
            else delete document.documentElement.dataset.codexwebHideSidebar;
          } else if (action === 'refresh') {
            try { await sessions.refresh(); } catch { /* ignore */ }
            pushCatalog(true);
          } else if (action === 'open' && typeof value === 'string' && /^[\w-]{1,200}$/.test(value)) {
            requested = value;
            sync();
          } else if (action === 'project' && !opening && typeof value === 'string' && value.length <= 4096) {
            opening = true;
            try {
              const workspace = await workspaces.create({ path: value });
              if (!disposed) {
                await navigation.openWorkspace(workspace.workspaceId);
                last = undefined;
                send('project-opened');
              }
            } catch {
              if (!disposed) send('project-error');
            } finally {
              opening = false;
              sync();
            }
          } else if (action === 'new-session' && !opening && value && typeof value.cwd === 'string' && value.cwd.length <= 4096) {
            opening = true;
            const requestId = typeof value.requestId === 'string' ? value.requestId : null;
            try {
              const workspace = await workspaces.create({ path: value.cwd });
              if (!disposed) {
                let sid = null;
                try {
                  sid = await sessions.create({ workspaceId: workspace.workspaceId, cwd: value.cwd });
                  if (sid) navigation.openSession(sid);
                } catch {
                  sid = await navigation.connectWorkspace(workspace.workspaceId);
                  if (sid) navigation.openSession(sid);
                }
                last = undefined;
                send('session-created', { sessionId: sid, cwd: value.cwd, requestId });
              }
            } catch (err) {
              if (!disposed) send('action-error', { action, message: err?.message || 'Failed to create DSH session', requestId });
            } finally {
              opening = false;
              sync();
              pushCatalog(true);
            }
          } else if (action === 'rename' && value && typeof value.sessionId === 'string' && typeof value.title === 'string') {
            try {
              const title = value.title.trim();
              if (title) {
                await sessions.using(value.sessionId, { source: 'gateway' }, ref => ref.binding.session.rename(title));
              }
              pushCatalog(true);
            } catch (err) {
              if (!disposed) send('action-error', { action, message: err?.message || 'Failed to rename DSH session' });
            }
          } else if (action === 'pin' && value && typeof value.sessionId === 'string') {
            try {
              if (value.pinned) await navigation.pinSession(value.sessionId);
              else await navigation.unpinSession(value.sessionId);
              pushCatalog(true);
            } catch (err) {
              if (!disposed) send('action-error', { action, message: err?.message || 'Failed to update pin' });
            }
          } else if (action === 'archive' && value && typeof value.sessionId === 'string') {
            try {
              if (value.archived) await navigation.archiveSession(value.sessionId, { stopActivity: Boolean(value.stopActivity) });
              else await navigation.unarchiveSession(value.sessionId);
              pushCatalog(true);
            } catch (err) {
              if (!disposed) send('action-error', { action, message: err?.message || 'Failed to update archive' });
            }
          } else if (action === 'fork' && value && typeof value.sessionId === 'string') {
            try {
              const childId = await navigation.forkSession(value.sessionId);
              if (!disposed && childId) {
                navigation.openSession(childId);
                send('session-created', { sessionId: childId, forkedFrom: value.sessionId });
              }
              pushCatalog(true);
            } catch (err) {
              if (!disposed) send('action-error', { action, message: err?.message || 'Failed to fork DSH session' });
            }
          }
        };
        const disposeCatalog = sessions.list.subscribe(onCatalog);
        const disposeWorkspaces = workspaces.list.subscribe(onCatalog);
        window.addEventListener('message', onMessage);
        send('ready', { catalogBridge: true });
        sync();
        pushCatalog(true);
        return () => {
          disposed = true;
          disposeCatalog();
          disposeWorkspaces();
          window.removeEventListener('message', onMessage);
        };
      }, 'CodexWeb session navigation');
    },
  }),
});
