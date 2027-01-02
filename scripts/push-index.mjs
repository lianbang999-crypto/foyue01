#!/usr/bin/env node
// 把新书补进莲宝的两份索引（Vectorize 向量库 + D1 全文表），不动已有的块。
//
//   node scripts/push-index.mjs check  daan-books   只看不写：两边现有多少、模型对不对得上、要补多少
//   node scripts/push-index.mjs write  daan-books   补进去，再逐项核对
//   node scripts/push-index.mjs remove daan-books   反悔：只删这一批的块
//   最后一个参数：daan-books（大安法师七部著述，进 foyue-wenku / chunks_fts）
//               daan-missing（find-gaps.mjs 列出的旧块，只补向量）
//               ouyi（蕅益大师文库，进 foyue-ouyi / chunks_ouyi，没有就新建）
//               jinglun（经论文库，进 foyue-jinglun / chunks_jinglun，没有就新建；可按书查）
//
// 要先跑 build-index.py --set <同一批>（check 只要 --fts-only 那份，不必向量化）。
// 环境变量：CLOUDFLARE_API_TOKEN（Vectorize 编辑 + D1 编辑）、CLOUDFLARE_ACCOUNT_ID。
// 核对模型：有 scripts/probes.ndjson（build-index.py --probe）就用它，没有才用 SF_KEY 请硅基流动现算一段。
//
// 重复运行是安全的：向量用 upsert，同 id 覆盖；全文表没有主键，故每批先删同 id 再插。
// 半路断了，重跑一遍即可。平时由 GitHub Actions「更新莲宝索引」来跑，见 README。

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cjkBigrams, foldHan } from '../worker/zh.js';

export const SETS = {
  'daan-books': {
    index: 'foyue-wenku', table: 'chunks_fts', create: false,
    owns: (id) => /^s(39|4[0-5])-\d\d-\d{3}$/.test(id), fold: (t) => t,
  },
  // 只补向量：这些块的全文行本来就在，见 find-gaps.mjs
  'daan-missing': {
    index: 'foyue-wenku', table: 'chunks_fts', create: false, vectorsOnly: true,
    owns: (id) => !id.startsWith('oy'), fold: (t) => t,
  },
  ouyi: {
    index: 'foyue-ouyi', table: 'chunks_ouyi', create: true,
    owns: (id) => /^oy\d\d-\d\d-\d{3}$/.test(id), fold: foldHan, about: '蕅益大师文库（莲宝）',
  },
  // ref 大正藏册页、sec 所在章节，全文表多存这两栏；章节名也进关键词索引。
  // filter：向量库要能按书筛，这一项须在灌入之前建好，后补的只管得到后来灌的
  jinglun: {
    index: 'foyue-jinglun', table: 'chunks_jinglun', create: true, cols: ['ref', 'sec'], filter: 'sid',
    owns: (id) => /^jl\d\d-\d{2,3}-\d{3}$/.test(id), fold: foldHan, about: '经论文库（莲宝）',
  },
};
export const D1 = 'aeaff457-aa95-476b-8c2d-352070ddaa2e';   // foyue-wenku-fts，与 wrangler.jsonc 的 KB 同一个库
const DIMS = 1024;                                   // BAAI/bge-m3
const V = (n) => `/vectorize/v2/indexes/${n}`;
const VEC_BATCH = 500, ROW_BATCH = 50;
const PROBE = 's01-01-000';                          // 拿一条老向量核对模型：同一段文字重算一遍，须几乎重合

const chunksOf = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const cosine = (a, b) => {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return d / Math.sqrt(x * y);
};

/** 调 Cloudflare 接口。忙或限流时等一等再试；权限不够、参数不对当场停。 */
export function cloudflare({ env, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}`;
  async function cf(path, init = {}, { missingOk = false } = {}) {
    for (let i = 0; ; i++) {
      let r, body;
      try {
        r = await fetch(base + path, { ...init, headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, ...init.headers } });
        body = await r.json().catch(() => ({}));
      } catch (e) { r = { ok: false, status: 0 }; body = { errors: [{ message: String(e?.message || e) }] }; }
      if (r.ok && body.success !== false) return body.result;
      if (missingOk && r.status === 404) return null;
      const why = (body.errors || []).map((e) => e.message).join('；').slice(0, 300);
      if (i >= 4 || (r.status && r.status !== 429 && r.status < 500)) {
        throw new Error(`Cloudflare ${r.status} ${path.split('?')[0]}：${why}${[401, 403].includes(r.status) ? '（令牌缺 Vectorize 或 D1 的编辑权限？）' : ''}`);
      }
      await sleep(4000 * (i + 1));
    }
  }
  const post = (path, o) => cf(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
  const sql = async (q, ...params) => (await post(`/d1/database/${D1}/query`, { sql: q, params }))[0].results;
  /** 向量库里现有的全部 id */
  async function idsOf(index) {
    const out = new Set();
    for (let cursor = ''; ;) {
      const r = await cf(`${V(index)}/list?count=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      for (const v of r.vectors) out.add(v.id);
      if (!r.isTruncated || !r.nextCursor) return out;
      cursor = r.nextCursor;
    }
  }
  return { cf, post, sql, idsOf };
}

export async function run({ mode, set, rows, vectors, probes = [], env, fetch = globalThis.fetch, log = console.log,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const S = SETS[set];
  if (!S || !['check', 'write', 'remove'].includes(mode)) throw new Error('用法：push-index.mjs check|write|remove daan-books|ouyi|jinglun');
  const { cf, post, sql, idsOf } = cloudflare({ env, fetch, sleep });
  const COLS = ['cid', 'text', 'title', 'series', 'path', 'kind', ...(S.cols || [])];

  // —— 本批自查：id 不重复，且都归这一批管（绝不碰别的块）——
  const ids = rows.map((r) => r.cid);
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('本批没有块，或 id 重复');
  const alien = ids.filter((id) => !S.owns(id));
  if (alien.length) throw new Error(`有 ${alien.length} 块不属于 ${set}：${alien.slice(0, 3)}`);
  log(`本批 ${set}：${ids.length} 块 → 向量库 ${S.index}，全文表 ${S.table}`);

  // —— 现状 ——
  let info = await cf(V(S.index), {}, { missingOk: true });
  if (!info && !S.create) throw new Error(`找不到向量库 ${S.index}`);
  if (info && info.config.dimensions !== DIMS) throw new Error(`${S.index} 是 ${info.config.dimensions} 维，应为 ${DIMS}`);
  const before = info ? await idsOf(S.index) : new Set();
  const hasTable = (await sql("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name=?1", S.table))[0].n > 0;
  if (!hasTable && !S.create) throw new Error(`找不到全文表 ${S.table}`);
  const rowsBefore = hasTable ? (await sql(`SELECT count(*) AS n FROM ${S.table}`))[0].n : 0;
  const mineBefore = hasTable
    ? (await sql(`SELECT count(*) AS n FROM ${S.table} WHERE cid IN (SELECT value FROM json_each(?1))`, JSON.stringify(ids)))[0].n : 0;
  const had = ids.filter((id) => before.has(id)).length;
  log(`现有：向量 ${before.size}（本批已在 ${had}），全文 ${rowsBefore} 行（本批已在 ${mineBefore}）${info ? '' : '，向量库尚未建立'}`);

  if (S.vectorsOnly) {
    if (mode === 'remove') throw new Error(`${set} 不能撤下：这些块的全文行是原有的`);
    if (mineBefore !== ids.length) throw new Error(`全文表里只有本批的 ${mineBefore} 行，应为 ${ids.length}`);
    if (had) throw new Error(`本批有 ${had} 块已在向量库里，名单过时了，重跑 find-gaps.mjs`);
  }
  const others = rowsBefore - mineBefore;
  const keep = [...before].filter((id) => !ids.includes(id));

  if (mode === 'remove') {
    if (info) for (const part of chunksOf(ids, 100)) await post(`${V(S.index)}/delete_by_ids`, { ids: part });
    if (hasTable) await sql(`DELETE FROM ${S.table} WHERE cid IN (SELECT value FROM json_each(?1))`, JSON.stringify(ids));
    const left = hasTable ? (await sql(`SELECT count(*) AS n FROM ${S.table}`))[0].n : 0;
    if (left !== others) throw new Error(`全文表剩 ${left} 行，应为 ${others}`);
    log(`✓ 已撤下本批。全文表剩 ${left} 行；向量库稍后自行清完。`);
    return { removed: ids.length };
  }

  // —— 模型核对：老库里的一段，用同一把钥匙重算，方向须一致。换错模型的向量混进去不报错，只是搜不准 ——
  let sim;
  if (probes.length) {
    // 自己算的：拿二十段老块逐一比，取最差的一段
    const refs = new Map((await post(`${V('foyue-wenku')}/get_by_ids`, { ids: probes.map((p) => p.id) })).map((r) => [r.id, r]));
    const sims = probes.filter((p) => refs.get(p.id)?.metadata.t === p.text).map((p) => cosine(p.values, refs.get(p.id).values));
    if (sims.length < probes.length / 2) throw new Error(`核对用的 ${probes.length} 段里只有 ${sims.length} 段与现有的块同文，无从核对模型`);
    sim = Math.min(...sims);
    log(`模型核对：${sims.length} 段老块重算，与现有向量的相似度最低 ${sim.toFixed(4)}，平均 ${(sims.reduce((a, b) => a + b) / sims.length).toFixed(4)}`);
  } else {
    const ref = (await post(`${V('foyue-wenku')}/get_by_ids`, { ids: [PROBE] }))[0];
    if (!ref) throw new Error(`foyue-wenku 里没有 ${PROBE}，无从核对模型`);
    const er = await fetch('https://api.siliconflow.cn/v1/embeddings', {
      method: 'POST', headers: { Authorization: `Bearer ${env.SF_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'BAAI/bge-m3', input: [ref.metadata.t] }),
    });
    if (!er.ok) throw new Error(`硅基流动 ${er.status}：${(await er.text()).slice(0, 200)}`);
    sim = cosine((await er.json()).data[0].embedding, ref.values);
    log(`模型核对：与现有向量的相似度 ${sim.toFixed(4)}`);
  }
  if (!(sim > 0.99)) throw new Error('与现有索引用的模型对不上，停下，什么也没写');

  if (mode === 'check') { log(`✓ 可以写入：将新增 ${ids.length - had} 块。没有改动任何线上数据。`); return { willAdd: ids.length - had, sim }; }

  // —— 写入 ——
  const vecIds = vectors.map((v) => v.id);
  if (vecIds.length !== ids.length || vecIds.some((id, i) => id !== ids[i])) throw new Error('向量与全文行的 id 对不上：两份须由同一次 build-index.py 产出');
  if (vectors.some((v) => v.values.length !== DIMS || !v.values.every(Number.isFinite))) throw new Error('有向量维数不对');
  if (!info) {
    // 度量与老库取同一种，两边的相似度才可比
    const metric = (await cf(V('foyue-wenku'))).config.metric;
    await post('/vectorize/v2/indexes', { name: S.index, description: S.about, config: { dimensions: DIMS, metric } });
    log(`已新建向量库 ${S.index}（${DIMS} 维，${metric}）`);
  }
  if (S.filter) {
    const has = async () => ((await cf(`${V(S.index)}/metadata_index/list`))?.metadataIndexes || []).some((x) => x.propertyName === S.filter);
    if (!(await has())) {
      if (before.size) throw new Error(`${S.index} 已有资料，却没有按「${S.filter}」筛选的索引：先 remove 再 write`);
      await post(`${V(S.index)}/metadata_index/create`, { propertyName: S.filter, indexType: 'string' });
      for (let i = 0; i < 40 && !(await has()); i++) await sleep(3000);
      if (!(await has())) throw new Error(`按「${S.filter}」筛选的索引还没建好，过几分钟再 write`);
      log(`已建好按书筛选的索引（${S.filter}）`);
    }
  }
  if (!hasTable) {
    await sql(`CREATE VIRTUAL TABLE IF NOT EXISTS ${S.table} USING fts5(`
      + `bigrams, ${COLS.map((c) => `${c} UNINDEXED`).join(', ')})`);
    log(`已新建全文表 ${S.table}`);
  }
  for (const part of chunksOf(vectors, VEC_BATCH)) {
    await cf(`${V(S.index)}/${S.vectorsOnly ? 'insert' : 'upsert'}?unparsable-behavior=error`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-ndjson' }, body: part.map((v) => JSON.stringify(v)).join('\n') + '\n',
    });
  }
  log(`向量已送出 ${vectors.length} 条`);
  // 参数一律走 json_each，一条语句一个参数，绕开 D1 每句 100 个参数的上限。
  // 只补向量时用 insert（已有的 id 一概不覆盖），全文表一行不动
  for (const part of S.vectorsOnly ? [] : chunksOf(rows, ROW_BATCH)) {
    const data = JSON.stringify(part.map((r) => [cjkBigrams(S.fold(r.sec ? `${r.sec}\n${r.text}` : r.text)).join(' '), ...COLS.map((c) => r[c])]));
    await sql(`DELETE FROM ${S.table} WHERE cid IN (SELECT json_extract(value,'$[1]') FROM json_each(?1))`, data);
    await sql(`INSERT INTO ${S.table}(${['bigrams', ...COLS].join(',')}) SELECT `
      + ['bigrams', ...COLS].map((_, i) => `json_extract(value,'$[${i}]')`).join(',') + ' FROM json_each(?1)', data);
  }
  log(S.vectorsOnly ? '全文行原本就在，没有改动' : `全文已写入 ${rows.length} 行`);

  // —— 核对：老的一条不少，新的一条不缺，也没有重复 ——
  const [t] = await sql(`SELECT count(*) AS n, count(DISTINCT cid) AS d FROM ${S.table}`);
  if (t.n !== others + ids.length || t.d !== t.n) throw new Error(`全文表 ${t.n} 行、${t.d} 个 id，应为 ${others + ids.length}`);
  let after = new Set(), lack = ids.length;
  for (let i = 0; i < 40; i++) {              // Vectorize 是异步落库，等它处理完，最多十分钟
    after = await idsOf(S.index);
    lack = ids.filter((id) => !after.has(id)).length;
    if (!lack) break;
    await sleep(15000);
  }
  if (lack) throw new Error(`向量库还差 ${lack} 条没落定，过几分钟用 check 再看`);
  const lost = keep.filter((id) => !after.has(id)).length;
  if (lost) throw new Error(`向量库里少了 ${lost} 条原有的块`);
  log(`✓ 完成。向量 ${after.size}（原有 ${keep.length} 条都在），全文 ${t.n} 行，无重复。`);
  return { vectors: after.size, rows: t.n };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, set] = process.argv.slice(2);
  const file = (n) => new URL(`./${n}`, import.meta.url);
  const lines = (n) => readFileSync(file(n), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const need = (n) => { if (!existsSync(file(n))) { console.error(`！找不到 scripts/${n}，先跑 build-index.py --set ${set}`); process.exit(1); } return lines(n); };
  /** 向量可以分几份算（vectors.<set>.0.ndjson …），这里并起来，按全文行的次序归位 */
  const readVectors = (rows) => {
    const parts = readdirSync(file('.')).filter((n) => new RegExp(`^vectors\\.${set}(\\.\\d+)?\\.ndjson$`).test(n));
    const all = parts.flatMap(lines), byId = new Map(all.map((v) => [v.id, v]));
    if (all.length !== rows.length || rows.some((r) => !byId.has(r.cid))) { console.error(`！向量 ${all.length} 条，全文 ${rows.length} 行，对不上`); process.exit(1); }
    return rows.map((r) => byId.get(r.cid));
  };
  const probes = existsSync(file('probes.ndjson')) ? lines('probes.ndjson') : [];
  for (const k of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', ...(mode === 'remove' || probes.length ? [] : ['SF_KEY'])]) {
    if (!process.env[k]) { console.error(`！缺少环境变量 ${k}`); process.exit(1); }
  }
  const rows = need(`kb-rows.${set}.ndjson`);
  run({ mode, set, rows, vectors: mode === 'write' ? readVectors(rows) : [], probes, env: process.env })
    .catch((e) => { console.error(`！${e.message}`); process.exit(1); });
}
