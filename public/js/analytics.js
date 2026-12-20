/* 两站共用的匿名浏览统计。只发送站点、事件类型和首次访问的来源域名。
   路径仅在内存中用于切页去重；不读取正文、cookie 或本地存储。 */
(function () {
  'use strict';

  var sites = {
    'foyue.org': 'foyue',
    'www.foyue.org': 'foyue',
    'wenchao.foyue.org': 'wenchao'
  };
  var site = Object.prototype.hasOwnProperty.call(sites, location.hostname) ? sites[location.hostname] : '';
  if (location.protocol !== 'https:' || !site || /^\/admin/i.test(location.pathname)
      || typeof window.fetch !== 'function' || window.__foyueAnalyticsInstalled) return;
  window.__foyueAnalyticsInstalled = true;

  var endpoint = 'https://foyue.org/admin/api/beacon';
  var ready = document.readyState !== 'loading';
  var lastKey = null;
  var firstView = true;
  var restored = false;

  function cleanPath(path) {
    return path.replace(/\/+$/, '') || '/';
  }

  function pageKey() {
    var path = cleanPath(location.pathname);
    var hash = location.hash.split('?')[0];
    if (site === 'wenchao') {
      // 旧的文章 hash 会由阅读器替换成真实路径；段落定位不是新的页面。
      var article = hash.match(/^#\/a\/([\w-]+)/);
      if (article) return '/a/' + article[1];
      if (hash === '#me' && !/^\/a\//.test(path)) return '/#me';
      return path;
    }
    // 主站真实路径由应用转换为 hash，转换前后保持同一个页面身份。
    var ssr = path.match(/^\/(read|wkseries|qa|series)\/(.+)$/);
    if (!hash && ssr) return '#' + ssr[1] + '/' + ssr[2];
    if (path === '/' || path === '/index.html' || ssr) return hash ? cleanPath(hash) : '#home';
    return path;
  }

  function initialReferrer() {
    try {
      var ref = new URL(document.referrer);
      if (!/^https?:$/.test(ref.protocol) || sites[ref.hostname] === site) return '';
      return ref.hostname;
    } catch (_) { return ''; }
  }

  function trackPage() {
    if (!ready || document.visibilityState !== 'visible' || navigator.onLine === false
        || /^\/admin/i.test(location.pathname)) return;
    var key = pageKey();
    if (!restored && key === lastKey) return;
    lastKey = key;
    restored = false;
    var body = JSON.stringify({ site: site, kind: 'page_view', ref: firstView ? initialReferrer() : '' });
    firstView = false;
    try {
      var pending = window.fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: body,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        keepalive: true
      });
      if (pending && typeof pending.catch === 'function') pending.catch(function () {});
    } catch (_) { /* 统计不可用不影响阅读或导航。 */ }
  }

  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    if (typeof original !== 'function') return;
    history[name] = function () {
      var result = original.apply(this, arguments);
      trackPage();
      return result;
    };
  });
  window.addEventListener('popstate', trackPage);
  window.addEventListener('hashchange', trackPage);
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) { restored = true; trackPage(); }
  });
  document.addEventListener('visibilitychange', trackPage);
  if (ready) trackPage();
  else document.addEventListener('DOMContentLoaded', function () {
    ready = true;
    trackPage();
  }, { once: true });
})();
