// Minimal service worker so the app can be added to the home screen.
// It does not cache anything: the app always loads the newest version.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
