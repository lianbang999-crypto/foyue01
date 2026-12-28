// 莲宝两个文库的归属测试：真的 worker、真的正文与 library.json、真的 SQLite 全文表；向量库与硅基流动是假的。不连网。
//     python3 scripts/build-index.py --set daan-books --fts-only && python3 scripts/build-index.py --set ouyi --fts-only
//     node --test scripts/test-ask-ouyi.mjs
// 守的是一条：蕅益大师的话绝不算到大安法师名下，反过来也一样；合刊里佛经与祖师的原文也要标明。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/index.js';
import { cjkBigrams, foldHan } from '../worker/zh.js';

const read = (set) => readFileSync(new URL(`./kb-rows.${set}.ndjson`, import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const OY = read('ouyi'), DA = read('daan-books');
const byId = new Map([...OY, ...DA].map((r) => [r.cid, r]));
const OLD = readFileSync(new URL('../public/text/s01/01.txt', import.meta.url), 'utf8').replace(/\n+/g, '\n').trim();
byId.set('old-1', { cid: 'old-1', text: OLD.slice(300, 900), title: '第01讲', series: '无量寿经', path: 's01/01.txt', kind: '讲记' });
const meta = (id) => { const r = byId.get(id); return { t: r.text, title: r.title, series: r.series, path: r.path, kind: r.kind }; };
const db = new DatabaseSync(':memory:');
for (const [t, rows, fold] of [['chunks_fts', DA, (x) => x], ['chunks_ouyi', OY, foldHan]]) {
  db.exec(`CREATE VIRTUAL TABLE ${t} USING fts5(bigrams, cid UNINDEXED, text UNINDEXED, title UNINDEXED, series UNINDEXED, path UNINDEXED, kind UNINDEXED)`);
  const ins = db.prepare(`INSERT INTO ${t} VALUES (?,?,?,?,?,?,?)`);
  db.exec('BEGIN');
  for (const r of rows) ins.run(cjkBigrams(fold(r.text)).join(' '), r.cid, r.text, r.title, r.series, r.path, r.kind);
  db.exec('COMMIT');
}
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
let seq = 0;

async function ask({ q, lib, vec = [], kw = ['念佛'], path = '/api/ask', gen = '答[1]。', embed, score = 0.9, cache = new Map() }) {
  const seen = { sql: [], index: [], docs: [], embeds: [] };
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
  const index = (name) => ({ query: async () => { seen.index.push(name); return { matches: vec.map((id, i) => ({ id, score: 0.9 - i * 0.01, metadata: meta(id) })) }; } });
  const env = {
    SILICONFLOW_API_KEY: 't', SF_CHAT_MODEL: 'c', SF_I18N_MODEL: 's', WENKU: index('foyue-wenku'), OUYI: index('foyue-ouyi'),
    KB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => { seen.sql.push(sql); return { results: db.prepare(sql).all(...a) }; } }) }) },
    ASSETS: { fetch: async (r) => { const f = new URL('../public' + decodeURIComponent(new URL(r.url).pathname), import.meta.url); return existsSync(f) ? new Response(readFileSync(f)) : new Response('', { status: 404 }); } },
  };
  const waits = [];
  const res = await worker.fetch(new Request('https://foyue.org' + path, { method: 'POST', body: JSON.stringify({ q, ...(lib ? { lib } : {}) }),
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.9.${seq >> 8}.${++seq & 255}` } }), env, { waitUntil: (p) => waits.push(p) });
  const text = await res.text();
  await Promise.all(waits);
  if (path !== '/api/ask' || res.status !== 200) return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : null, seen };
  const ev = Object.fromEntries(text.split('\n\n').filter(Boolean).map((f) => [f.match(/^event: (\w+)/m)[1], JSON.parse(f.match(/^data: (.*)$/m)[1])]));
  return { status: 200, sources: ev.sources, answer: ev.delta?.text || '', done: ev.done, system, user, seen, cache };
}

test('大安法师文库, with lib daan (the page) or none (蓮寶 App, old pages): the new books are in, nothing of 蕅益大师', async () => {
  for (const lib of ['daan', undefined]) {
    for (const path of ['/api/ask', '/api/ask/passages']) {
      const r = await ask({ q: '念佛的方法', lib, path, vec: ['s40-02-001', 'old-1'] });
      const got = (r.sources || r.json.passages).map((s) => s.path);
      assert.ok(got.some((p) => p.startsWith('s40/')) && got.includes('s01/01.txt'));
      assert.ok(got.every((p) => !p.startsWith('oy')));
      assert.ok(r.seen.index.every((n) => n === 'foyue-wenku') && r.seen.index.length);
      assert.ok(r.seen.sql.every((s) => !s.includes('chunks_ouyi')) && r.seen.sql.length);
    }
  }
});

test('only old lectures found: the prompt and the passages are as they always were', async () => {
  const r = await ask({ q: '庚问庚问', kw: ['无此词语'], vec: ['old-1'] });
  assert.ok(!r.system.includes('八、') && r.system.endsWith('三两句能答完的短答不必分节。'));
  const p = await ask({ q: '辛问辛问', kw: ['无此词语'], vec: ['old-1'], path: '/api/ask/passages' });
  assert.ok(!p.json.passages[0].text.startsWith('〔'));
});

test('lib oy: only 蕅益大师文库 is read, the prompt names him and nobody else', async () => {
  const r = await ask({ q: '什么是信愿', lib: 'oy', kw: ['信愿'], vec: ['oy01-01-003'] });
  assert.ok(r.seen.index.every((n) => n === 'foyue-ouyi'));
  assert.ok(r.seen.sql.every((s) => s.includes('chunks_ouyi') && !s.includes('chunks_fts')));
  assert.ok(r.sources.length > 1 && r.sources.every((s) => s.path.startsWith('oy') && !s.path.startsWith('oy13')));
  assert.match(r.system, /明代蕅益智旭大师的著述/);
  assert.ok(!r.system.includes('从大安法师讲经文库'));
  assert.ok(r.seen.docs.every((d) => !/[經說無義佛說們]/.test(d.replace(/佛/g, ''))));   // 重排看的是简体
  assert.ok(!/(^|\n)[>|~#-] /.test(r.user) && r.sources.every((s) => !/^[>|~#] /.test(s.x)));
});

test('sutra text inside his commentary is labelled as not his words, even when cut mid-paragraph', async () => {
  let n = 0;
  for (const c of OY.filter((c) => /^oy0[156]-/.test(c.cid) && /(^|\n)> /.test(c.text))) {
    const r = await ask({ q: '经文怎样解释', lib: 'oy', kw: ['无此词语'], vec: [c.cid] });
    for (const line of c.text.split('\n').filter((l) => l.startsWith('> ')).slice(1, -1)) {
      assert.ok(r.user.includes('〔所注经论原文〕' + line.slice(2)), c.cid); n++;
    }
  }
  assert.ok(n > 40, String(n));
});

test('his Traditional text quoted in Simplified still verifies; a made-up quote does not', async () => {
  const c = byId.get('oy01-01-003');
  const line = c.text.split('\n').find((l) => l.length > 60 && !/^[>|~#-] /.test(l));
  const quote = line.split(/[。，；]/).slice(1).find((x) => x.length >= 6 && x.length <= 30 && !/[「」（）]/.test(x));
  const good = await ask({ q: '甲问甲问', lib: 'oy', kw: ['无此词语'], vec: [c.cid], gen: `大师说「${foldHan(quote)}」[1]。` });
  assert.equal(good.done.verify.faithful, true);
  assert.equal(good.done.verify.quoteChecked, 1);
  const bold = await ask({ q: '丙问丙问', lib: 'oy', kw: ['无此词语'], vec: [c.cid], gen: `大师说「**${quote}**」[1]。` });
  assert.equal(bold.done.verify.faithful, true);   // 引文加粗不算引错
  const bad = await ask({ q: '乙问乙问', lib: 'oy', kw: ['无此词语'], vec: [c.cid], gen: '大师说「此句书中并无其文」[1]。' });
  assert.equal(bad.done.verify.faithful, false);
});

test('books that print an older master with 大安法师: author and note are given to the model, the card and 蓮寶 App', async () => {
  for (const [id, who] of [['s39-05-000', '辑译'], ['s41-05-001', '善导大师'], ['s42-03-001', '善导大师'], ['s43-02-001', '莲池大师']]) {
    const r = await ask({ lib: 'daan', q: '丙问' + id, kw: ['无此词语'], vec: [id] });
    assert.match(r.user.split('\n')[1], new RegExp(`〔.*${who}.*〕`), id);
    assert.match(r.sources[0].by, new RegExp(who));
    const p = await ask({ lib: 'daan', q: '丁问' + id, kw: ['无此词语'], vec: [id], path: '/api/ask/passages' });
    assert.match(p.json.passages[0].text.split('\n')[0], new RegExp(who));
  }
});

test('nothing found and search down are said apart, and never as 大安法师', async () => {
  const none = await ask({ q: '戊问戊问', lib: 'oy', vec: ['oy01-01-003'], score: 0.01 });
  assert.match(none.answer, /^文库中未找到蕅益大师/);
  const down = await ask({ q: '己问己问', lib: 'oy', kw: ['无此词语'], embed: () => new Response('busy', { status: 429 }) });
  assert.match(down.answer, /^抱歉，文库检索暂时不可用/);
});

test('same question, different library: separate cache; unknown library refused', async () => {
  const cache = new Map();
  await ask({ q: '念佛与参禅', lib: 'daan', vec: ['s40-02-001'], cache });
  const b = await ask({ q: '念佛与参禅', lib: 'oy', vec: ['oy01-01-003'], cache });
  assert.equal(cache.size, 2);
  assert.ok(b.sources[0].path.startsWith('oy'));
  assert.equal((await ask({ q: '念佛与参禅', lib: 'wenchao' })).status, 400);
});
