// 部署后通知 IndexNow（Bing、Yandex、Seznam 等共用；ChatGPT 搜索、Copilot 走 Bing 的索引）：
// 只报这次推送里真正新增或改动的网址，免得每次部署都把全站报一遍。
//
// 用法：node scripts/indexnow.mjs <推送前的 commit>
// 由 .github/workflows/deploy.yml 在 wrangler deploy 之后调用；失败不影响部署。
// 密钥文件 public/<KEY>.txt 随站点发布，IndexNow 据此确认网站归属（公开即可，不是机密）。

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { sitemapUrls } from '../worker/ssr.js';

const KEY = '19ed6e6a827dab21351a8151643fd1c1';
const HOST = 'foyue.org';
const SITE = `https://${HOST}`;
const DATA = ['public/library.json', 'public/qa.json', 'public/catalog.json'];

const before = process.argv[2] || '';
if (!/^[0-9a-f]{7,40}$/.test(before) || /^0+$/.test(before)) {
  console.log('IndexNow: 没有推送前的 commit，跳过');
  process.exit(0);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const oldJson = (p) => { try { return JSON.parse(git('show', `${before}:${p}`)); } catch { return null; } };
const [lib, qa, cat] = DATA.map((p) => JSON.parse(readFileSync(p, 'utf8')));
const [lib0, qa0, cat0] = DATA.map(oldJson);

const out = new Set();

// 1. 新出现的网址（新讲记、新问答、新系列、新目录页）
if (lib0 && qa0 && cat0) {
  const had = new Set(sitemapUrls(lib0, qa0, cat0).map((u) => u.loc));
  for (const u of sitemapUrls(lib, qa, cat)) if (!had.has(u.loc)) out.add(u.loc);
}

// 2. 正文文件改了的讲记与问答
const changed = new Set(git('diff', '--name-only', before, 'HEAD', '--', 'public/text')
  .split('\n').filter(Boolean).map((p) => p.replace(/^public\/text\//, '')));
for (const s of lib.series) {
  for (const c of s.chapters) {
    if (changed.has(c.path)) out.add(`${SITE}/read/${encodeURIComponent(s.id)}/${c.n}`);
  }
}
qa.items.forEach((it, i) => { if (it.text && changed.has(it.text)) out.add(`${SITE}/qa/${i + 1}`); });

// 3. 目录条目改了的系列（篇目、集数、标题变动）
const diffSeries = (now, old, prefix) => {
  const prev = new Map((old?.series || []).map((s) => [s.id, JSON.stringify(s)]));
  for (const s of now.series) {
    if (prev.has(s.id) && prev.get(s.id) !== JSON.stringify(s)) {
      out.add(`${SITE}/${prefix}/${encodeURIComponent(s.id)}`);
    }
  }
};
if (lib0) diffSeries(lib, lib0, 'wkseries');
if (cat0) diffSeries(cat, cat0, 'series');

// 4. 板块里有变动，所在目录页也一并报
const list = [...out];
if (list.some((u) => /\/(read|wkseries)\//.test(u))) out.add(`${SITE}/wenku`);
if (list.some((u) => /\/qa\//.test(u))) out.add(`${SITE}/qa`);
if (list.some((u) => /\/series\//.test(u))) out.add(`${SITE}/ting`);

const urlList = [...out];
if (!urlList.length) {
  console.log('IndexNow: 这次没有内容网址变动');
  process.exit(0);
}

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({
    host: HOST, key: KEY, keyLocation: `${SITE}/${KEY}.txt`, urlList: urlList.slice(0, 10000),
  }),
});
console.log(`IndexNow: 提交 ${urlList.length} 个网址，返回 ${res.status}`);
urlList.slice(0, 20).forEach((u) => console.log('  ' + u));
if (!res.ok && res.status !== 202) process.exit(1);
