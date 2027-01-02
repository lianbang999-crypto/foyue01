// 经论文库与按书查询的测试：真的 worker、真的正文与 SQLite 全文表；向量库与硅基流动是假的。不连网。
//     python3 scripts/build-index.py --set ouyi --fts-only && python3 scripts/build-index.py --set jinglun --fts-only
//     node --test scripts/test-ask-jinglun.mjs
// 守三条：各库互不相混；指定了几部书就只用那几部；同名位次分得清是哪一教。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/index.js';
import { cjkBigrams, foldHan } from '../worker/zh.js';
import { ENTRY, ENTRIES, STAGES, STAGE_BOOK, stagesIn } from '../worker/outline.js';

const read = (set) => readFileSync(new URL(`./kb-rows.${set}.ndjson`, import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const OY = read('ouyi'), JL = read('jinglun');
const byId = new Map([...OY, ...JL].map((r) => [r.cid, r]));
const meta = (id) => { const r = byId.get(id); return { t: r.text, title: r.title, series: r.series, path: r.path, kind: r.kind, ...(r.ref ? { ref: r.ref, sec: r.sec, sid: r.cid.slice(0, 4) } : {}) }; };
const db = new DatabaseSync(':memory:');
for (const [t, rows, fold] of [['chunks_ouyi', OY, foldHan], ['chunks_jinglun', JL, foldHan]]) {
  db.exec(`CREATE VIRTUAL TABLE ${t} USING fts5(bigrams, cid UNINDEXED, text UNINDEXED, title UNINDEXED, series UNINDEXED, path UNINDEXED, kind UNINDEXED${t === 'chunks_jinglun' ? ', ref UNINDEXED, sec UNINDEXED' : ''})`);
  const ins = db.prepare(`INSERT INTO ${t} VALUES (?,?,?,?,?,?,?${t === 'chunks_jinglun' ? ',?,?' : ''})`);
  db.exec('BEGIN');
  for (const r of rows) ins.run(cjkBigrams(fold((r.sec ? r.sec + '\n' : '') + r.text)).join(' '), r.cid, r.text, r.title, r.series, r.path, r.kind, ...(r.sec !== undefined ? [r.ref, r.sec] : []));
  db.exec('COMMIT');
}
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
let seq = 0;

async function ask({ q, lib, books, vec = [], kw = ['念佛'], path = '/api/ask', gen = '答[1]。', embed, score = 0.9, cache = new Map() }) {
  const seen = { sql: [], index: [], opt: [], docs: [], embeds: [] };
  let system = '', user = '';
  globalThis.caches = { default: { match: async (k) => cache.get(k.url)?.clone(), put: async (k, v) => { cache.set(k.url, v); } } };
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    if (url.endsWith('/embeddings')) { seen.embeds.push(...b.input); return embed ? embed() : J({ data: b.input.map((_, index) => ({ index, embedding: [0.1] })) }); }
    if (url.endsWith('/rerank')) { seen.docs = b.documents; return J({ results: b.documents.map((_, index) => ({ index, relevance_score: score - index * 0.01 })) }); }
    if (!b.stream) return J({ choices: [{ message: { content: JSON.stringify({ q, kw }) } }] });
    [system, user] = [b.messages[0].content, b.messages.at(-1).content];
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: gen } }] })}\n\ndata: [DONE]\n\n`);
  };
  const index = (name) => ({ query: async (_, opt) => { seen.index.push(name); seen.opt.push(opt); const ok = opt.filter?.sid.$in; return { matches: vec.filter((id) => !ok || ok.includes(id.slice(0, 4))).map((id, i) => ({ id, score: 0.9 - i * 0.01, metadata: meta(id) })) }; } });
  const env = {
    SILICONFLOW_API_KEY: 't', SF_CHAT_MODEL: 'c', SF_I18N_MODEL: 's', WENKU: index('foyue-wenku'), OUYI: index('foyue-ouyi'), JINGLUN: index('foyue-jinglun'),
    KB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => { seen.sql.push(sql); return { results: db.prepare(sql).all(...a) }; } }) }) },
    ASSETS: { fetch: async (r) => { const f = new URL('../public' + decodeURIComponent(new URL(r.url).pathname), import.meta.url); return existsSync(f) ? new Response(readFileSync(f)) : new Response('', { status: 404 }); } },
  };
  const waits = [];
  const res = await worker.fetch(new Request('https://foyue.org' + path, { method: 'POST', body: JSON.stringify({ q, ...(lib ? { lib } : {}), ...(books ? { books } : {}) }),
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.9.${seq >> 8}.${++seq & 255}` } }), env, { waitUntil: (p) => waits.push(p) });
  const text = await res.text();
  await Promise.all(waits);
  if (path !== '/api/ask' || res.status !== 200) return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : null, seen };
  const ev = Object.fromEntries(text.split('\n\n').filter(Boolean).map((f) => [f.match(/^event: (\w+)/m)[1], JSON.parse(f.match(/^data: (.*)$/m)[1])]));
  return { status: 200, sources: ev.sources, answer: ev.delta?.text || '', done: ev.done, system, user, seen, cache };
}

const pick = (re, from = JL) => { const c = from.find((r) => re.test(r.text)); assert.ok(c, String(re)); return c; };

test('lib jl reads only 经论文库, and names each author', async () => {
  const r = await ask({ q: '什么是五念门', lib: 'jl', kw: ['五念门'], vec: ['jl05-01-003'] });
  assert.ok(r.seen.index.length && r.seen.index.every((n) => n === 'foyue-jinglun'));
  assert.ok(r.seen.sql.length && r.seen.sql.every((s) => s.includes('chunks_jinglun')));
  assert.ok(r.sources.every((s) => s.path.startsWith('jl') && /^T\d\dn\d{4}, p\. \d+[abc]\d\d/.test(s.ref) && s.by));
  assert.match(r.system, /佛经与历代祖师论疏/);
  assert.ok(!/蕅益智旭大师的著述|大安法师讲经文库/.test(r.system));
  assert.match(r.user, /《往生論註》.*〔北魏 曇鸞註解〕/);
});

test('books limits both searches to the chosen books, and is part of the cache key', async () => {
  const cache = new Map();
  const vec = ['jl03-01-003', 'jl11-12-001', 'jl09-04-002'];
  const a = await ask({ q: '别教初住断惑', lib: 'jl', books: ['jl03', 'jl09'], kw: ['初住'], vec, cache, path: '/api/ask/passages' });
  assert.deepEqual(a.seen.opt[0].filter, { sid: { $in: ['jl03', 'jl09'] } });
  const got = new Set(a.json.passages.map((p) => p.path.slice(0, 4)));
  assert.deepEqual([...got].sort(), ['jl03', 'jl09']);
  const b = await ask({ q: '别教初住断惑', lib: 'jl', kw: ['初住'], vec, cache, path: '/api/ask/passages' });
  assert.equal(cache.size, 2);
  assert.equal(b.seen.opt[0].filter, undefined);
  const o = await ask({ q: '初发心住', lib: 'oy', books: ['oy14'], kw: ['初发心住'], vec: ['oy01-01-003', 'oy14-07-002'], path: '/api/ask/passages' });
  assert.equal(o.seen.opt[0].filter, undefined);          // 蕅益的向量库没有按书的过滤索引
  assert.ok(o.json.passages.length && o.json.passages.every((p) => p.path.startsWith('oy14/')));
});

test('a wrong book, or books without a library that has them, is refused and not ignored', async () => {
  for (const o of [{ lib: 'jl', books: ['oy14'] }, { lib: 'jl', books: ['jl3'] }, { books: ['s01'] }, { lib: 'constructor' }]) {
    assert.equal((await ask({ q: '什么是信愿', ...o })).status, 400);
  }
});

test('《选佛谱》 entry asked about is always given first, from its own line, whatever the rerank says', async () => {
  for (const [q, at, sec] of [['蕅益大師怎樣講初發心住？', '初發心住', /別教/], ['圓教初住斷什麼惑？', '圓十住位', /圓教/], ['什么是欢喜地', '初歡喜地', /別教/]]) {
    const r = await ask({ q, lib: 'oy', kw: ['断惑'], vec: ['oy01-01-003'] });
    assert.ok(r.sources[0].path.startsWith('oy14/'), q);
    const head = r.user.split('【2】')[0];
    assert.match(head, /〔《选佛谱》本条〕〔所在章节：/);
    assert.match(head.match(/所在章节：([^〕]*)/)[1], sec, q);
    assert.ok(head.includes('\n' + at), q);
    assert.match(r.system, /十一、标〔《选佛谱》本条〕/);
  }
  const no = await ask({ q: '如何信愿行', lib: 'oy', kw: ['信愿'], vec: ['oy01-01-003'] });
  assert.ok(!/十一、/.test(no.system));
});

test('the list of 《选佛谱》 entries matches the text', () => {
  const all = ['01', '02', '03', '04', '05', '06', '07', '08'].flatMap((n) =>
    [...readFileSync(new URL(`../public/text/oy14/${n}.txt`, import.meta.url), 'utf8').matchAll(ENTRY)].map((m) => m[1]));
  assert.deepEqual(ENTRIES, all);
});

test('each passage says which teaching it belongs to, also where it changes inside the passage', async () => {
  const c = pick(/次明圓教者，圓名圓妙/);
  const r = await ask({ q: '甲问甲问', lib: 'jl', kw: ['无此词语'], vec: [c.cid] });
  assert.match(r.user, /〔以下讲：圓教〕次明圓教者/);
  const d = await ask({ q: '乙问乙问', lib: 'jl', kw: ['无此词语'], vec: ['jl04-09-002'] });
  assert.match(d.user, /〔所在章节：別教位次〕/);
  assert.match(d.system, /十、藏、通、别、圆四教/);
  assert.match(d.seen.docs?.[0] || d.sources[0].sec, /./);
});

test('sutra text in 《大智度论》 is labelled, quotes still verify through our labels', async () => {
  const quoteIn = (c) => c.text.split('\n').filter((l) => l.startsWith('> ')).flatMap((l) => l.slice(2).split(/[「」【】（）。，；：！？、]/)).find((x) => x.length >= 5 && x.length < 30);
  const c = JL.find((r) => r.cid.startsWith('jl11') && quoteIn(r)), quote = quoteIn(c);
  const r = await ask({ q: '丙问丙问', lib: 'jl', kw: ['无此词语'], vec: [c.cid], gen: `经云「${foldHan(quote)}」[1]。` });
  assert.match(r.user, /〔所注经论原文〕/);
  assert.equal(r.done.verify.faithful, true);
  assert.equal(r.done.verify.quoteChecked, 1);
});

test('nothing found and search down are said apart', async () => {
  assert.match((await ask({ q: '戊问戊问', lib: 'jl', vec: ['jl03-01-001'], score: 0.01 })).answer, /^经论文库中未找到/);
  assert.match((await ask({ q: '己问己问', lib: 'jl', kw: ['无此词语'], embed: () => new Response('busy', { status: 429 }) })).answer, /^抱歉，文库检索暂时不可用/);
});

test('jl: 简体的提问，莲宝自己的话用简体，引文照原书；挑出来的原句不是設問的那一边', async () => {
  const row = JL.find((r) => r.path.startsWith('jl11/') && /^[^~>|]*問曰：[^\n]{20,}\n?[^\n]*答曰：[^\n]{60,}/m.test(r.text) && r.text.indexOf('問曰') > 0);
  assert.ok(row);
  const r = await ask({ q: '大智度论怎样讲念佛', lib: 'jl', vec: [row.cid], kw: ['念佛'], gen: '論中說「無量義」，學者應當知道念佛與般若不二[1]。' });
  assert.match(r.answer, /论中说「無量義」，学者应当知道念佛与般若不二/);
  const k = Object.values(r.done.keys || {})[0];
  if (k) {
    const at = row.text.indexOf(k), before = [...row.text.slice(0, at + 1).matchAll(/(問|答)曰/g)].pop();
    assert.ok(before && before[1] === '答', k);
  }
});

test('出处归属：佛经写经名，论疏写著者，别人写的序跋不署著者', async () => {
  const { whoSaid } = await import('../public/js/sources.js');
  assert.deepEqual(whoSaid({ path: 'jl02/01.txt', series: '菩薩瓔珞本業經', by: '姚秦 竺佛念譯' }), { k: 'jing', tag: '佛经原文', who: '菩薩瓔珞本業經' });
  assert.equal(whoSaid({ path: 'jl11/07.txt', by: '龍樹菩薩造　後秦 鳩摩羅什譯' }).who, '龍樹菩薩造');
  assert.equal(whoSaid({ path: 'jl07/00.txt', by: '隋 智顗說' }).who, '');
  assert.equal(whoSaid({ path: 'jl05/03.txt', by: '北魏 曇鸞註解' }).who, '');
  const lib = JSON.parse(readFileSync(new URL('../public/library.json', import.meta.url), 'utf8'));
  for (const s of lib.series.filter((x) => x.lib === 'jl')) for (const c of s.chapters) {
    const w = whoSaid({ path: c.path, series: s.title, by: s.src.author });
    assert.equal(!!w.who, !!c.juan, c.path);   // 有卷数的才署名
  }
});

test('every 天台 stage passage begins at one place only in 《天台四教仪》', () => {
  const text = readFileSync(new URL(`../public/text/${STAGE_BOOK}`, import.meta.url), 'utf8');
  for (const [j, w, head] of STAGES) assert.equal(text.split(head).length, 2, `${j}${w}`);
});

test('a question on a 天台 stage always gets that stage of that teaching, whatever the search finds', async () => {
  const path = '/api/ask/passages';
  const r = await ask({ q: '別教初住與圓教初住，各斷什麼惑？', lib: 'jl', kw: ['无明'], vec: ['jl09-05-003'] });
  const [one, two] = r.user.split('【2】');
  assert.match(one, /〔四教仪本位：别教十住位，初住即发心住〕\n次明十住者，一發心住（斷三界見惑盡/);
  assert.match(two.split('【3】')[0], /〔四教仪本位：圆教十住位，初住即发心住〕\n次入初住。斷一品無明/);
  assert.ok(!one.includes('次明十地者'));   // 只给那一位，不连着后面几位
  assert.match(r.system, /十一、标〔四教仪本位〕.*。$/);
  assert.match(r.sources[0].ref, /^T46n1931, p\. 778[abc]\d\d/);
  assert.equal(r.sources[0].sec, '別教');
  // 出处卡点开要落得到那一段
  assert.ok(r.sources[0].a.startsWith('次明十住者一發心住'));
  const only = await ask({ q: '別教初住斷什麼惑', lib: 'jl', books: ['jl09'], kw: ['初住'], vec: ['jl09-05-003'], path });
  assert.ok(only.json.passages.every((p) => p.path.startsWith('jl09/')));
  const other = await ask({ q: '往生论注怎样讲五念门', lib: 'jl', kw: ['五念门'], vec: ['jl05-01-003'] });
  assert.ok(!/四教仪本位/.test(other.user + other.system));
  for (const q of ['十地品讲什么', '回向发愿心是什么', '圆教怎样修行', '怎样安住道场', '初地狱']) assert.deepEqual(stagesIn(q), [], q);
  assert.deepEqual(stagesIn('通教八人地断什么惑').map((s) => s[0]), ['通']);
});

test('问到某一教某一位时，出处卡的原句就是讲那一位的开头，整句不截', async () => {
  const r = await ask({ q: '别教初住断什么惑', lib: 'jl', kw: ['初住'], vec: ['jl09-05-003'], gen: '别教初住是「發心住（斷三界見惑盡」[1]。' });
  assert.ok(r.done.keys[1].startsWith('次明十住者，一發心住（斷三界見惑盡'));
  assert.match(r.done.keys[1], /。$/);
  assert.equal(r.done.verify.faithful, true);
});
