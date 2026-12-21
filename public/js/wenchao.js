// 印光大师文钞：并入本站「文库」（2026-12 改版，A2）。
//
// 文钞的数据不搬进本仓库：同门 wenchao 站（Cloudflare Pages）已有整理好的
// books.json 与 2587 篇 articles/*.json（原文 + 白话逐段对照）。本站 Worker 在
// /wc/data/* 把它同源转取过来（见 worker/index.js 的 serveWenchao），
// 浏览器眼里就是本站自己的文件 —— 不涉跨域，进度、收藏、字号都与讲记共用一套键。
// 文钞站改了数据，这边自然跟着变，不必两处维护。

import { esc } from './util.js';

const BASE = '/wc/data/';
let booksP = null;
let books = null;
const artCache = new Map();

/** 十部书的目录（只取一次） */
export function loadBooks() {
  if (books) return Promise.resolve(books);
  if (!booksP) {
    booksP = fetch(BASE + 'books.json')
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((b) => { books = Array.isArray(b) ? b : []; return books; })
      .catch((e) => { booksP = null; throw e; });
  }
  return booksP;
}
export const booksNow = () => books;

/** 一部书的篇数 */
export const bookCount = (b) => b.juans.reduce((n, j) => n + j.cats.reduce((m, c) => m + c.items.length, 0), 0);

/** 全部篇目平铺（上一篇/下一篇、篇名搜索用） */
export function flatItems() {
  const out = [];
  for (const b of books || []) {
    for (const j of b.juans) for (const c of j.cats) for (const it of c.items) out.push({ ...it, book: b, juan: j.name });
  }
  return out;
}

/** 某篇所在的书与它在全书里的序 */
export function locate(id) {
  const vol = id.split('-')[0];
  const b = (books || []).find((x) => x.id === vol);
  if (!b) return null;
  const items = [];
  for (const j of b.juans) for (const c of j.cats) for (const it of c.items) items.push(it);
  const i = items.findIndex((x) => x.id === id);
  return i < 0 ? null : { book: b, items, idx: i };
}

export function loadArticle(id) {
  if (!/^[a-z0-9]+-\d+$/.test(id)) return Promise.reject(new Error('bad id'));
  if (artCache.has(id)) return Promise.resolve(artCache.get(id));
  return fetch(BASE + 'articles/' + id + '.json')
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((a) => { artCache.set(id, a); if (artCache.size > 30) artCache.delete(artCache.keys().next().value); return a; });
}

/** 一部书的目录 HTML：卷为小标题，类目只在有名字时显示，篇目是带进度的一行 */
export function bookHtml(b, progLabel) {
  let h = '';
  for (const j of b.juans) {
    h += `<h3 class="wc-juan">${esc(j.name)}</h3>`;
    for (const c of j.cats) {
      if (c.name && c.name !== '正文' && c.name !== j.name) h += `<p class="wc-cat">${esc(c.name)}</p>`;
      h += '<ol class="flower-list">' + c.items.map((it) =>
        `<li data-wc="${it.id}"><span class="t">${esc(it.title)}</span>${progLabel('wc/' + it.id)}</li>`).join('') + '</ol>';
    }
  }
  return h;
}

/** 正文：每段原文一行大字、白话紧随其下（段数对不上时整块分列，忠于底本）。
 *  一律平铺成 #readerBody 的直接子元素：阅读进度、划线、朗读都按「第几个子元素」记位置。 */
export function articleHtml(a) {
  let h = `<p class="reader-sub">${esc(a.volumeName || '印光法师文钞')}${a.juan ? ' · ' + esc(a.juan) : ''}</p><h2>${esc(a.title)}</h2>`;
  if (a.summary) h += `<p class="wc-summary">${esc(a.summary)}</p>`;
  for (const seg of a.segments || []) {
    if (seg.head) h += `<h3 class="seg-head">${esc(seg.head)}</h3>`;
    const orig = seg.orig || [], trans = seg.trans || [];
    const paired = trans.length === orig.length && orig.length > 0;
    if (paired) {
      for (let i = 0; i < orig.length; i++) {
        h += `<p class="p-orig">${esc(orig[i])}</p>`;
        if (trans[i]) h += `<p class="p-trans">${esc(trans[i])}</p>`;
      }
    } else {
      h += orig.map((p) => `<p class="p-orig">${esc(p)}</p>`).join('');
      if (orig.length && trans.length) h += '<p class="block-label">白 话</p>';
      h += trans.map((p) => `<p class="p-trans">${esc(p)}</p>`).join('');
    }
    const notes = (seg.notes || []).filter((n) => n && n.text);
    if (notes.length) h += notes.map((n) => `<p class="wc-note">${n.term ? `【${esc(n.term)}】` : ''}${esc(n.text)}</p>`).join('');
  }
  if (a.translator) h += `<p class="wc-cred">白话：${esc(a.translator)} · 文本取自<a href="https://wenchao.foyue.org/a/${encodeURIComponent(a.id)}/" target="_blank" rel="noopener">印光法师文钞站</a></p>`;
  return h;
}

/* —— 问文钞（莲宝「依据」选文钞时用）——
   文钞站自己的问答服务（workers/ai-proxy），POST {messages} → ndjson：meta / delta / done。
   浏览器直连那边需要它的跨域白名单里有 https://foyue.org（一行改动，在 wenchao 仓库）；
   没放行时这里会抛错，莲宝据实说「文钞问答暂时接不上」，不冒充答案。 */
export const WC_ASK = 'https://wenchao.foyue.org/api/ai';

export async function askWenchao(messages, signal, onSources, onDelta) {
  const res = await fetch(WC_ASK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
    signal,
  });
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).reply || ''; } catch { /* 不是 JSON */ }
    throw new Error(msg || '文钞问答暂时接不上');
  }
  const rd = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', verify = null;
  while (true) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const ln of lines) {
      if (!ln.trim()) continue;
      let o;
      try { o = JSON.parse(ln); } catch { continue; }
      if (o.type === 'meta') {
        onSources((o.passages || []).map((p) => ({
          n: p.n,
          title: String(p.title || '').replace(/^\d+、/, ''),
          series: p.volName || '印光法师文钞',
          path: p.aid ? 'wc/' + p.aid : '',
          x: String(p.text || '').replace(/\s+/g, ' ').trim().slice(0, 160),
          kind: 'wc',
        })));
      } else if (o.type === 'delta') onDelta(o.text || '');
      else if (o.type === 'done') verify = o.verify || null;
    }
  }
  return verify;
}
