// Service worker: lưu sẵn giao diện để mở được khi mất mạng. Dữ liệu tiền không đi qua đây.
const VERSION = 'stc-v32';
const SHELL = ['./', 'index.html', 'styles.css', 'config.js', 'store.js', 'app.js', 'manifest.webmanifest', 'icons/favicon-32.png', 'icons/icon-192.png', 'icons/icon-180.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // API Apps Script dùng POST: không đụng tới
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // Mạng trước, lỗi mạng thì dùng bản đã lưu (luôn lấy được bản mới khi có mạng)
    e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy));
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match('index.html'))));
  } else if (url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com')) {
    e.respondWith(caches.match(req).then((r) => r || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy));
      return res;
    })));
  }
});

// ---------- Thông báo ngoài app ----------
// Tin đẩy tới không kèm nội dung; lấy câu chữ từ máy chủ (không có số tiền hay tên người), không lấy được thì báo chung chung.
try { importScripts('config.js'); } catch (e) { /* vẫn báo được bằng câu chung */ }
async function pushBody() {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const sub = await self.registration.pushManager.getSubscription();
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'pushText', endpoint: sub.endpoint }), signal: ctrl.signal });
    return (await res.json()).text || '';
  } catch (e) { return ''; } finally { clearTimeout(timer); }
}
self.addEventListener('push', (e) => {
  e.waitUntil(pushBody().then((text) => self.registration.showNotification('MidKCoin', {
    body: text || 'Có thông báo mới, chạm để xem', icon: 'icons/icon-192.png', tag: 'midkcoin', renotify: true,
  })));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    if (!list.length) return self.clients.openWindow('./#thong-bao');
    list[0].postMessage('notices');
    return list[0].focus();
  }));
});
