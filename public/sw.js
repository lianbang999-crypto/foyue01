// 佛乐 Service Worker：壳资源缓存提速 + 离线兜底。
// 音频（/audio/*，Range 分段）与问道接口（/api/*）不经缓存，永远直连网络。
// 改动壳资源清单或需要强制刷新客户端缓存时，把 VER 加一。

const VER = 'fy-v74';   // 2027-01-02 莲宝聊天改版、朱砂海报与输入框五处改善（v73 是经论文库）
const SHELL = [
  '/js/analytics.js?v=20261009-stats1',
  '/',
  '/css/all.css',
  '/js/app.js',
  '/js/station.js',
  '/js/intros.js',
  '/js/qrcode.js',
  '/js/zh-t.js',
  '/js/i18n.js',
  '/js/a11y.js',
  '/js/util.js',
  '/js/const.js',
  '/js/poster.js',
  '/js/poster-ask.js',
  '/js/sources.js',
  '/js/ask.js',
  '/js/mic.js',
  '/js/vault.js',
  '/js/sync.js',
  '/js/appinstall.js',
  '/js/pairs.js',
  '/js/wenchao.js',
  '/js/oytext.js',
  '/js/fayu.js',
  '/js/fayu-data.js',
  '/favicon.png?v=lb1',
  '/icon-192.png?v=lb1',
  '/icon-512.png?v=lb1',
  '/img/logo-mark.png?v=lb1',
  '/img/logo-mark-night.png?v=lb1',
  '/manifest.webmanifest',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VER).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VER).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // 音频流（含 Range 分段）与问道接口：直连，不缓存。
  // /app/ 同理：安装包十几 MB，缓存下来平白吃掉配额；发布信息也必须现问 ——
  // 拿一份缓存的 release.json 去比版本，只会永远说已是最新。
  if (url.pathname.startsWith('/audio/') || url.pathname.startsWith('/api/')
      || url.pathname.startsWith('/app/') || req.headers.get('range')) return;

  // 页面导航：网络优先（保证部署即生效），离线回退缓存壳
  // 只把首页写入 '/' 兜底位，避免 /admin.html 等其他导航页污染离线壳
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then((r) => {
        if (url.pathname === '/') {
          const copy = r.clone();
          caches.open(VER).then((c) => c.put('/', copy));
        }
        return r;
      }).catch(() => caches.match('/'))
    );
    return;
  }

  // 壳代码（css/js）：网络优先，失败才回退缓存。
  // 页面导航是网络优先、必拿新 index.html；壳代码若还走缓存优先，版本一升级
  // 就会出现「新页面配旧样式」——首页整块塌掉，且要再刷一次才好，
  // 微信 WebView 尤其顽固。二者同为网络优先，才不会错配。离线仍由缓存兜底。
  if (/\.(css|js)$/.test(url.pathname)) {
    e.respondWith(
      fetch(req).then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(VER).then((c) => c.put(req, copy));
        }
        return r;
      }).catch(async () => (await caches.match(req)) || Response.error())
    );
    return;
  }

  // 其余静态资源与数据（json/text/图片）：缓存优先 + 后台更新（下次访问用新版本）
  e.respondWith(
    caches.match(req).then((cached) => {
      const refresh = fetch(req).then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(VER).then((c) => c.put(req, copy));
        }
        return r;
      }).catch(() => cached);
      return cached || refresh;
    })
  );
});
