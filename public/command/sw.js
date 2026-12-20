// TDL Command · service worker solo para avisos (scope /command/). No guarda nada en cache:
// la pagina siempre se pide a la red. Muestra los avisos del vigilante (live-cron, zonas) y al
// tocarlos abre TDL Command.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'TDL Command', body: e.data ? e.data.text() : '' }; }
  const url = typeof d.url === 'string' && d.url.startsWith('/command/') ? d.url : '/command/#inicio';
  e.waitUntil(self.registration.showNotification(d.title || 'TDL Command', {
    body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag,
    icon: '/icon-192.png', badge: '/icon-192.png', data: { url }
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/command/#inicio';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const mine = all.find((c) => new URL(c.url).pathname.startsWith('/command/'));
    if (mine) { await mine.focus(); try { await mine.navigate(url); } catch (_) { /* misma pagina */ } return; }
    await self.clients.openWindow(url);
  })());
});
