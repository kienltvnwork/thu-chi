// Service worker: lưu sẵn giao diện để mở được khi mất mạng. Dữ liệu tiền không đi qua đây.
const VERSION = 'stc-v18';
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
