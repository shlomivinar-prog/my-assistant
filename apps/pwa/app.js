// The app screen's logic. Talks to the backend at /api/...

const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

// ---------- status ----------
async function refreshStatus() {
  try {
    const s = await api('/api/status');
    const paused = s.billing.status === 'paused';
    $('status').textContent = paused ? 'AI paused' : 'online';
    $('status').className = 'pill ' + (paused ? 'warn' : 'ok');
    $('billing-banner').hidden = !paused;
  } catch {
    $('status').textContent = 'offline';
    $('status').className = 'pill bad';
  }
}

// ---------- modules ----------
async function refreshModules() {
  const mods = await api('/api/modules');
  const list = $('module-list');
  list.replaceChildren();
  for (const m of mods) {
    const toggle = el('input', { type: 'checkbox', checked: m.enabled });
    toggle.addEventListener('change', async () => {
      toggle.disabled = true;
      try {
        await api(`/api/modules/${m.name}`, { enabled: toggle.checked });
      } catch (e) {
        alertBox(e.message);
      }
      await refreshAll();
    });
    const state = el('span', { className: 'pill ' + (m.status === 'running' ? 'ok' : m.status === 'off' ? '' : 'bad'), textContent: m.status });
    const info = el('div', {}, el('strong', { textContent: m.name }), ' ', state,
      el('div', { className: 'small', textContent: m.error ? `${m.description} — ${m.error}` : m.description }));
    list.append(el('li', { className: 'row' }, info, toggle));
  }
  $('todo-card').hidden = !mods.some((m) => m.name === 'todo' && m.status === 'running');
  $('google-card').hidden = !mods.some((m) => m.name === 'google' && m.status === 'running');
}

// ---------- Google ----------
async function refreshGoogle() {
  if ($('google-card').hidden) return;
  const s = await api('/api/m/google/status');
  $('google-state').textContent = s.connected ? 'connected' : 'not connected';
  $('google-state').className = 'pill ' + (s.connected ? 'ok' : 'warn');
  $('google-info').textContent = s.connected
    ? `Vanessa can use Gmail, Drive and Calendar for ${s.email ?? 'your account'}. Sending email always asks you first.`
    : 'Connect your Google account so Vanessa can read your email, files and calendar.';
  $('google-connect').hidden = s.connected;
  $('google-disconnect').hidden = !s.connected;
}
$('google-disconnect').addEventListener('click', async () => {
  await api('/api/m/google/disconnect', {});
  refreshGoogle();
});

// ---------- to-do ----------
async function refreshTodos() {
  if ($('todo-card').hidden) return;
  const items = await api('/api/m/todo/list' + ($('show-done').checked ? '?all=1' : ''));
  const list = $('todo-list');
  list.replaceChildren();
  for (const t of items) {
    const doneBtn = el('button', { textContent: '✓', title: 'Done', disabled: t.done });
    doneBtn.addEventListener('click', async () => { await api('/api/m/todo/done', { id: t.id }); refreshTodos(); });
    const delBtn = el('button', { textContent: '✕', title: 'Delete', className: 'ghost' });
    delBtn.addEventListener('click', async () => { await api('/api/m/todo/delete', { id: t.id }); refreshTodos(); });
    const text = el('span', { textContent: t.text, dir: 'auto', className: t.done ? 'done' : '' });
    list.append(el('li', { className: 'row' }, text, el('span', {}, doneBtn, delBtn)));
  }
  if (!items.length) list.append(el('li', { className: 'small', textContent: 'Nothing here yet.' }));
}

$('todo-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('todo-text');
  try {
    await api('/api/m/todo/add', { text: input.value });
    input.value = '';
    refreshTodos();
  } catch (err) {
    alertBox(err.message);
  }
});
$('show-done').addEventListener('change', refreshTodos);

// Simple inline message instead of a pop-up.
function alertBox(msg) {
  const b = el('div', { className: 'banner', textContent: msg });
  document.querySelector('main').prepend(b);
  setTimeout(() => b.remove(), 5000);
}

// ---------- chat with Vanessa ----------
const AGENT = 'vanessa';

function renderChat(view) {
  const log = $('chat-log');
  log.replaceChildren();
  for (const m of view.log) {
    log.append(el('li', { className: 'msg ' + m.role, textContent: m.text, dir: 'auto' }));
  }
  if (!view.log.length) log.append(el('li', { className: 'small', textContent: 'Say hi to Vanessa. Try: "add buy milk to my shopping list".' }));
  log.scrollTop = log.scrollHeight;

  const pending = view.pending ?? [];
  $('chat-pending').hidden = pending.length === 0;
  $('chat-pending-text').textContent = pending.length
    ? 'Vanessa wants to: ' + pending.map((p) => `${p.name} ${JSON.stringify(p.input)}`).join('; ')
    : '';
  const paused = view.billing?.status === 'paused';
  $('billing-banner').hidden = !paused;
}

async function chatCall(path, body) {
  $('chat-busy').hidden = false;
  $('chat-send').disabled = true;
  try {
    renderChat(await api(path, body));
  } catch (e) {
    alertBox(e.message);
  } finally {
    $('chat-busy').hidden = true;
    $('chat-send').disabled = false;
    refreshTodos();
  }
}

$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('chat-text');
  const text = input.value;
  input.value = '';
  // Show your message right away while Vanessa thinks.
  $('chat-log').append(el('li', { className: 'msg user', textContent: text, dir: 'auto' }));
  chatCall(`/api/chat/${AGENT}`, { text });
});
$('chat-approve').addEventListener('click', () => chatCall(`/api/chat/${AGENT}/decision`, { approve: true }));
$('chat-decline').addEventListener('click', () => chatCall(`/api/chat/${AGENT}/decision`, { approve: false }));
$('chat-reset').addEventListener('click', () => chatCall(`/api/chat/${AGENT}/reset`, {}));
$('billing-resume').addEventListener('click', async () => {
  await api('/api/billing/resume', {});
  refreshStatus();
});

async function refreshAll() {
  await refreshStatus();
  await refreshModules();
  await refreshTodos();
  await refreshGoogle().catch(() => undefined);
  try {
    renderChat(await api(`/api/chat/${AGENT}`));
  } catch {
    /* chat not available */
  }
}

refreshAll();
setInterval(refreshStatus, 15000);
