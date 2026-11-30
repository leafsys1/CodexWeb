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
          style.textContent = `
            [class$="_brandIdentity"] > [class$="_brandMark"],
            [data-sidebar-toggle] > [class$="_railMark"] { display: none; }
            [data-sidebar-toggle]:has(> [class$="_railMark"]) > [class$="_panelIcon"] { display: inline !important; }
          `;
          document.head.append(style);
          return () => style.remove();
        }, 'CodexWeb embedded sidebar branding');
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
        const send = (event, value) => window.parent.postMessage({ source: 'codexweb-dsh', event, value }, origin);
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
          const current = Object.values(snapshot.byId).find(session => session.retainedBy.mainView > 0)?.id ?? null;
          if (current !== last) {
            last = current;
            send('selection', current);
          }
        };
        const onCatalog = () => queueMicrotask(sync);
        const onMessage = async event => {
          if (event.origin !== origin || event.source !== window.parent || event.data?.source !== 'codexweb') return;
          const { action, value } = event.data;
          if (action === 'hello') {
            send('ready');
            last = undefined;
            sync();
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
          }
        };
        const disposeCatalog = sessions.list.subscribe(onCatalog);
        window.addEventListener('message', onMessage);
        send('ready');
        sync();
        return () => {
          disposed = true;
          disposeCatalog();
          window.removeEventListener('message', onMessage);
        };
      }, 'CodexWeb session navigation');
    },
  }),
});
