'use strict';
const $ = id => document.getElementById(id);
const base = new URL('./api/', location.href);
const state = {
  authenticated: false, session: null, workspace: null, browse: null,
  history: [], stream: null, loginTimer: null, configSignature: '', loginVisible: false,
  statusEpoch: 0
};
function hidden(el, yes) { el.classList.toggle('hidden', yes); }
function node(tag, className, value) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (value !== undefined) el.textContent = String(value);
  return el;
}
function button(text, style, callback) {
  const el = node('button', style, text);
  el.type = 'button';
  el.addEventListener('click', callback);
  return el;
}
function setError(err) {
  $('page-error').textContent = err?.message || err || '';
  hidden($('page-error'), !err);
}
async function api(route, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-codexweb-agy': '1' },
    body: JSON.stringify(body)
  };
  const response = await fetch(new URL(route, base), { ...options, cache: 'no-store', credentials: 'same-origin' });
  let result;
  try { result = await response.json(); }
  catch { throw new Error('无法连接 Antigravity 服务，请重新打开。'); }
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}
function route(action = '') {
  return 'sessions/' + encodeURIComponent(state.session.sessionId) + (action ? '/' + action : '');
}
function storage(key, value) {
  try {
    if (value === undefined) return localStorage.getItem('antigravity.' + key);
    if (value === null) localStorage.removeItem('antigravity.' + key);
    else localStorage.setItem('antigravity.' + key, value);
  } catch {}
}
function setConnection(text, connected = false, failed = false) {
  $('connection').querySelector('span').textContent = text;
  $('connection').classList.toggle('connected', connected);
  $('connection').classList.toggle('failed', failed);
}
function switchPanels() {
  const login = !state.authenticated || state.loginVisible;
  hidden($('login-card'), !login);
  hidden($('welcome'), login || !!state.session);
  hidden($('conversation'), login || !state.session);
  $('new-chat').disabled = !state.authenticated || !state.workspace || state.loginVisible;
  $('account').textContent = state.authenticated ? 'Google 已登录' : 'Google 登录';
}
async function checkStatus({ openSaved = false } = {}) {
  const epoch = ++state.statusEpoch;
  const result = await api('status');
  if (epoch !== state.statusEpoch) return;
  state.authenticated = result.authenticated;
  $('version').textContent = result.version ? 'CLI ' + result.version : '';
  setConnection(result.authenticated ? '已连接' : '等待 Google 授权', result.authenticated);
  if (!result.authenticated) {
    closeStream();
    state.session = null;
    $('session-title').textContent = 'Antigravity';
    $('session-path').textContent = '独立工作区与对话';
    state.history = [];
    renderHistory();
  }
  renderLogin(result.login);
  switchPanels();
  await loadDirectory(state.workspace || storage('workspace') || '.').catch(() => loadDirectory('.'));
  if (result.authenticated) {
    state.loginVisible = false;
    switchPanels();
    await refreshHistory();
    if (openSaved && !state.session) {
      const saved = storage('session');
      if (saved && state.history.some(item => item.sessionId === saved)) await openSession(saved);
    }
  } else if (['starting', 'awaiting_code', 'verifying'].includes(result.login.state)) pollLogin();
}

async function refreshHistory() {
  if (!state.authenticated) return;
  const result = await api('sessions');
  state.history = result.sessions;
  renderHistory();
}
function renderHistory() {
  const list = $('session-list');
  list.replaceChildren();
  const items = state.history.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  if (!items.length) {
    list.append(node('p', 'hint padded', state.authenticated ? '暂无历史会话' : '登录 Google 后显示对话。'));
    return;
  }
  for (const item of items) {
    const row = button('', 'session-item' + (state.session?.sessionId === item.sessionId ? ' selected' : ''), () => {
      run(() => openSession(item.sessionId));
      closeSidebar();
    });
    const title = state.session?.sessionId === item.sessionId ? state.session.title : item.title;
    row.append(node('strong', '', title || '对话'), node('small', '', item.cwd));
    row.title = title || '';
    list.append(row);
  }
}
function renderWorkspace(path) {
  state.workspace = path;
  const title = path.split('/').filter(Boolean).at(-1) || '/';
  $('workspace-title').textContent = title;
  $('workspace-path').textContent = path;
  $('workspace-path').title = path;
  storage('workspace', path);
  switchPanels();
}
async function loadDirectory(path) {
  const result = await api('workspaces?path=' + encodeURIComponent(path));
  state.browse = result;
  $('directory-path').value = result.cwd;
  $('workspace-parent').disabled = !result.parent;
  const list = $('directory-list');
  list.replaceChildren();
  for (const dir of result.directories) {
    list.append(button('▱  ' + dir.name + '   ›', 'directory-row', () => run(() => loadDirectory(dir.path))));
  }
  if (!result.directories.length) list.append(node('p', 'hint padded', '此目录没有子目录'));
  if (!state.workspace) renderWorkspace(result.cwd);
  return result;
}
async function newSession() {
  if (!state.authenticated || !state.workspace) return;
  $('new-chat').disabled = true;
  const opened = await api('sessions', { cwd: state.workspace });
  bindSession(opened);
  await refreshHistory();
  closeSidebar();
  $('prompt').focus();
}
async function openSession(id) {
  if (!state.authenticated) return;
  if (state.session?.sessionId === id && state.session.loaded) return;
  const opened = await api('sessions/' + encodeURIComponent(id) + '/open', {});
  bindSession(opened);
  renderWorkspace(opened.cwd);
}
function closeStream() {
  state.stream?.close();
  state.stream = null;
}
function bindSession(snapshot) {
  closeStream();
  state.session = snapshot;
  state.configSignature = '';
  storage('session', snapshot.sessionId);
  renderState(snapshot);
  const stream = new EventSource(new URL('sessions/' + encodeURIComponent(snapshot.sessionId) + '/stream', base));
  state.stream = stream;
  stream.addEventListener('state', event => {
    if (stream !== state.stream) return;
    try { renderState(JSON.parse(event.data)); } catch {}
  });
  stream.addEventListener('error', () => {
    if (stream === state.stream) $('turn-status').textContent = '连接中断，正在重连…';
  });
}
function renderTool(tool = {}) {
  const detail = node('details', 'message tool');
  const summary = node('summary', '', (tool.status ? '[' + tool.status + '] ' : '') + (tool.title || '工具调用'));
  const info = [tool.input, tool.locations, tool.content].filter(value => value !== null && value !== undefined);
  detail.append(summary);
  if (info.length) detail.append(node('pre', '', JSON.stringify(info, null, 2)));
  return detail;
}
function renderMessages(snapshot) {
  const list = $('messages');
  const prior = new Map([...list.querySelectorAll('details[data-id]')].map(detail => [detail.dataset.id, detail.open]));
  const scroll = list.scrollTop, follow = list.scrollHeight - list.scrollTop - list.clientHeight < 150;
  const fragment = document.createDocumentFragment();
  for (const item of snapshot.messages) {
    let row;
    if (item.role === 'tool') {
      row = renderTool(item.tool);
      row.dataset.id = item.id;
      row.open = prior.get(item.id) || false;
    } else if (item.role === 'thinking') {
      row = node('details', 'message thinking');
      row.dataset.id = item.id;
      row.open = prior.get(item.id) || false;
      row.append(node('summary', '', '思考过程'), node('p', 'message-text', item.text));
    } else {
      row = node('article', 'message ' + ({ user: 'user', assistant: 'assistant', plan: 'plan' }[item.role] || 'assistant'));
      row.append(node('div', 'message-label', item.role === 'user' ? '你' : item.role === 'plan' ? '计划' : 'Antigravity'),
        node('p', 'message-text', item.text));
    }
    fragment.append(row);
  }
  if (!snapshot.messages.length) fragment.append(node('p', 'hint padded', '发送消息开始对话。'));
  list.replaceChildren(fragment);
  list.scrollTop = follow ? list.scrollHeight : scroll;
}
function renderPermissions(snapshot) {
  const box = $('permissions');
  box.replaceChildren();
  hidden(box, !snapshot.permissions.length);
  for (const permission of snapshot.permissions) {
    const card = node('article', 'permission');
    card.append(node('h2', '', '授权请求 · ' + (permission.tool.title || '工具操作')));
    const details = {
      kind: permission.tool.kind, input: permission.tool.input,
      path: permission.tool.locations, content: permission.tool.content
    };
    card.append(node('pre', 'permission-details', JSON.stringify(details, null, 2)));
    const actions = node('div', 'permission-actions');
    for (const option of permission.options) {
      const prefix = option.kind === 'allow_once' ? '✓ ' : option.kind === 'reject_once' ? '× ' : '';
      const choice = button(prefix + option.name, option.kind?.startsWith('allow') ? 'primary' : 'secondary', () => {
        for (const btn of actions.children) btn.disabled = true;
        run(async () => {
          try { renderState(await api(route('permission'), { requestId: permission.id, optionId: option.optionId })); }
          finally { for (const btn of actions.children) btn.disabled = false; }
        });
      });
      actions.append(choice);
    }
    card.append(actions);
    box.append(card);
  }
}
function renderConfig(snapshot) {
  const list = $('config-options');
  const signature = JSON.stringify(snapshot.configOptions);
  if (signature !== state.configSignature) {
    state.configSignature = signature;
    list.replaceChildren();
    for (const config of snapshot.configOptions) {
      if (config.type !== 'select' || !Array.isArray(config.options)) continue;
      const label = node('label', '', ({ mode: '模式', model: '模型', thought_level: '思考', thoughtLevel: '思考' }[config.category] || config.name) + ' ');
      const select = node('select');
      select.title = config.description || config.name || '';
      select.setAttribute('aria-label', config.name || config.id);
      const append = (target, data) => {
        const option = node('option', '', data.name || data.value);
        option.value = data.value;
        option.title = data.description || '';
        option.selected = data.value === config.currentValue;
        target.append(option);
      };
      for (const option of config.options) {
        if (Array.isArray(option.options)) {
          const group = node('optgroup');
          group.label = option.name || option.group || '';
          for (const item of option.options) append(group, item);
          select.append(group);
        } else append(select, option);
      }
      select.addEventListener('change', () => run(async () => {
        select.disabled = true;
        try { $('send').disabled = true; renderState(await api(route('config'), { configId: config.id, value: select.value })); }
        catch (err) { select.value = config.currentValue; throw err; }
        finally { select.disabled = !!state.session?.busy || !!state.session?.configuring; $('send').disabled = !!state.session?.busy || !!state.session?.configuring; }
      }));
      label.append(select);
      list.append(label);
    }
    if (!list.childElementCount) list.append(node('span', 'hint', '按 CLI 当前模型与设置运行'));
  }
  for (const select of list.querySelectorAll('select')) select.disabled = snapshot.busy || snapshot.configuring || !snapshot.loaded;
}
function renderState(snapshot) {
  if (state.session && snapshot.sessionId !== state.session.sessionId) return;
  const previous = state.session;
  state.session = snapshot;
  $('session-title').textContent = snapshot.title;
  $('session-path').textContent = snapshot.cwd;
  $('session-path').title = snapshot.cwd;
  renderMessages(snapshot);
  renderPermissions(snapshot);
  renderConfig(snapshot);
  $('prompt').disabled = !snapshot.loaded;
  $('send').disabled = snapshot.busy || snapshot.configuring || !snapshot.loaded;
  hidden($('stop'), !snapshot.busy);
  $('turn-status').textContent = snapshot.loading ? '正在读取历史…'
    : snapshot.configuring ? '正在更新模型设置…'
    : snapshot.busy ? (snapshot.permissions.length ? '等待工具授权' : 'Antigravity 正在执行…')
    : snapshot.error ? snapshot.error : snapshot.stopReason ? '本轮已结束' : '';
  if (snapshot.error) setError(snapshot.error);
  if (!snapshot.loaded && !snapshot.loading) {
    $('turn-status').textContent = '会话连接已关闭，请重新打开对话继续。';
    state.session.loaded = false;
  }
  if (previous?.title !== snapshot.title) renderHistory();
  if (previous?.busy && !snapshot.busy) void refreshHistory().catch(() => {});
  switchPanels();
}

function renderLogin(login) {
  const pending = ['starting', 'awaiting_code', 'verifying'].includes(login.state);
  const labels = { idle: '', starting: '正在生成 Google 授权链接…', awaiting_code: '请打开授权页面，然后粘贴授权码。',
    verifying: '正在验证授权，请稍候…', complete: 'Google 授权完成。', failed: 'Google 授权失败，请重试。',
    cancelled: '授权已取消。', expired: '授权已过期，请重新登录。' };
  $('login-status').textContent = labels[login.state] || '';
  $('login-start').disabled = pending;
  hidden($('login-cancel'), !pending && !state.loginVisible);
  hidden($('login-form'), login.state !== 'awaiting_code' || !login.authorizationUrl);
  if (login.state === 'awaiting_code' && login.authorizationUrl) {
    const url = new URL(login.authorizationUrl);
    if (url.origin === 'https://accounts.google.com' && url.pathname.startsWith('/o/oauth2/')) $('google-auth-link').href = url.href;
  } else {
    $('google-auth-link').removeAttribute('href');
    $('login-code').value = '';
  }
}
function stopLoginPoll() { clearTimeout(state.loginTimer); state.loginTimer = null; }
function pollLogin() {
  stopLoginPoll();
  state.loginTimer = setTimeout(async () => {
    try {
      const login = await api('login');
      renderLogin(login);
      if (['starting', 'awaiting_code', 'verifying'].includes(login.state)) pollLogin();
      else if (login.state === 'complete') {
        storage('session', null);
        state.loginVisible = false;
        await checkStatus();
      } else if (state.authenticated) await checkStatus();
    } catch (err) { setError(err); }
  }, 1000);
}
async function run(action) {
  setError(null);
  try { await action(); }
  catch (err) { setError(err); }
  finally { switchPanels(); }
}
function closeSidebar() {
  $('sidebar').classList.remove('open');
  hidden($('sidebar-shade'), true);
}
$('sidebar-toggle').addEventListener('click', () => {
  const open = $('sidebar').classList.toggle('open');
  hidden($('sidebar-shade'), !open);
});
$('sidebar-shade').addEventListener('click', closeSidebar);
$('theme').addEventListener('click', () => {
  const dark = getComputedStyle(document.documentElement).colorScheme.includes('dark');
  const theme = dark ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  storage('theme', theme);
});
if (['dark', 'light'].includes(storage('theme'))) document.documentElement.dataset.theme = storage('theme');
$('new-chat').addEventListener('click', () => run(newSession));
$('welcome-new').addEventListener('click', () => run(newSession));
$('refresh-history').addEventListener('click', () => run(refreshHistory));
$('workspace-open').addEventListener('click', () => run(async () => {
  closeSidebar();
  await loadDirectory(state.workspace || '.');
  $('workspace-dialog').showModal();
}));
$('workspace-close').addEventListener('click', () => $('workspace-dialog').close());
$('workspace-parent').addEventListener('click', () => run(() => loadDirectory(state.browse.parent)));
$('directory-form').addEventListener('submit', e => {
  e.preventDefault();
  run(() => loadDirectory($('directory-path').value));
});
$('workspace-select').addEventListener('click', () => {
  renderWorkspace(state.browse.cwd);
  $('workspace-dialog').close();
});
$('account').addEventListener('click', () => {
  state.loginVisible = true;
  switchPanels();
  hidden($('login-cancel'), false);
});
$('login-start').addEventListener('click', () => run(async () => {
  state.statusEpoch++;
  const login = await api('login/start', {});
  state.loginVisible = true;
  state.authenticated = false;
  closeStream();
  state.session = null;
  state.history = [];
  storage('session', null);
  renderHistory();
  renderLogin(login);
  pollLogin();
}));
$('login-cancel').addEventListener('click', () => run(async () => {
  stopLoginPoll();
  renderLogin(await api('login/cancel', {}));
  state.loginVisible = false;
  await checkStatus();
}));
$('login-form').addEventListener('submit', event => {
  event.preventDefault();
  const code = $('login-code').value;
  $('login-code').value = '';
  run(async () => { renderLogin(await api('login/code', { code })); pollLogin(); });
});
$('composer').addEventListener('submit', event => {
  event.preventDefault();
  if (!state.session?.loaded || state.session.busy || state.session.configuring) return;
  const prompt = $('prompt').value;
  if (!prompt.trim()) return;
  $('send').disabled = true;
  run(async () => {
    try {
      const snapshot = await api(route('prompt'), { prompt });
      $('prompt').value = '';
      renderState(snapshot);
    } finally { $('send').disabled = !!state.session?.busy; }
  });
});
$('prompt').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('composer').requestSubmit();
  }
});
$('stop').addEventListener('click', () => run(async () => {
  renderState(await api(route('cancel'), {}));
}));
void run(async () => {
  try { await checkStatus({ openSaved: true }); }
  catch (err) { setConnection('连接失败', false, true); throw err; }
});
