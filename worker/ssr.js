// 服务端渲染：给文库正文、问答、系列目录发真实路径的可索引页面。
//
// 全站是 hash 路由的单页应用，`#read/...` 之后的部分服务器与爬虫都看不见 ——
// 241 篇讲记、969 条问答、24 个音频系列此前一律搜不到，只有首页一条 URL 进过索引。
// 这里在同一个 Worker 上给这些内容各开一条真实路径，把正文直接写进 HTML：
// 爬虫拿到全文，用户也省掉一次取文，首屏即是正文。
//
// 页面壳仍是 public/index.html，用 HTMLRewriter 流式改写 head 与正文槽位，
// 不另存一份模板，样式与脚本永远跟着主站走。

import { CB, cbOf, oyChapter, oySource, oyPunct } from '../public/js/oytext.js';

const SITE = 'https://foyue.org';
const SITE_NAME = '佛乐 · 净土法音';

/** 命中即走 SSR。这四段前缀与 public/ 下的实际目录（css/img/js/text）不重名。 */
export const SSR_PATH = /^\/(read|wkseries|qa|series|wenku|ting)(\/|$)/;

/* 面包屑：搜索结果显示层级路径，也给 AI 摘要标明出处所在的板块 */
function crumbs(...items) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: [['首页', SITE + '/'], ...items].map(([name, item], i) => ({
      '@type': 'ListItem', position: i + 1, name, item,
    })),
  };
}

/* 音频桶 → 主讲。仅列 worker/index.js 的 BUCKETS 注释里写明了人的桶 */
const BUCKET_AUTHOR = { daan: '大安法师' };

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// 同一 isolate 内复用目录数据，免得每次请求都重取一遍 JSON。
// isolate 随部署重建，数据更新后自然失效。
const memo = {};
async function assetJson(env, origin, path) {
  if (memo[path]) return memo[path];
  const r = await env.ASSETS.fetch(new Request(origin + path));
  if (!r.ok) throw new Error(`${path} ${r.status}`);
  memo[path] = await r.json();
  return memo[path];
}

async function assetText(env, origin, path) {
  const r = await env.ASSETS.fetch(new Request(origin + path));
  if (!r.ok) return null;
  return r.text();
}

/** 正文首段取作摘要：搜索结果里显示的就是这段。 */
function summarize(text, n = 150) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** 纯文本 → 段落。与前端 renderReader 同一套规则：首行若与标题重复则略去。 */
function paragraphs(text, title) {
  const paras = text.split('\n').map((x) => x.trim()).filter(Boolean);
  const norm = (x) => x.replace(/^\d+[\s.、]*/, '').replace(/\s/g, '');
  const start = paras.length && norm(paras[0]) === norm(title) ? 1 : 0;
  return paras.slice(start);
}

/* ============ 各类页面的取数与成文 ============ */

/* 蕅益大师文库、经论文库的结构化数据：作者、授权与所本 */
const OY_LD = (s) => ({
  author: { '@type': 'Person', name: s.lib === 'oy' ? '蕅益智旭' : s.src.author },
  license: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
  isBasedOn: `https://cbetaonline.dila.edu.tw/${s.src.cb}`,
});
const cbParent = (cb) => [cb.name, `${SITE}/wenku/${cb.hub}`];

async function pageRead(env, origin, sid, n) {
  const lib = await assetJson(env, origin, '/library.json');
  // 没有陈列、只供引文链接打开的书：目录跟着正文放（build_ouyi.py 的 HIDDEN），不给搜索引擎收录
  const s = lib.series.find((x) => x.id === sid)
    || (/^oy\d+$/.test(sid) ? await assetJson(env, origin, `/text/${sid}/index.json`).catch(() => null) : null);
  const chap = s?.chapters.find((c) => c.n === Number(n));
  if (!chap) return null;
  const text = await assetText(env, origin, '/text/' + chap.path);
  if (text == null) return null;

  // 蕅益大师文库、经论文库是繁体原文，行首带版式记号，与网页共用 oytext.js 排版
  const oy = cbOf(s);
  const paras = oy
    ? text.split('\n').filter((x) => !/^[!~] /.test(x)).map((x) => x.replace(/^(#{2,3}|[>|-]) /, ''))
    : paragraphs(text, chap.title);
  const idx = s.chapters.indexOf(chap);
  const prev = s.chapters[idx - 1];
  const next = s.chapters[idx + 1];
  return {
    title: `${chap.title} · ${s.title} · ${SITE_NAME}`,
    desc: summarize(paras.join(' ')),
    canonical: `${SITE}/read/${sid}/${chap.n}`,
    hash: `#read/${sid}/${chap.n}`,
    path: chap.path,
    // 注入阅读器正文槽。结构与 renderReader 生成的一致，SPA 接管后无缝。
    raw: oy,
    noindex: !!s.hidden,
    body: oy ? oyChapter(text, s, chap) : `<p class="reader-sub">${esc(s.title)}</p><h2>${esc(chap.title)}</h2>`
      + paras.map((x) => `<p>${esc(x)}</p>`).join(''),
    // 上一篇/下一篇给爬虫留出爬行路径，孤岛页面不易被收录
    links: s.hidden ? [] : [
      { rel: 'prev', href: prev ? `${SITE}/read/${sid}/${prev.n}` : null },
      { rel: 'next', href: next ? `${SITE}/read/${sid}/${next.n}` : null },
      { rel: 'up', href: `${SITE}/wkseries/${sid}` },
    ].filter((l) => l.href),
    jsonld: s.hidden ? [] : [{
      '@type': 'Article',
      headline: chap.title,
      description: summarize(paras.join(' ')),
      url: `${SITE}/read/${sid}/${chap.n}`,
      articleSection: s.title,
      inLanguage: oy ? 'zh-Hant' : 'zh-Hans',
      ...(oy ? OY_LD(s) : {}),
      isPartOf: { '@type': 'Book', name: s.title, url: `${SITE}/wkseries/${sid}` },
      publisher: { '@id': `${SITE}/#organization` },
      mainEntityOfPage: `${SITE}/read/${sid}/${chap.n}`,
      wordCount: chap.chars || undefined,
    }, crumbs(['阅读', `${SITE}/wenku`], ...(oy ? [cbParent(oy)] : []), [s.title, `${SITE}/wkseries/${sid}`],
      [chap.title, `${SITE}/read/${sid}/${chap.n}`])],
  };
}

async function pageWkSeries(env, origin, sid) {
  const lib = await assetJson(env, origin, '/library.json');
  const s = lib.series.find((x) => x.id === sid);
  if (!s) return null;
  const oy = cbOf(s);
  return {
    raw: oy,
    title: `${s.title} · 全 ${s.count} 篇 · ${SITE_NAME}`,
    desc: summarize(`《${s.title}》全 ${s.count} 篇：`
      + s.chapters.slice(0, 12).map((c) => c.title).join('、')),
    canonical: `${SITE}/wkseries/${sid}`,
    hash: `#wkseries/${sid}`,
    // 目录页正文即篇目清单，每篇一条真实链接供爬虫深入
    body: `<p class="reader-sub">${oy ? oy.name : '净土讲记'}</p><h2>${esc(s.title)}</h2>`
      + (oy ? `<p>${esc(s.src.author)}。${cbSize(s)}。</p>` : `<p>${s.by ? `${esc(s.by)}。` : ''}全 ${s.count} 篇。</p>`) + '<ol>'
      + s.chapters.map((c) =>
        `<li><a href="/read/${esc(sid)}/${c.n}">${esc(c.title)}</a></li>`).join('')
      + '</ol>' + (oy ? `<p class="oy-src">${oySource(s)}<br>${oyPunct(s)}。</p>` : ''),
    links: [],
    jsonld: [{
      '@type': 'Book',
      name: s.title,
      url: `${SITE}/wkseries/${sid}`,
      inLanguage: oy ? 'zh-Hant' : 'zh-Hans',
      ...(oy ? OY_LD(s) : {}),
      numberOfPages: s.count,
      ...(s.by ? { author: { '@type': 'Person', name: '大安法师' } } : {}),
      publisher: { '@id': `${SITE}/#organization` },
      hasPart: s.chapters.map((c) => ({
        '@type': 'Chapter', name: c.title, position: c.n, url: `${SITE}/read/${sid}/${c.n}`,
      })),
    }, crumbs(['阅读', `${SITE}/wenku`], ...(oy ? [cbParent(oy)] : []), [s.title, `${SITE}/wkseries/${sid}`])],
  };
}

async function pageQa(env, origin, n) {
  const qa = await assetJson(env, origin, '/qa.json');
  const i = Number(n);
  const item = qa.items[i - 1];
  if (!item || !item.text) return null;
  const text = await assetText(env, origin, '/text/' + item.text);
  if (text == null) return null;
  const paras = paragraphs(text, item.title);

  return {
    title: `${item.title} · 学佛问答 · ${SITE_NAME}`,
    desc: summarize(paras.join(' ')),
    canonical: `${SITE}/qa/${i}`,
    hash: `#qa/${i}`,
    path: item.text,
    body: `<p class="reader-sub">学佛问答</p><h2>${esc(item.title)}</h2>`
      + paras.map((x) => `<p>${esc(x)}</p>`).join(''),
    links: [],
    // 问答天然是 QAPage：命中「某某怎么办」这类长尾搜索时可出富摘要
    jsonld: [{
      '@type': 'QAPage',
      url: `${SITE}/qa/${i}`,
      inLanguage: 'zh-Hans',
      publisher: { '@id': `${SITE}/#organization` },
      mainEntity: {
        '@type': 'Question',
        name: item.title,
        text: item.title,
        answerCount: 1,
        acceptedAnswer: {
          '@type': 'Answer',
          text: summarize(paras.join('\n'), 1200),
          url: `${SITE}/qa/${i}`,
        },
      },
    }, crumbs(['学佛问答', `${SITE}/qa`], [item.title, `${SITE}/qa/${i}`])],
  };
}

async function pageSeries(env, origin, sid, ep) {
  const cat = await assetJson(env, origin, '/catalog.json');
  const s = cat.series.find((x) => x.id === sid);
  if (!s) return null;
  // 带集号的深链（分享某一集）：落点保留集号，canonical 仍收敛到系列页 ——
  // 每集单独算一个页面的话，912 条内容雷同的 URL 会稀释系列页自身的权重
  const n = Number(ep);
  const epOk = Number.isInteger(n) && n >= 1 && n <= (s.episodes || []).length;
  const eps = s.episodes || [];
  const hours = Math.round((s.totalDur || 0) / 360) / 10;
  return {
    title: `${s.title} · ${s.count} 集 · ${SITE_NAME}`,
    desc: summarize(`《${s.title}》${s.cat}，共 ${s.count} 集`
      + (hours ? `约 ${hours} 小时` : '') + '：'
      + eps.slice(0, 10).map((e) => e.title).join('、')),
    canonical: `${SITE}/series/${sid}`,
    hash: epOk ? `#series/${sid}/${n}` : `#series/${sid}`,
    body: `<p class="reader-sub">${esc(s.cat || '讲经')}</p><h2>${esc(s.title)}</h2>`
      + `<p>共 ${s.count} 集${hours ? `，约 ${hours} 小时` : ''}。</p><ol>`
      + eps.map((e, i) =>
        `<li><a href="/series/${esc(sid)}/${i + 1}">${esc(e.title)}</a></li>`).join('')
      + '</ol>',
    links: [],
    jsonld: [{
      '@type': 'PodcastSeries',
      name: s.title,
      url: `${SITE}/series/${sid}`,
      genre: s.cat || undefined,
      inLanguage: 'zh-Hans',
      numberOfEpisodes: s.count,
      author: BUCKET_AUTHOR[s.bucket]
        ? { '@type': 'Person', name: BUCKET_AUTHOR[s.bucket] } : undefined,
      publisher: { '@id': `${SITE}/#organization` },
    }, crumbs(['听经', `${SITE}/ting`], [s.title, `${SITE}/series/${sid}`])],
  };
}

/* ============ 板块目录页（爬虫入口） ============
   全站导航原本全是 #锚点，爬虫从首页出发一条链接也跟不进去。这三页给
   「阅读 / 听经 / 问答」各开一条真实路径，正文即该板块的完整篇目清单，
   这三页不挂进主站导航（主站界面不动），只经 sitemap、llms.txt 与外部链接抵达。
   页面带 hub 标记：前端脚本加载前先把地址换成对应板块的 hash，SPA 照常落到该板块。 */

/** 一部书的大小。经论文库一卷一章，只说卷数 */
const cbSize = (s) => (s.lib === 'oy' ? `${s.juans} 卷，${s.count} 章` : `${s.juans} 卷`);
const cbList = (list) => '<ul>' + list.map((s) =>
  `<li><a href="/wkseries/${esc(s.id)}">${esc(s.title)}</a>（${cbSize(s)}）</li>`).join('') + '</ul>';
const cbBooks = (lib) => Object.entries(CB).map(([k, cb]) => ({ cb, list: lib.series.filter((s) => s.lib === k) })).filter((x) => x.list.length);

/** 繁体原文文库的书目页：/wenku/ouyi、/wenku/jinglun */
async function pageCbHub(env, origin, hub) {
  const lib = await assetJson(env, origin, '/library.json');
  const { cb, list } = cbBooks(lib).find((x) => x.cb.hub === hub) || {};
  if (!list) return null;
  const n = list.reduce((k, s) => k + s.count, 0);
  const url = `${SITE}/wenku/${hub}`;
  return {
    title: `${cb.name} · ${list.length} 部 · ${SITE_NAME}`,
    desc: summarize(`${cb.name}：${cb.about} ${list.length} 部 ${n} 章，繁体原文在线阅读：`
      + list.map((s) => s.title).join('、')),
    canonical: url,
    hash: `#wenku/${hub}`,
    hub: true,
    raw: cb,
    body: `<p class="reader-sub">阅读</p><h2>${cb.name}</h2>`
      + `<p>${cb.about} ${list.length} 部、${n} 章，保留繁体原文。</p>${cbList(list)}`
      + '<p class="oy-src">电子文本出自中华电子佛典协会（CBETA），依 CC BY-NC-SA 4.0 授权，仅供非营利使用。'
      + `<a href="${cb.source}">各书出处与版权</a></p>`,
    links: [],
    jsonld: [{
      '@type': 'CollectionPage',
      name: cb.name,
      url,
      inLanguage: 'zh-Hant',
      isPartOf: { '@id': `${SITE}/#website` },
      hasPart: list.map((s) => ({ '@type': 'Book', name: s.title, url: `${SITE}/wkseries/${s.id}` })),
    }, crumbs(['阅读', `${SITE}/wenku`], cbParent(cb))],
  };
}

async function pageWenkuHub(env, origin) {
  const lib = await assetJson(env, origin, '/library.json');
  // 讲记与繁体原文的两个文库分开数、分开列
  const jiang = lib.series.filter((s) => !s.lib);
  const cbs = cbBooks(lib);
  const total = jiang.reduce((n, s) => n + s.count, 0);
  return {
    title: `阅读 · 净土讲记文库 · ${SITE_NAME}`,
    desc: `净土讲记文库：${jiang.length} 部讲记、${total} 篇文字实录`
      + cbs.map(({ cb, list }) => `；${cb.name} ${list.length} 部`).join('') + '。在线阅读，字号可调。',
    canonical: `${SITE}/wenku`,
    hash: '#wenku',
    hub: true,
    body: `<p class="reader-sub">阅读</p><h2>净土讲记文库</h2>`
      + `<p>收录 ${jiang.length} 部讲记、${total} 篇文字实录。`
      + `另有<a href="/qa">学佛问答</a>可按题检索。</p><ul>`
      + jiang.map((s) =>
        `<li><a href="/wkseries/${esc(s.id)}">${esc(s.title)}</a>（${s.count} 篇）</li>`).join('')
      + '</ul>'
      + cbs.map(({ cb, list }) => `<h3><a href="/wenku/${cb.hub}">${cb.name}</a></h3>${cbList(list)}`).join(''),
    links: [],
    jsonld: [{
      '@type': 'CollectionPage',
      name: '净土讲记文库',
      url: `${SITE}/wenku`,
      inLanguage: 'zh-Hans',
      isPartOf: { '@id': `${SITE}/#website` },
      hasPart: lib.series.map((s) => ({
        '@type': 'Book', name: s.title, url: `${SITE}/wkseries/${s.id}`,
      })),
    }, crumbs(['阅读', `${SITE}/wenku`])],
  };
}

async function pageTingHub(env, origin) {
  const cat = await assetJson(env, origin, '/catalog.json');
  // 按类别成组（讲经、讲座、问答、诗偈、故事、传记、有声书、课诵），保持目录原有顺序
  const groups = new Map();
  for (const s of cat.series) {
    const k = s.cat || '其他';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const eps = cat.series.reduce((n, s) => n + (s.count || 0), 0);
  return {
    title: `听经 · 讲经音频 · ${SITE_NAME}`,
    desc: `在线听经：${[...groups.keys()].join('、')}，共 ${cat.series.length} 个系列、${eps} 集。`,
    canonical: `${SITE}/ting`,
    hash: '#ting',
    hub: true,
    body: `<p class="reader-sub">听经</p><h2>讲经音频</h2>`
      + `<p>${[...groups.keys()].join('、')}，共 ${cat.series.length} 个系列、${eps} 集。</p>`
      + [...groups].map(([k, list]) => `<h3>${esc(k)}</h3><ul>`
        + list.map((s) =>
          `<li><a href="/series/${esc(s.id)}">${esc(s.title)}</a>（${s.count} 集）</li>`).join('')
        + '</ul>').join(''),
    links: [],
    jsonld: [{
      '@type': 'CollectionPage',
      name: '讲经音频',
      url: `${SITE}/ting`,
      inLanguage: 'zh-Hans',
      isPartOf: { '@id': `${SITE}/#website` },
      hasPart: cat.series.map((s) => ({
        '@type': 'PodcastSeries', name: s.title, url: `${SITE}/series/${s.id}`,
      })),
    }, crumbs(['听经', `${SITE}/ting`])],
  };
}

async function pageQaHub(env, origin) {
  const qa = await assetJson(env, origin, '/qa.json');
  const items = qa.items.map((it, i) => ({ ...it, n: i + 1 })).filter((it) => it.text);
  return {
    title: `学佛问答 · 共 ${items.length} 条 · ${SITE_NAME}`,
    desc: summarize(`学佛问答 ${items.length} 条：`
      + items.slice(0, 12).map((it) => it.title).join('、')),
    canonical: `${SITE}/qa`,
    hash: '#wenda',
    hub: true,
    body: `<p class="reader-sub">问答</p><h2>学佛问答</h2>`
      + `<p>共 ${items.length} 条，每条一问一答的文字实录。</p><ol>`
      + items.map((it) => `<li><a href="/qa/${it.n}">${esc(it.title)}</a></li>`).join('')
      + '</ol>',
    links: [],
    jsonld: [{
      '@type': 'CollectionPage',
      name: '学佛问答',
      url: `${SITE}/qa`,
      inLanguage: 'zh-Hans',
      isPartOf: { '@id': `${SITE}/#website` },
    }, crumbs(['学佛问答', `${SITE}/qa`])],
  };
}

/* ============ 分派与改写 ============ */

async function resolve(env, origin, pathname) {
  const seg = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const [kind, a, b] = seg;
  if (kind === 'wenku' && !a) return pageWenkuHub(env, origin);
  if (kind === 'wenku' && a && !b) return pageCbHub(env, origin, a);
  if (kind === 'ting' && !a) return pageTingHub(env, origin);
  if (kind === 'qa' && !a) return pageQaHub(env, origin);
  if (kind === 'read' && a && b) return pageRead(env, origin, a, b);
  if (kind === 'wkseries' && a) return pageWkSeries(env, origin, a);
  if (kind === 'qa' && a) return pageQa(env, origin, a);
  if (kind === 'series' && a) return pageSeries(env, origin, a, b);
  return null;
}

export async function serveSSR(request, env, url) {
  let page = null;
  try {
    page = await resolve(env, url.origin, url.pathname);
  } catch { /* 目录读取失败：退回普通壳，SPA 自己去取 */ }

  // 取页面壳。带上原请求头以沿用协商缓存，但路径固定指向首页。
  const shell = await env.ASSETS.fetch(new Request(url.origin + '/index.html'));
  if (!page) {
    // 内容不存在：给 404 状态但仍返回可用的应用壳，用户看到的是站内页而非裸错误
    return new Response(shell.body, {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const head = [
    // 繁体原文文库的补字切片：正文由这里直出，字体表也一并先挂上（app.js 的 ensureCbFont 见到就不再挂）
    ...(page.raw ? page.raw.fonts.map((f) => `<link rel="stylesheet" href="${f}">`) : []),
    ...page.links.map((l) => `<link rel="${l.rel}" href="${esc(l.href)}">`),
    // </script> 不能出现在内联 JSON 里：标题等字段转义 <，防止提前闭合
    `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@graph': page.jsonld,
    }).replace(/</g, '\\u003c')}</script>`,
    // 落点与正文出处交给 SPA：它据此直接路由到位，并沿用已渲染的正文不再取一次
    `<script>window.__SSR=${JSON.stringify({ hash: page.hash, path: page.path || null })}</script>`,
    // 板块目录页：app.js 只认 /read /qa/n 等内容路径，目录页在它加载前先换成 hash
    page.hub ? `<script>if(!location.hash)history.replaceState(null,'','/'+${JSON.stringify(page.hash)})</script>` : '',
  ].join('\n');

  const out = new HTMLRewriter()
    .on('meta[name="robots"]', { element(e) { if (page.noindex) e.setAttribute('content', 'noindex, nofollow, noarchive'); } })
    .on('title', { element(e) { e.setInnerContent(page.title); } })
    .on('meta[name="description"]', { element(e) { e.setAttribute('content', page.desc); } })
    .on('link[rel="canonical"]', { element(e) { e.setAttribute('href', page.canonical); } })
    .on('meta[property="og:title"]', { element(e) { e.setAttribute('content', page.title); } })
    .on('meta[property="og:description"]', { element(e) { e.setAttribute('content', page.desc); } })
    .on('meta[property="og:url"]', { element(e) { e.setAttribute('content', page.canonical); } })
    .on('meta[property="og:type"]', { element(e) { e.setAttribute('content', 'article'); } })
    .on('meta[name="twitter:title"]', { element(e) { e.setAttribute('content', page.title); } })
    .on('meta[name="twitter:description"]', { element(e) { e.setAttribute('content', page.desc); } })
    .on('head', { element(e) { e.append(head, { html: true }); } })
    // 正文进阅读器槽位；body 上标出落点，样式与 SPA 路由后完全一致
    .on('#readerBody', { element(e) {
      e.setInnerContent(page.body, { html: true });
      if (page.raw) { e.setAttribute('data-raw', ''); e.setAttribute('lang', 'zh-Hant'); }
    } })
    .on('body', { element(e) { e.setAttribute('data-view', 'reader'); e.setAttribute('data-ssr', '1'); } })
    .transform(shell);

  return new Response(out.body, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // 内容是静态的讲记原文，改动只在重建文库时；边缘存久些，浏览器短些
      'Cache-Control': 'public, max-age=300, s-maxage=86400',
      ...(page.noindex ? { 'X-Robots-Tag': 'noindex, nofollow, noarchive' } : {}),
    },
  });
}

/* ============ sitemap ============ */

export async function serveSitemap(env, origin) {
  const [lib, qa, cat] = await Promise.all([
    assetJson(env, origin, '/library.json'),
    assetJson(env, origin, '/qa.json'),
    assetJson(env, origin, '/catalog.json'),
  ]);
  const urls = sitemapUrls(lib, qa, cat);
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.map((u) => '  <url>\n'
      + `    <loc>${esc(u.loc)}</loc>\n`
      + (u.lastmod ? `    <lastmod>${u.lastmod}</lastmod>\n` : '')
      + `    <changefreq>${u.freq}</changefreq>\n`
      + `    <priority>${u.pri}</priority>\n`
      + '  </url>').join('\n')
    + '\n</urlset>\n';

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400',
    },
  });
}

/** 全站网址清单（纯函数）：sitemap 与部署后的 IndexNow 通知（scripts/indexnow.mjs）共用 */
export function sitemapUrls(lib, qa, cat) {
  // lastmod 取各自数据文件的生成日期（讲记看 library、问答看 qa、音频看 catalog），
  // 不再一律套用文库日期；首页随直播每日变化，不标 lastmod 以免标了个假日期
  const day = (x) => String(x || '').slice(0, 10) || undefined;
  const libDay = day(lib.generatedAt);
  const cbDay = (cb) => day(lib[cb.at]);
  const cbs = cbBooks(lib);
  const newest = [libDay, ...cbs.map(({ cb }) => cbDay(cb))].filter(Boolean).sort().pop();
  const qaDay = day(qa.generatedAt);
  const catDay = day(cat.generatedAt);
  const urls = [
    { loc: SITE + '/', pri: '1.0', freq: 'daily' },
    { loc: `${SITE}/wenku`, pri: '0.9', freq: 'weekly', lastmod: newest },
    ...cbs.map(({ cb }) => ({ loc: `${SITE}/wenku/${cb.hub}`, pri: '0.9', freq: 'weekly', lastmod: cbDay(cb) })),
    { loc: `${SITE}/ting`, pri: '0.9', freq: 'weekly', lastmod: catDay },
    { loc: `${SITE}/qa`, pri: '0.9', freq: 'weekly', lastmod: qaDay },
  ];
  for (const s of lib.series) {
    const d = cbOf(s) ? cbDay(cbOf(s)) : libDay;
    urls.push({ loc: `${SITE}/wkseries/${encodeURIComponent(s.id)}`, pri: '0.8', freq: 'monthly', lastmod: d });
    for (const c of s.chapters) {
      urls.push({ loc: `${SITE}/read/${encodeURIComponent(s.id)}/${c.n}`, pri: '0.7', freq: 'monthly', lastmod: d });
    }
  }
  for (let i = 1; i <= qa.items.length; i++) {
    if (qa.items[i - 1]?.text) urls.push({ loc: `${SITE}/qa/${i}`, pri: '0.6', freq: 'monthly', lastmod: qaDay });
  }
  for (const s of cat.series) {
    urls.push({ loc: `${SITE}/series/${encodeURIComponent(s.id)}`, pri: '0.7', freq: 'monthly', lastmod: catDay });
  }

  return urls;
}

/* ============ llms.txt ============
   给 AI 助手的站点说明（llmstxt.org 约定）：一段简介 + 各板块真实路径。
   与 sitemap 同样按目录实时生成，收新内容不必手改。 */

export async function serveLlms(env, origin) {
  const [lib, qa, cat] = await Promise.all([
    assetJson(env, origin, '/library.json'),
    assetJson(env, origin, '/qa.json'),
    assetJson(env, origin, '/catalog.json'),
  ]);
  const jiang = lib.series.filter((s) => !s.lib);
  const cbs = cbBooks(lib);
  const chapters = jiang.reduce((n, s) => n + s.count, 0);
  const qaN = qa.items.filter((it) => it.text).length;
  const eps = cat.series.reduce((n, s) => n + (s.count || 0), 0);
  const lines = [
    `# ${SITE_NAME}`,
    '',
    `> 净土法音道场：讲经音频、净土讲记文字实录、学佛问答与念佛计数。`
      + `收录讲记 ${jiang.length} 部 ${chapters} 篇、问答 ${qaN} 条、音频 ${cat.series.length} 个系列 ${eps} 集。`
      + (cbs.length ? `另有${cbs.map(({ cb, list }) => `${cb.name} ${list.length} 部`).join('、')}，繁体原文，出自 CBETA（CC BY-NC-SA 4.0）。讲记与问答` : '') + '正文为简体中文。',
    '',
    '引用时请注明出处页面的网址。每篇讲记与问答都有独立网址，正文直接写在页面 HTML 中。',
    '',
    '## 板块',
    '',
    `- [净土讲记文库](${SITE}/wenku)：全部讲记的篇目清单`,
    `- [学佛问答](${SITE}/qa)：全部问答的题目清单`,
    `- [讲经音频](${SITE}/ting)：讲经、讲座、有声书与佛号念诵的系列清单`,
    '',
    '## 讲记',
    '',
    ...jiang.map((s) => `- [${s.title}](${SITE}/wkseries/${encodeURIComponent(s.id)})：${s.count} 篇`),
    '',
    ...cbs.flatMap(({ cb, list }) => [`## ${cb.name}`, '',
      ...list.map((s) => `- [${s.title}](${SITE}/wkseries/${encodeURIComponent(s.id)})：${s.lib === 'oy' ? `${s.juans} 卷 ${s.count} 章` : `${s.src.author}，${cbSize(s)}`}`), '']),
    '## 音频系列',
    '',
    ...cat.series.map((s) => `- [${s.title}](${SITE}/series/${encodeURIComponent(s.id)})：${s.cat || ''}，${s.count} 集`),
    '',
    '## Optional',
    '',
    `- [Sitemap](${SITE}/sitemap.xml)：全部页面网址`,
    '- [印光法师文钞 · 文白对照](https://wenchao.foyue.org/llms.txt)：同站分站，印光大师文钞原文与白话',
    '',
  ];
  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400',
    },
  });
}
