// Stock app – service worker: makes the app installable (full screen, own icon) and shows phone notifications.
// Nothing is cached offline yet.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// A push carries no content: ask the app what is new, then show it.
self.addEventListener('push', (ev) => {
  ev.waitUntil((async () => {
    const pt = (self.navigator.language || '').toLowerCase().startsWith('pt');
    let title = pt ? 'Novo pedido da loja' : 'New shop request';
    let body = pt ? 'Abra o app para ver.' : 'Open the app to see it.';
    let n = 0;
    try {
      const res = await fetch('api/requests/summary', { credentials: 'same-origin' });
      if (res.ok) {
        const s = await res.json();
        n = s.new || 0;
        if (s.latest) {
          const no = 'REQ-' + String(s.latest.req_no).padStart(4, '0');
          title = pt ? `Pedido de ${s.latest.shop}` : `Request from ${s.latest.shop}`;
          body = `${no}${s.latest.staff_name ? ' · ' + s.latest.staff_name : ''} · ${s.latest.lines} ${pt ? 'peça(s)' : 'part(s)'}`
            + (n > 1 ? (pt ? ` · ${n} pedidos novos` : ` · ${n} new requests`) : '');
        }
      }
    } catch (e) { /* show the plain message */ }
    if (n && self.navigator.setAppBadge) self.navigator.setAppBadge(n).catch(() => {});
    await self.registration.showNotification(title, { body, icon: 'icon-192.png', tag: 'shop-request', renotify: true, data: { url: './#/turnover/requests' } });
  })());
});

self.addEventListener('notificationclick', (ev) => {
  ev.notification.close();
  ev.waitUntil((async () => {
    const url = new URL(ev.notification.data?.url || './#/turnover/requests', self.registration.scope).href;
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).pathname.endsWith('/shop.html')) continue;
      await w.focus();
      return w.navigate(url).catch(() => {});
    }
    return self.clients.openWindow(url);
  })());
});
