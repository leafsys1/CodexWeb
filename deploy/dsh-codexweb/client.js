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
          // An iframe inherits the color scheme, but not the parent's CSS palette.
          const parentRoot = window.parent.document.documentElement;
          const style = document.createElement('style');
          const palette = {
            '--dsw-alias-bg-base': '--surface',
            '--dsw-alias-bg-layer-1': '--surface',
            '--dsw-alias-bg-layer-2': '--surface',
            '--dsw-alias-bg-layer-3': '--surface-2',
            '--dsw-alias-bg-module-platform': '--surface-2',
            '--dsw-alias-bg-document-preview': '--surface',
            '--dsw-specific-sidebar-fill': '--bg',
            '--dsw-specific-sidebar-nav-item-active': '--surface-3',
            '--dsw-specific-input-major': '--surface',
            '--dsw-specific-login-input': '--surface-2',
            '--dsw-specific-menu': '--surface',
            '--dsw-specific-selector': '--surface-2',
            '--dsw-specific-bubble': '--user-bubble',
            '--dsw-specific-tip': '--surface-2',
            '--dsw-alias-border-l1': '--border',
            '--dsw-alias-border-l2': '--border',
            '--dsw-alias-border-l3': '--border-strong',
            '--dsw-alias-border-l4': '--border-strong',
            '--dsw-alias-label-primary': '--ink',
            '--dsw-alias-label-secondary': '--ink-2',
            '--dsw-alias-label-tertiary': '--ink-2',
            '--dsw-alias-label-caption': '--ink-2',
            '--dsw-alias-label-document-preview': '--ink-2',
          };
          const sync = () => {
            if (parentRoot.dataset.theme !== 'paper') {
              style.textContent = '';
              return;
            }
            const parentColors = window.parent.getComputedStyle(parentRoot);
            const tokens = Object.entries(palette).flatMap(([dshToken, parentToken]) => {
              const color = parentColors.getPropertyValue(parentToken).trim();
              return CSS.supports('color', color) ? [`${dshToken}:${color}!important`] : [];
            });
            style.textContent = `:root{color-scheme:light!important}:root body{${tokens.join(';')}}`;
          };
          document.head.append(style);
          const observer = new MutationObserver(sync);
          observer.observe(parentRoot, { attributes: true, attributeFilter: ['data-theme'] });
          sync();
          return () => {
            observer.disconnect();
            style.remove();
          };
        }, 'CodexWeb embedded paper palette');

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
            #codexweb-dsh-mobile-open,
            #codexweb-dsh-mobile-fade {
              display: none;
            }
            @media (max-width: 860px) {
              html[data-codexweb-mobile-composer="collapsed"] [class$="_composerSeat"]:not([class$="_composerHero"]) {
                display: none !important;
              }
              html[data-codexweb-mobile-composer="collapsed"] [class$="_scrollBody"] {
                padding-bottom: max(76px, calc(66px + env(safe-area-inset-bottom))) !important;
              }
              #codexweb-dsh-mobile-fade[data-visible="1"] {
                display: block;
                position: fixed;
                inset-inline: 0;
                bottom: 0;
                height: calc(66px + env(safe-area-inset-bottom));
                pointer-events: none;
                z-index: 9998;
                background: linear-gradient(
                  to top,
                  var(--dsw-alias-bg-base, #ffffff) 0%,
                  color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 90%, transparent) 44%,
                  transparent 100%
                );
              }
              #codexweb-dsh-mobile-open[data-visible="1"] {
                position: fixed;
                left: 50%;
                bottom: max(10px, env(safe-area-inset-bottom));
                transform: translate3d(-50%, 0, 0);
                z-index: 9999;
                width: min(calc(100% - 36px), 340px);
                height: 38px;
                padding: 0 6px 0 15px;
                border-radius: 999px;
                border: 0.5px solid rgba(128, 128, 128, 0.24);
                background: color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 96%, transparent);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                color: var(--dsw-alias-label-secondary, #6b7280);
                box-shadow: 0 4px 18px rgba(0, 0, 0, 0.09), 0 1px 2px rgba(0, 0, 0, 0.04);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                font-size: 14px;
                cursor: pointer;
                -webkit-user-select: none;
                user-select: none;
                transition: transform 0.12s ease;
              }
              #codexweb-dsh-mobile-open:active {
                transform: translate3d(-50%, 0, 0) scale(0.97);
              }
              #codexweb-dsh-mobile-open .dsh-pill-trail {
                width: 26px;
                height: 26px;
                border-radius: 999px;
                display: grid;
                place-items: center;
                background: rgba(128, 128, 128, 0.09);
                flex: none;
              }
            }
            @media (prefers-reduced-motion: reduce) {
              #codexweb-dsh-mobile-open {
                transition: none !important;
              }
            }
          `;
          document.head.append(mobileStyle);

          const fadeEl = document.createElement('div');
          fadeEl.id = 'codexweb-dsh-mobile-fade';
          fadeEl.setAttribute('aria-hidden', 'true');

          const openBtn = document.createElement('button');
          openBtn.id = 'codexweb-dsh-mobile-open';
          openBtn.type = 'button';
          openBtn.setAttribute('aria-label', '打开输入框');
          openBtn.innerHTML = '<span>输入消息…</span><span class="dsh-pill-trail" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/></svg></span>';

          document.body.append(fadeEl, openBtn);

          let collapsed = true;
          let hadSeat = false;
          let raf = 0;
          let lastSeatInteract = 0;
          let openedAt = 0;
          let blurTimer = 0;

          const getDockedSeat = () => {
            const seats = document.querySelectorAll('[class$="_composerSeat"]');
            for (const el of seats) {
              if (!el.matches('[class$="_composerHero"]') && !el.closest('[class$="_composerHero"]')) {
                return el;
              }
            }
            return null;
          };

          const applyState = () => {
            const seat = getDockedSeat();
            const active = mq.matches && Boolean(seat);
            if (!active) {
              hadSeat = Boolean(seat);
              delete document.documentElement.dataset.codexwebMobileComposer;
              openBtn.dataset.visible = '0';
              fadeEl.dataset.visible = '0';
              return;
            }
            if (!hadSeat) {
              hadSeat = true;
              collapsed = true;
            }
            if (collapsed) {
              document.documentElement.dataset.codexwebMobileComposer = 'collapsed';
              openBtn.dataset.visible = '1';
              fadeEl.dataset.visible = '1';
            } else {
              delete document.documentElement.dataset.codexwebMobileComposer;
              openBtn.dataset.visible = '0';
              fadeEl.dataset.visible = '0';
            }
          };

          const schedule = () => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
              raf = 0;
              applyState();
            });
          };

          const expandAndFocus = () => {
            openedAt = Date.now();
            collapsed = false;
            applyState();
            const seat = getDockedSeat();
            const editor = seat?.querySelector('[contenteditable="true"], textarea');
            if (editor && typeof editor.focus === 'function') {
              editor.focus();
            }
          };

          const collapseNow = () => {
            const activeEl = document.activeElement;
            if (activeEl && typeof activeEl.blur === 'function') activeEl.blur();
            collapsed = true;
            applyState();
          };

          openBtn.addEventListener('click', expandAndFocus);

          const onPointerDown = (event) => {
            const seat = getDockedSeat();
            if (seat && event.target instanceof Node && seat.contains(event.target)) {
              lastSeatInteract = Date.now();
            }
          };
          const onFocusOut = (event) => {
            if (!mq.matches || collapsed) return;
            const seat = getDockedSeat();
            if (!seat || !(event.target instanceof Node) || !seat.contains(event.target)) return;
            if (event.relatedTarget instanceof Node && seat.contains(event.relatedTarget)) return;
            cancelAnimationFrame(blurTimer);
            blurTimer = requestAnimationFrame(() => {
              if (Date.now() - openedAt < 220 || Date.now() - lastSeatInteract < 450) return;
              const currentSeat = getDockedSeat();
              const active = document.activeElement;
              if (currentSeat && active && currentSeat.contains(active)) return;
              collapsed = true;
              applyState();
            });
          };

          let startY = 0;
          let startX = 0;
          let scrollArea = null;
          let wasTap = false;
          let dismissClick = null;
          const onTouchStart = (event) => {
            scrollArea = null;
            wasTap = false;
            dismissClick = null;
            onPointerDown(event);
            if (!mq.matches || collapsed || event.touches.length !== 1) return;
            const target = event.target;
            if (!(target instanceof Element) || getDockedSeat()?.contains(target)) return;
            // DSH mounts the composer inside this scroll container.
            scrollArea = target.closest('[data-conversation-scroll], [class$="_scrollBody"]');
            if (!scrollArea) return;
            startY = event.touches[0].clientY;
            startX = event.touches[0].clientX;
            wasTap = true;
          };
          const onTouchMove = (event) => {
            if (!scrollArea || event.touches.length !== 1) return;
            const dy = Math.abs(event.touches[0].clientY - startY);
            const dx = Math.abs(event.touches[0].clientX - startX);
            if (dy > 10 || dx > 10) wasTap = false;
            if (dy > 34 && dy > dx * 1.2) {
              scrollArea = null;
              collapseNow();
            }
          };
          const onTouchEnd = (event) => {
            onPointerDown(event);
            if (scrollArea && wasTap && !collapsed) {
              dismissClick = { area: scrollArea, until: Date.now() + 450 };
              collapseNow();
            }
            scrollArea = null;
            wasTap = false;
          };
          const onTouchCancel = () => { scrollArea = null; wasTap = false; };
          const onClickCapture = (event) => {
            const pending = dismissClick;
            dismissClick = null;
            const target = event.target;
            if (pending && Date.now() < pending.until && target instanceof Node &&
                pending.area.contains(target) && !getDockedSeat()?.contains(target)) {
              event.preventDefault();
              event.stopPropagation();
            }
          };

          document.addEventListener('pointerdown', onPointerDown, true);
          document.addEventListener('focusout', onFocusOut, true);
          document.addEventListener('touchstart', onTouchStart, { passive: true });
          document.addEventListener('touchmove', onTouchMove, { passive: true });
          document.addEventListener('touchend', onTouchEnd, { passive: true });
          document.addEventListener('touchcancel', onTouchCancel, { passive: true });
          document.addEventListener('click', onClickCapture, true);
          mq.addEventListener('change', schedule);
          window.addEventListener('resize', schedule);
          window.visualViewport?.addEventListener('resize', schedule);

          const observer = new MutationObserver(schedule);
          observer.observe(document.body, { childList: true, subtree: true });
          applyState();

          return () => {
            if (raf) cancelAnimationFrame(raf);
            cancelAnimationFrame(blurTimer);
            observer.disconnect();
            openBtn.removeEventListener('click', expandAndFocus);
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('focusout', onFocusOut, true);
            document.removeEventListener('touchstart', onTouchStart);
            document.removeEventListener('touchmove', onTouchMove);
            document.removeEventListener('touchend', onTouchEnd);
            document.removeEventListener('touchcancel', onTouchCancel);
            document.removeEventListener('click', onClickCapture, true);
            mq.removeEventListener('change', schedule);
            window.removeEventListener('resize', schedule);
            window.visualViewport?.removeEventListener('resize', schedule);
            delete document.documentElement.dataset.codexwebMobileComposer;
            fadeEl.remove();
            openBtn.remove();
            mobileStyle.remove();
          };
        }, 'CodexWeb mobile steady pill composer');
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
