// 补索引的演练：假的 Cloudflare 与硅基流动，全文表用真的 SQLite（node:sqlite，带 FTS5）。不连网、不花额度。
//     python3 scripts/build-index.py --set daan-books --fts-only
//     python3 scripts/build-index.py --set ouyi --fts-only
//     python3 scripts/build-index.py --set jinglun --fts-only
//     node --test scripts/test-push-index.mjs
// 守的是：老的块一条不动、重跑不会重复、模型对不上就什么也不写、撤下只撤这一批、两位法师的库互不相混。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { run } from './push-index.mjs';
import { findGaps } from './find-gaps.mjs';
import { cjkBigrams, foldHan } from '../worker/zh.js';

const rowsOf = (set) => readFileSync(new URL(`./kb-rows.${set}.ndjson`, import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const BOOKS = rowsOf('daan-books'), OUYI = rowsOf('ouyi'), JL = rowsOf('jinglun');
/** 假向量：同一段文字总算出同一条 */
const fakeVec = (t, salt = 0) => { let h = 7 + salt; return Array.from({ length: 1024 }, (_, i) => { h = (h * 31 + (t.codePointAt(i % t.length) || 0)) % 9973; return h / 9973 - 0.5; }); };
const vecsOf = (rows) => rows.map((r) => ({ id: r.cid, values: fakeVec(r.text), metadata: { t: r.text, title: r.title, series: r.series, path: r.path, kind: r.kind } }));

function world({ salt = 0, flaky = 0 } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE VIRTUAL TABLE chunks_fts USING fts5(bigrams, cid UNINDEXED, text UNINDEXED, title UNINDEXED, series UNINDEXED, path UNINDEXED, kind UNINDEXED)');
  const old = Array.from({ length: 1200 }, (_, i) => ({ id: `s01-01-${String(i).padStart(3, '0')}`, t: `旧讲记第${i}段，念佛要都摄六根。` }));
  const ins = db.prepare('INSERT INTO chunks_fts VALUES (?,?,?,?,?,?,?)');
  for (const o of old) ins.run(cjkBigrams(o.t).join(' '), o.id, o.t, '旧', '旧', 's01/01.txt', '讲记');
  const idx = { 'foyue-wenku': new Map(old.map((o) => [o.id, { id: o.id, values: fakeVec(o.t), metadata: { t: o.t } }])) };
  const writes = [], meta = {};
  let fails = flaky;
  const ok = (result) => new Response(JSON.stringify({ success: true, result, errors: [] }));
  const fetch = async (url, init = {}) => {
    const u = new URL(url), body = init.body;
    if (u.hostname === 'api.siliconflow.cn') return new Response(JSON.stringify({ data: [{ index: 0, embedding: fakeVec(JSON.parse(body).input[0], salt) }] }));
    assert.equal(init.headers.Authorization, 'Bearer tok');
    if (fails-- > 0) return new Response('{"success":false,"errors":[{"message":"busy"}]}', { status: 503 });
    const p = u.pathname.split('/accounts/acc')[1];
    if (p.startsWith('/d1/')) {
      const { sql, params } = JSON.parse(body);
      assert.ok(body.length < 2_000_000 && sql.length < 100_000);
      if (/^(CREATE|INSERT|DELETE)/.test(sql)) writes.push(sql.slice(0, 40));
      return ok([{ success: true, results: db.prepare(sql).all(...params) }]);
    }
    if (p === '/vectorize/v2/indexes') { const o = JSON.parse(body); idx[o.name] = new Map(); writes.push('create ' + o.name); return ok(o); }
    const [, name, act] = p.match(/^\/vectorize\/v2\/indexes\/([^/]+)(?:\/([\w/]+))?$/);
    if (!idx[name]) return new Response('{"success":false,"errors":[{"message":"not found"}]}', { status: 404 });
    if (!act) return ok({ name, config: { dimensions: 1024, metric: 'cosine' } });
    if (act === 'list') {
      const all = [...idx[name].keys()], from = Number(u.searchParams.get('cursor') || 0), n = Number(u.searchParams.get('count'));
      return ok({ vectors: all.slice(from, from + n).map((id) => ({ id })), isTruncated: from + n < all.length, nextCursor: from + n < all.length ? String(from + n) : null });
    }
    if (act === 'metadata_index/list') return ok({ metadataIndexes: meta[name] || [] });
    if (act === 'metadata_index/create') { const o = JSON.parse(body); (meta[name] ||= []).push(o); writes.push(`filter ${name} ${o.propertyName} ${o.indexType}`); return ok({ mutationId: 'm' }); }
    if (act === 'get_by_ids') return ok(JSON.parse(body).ids.map((i) => idx[name].get(i)).filter(Boolean));
    if (act === 'delete_by_ids') { for (const i of JSON.parse(body).ids) idx[name].delete(i); writes.push('delete ' + name); return ok({}); }
    if (act === 'upsert' || act === 'insert') {
      assert.equal(init.headers['Content-Type'], 'application/x-ndjson');
      for (const l of body.trim().split('\n')) { const v = JSON.parse(l); assert.ok(Buffer.byteLength(JSON.stringify(v.metadata)) <= 10240, v.id); if (act === 'upsert' || !idx[name].has(v.id)) idx[name].set(v.id, v); }
      writes.push(act + ' ' + name); return ok({ mutationId: 'm' });
    }
    throw new Error('unexpected ' + p);
  };
  const go = (mode, set, rows, vectors = vecsOf(rows), probes = []) => run({ mode, set, rows, vectors, probes, fetch, log: () => {}, sleep: async () => {},
    env: { CLOUDFLARE_API_TOKEN: 'tok', CLOUDFLARE_ACCOUNT_ID: 'acc', SF_KEY: 'k' } });
  const count = (t) => db.prepare(`SELECT count(*) n, count(DISTINCT cid) d FROM ${t}`).get();
  const search = (t, term) => db.prepare(`SELECT cid, series FROM ${t} WHERE ${t} MATCH ? ORDER BY rank LIMIT 30`).all(`"${cjkBigrams(term).join(' ')}"`);
  const gaps = (rows) => findGaps({ rows, fetch, log: () => {}, sleep: async () => {}, env: { CLOUDFLARE_API_TOKEN: 'tok', CLOUDFLARE_ACCOUNT_ID: 'acc' } });
  return { go, gaps, idx, writes, count, search, old, db };
}

test('check writes nothing', async () => {
  const w = world();
  for (const [s, r] of [['daan-books', BOOKS], ['ouyi', OUYI], ['jinglun', JL]]) assert.equal((await w.go('check', s, r)).willAdd, r.length);
  assert.deepEqual(w.writes, []);
});

test('write twice: old chunks untouched, no duplicates', async () => {
  const w = world({ flaky: 2 });
  const snap = JSON.stringify([...w.idx['foyue-wenku'].values()]);
  await w.go('write', 'daan-books', BOOKS);
  await w.go('write', 'daan-books', BOOKS);
  assert.deepEqual({ ...w.count('chunks_fts') }, { n: 1200 + BOOKS.length, d: 1200 + BOOKS.length });
  assert.equal(w.idx['foyue-wenku'].size, 1200 + BOOKS.length);
  assert.equal(JSON.stringify([...w.idx['foyue-wenku'].values()].slice(0, 1200)), snap);
  assert.ok(w.search('chunks_fts', '玄义分').some((r) => r.cid.startsWith('s41-')));
  assert.equal(w.idx['foyue-ouyi'], undefined);
});

test('ouyi goes to its own index and table; modern Simplified words find the Traditional text', async () => {
  const w = world();
  await w.go('write', 'ouyi', OUYI);
  assert.equal(w.idx['foyue-wenku'].size, 1200);
  assert.equal(w.count('chunks_fts').n, 1200);
  assert.equal(w.idx['foyue-ouyi'].size, OUYI.length);
  assert.deepEqual({ ...w.count('chunks_ouyi') }, { n: OUYI.length, d: OUYI.length });
  for (const q of ['信愿行', '楞严咒', '周遍法界', '淫戒', '一心不乱', '十重戒', '临终', '六根清净']) {
    assert.ok(w.search('chunks_ouyi', foldHan(q)).length > 0, q);
  }
  const text = w.db.prepare("SELECT text FROM chunks_ouyi WHERE cid='oy01-01-000'").get().text;
  assert.equal(text, OUYI[0].text);                       // 存的仍是繁体原文，一字不改
  assert.ok(![...w.idx['foyue-ouyi'].keys()].some((id) => id.startsWith('oy13')));
});

test('jinglun goes to its own index; the filter by book exists before any vector; page and section are kept', async () => {
  const w = world();
  await w.go('write', 'jinglun', JL);
  await w.go('write', 'jinglun', JL);
  assert.deepEqual(w.writes.filter((x) => /jinglun/.test(x) && !/^(CREATE|INSERT|DELETE)/.test(x)).slice(0, 3),
    ['create foyue-jinglun', 'filter foyue-jinglun sid string', 'upsert foyue-jinglun']);
  assert.equal(w.writes.filter((x) => x.startsWith('filter')).length, 1);
  assert.deepEqual({ ...w.count('chunks_jinglun') }, { n: JL.length, d: JL.length });
  assert.equal(w.count('chunks_fts').n, 1200);
  const row = w.db.prepare("SELECT * FROM chunks_jinglun WHERE text LIKE '%一發心住（斷三界見惑盡%'").get();
  assert.equal(row.sec, '別教');
  assert.match(row.ref, /^T46n1931, p\. 778b/);
  for (const q of ['初发心住', '璎珞', '十回向', '一心三观', '檀波罗蜜']) assert.ok(w.search('chunks_jinglun', foldHan(q)).length > 0, q);
  await assert.rejects(w.go('write', 'ouyi', JL), /不属于/);
});

test('wrong model: stops before writing', async () => {
  const w = world({ salt: 3 });
  await assert.rejects(w.go('write', 'daan-books', BOOKS), /模型对不上/);
  assert.deepEqual(w.writes, []);
});

test('vectors computed here: 20 old chunks must all match, one bad one stops it', async () => {
  const w = world({ salt: 3 });                          // 硅基流动那条路此时是错的：有 probes 就不该走它
  const probes = w.old.slice(0, 20).map((o) => ({ id: o.id, text: o.t, values: fakeVec(o.t) }));
  assert.ok((await w.go('check', 'ouyi', OUYI, [], probes)).sim > 0.999);
  assert.deepEqual(w.writes, []);
  await assert.rejects(w.go('write', 'ouyi', OUYI, undefined, probes.map((p, i) => (i === 7 ? { ...p, values: fakeVec(p.text, 5) } : p))), /模型对不上/);
  await assert.rejects(w.go('write', 'ouyi', OUYI, undefined, probes.map((p) => ({ ...p, text: '改过的字' }))), /无从核对/);
  assert.deepEqual(w.writes, []);
  await w.go('write', 'ouyi', OUYI, undefined, probes);
  assert.equal(w.count('chunks_ouyi').n, OUYI.length);
});

test('remove takes back only this set', async () => {
  const w = world();
  await w.go('write', 'daan-books', BOOKS);
  await w.go('remove', 'daan-books', BOOKS);
  assert.equal(w.count('chunks_fts').n, 1200);
  assert.deepEqual([...w.idx['foyue-wenku'].keys()], w.old.map((o) => o.id));
});

test('missing old vectors: only the gaps are filled, a chunk with other words stays as it is', async () => {
  const w = world(), lost = w.old.slice(300, 385).map((o) => o.id), V = w.idx['foyue-wenku'];
  for (const id of lost) V.delete(id);
  V.get('s01-01-005').metadata.t = '旧版文字';
  V.set('s01-09-000', { id: 's01-09-000', values: fakeVec('x'), metadata: { t: 'x' } });
  const rows = w.old.map((o) => ({ cid: o.id, text: o.t, title: '旧', series: '旧', path: 's01/01.txt', kind: '讲记' }));
  const g = await w.gaps(rows);
  assert.deepEqual([g.missing, g.differ, g.extra, g.noRow], [lost, ['s01-01-005'], ['s01-09-000'], []]);
  assert.deepEqual(w.writes, []);
  const mine = rows.filter((r) => lost.includes(r.cid)), snap = JSON.stringify([...V.values()]);
  await w.go('write', 'daan-missing', mine);
  assert.deepEqual(w.writes, ['insert foyue-wenku']);          // 全文表一行没动
  assert.equal(JSON.stringify([...V.values()].slice(0, V.size - 85)), snap);
  assert.equal(w.count('chunks_fts').n, 1200);
  assert.equal((await w.gaps(rows)).missing.length, 0);
  await assert.rejects(w.go('write', 'daan-missing', mine), /名单过时/);
  await assert.rejects(w.go('remove', 'daan-missing', mine), /不能撤下/);
});

test('refuses chunks of another set, and vectors that do not match the rows', async () => {
  const w = world();
  await assert.rejects(w.go('write', 'daan-books', [...BOOKS, OUYI[0]]), /不属于/);
  await assert.rejects(w.go('write', 'ouyi', BOOKS), /不属于/);
  await assert.rejects(w.go('write', 'daan-books', BOOKS, vecsOf(BOOKS).reverse()), /对不上/);
  assert.deepEqual(w.writes, []);
});
