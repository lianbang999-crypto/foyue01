#!/usr/bin/env node
// 大安法师文库：正文切得出、向量库里却没有的块，列成 scripts/gaps.json。只看不写。
//   python3 scripts/build-index.py --fts-only && node scripts/find-gaps.mjs
//   之后 build-index.py --set daan-missing --local，再 push-index.mjs write daan-missing
// 顺带数一数两边文字不同的、向量库里多出来的，只报数，不动它们。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cloudflare } from './push-index.mjs';

export async function findGaps({ rows, env, fetch, sleep, log = console.log }) {
  const { post, sql, idsOf } = cloudflare({ env, fetch, sleep });
  const have = await idsOf('foyue-wenku'), text = new Map(rows.map((r) => [r.cid, r.text]));
  const missing = rows.map((r) => r.cid).filter((id) => !have.has(id));
  const extra = [...have].filter((id) => !text.has(id));
  const both = [...have].filter((id) => text.has(id)), differ = [];
  for (let i = 0; i < both.length; i += 20) {
    for (const v of await post('/vectorize/v2/indexes/foyue-wenku/get_by_ids', { ids: both.slice(i, i + 20) })) {
      if (v.metadata?.t !== text.get(v.id)) differ.push(v.id);
    }
  }
  const fts = new Map((await sql('SELECT cid, text FROM chunks_fts WHERE cid IN (SELECT value FROM json_each(?1))', JSON.stringify(missing))).map((r) => [r.cid, r.text]));
  const noRow = missing.filter((id) => fts.get(id) !== text.get(id));
  log(`正文 ${rows.length} 块，向量库 ${have.size} 条`);
  log(`缺向量 ${missing.length} 块：${missing.join(' ')}`);
  log(`其中全文表没有或文字不同的 ${noRow.length} 块${noRow.length ? '：' + noRow.slice(0, 12).join(' ') : ''}`);
  log(`两边都有但文字不同 ${differ.length} 块${differ.length ? '：' + differ.slice(0, 12).join(' ') : ''}`);
  log(`向量库多出（正文里已没有） ${extra.length} 条${extra.length ? '：' + extra.slice(0, 12).join(' ') : ''}`);
  return { missing, differ, extra, noRow };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = readFileSync(new URL('./kb-rows.ndjson', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  findGaps({ rows, env: process.env })
    .then((r) => writeFileSync(new URL('./gaps.json', import.meta.url), JSON.stringify(r.missing)))
    .catch((e) => { console.error(`！${e.message}`); process.exit(1); });
}
