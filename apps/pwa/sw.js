// Minimal service worker: lets Android install the app to the home screen.
// It doesn't cache anything - the app always shows live data.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {
  // Let the browser handle every request normally.
});
