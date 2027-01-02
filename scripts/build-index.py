#!/usr/bin/env python3
# 问道检索索引管线：文库正文（public/text/）→ 切块 → 两份索引
#
#   一、向量索引  chunk → bge-m3 → scripts/vectors.ndjson
#       灌入：npx wrangler vectorize upsert foyue-wenku --file=scripts/vectors.ndjson --batch-size 500
#       ※ 用 upsert 不用 insert：既补得上新增的块，又不会撞已有 id。
#
#   二、全文索引  chunk → scripts/kb-rows.ndjson → scripts/push-kb.py 推给 Worker
#       为什么要这一份：纯向量对「戒杀」「十念记数」这类短名相常常召不回 ——
#       它们在长句里语义占比太小。关键词召回补上这一路，两路再做 RRF 融合。
#
#       这里只出正文，**不出 bigram**：切二元由 Worker 那边现算（/api/admin/kbindex）。
#       两个缘故 —— 一是与查询用的是同一个 cjkBigrams，两边永远不会切法不一致
#       （那种不一致不报错、只是「搜不到」，最难查）；二是 bigram 比正文还大一倍多，
#       不上传省一大半流量。
#       原先想过在本地生成 SQL 用 wrangler d1 execute 灌，实测不行：
#       每次调用光启动就 40 秒，390KB 的文件即开始超时，全量要跑五个多小时。
#
# **两份的块 id 必须完全一致** —— 融合就是靠 id 对齐的。故两份由同一次切块产出，
# 切块逻辑（CHUNK/OVERLAP/split_chunks）改动后两份都要重灌，不能只灌一份。
#
# 三个文库，三套索引，绝不混在一处：
#   大安法师文库   向量库 foyue-wenku，全文表 chunks_fts   （讲记、著述、问答）
#   蕅益大师文库   向量库 foyue-ouyi， 全文表 chunks_ouyi
#   经论文库       向量库 foyue-jinglun，全文表 chunks_jinglun（佛经与祖师论疏；每块另带书、卷、大正藏册页与所在章节，可按书查）
# foyue-wenku 不只本站在读（agent/、蓮寶 App 都把里头的每一段当作「大安法师文库」），
# 蕅益大师的文字一旦混进去，就会被说成是大安法师讲的。分开存，才从根上错不了。
#
# 平时只补新书，不必全量重灌：--set 选一批，灌库由 scripts/push-index.mjs 做
# （GitHub Actions「更新莲宝索引」手动运行，见 README）。
#
# 运行：
#   python3 scripts/build-index.py --dry        # 只切块看数目与样例 id，不写任何文件
#   python3 scripts/build-index.py --fts-only   # 只重出全文索引行（不调用 API，秒出）
#   SF_KEY=sk-xxx python3 scripts/build-index.py   # 两份都出（要向量化，几分钟）
#   python3 scripts/build-index.py --local --shard 0/6   # 不用密钥：下载同一个公开模型自己算，分六份的第一份
#   python3 scripts/build-index.py --probe      # 自己算 20 段老讲记，给 push-index.mjs 核对模型用
#   以上都可加 --set daan（默认，大安法师文库全部）/ daan-books（s39–s45 七部著述）/ ouyi（蕅益大师文库）/ jinglun（经论文库）

import json, os, re, sys, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIB = json.loads((ROOT / 'public/library.json').read_text('utf-8'))

SET = sys.argv[sys.argv.index('--set') + 1] if '--set' in sys.argv else 'daan'
if SET not in ('daan', 'daan-books', 'daan-missing', 'ouyi', 'jinglun'):
    sys.exit(f'不认得的 --set {SET}：只有 daan / daan-books / daan-missing / ouyi / jinglun')
MISSING = SET == 'daan-missing'   # 大安法师文库里向量库缺的那些块，名单由 find-gaps.mjs 列出
DAAN_BOOKS = {f's{n}' for n in range(39, 46)}   # 2026-12-28 上架的七部著述
CB = {'ouyi': 'oy', 'jinglun': 'jl'}.get(SET)   # 繁体原文的两个文库：library.json 里的 lib；大安法师文库为 None
JL = CB == 'jl'
TAG = '' if SET == 'daan' else f'.{SET}'
OUT = ROOT / f'scripts/vectors{TAG}.ndjson'
KB_OUT = ROOT / f'scripts/kb-rows{TAG}.ndjson'

CHUNK = 700     # 目标块长（字符）
OVERLAP = 80    # 相邻块重叠
BATCH = 32      # 每次 embedding 请求的输入条数

DRY = '--dry' in sys.argv
FTS_ONLY = '--fts-only' in sys.argv
PROBE = '--probe' in sys.argv
LOCAL = '--local' in sys.argv or PROBE
SHARD, SHARDS = map(int, sys.argv[sys.argv.index('--shard') + 1].split('/')) if '--shard' in sys.argv else (0, 1)
if PROBE and SET != 'daan':
    sys.exit('--probe 只用于大安法师文库的老块，不要加 --set')
if SHARDS > 1:
    OUT = OUT.with_name(f'vectors{TAG}.{SHARD}.ndjson')


def split_chunks(text: str, hard=False) -> list[str]:
    """按句边界切块：目标 700 字，重叠 80 字。
    hard：一句长过 700 字的再从逗号、顿号、空格处切开（蕅益大师文库有整篇不加句读的、整部咒语一句的，
    五千字一块既装不进向量库的 10KB 附注，也检索不准）。大安法师文库不开，免得已灌的块跟着变。"""
    text = re.sub(r'\n+', '\n', text).strip()
    if len(text) <= CHUNK:
        return [text]
    # 先按句切
    sents = re.split(r'(?<=[。！？；])', text)
    if hard:
        sents = [p for s in sents for p in (split_long(s) if len(s) > CHUNK else [s])]
    chunks, cur = [], ''
    for s in sents:
        if len(cur) + len(s) > CHUNK and cur:
            chunks.append(cur)
            cur = cur[-OVERLAP:] + s  # 带上上一块尾部作重叠
        else:
            cur += s
    if cur.strip():
        chunks.append(cur)
    return [c.strip() for c in chunks if len(c.strip()) > 40]



def split_long(s: str) -> list[str]:
    out, cur = [], ''
    for p in re.split(r'(?<=[，、：\u3000\n])', s):
        while len(p) > CHUNK:            # 连逗号也没有的，只好按字数切
            out.append(cur + p[:CHUNK - len(cur)])
            p, cur = p[CHUNK - len(cur):], ''
        if len(cur) + len(p) > CHUNK:
            out.append(cur)
            cur = p
        else:
            cur += p
    return out + [cur] if cur else out


# 蕅益大师文库的行首记号（见 public/js/oytext.js）。向量化时去掉，原文块里照留 ——
# 查询时要靠原文块在正文里定位，一个字都不能动
MARK = re.compile(r'^(?:#{2,3}|[~>|-]) |^! .*$', re.M)


def fold_han(s: str) -> str:
    """繁→简、归并异体：与 worker/zh.js 的 foldHan 同一张表。用户多用简体发问，向量化也用简体，两边才近"""
    if not hasattr(fold_han, 'table'):
        js = (ROOT / 'public/js/zh-t.js').read_text('utf-8')
        a, b = (re.search(rf'T2S_{k} = "(.*?)"', js)[1] for k in ('FROM', 'TO'))
        js = (ROOT / 'worker/zh.js').read_text('utf-8')
        c, d = (re.search(rf"VARIANT_{k} = '(.*?)'", js)[1] for k in ('FROM', 'TO'))
        if len(a) != len(b) or len(c) != len(d):
            sys.exit('！字形对照表两边不等长')
        fold_han.table = {ord(x): y for x, y in zip(a, b)}, {ord(x): y for x, y in zip(c, d)}
    t2s, var = fold_han.table
    return s.translate(t2s).translate(var)


def embed_text(chunk: str) -> str:
    """送去向量化的文字。大安法师文库就是原块；繁体原文的两个文库去记号、转简体"""
    return fold_han(MARK.sub('', chunk)).strip() if CB else chunk


def embed_local(texts: list[str]) -> list[list[float]]:
    """同一个公开模型在本机算（pip install sentence-transformers）。版本钉死，免得哪天悄悄换了权重"""
    if not hasattr(embed_local, 'model'):
        from sentence_transformers import SentenceTransformer
        embed_local.model = SentenceTransformer('BAAI/bge-m3', revision='5617a9f61b028005a4858fdac845db406aefb181', device='cpu')
    return embed_local.model.encode(texts, batch_size=8, normalize_embeddings=True).tolist()


def embed(texts: list[str], key: str, retries=5) -> list[list[float]]:
    body = json.dumps({'model': 'BAAI/bge-m3', 'input': texts}).encode()
    for i in range(retries):
        try:
            req = urllib.request.Request(
                'https://api.siliconflow.cn/v1/embeddings', data=body,
                headers={'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'})
            with urllib.request.urlopen(req, timeout=120) as r:
                d = json.load(r)
            return [x['embedding'] for x in sorted(d['data'], key=lambda x: x['index'])]
        except Exception as e:
            wait = 3 * (i + 1)
            print(f'  embedding 重试 {i+1}: {str(e)[:80]}，等 {wait}s', flush=True)
            time.sleep(wait)
    raise RuntimeError('embedding 连续失败')


# ---- 经论文库：每块在书里的位置 ----
OUTLINE = json.loads(re.search(r'OUTLINE = (\{.*?\});', (ROOT / 'worker/outline.js').read_text('utf-8'), re.S)[1])


def sections(path: str, text: str, starts: list, extra: list) -> list[tuple[int, str]]:
    """[(起点字位, 章节名)]：原书标题，加上 worker/outline.js 里补的段落大意。与 Worker 的 sectionAt 同一套规则"""
    out, h2 = [], ''
    for m in re.finditer(r'^(#{2,3}) (.*)$', text, re.M):
        if m[1] == '##':
            h2 = m[2]
        out.append((m.start(), m[2] if m[1] == '##' or not h2 else f'{h2} · {m[2]}'))
    for anchor, name in OUTLINE.get(path, []):
        if anchor and text.count(anchor) != 1:
            sys.exit(f'！outline.js：{path} 里「{anchor}」出现 {text.count(anchor)} 次，应为一次')
        out.append((text.index(anchor), name))
    out += [(starts[i], name) for i, name in extra]   # CBETA 目录点里有、正文里没有标题的
    return sorted(out, key=lambda x: x[0])


class Pages:
    """块 → 大正藏册页。行号表由 build_jinglun.py 写在正文旁边"""

    def __init__(self, path: str, text: str):
        d = json.loads((ROOT / 'public/text' / path).with_suffix('.lb.json').read_text('utf-8'))
        self.vol, self.no, self.sec = d['vol'], d['no'], d.get('sec', [])
        self.starts, starts, at = [], [], 0
        for line in text.split('\n'):
            m = re.match(r'(?:#{2,3}|[~>|!-]) ', line)
            starts.append(at + (len(m[0]) if m else 0))
            self.starts.append(at)
            at += len(line) + 1
        self.at = [(starts[i] + off, lb) for i, off, lb in d['lb']]

    def lb(self, pos: int) -> str:
        return next((lb for at, lb in reversed(self.at) if at <= pos), self.at[0][1])

    def ref(self, a: int, b: int) -> str:
        x, y = self.lb(a), self.lb(b - 1)
        return f'{self.vol}n{int(self.no):04d}, p. {x}' + ('' if x == y else f'-{y}')


# ---- 收集全部块 ----
items = []  # (id, text, metadata)
for s in LIB['series']:
    if s.get('lib') != CB:
        continue          # 各文库各有一套索引（见文件头），绝不互收
    if SET == 'daan-books' and s['id'] not in DAAN_BOOKS:
        continue
    for c in s['chapters']:
        text = (ROOT / 'public/text' / c['path']).read_text('utf-8')
        if CB:
            lines = text.split('\n')
            if sum(len(x) for x in lines if x.startswith('- ')) > 0.8 * len(text):
                print(f"  略过纯目次：{c['path']} {c['title']}")
                continue
        if JL:
            pages, pos = Pages(c['path'], text), 0
            secs = sections(c['path'], text, pages.starts, pages.sec)
        for j, chunk in enumerate(split_chunks(text, hard=bool(CB))):
            extra = {}
            if JL:
                pos = text.index(chunk, pos)   # 正文里没有空行，切块不改字，必找得到
                end = pos + len(chunk)
                # 一块若从上一节末尾几个字起头，归到占了大半的那一节
                sec = next((n for at, n in reversed(secs) if at <= pos + OVERLAP + 20), '')
                extra = {'sid': s['id'], 'ref': pages.ref(pos, end), 'sec': sec, **({'juan': c['juan']} if c.get('juan') else {})}
            items.append((
                f"{s['id']}-{c['n']:02d}-{j:03d}", chunk,
                {'t': chunk, 'title': c['title'], 'series': s['title'], 'path': c['path'],
                 'kind': {'oy': '蕅益', 'jl': '经论'}.get(CB, '讲记'), **extra},
            ))
n_jiang = len(items)
if SET == 'daan' or MISSING:
    for q in LIB['qa']:
        text = (ROOT / 'public/text' / q['path']).read_text('utf-8')
        for j, chunk in enumerate(split_chunks(text)):
            items.append((
                f"qa-{q['n']:03d}-{j:02d}", chunk,
                {'t': chunk, 'title': q['title'], 'series': '学佛问答', 'path': q['path'], 'kind': '问答'},
            ))
# oy13《重治毗尼事义集要》不在 library.json 里（未公开陈列），因此也不进索引：
# 那是比丘戒的书，莲宝答的是在家读者。要收进来，先由站主决定。

if MISSING:
    want = set(json.loads((ROOT / 'scripts/gaps.json').read_text('utf-8')))
    items = [x for x in items if x[0] in want]
    n_jiang = sum(not x[0].startswith('qa-') for x in items)
    if len(items) != len(want) or not items:
        sys.exit(f'名单 {len(want)} 块，正文里只切得出 {len(items)} 块，对不上')

dupes = len(items) - len({x[0] for x in items})
print(f'共 {len(items)} 块（讲记 {n_jiang} + 问答 {len(items) - n_jiang}）')
print(f'样例 id：{items[0][0]} | {items[min(n_jiang, len(items) - 1)][0]} | {items[-1][0]}')
print(f'共 {sum(len(x[1]) for x in items):,} 字（含重叠），最长一块 {max(len(x[1]) for x in items)} 字')
if dupes:
    sys.exit(f'！有 {dupes} 个重复 id —— 融合靠 id 对齐，重复会串段，必须先修 library.json')

# Vectorize 每条附注上限 10 KiB，超了整批被拒
big = [x[0] for x in items if len(json.dumps(x[2], ensure_ascii=False).encode()) > 10000]
if big:
    sys.exit(f'！{len(big)} 块的附注超过 10 KB，灌不进向量库：{big[:5]}')

if DRY:
    print('\n--dry：未写任何文件。')
    sys.exit(0)


# ---- 二、全文索引的行（bigram 由 Worker 现算，这里只出正文）----
def write_fts():
    with open(KB_OUT, 'w', encoding='utf-8') as f:
        for vid, txt, meta in items:
            f.write(json.dumps({
                'cid': vid, 'text': txt, 'title': meta['title'],
                'series': meta['series'], 'path': meta['path'], 'kind': meta['kind'],
                **({'ref': meta['ref'], 'sec': meta['sec']} if JL else {}),
            }, ensure_ascii=False) + '\n')
    print(f'\n✓ 全文索引行：{len(items)} 行 → {KB_OUT.name}（{KB_OUT.stat().st_size/1e6:.1f} MB）')
    print('  灌库：ADMIN_TOKEN=xxx python3 scripts/push-kb.py --reset' if SET == 'daan'
          else f'  灌库：node scripts/push-index.mjs write {SET}')


if PROBE:
    picks = items[::len(items) // 19][:20]
    with open(ROOT / 'scripts/probes.ndjson', 'w', encoding='utf-8') as f:
        for (vid, txt, _), v in zip(picks, embed_local([x[1] for x in picks])):
            f.write(json.dumps({'id': vid, 'text': txt, 'values': v}, ensure_ascii=False) + '\n')
    print(f'✓ 核对用的老块 {len(picks)} 段 → probes.ndjson')
    sys.exit(0)

write_fts()
if FTS_ONLY:
    print('\n--fts-only：跳过向量化。')
    sys.exit(0)


# ---- 一、向量索引 ----
SF_KEY = '' if LOCAL else os.environ.get('SF_KEY') or sys.exit('缺少 SF_KEY 环境变量（没有密钥可加 --local，只出全文索引可加 --fts-only）')
# 按长短排过再分份：一批里长短相近，本机算得快；各份分量也相当。push-index.mjs 按 id 归位，次序无妨
items = sorted(items, key=lambda x: len(x[1]))[SHARD::SHARDS] if LOCAL else items
print(f'\n开始向量化（批 {BATCH}）', flush=True)
t0 = time.time()
with open(OUT, 'w', encoding='utf-8') as f:
    for i in range(0, len(items), BATCH):
        batch = items[i:i + BATCH]
        # 经论文库：带上书名与章节一起算。「初发心住」别教、圆教都有，单看那几行分不出是哪一教的
        texts = [(fold_han(f"《{x[2]['series']}》{x[2]['sec']}\n") if JL else '') + embed_text(x[1]) for x in batch]
        vecs = embed_local(texts) if LOCAL else embed(texts, SF_KEY)
        for (vid, _, meta), v in zip(batch, vecs):
            f.write(json.dumps({'id': vid, 'values': v, 'metadata': meta}, ensure_ascii=False) + '\n')
        done = i + len(batch)
        if done % (BATCH * 10) < BATCH:
            rate = done / (time.time() - t0)
            print(f'  {done}/{len(items)}  ({rate:.0f} 块/秒)', flush=True)

print(f'✓ 向量索引：{len(items)} 块 → {OUT.name}（{OUT.stat().st_size/1e6:.0f} MB），'
      f'耗时 {(time.time()-t0)/60:.1f} 分钟')
print('  灌库：npx wrangler vectorize upsert foyue-wenku '
      '--file=scripts/vectors.ndjson --batch-size 500' if SET == 'daan'
      else f'  灌库：node scripts/push-index.mjs write {SET}')
