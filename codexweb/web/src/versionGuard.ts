const CHECK_COOLDOWN_MS = 30_000;
const LOOP_GUARD_KEY = 'codexweb:last-auto-reload';
const ENTRY_RE = /<script[^>]+type=["']module["'][^>]+src=["'](\/assets\/index-[^"']+\.js)["']/i;

function currentEntrySrc(): string | null {
  const el = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  if (!el) return null;
  const raw = el.getAttribute('src');
  if (!raw) return null;
  try {
    return new URL(raw, window.location.origin).pathname;
  } catch {
    return raw;
  }
}

function hasActiveUserInput(): boolean {
  if (document.querySelector('dialog[open]')) return true;
  const fields = document.querySelectorAll<HTMLTextAreaElement>('textarea');
  for (const field of fields) {
    if (field.value.trim().length > 0) return true;
  }
  return false;
}

function recentlyReloadedFor(target: string): boolean {
  try {
    const raw = sessionStorage.getItem(LOOP_GUARD_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { target?: string; at?: number };
    return parsed.target === target && typeof parsed.at === 'number' && Date.now() - parsed.at < 60_000;
  } catch {
    return false;
  }
}

function markReloadedFor(target: string): void {
  try {
    sessionStorage.setItem(LOOP_GUARD_KEY, JSON.stringify({ target, at: Date.now() }));
  } catch {
    /* ignore storage failures */
  }
}

function reloadFresh(): void {
  window.location.reload();
}

function showUpdateBanner(): void {
  if (document.getElementById('codexweb-update-toast')) return;
  const wrap = document.createElement('div');
  wrap.id = 'codexweb-update-toast';
  wrap.className = 'app-update-toast';
  wrap.setAttribute('role', 'status');

  const text = document.createElement('span');
  text.textContent = document.documentElement.lang.startsWith('zh') ? '发现新版本界面' : 'New version available';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'app-update-toast-btn';
  btn.textContent = document.documentElement.lang.startsWith('zh') ? '立即刷新' : 'Refresh';
  btn.addEventListener('click', reloadFresh);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'app-update-toast-close';
  close.setAttribute('aria-label', document.documentElement.lang.startsWith('zh') ? '稍后' : 'Dismiss');
  close.textContent = '×';
  close.addEventListener('click', () => wrap.remove());

  wrap.append(text, btn, close);
  document.body.appendChild(wrap);
}

/**
 * Prevents stale SPA tabs (especially iOS Safari restored/cached tabs) from staying on
 * pre-update bundles after a frontend hot-deploy.
 */
export function installVersionGuard(): void {
  const current = currentEntrySrc();
  if (!current) return;

  let lastCheckedAt = 0;
  let checking = false;

  const check = async (force = false) => {
    if (checking) return;
    const now = Date.now();
    if (!force && now - lastCheckedAt < CHECK_COOLDOWN_MS) return;
    if (document.visibilityState === 'hidden') return;
    checking = true;
    lastCheckedAt = now;
    try {
      const res = await fetch(`/?_v=${now}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Accept: 'text/html' },
      });
      if (!res.ok) return;
      const html = await res.text();
      const match = ENTRY_RE.exec(html);
      const latest = match?.[1];
      if (!latest || latest === current) return;

      if (!hasActiveUserInput() && !recentlyReloadedFor(latest)) {
        markReloadedFor(latest);
        reloadFresh();
      } else {
        showUpdateBanner();
      }
    } catch {
      /* ignore transient offline errors */
    } finally {
      checking = false;
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check(false);
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void check(true);
  });
  window.addEventListener('focus', () => {
    void check(false);
  });
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    if (!recentlyReloadedFor('preload-error')) {
      markReloadedFor('preload-error');
      reloadFresh();
    } else {
      showUpdateBanner();
    }
  });
  window.setTimeout(() => {
    void check(true);
  }, 1500);
}
