// The app screen's logic. Talks to the backend at /api/...

const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 401) {
    location.replace('/login.html');
    throw new Error('Please log in');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

// Lets Android "install" the app to the home screen.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);

$('logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  location.replace('/login.html');
});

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
  $('reminders-card').hidden = !mods.some((m) => m.name === 'reminders' && m.status === 'running');
}

// ---------- reminders ----------
const remindersOn = () => !$('reminders-card').hidden;
const alreadyNotified = new Set(JSON.parse(localStorage.getItem('notified') ?? '[]'));

async function refreshReminders() {
  if (!remindersOn()) {
    $('reminder-inbox').hidden = true;
    return;
  }
  const [inbox, upcoming] = await Promise.all([api('/api/m/reminders/inbox'), api('/api/m/reminders/list')]);

  // Due now: big box + a system notification (once per reminder).
  const box = $('reminder-inbox-list');
  box.replaceChildren();
  for (const r of inbox) {
    const done = el('button', { textContent: 'Done' });
    done.addEventListener('click', async () => { await api('/api/m/reminders/done', { id: r.id }); refreshReminders(); });
    const later = el('button', { textContent: 'Snooze 10 min', className: 'ghost' });
    later.addEventListener('click', async () => { await api('/api/m/reminders/snooze', { id: r.id, minutes: 10 }); refreshReminders(); });
    const label = el('div', {}, el('strong', { textContent: r.text, dir: 'auto' }),
      el('div', { className: 'small', textContent: r.when + (r.late ? ' (missed while the app was off)' : '') }));
    box.append(el('li', { className: 'row' }, label, el('span', {}, done, later)));
    if (!alreadyNotified.has(r.id)) {
      alreadyNotified.add(r.id);
      localStorage.setItem('notified', JSON.stringify([...alreadyNotified].slice(-200)));
      // The system notification itself now comes from the push module (works with the app closed).
    }
  }
  $('reminder-inbox').hidden = inbox.length === 0;

  const list = $('reminder-list');
  list.replaceChildren();
  for (const r of upcoming.filter((x) => x.status === 'pending')) {
    list.append(el('li', { className: 'row' },
      el('span', { textContent: r.text, dir: 'auto' }),
      el('span', { className: 'small', textContent: r.when + (r.repeat !== 'none' ? ` · ${r.repeat}` : '') })));
  }
  if (!list.children.length) list.append(el('li', { className: 'small', textContent: 'No upcoming reminders.' }));

  await refreshPushButtons();
}

// ---------- push notifications (this device) ----------
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function currentPushSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function refreshPushButtons() {
  if (!pushSupported()) {
    $('notify-enable').hidden = true;
    $('notify-test').hidden = true;
    return;
  }
  const sub = await currentPushSub();
  const on = !!sub && Notification.permission === 'granted';
  $('notify-enable').hidden = on || Notification.permission === 'denied';
  $('notify-test').hidden = !on;
  $('notify-blocked').hidden = Notification.permission !== 'denied';
}

function base64UrlToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

$('notify-enable').addEventListener('click', async () => {
  try {
    if ((await Notification.requestPermission()) !== 'granted') return refreshPushButtons();
    const { publicKey } = await api('/api/m/push/public-key');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
    const label = /Android/i.test(navigator.userAgent) ? 'Android phone' : /Windows/i.test(navigator.userAgent) ? 'Windows PC' : 'Device';
    await api('/api/m/push/subscribe', { subscription: sub.toJSON(), label });
    alertBox('Notifications are on for this device.');
  } catch (e) {
    alertBox('Could not turn on notifications: ' + e.message);
  }
  refreshPushButtons();
});
$('notify-test').addEventListener('click', async () => {
  try {
    const r = await api('/api/m/push/test', {});
    alertBox(`Test sent to ${r.sent} device(s).`);
  } catch (e) {
    alertBox(e.message);
  }
});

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
    refreshReminders().catch(() => undefined);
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
  await refreshReminders().catch(() => undefined);
  try {
    renderChat(await api(`/api/chat/${AGENT}`));
  } catch {
    /* chat not available */
  }
}

refreshAll();
setInterval(refreshStatus, 15000);
setInterval(() => refreshReminders().catch(() => undefined), 15000);
