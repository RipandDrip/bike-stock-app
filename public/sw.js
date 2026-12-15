// Stock app – service worker: makes the app installable (full screen, own icon).
// Nothing is cached offline yet.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
