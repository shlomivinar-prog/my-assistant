// Service worker:
// - lets Android install the app to the home screen
// - shows push notifications even when the app is closed
// - handles the Done / Snooze buttons on reminder notifications
// It doesn't cache anything - the app always shows live data.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {
  // Let the browser handle every request normally.
});

self.addEventListener('push', (event) => {
  let p = {};
  try {
    p = event.data ? event.data.json() : {};
  } catch {
    p = { title: event.data ? event.data.text() : 'My Assistant' };
  }
  const options = {
    body: p.body || '',
    tag: p.tag, // same tag = replaces instead of stacking duplicates
    renotify: !!p.tag,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: p.url || '/', reminderId: p.reminderId },
    requireInteraction: !!p.reminderId, // reminders stay until you act on them
    actions: p.reminderId
      ? [
          { action: 'done', title: 'Done' },
          { action: 'snooze', title: 'Snooze 10 min' },
        ]
      : [],
  };
  event.waitUntil(self.registration.showNotification(p.title || 'My Assistant', options));
});

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const { url, reminderId } = n.data || {};
  n.close();

  const post = (path, body) =>
    fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => undefined);

  if (reminderId && event.action === 'done') {
    event.waitUntil(post('/api/m/reminders/done', { id: reminderId }));
    return;
  }
  if (reminderId && event.action === 'snooze') {
    event.waitUntil(post('/api/m/reminders/snooze', { id: reminderId, minutes: 10 }));
    return;
  }
  // Tapping the notification itself: open (or focus) the app.
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) if ('focus' in w) return w.focus();
      return self.clients.openWindow(url || '/');
    }),
  );
});
