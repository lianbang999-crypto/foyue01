#!/usr/bin/env python3
"""经论文库构建：CBETA XML（cbeta-org/xml-p5）→ public/text/jlNN/ + library.json 里 lib=jl 的各部。

选佛谱要给十五门、二百二十位写有出处的介绍，所引的佛经与祖师论疏收在这里。取文、校验与蕅益大师文库同一套
（build_ouyi.py 的 Book / raw_text / verify）：原文逐字保真，不改字、不转简体、不重新标点。不同的几处：

  · 章号就是卷号：/read/jl01/16 即《华严经》卷十六。卷首的序、目次是第 0 章，正文之后的附文排在末卷之后。
    一卷分上下的（《法华玄义》《摩诃止观》）合成一章
  · 每章另存一份 <章>.lb.json：lb 记每个字落在大正藏的哪一页、哪一栏、哪一行，阅读页的页栏小字、
    莲宝资料里的册页都从这里来；sec 是 CBETA 目录点里有、正文里没有标题的章节名
  · 《大智度论》经论相间：【經】之后到【論】之前标作所注经文；「問曰」「答曰」这类单立一行的提头，
    与后面的话接成一段（只并段，不动字）

用法：
  python3 scripts/build_jinglun.py            # 重建正文并更新 library.json、jinglun-source.html
  python3 scripts/build_jinglun.py --check    # 只校验，不写文件
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
import xml.etree.ElementTree as ET
from html import escape as e
from pathlib import Path

import build_ouyi as oy
from build_ouyi import C, COMMIT, OUT_INDEX, OUT_TEXT, PUNCT, ROOT, T, VERSION, X, local, simplify, verify, zh_num

LIB = 'jl'
FETCHED = '2027-01-02'

# (系列 id, CBETA 编号, 底本, 界面书名, 搜索用的别名（简体）, 卷数, 分组)
# id 与章号一经上线不再改动：选佛谱的引文按「书 + 卷」链进来。新书往后接着编，不插号。
BOOKS = [
    ('jl01', 'T10n0279', '大正藏第 10 册', '大方廣佛華嚴經', '华严经 八十华严', 80, '佛经'),
    ('jl02', 'T24n1485', '大正藏第 24 册', '菩薩瓔珞本業經', '菩萨璎珞本业经 璎珞经', 2, '佛经'),
    ('jl03', 'T46n1931', '大正藏第 46 册', '天台四教儀', '天台四教仪', 1, '天台'),
    ('jl04', 'T46n1929', '大正藏第 46 册', '四教義', '四教义', 12, '天台'),
    ('jl05', 'T40n1819', '大正藏第 40 册', '往生論註', '往生论注 无量寿经优婆提舍愿生偈注', 2, '净土'),
    ('jl06', 'T37n1753', '大正藏第 37 册', '觀無量壽佛經疏', '观无量寿佛经疏 观经四帖疏 善导', 4, '净土'),
    ('jl07', 'T47n1961', '大正藏第 47 册', '淨土十疑論', '净土十疑论', 1, '净土'),
    ('jl08', 'T37n1751', '大正藏第 37 册', '觀無量壽佛經疏妙宗鈔', '观无量寿佛经疏妙宗钞 观经疏妙宗钞', 6, '净土'),
    ('jl09', 'T33n1716', '大正藏第 33 册', '法華玄義', '法华玄义 妙法莲华经玄义', 10, '天台'),
    ('jl10', 'T46n1911', '大正藏第 46 册', '摩訶止觀', '摩诃止观', 10, '天台'),
    ('jl11', 'T25n1509', '大正藏第 25 册', '大智度論', '大智度论 大论 智论', 100, '大乘论'),
]
GROUPS = ['佛经', '大乘论', '天台', '净土']     # 书目页的次序
# 书名与 CBETA 题名不同的，出处里写明
CB_TITLE = {'jl05': '無量壽經優婆提舍願生偈註', 'jl09': '妙法蓮華經玄義'}

oy.SHA256.update({
    'T10n0279': 'd2e8f4038a36bd4b5b17b2f434dcd0cfd070d52cb8b5fdfd460986e1c03d7dd5', 'T24n1485': 'ab265cc9f7aa5a19e250fdc821cadb5984f773deea89a06b6bbf8dbf41826fc0', 'T46n1931': '6ebe7a20a2c8f1c66a8b2d37244bbd567c87fe24c4d4f77c699256df112c01ed', 'T46n1929': 'f9f4c139bb733c5b1443fb7df26eb788e8737ec2d42a59b977a96c746ffd8dda',
    'T40n1819': '322faa5b0feea651b9631ec038f0509480a6e44601db7280c609df1476f24365', 'T37n1753': '7e5f6c807fc8289e8fc5adff8f811876d871a3b837ce2c3dc7f9e06e0d71ad69', 'T47n1961': '0d60bcbe71784b85d22db9409034810fc3dc90c9293f00680ba579d570ea2674', 'T37n1751': '391c0932b1cd5e0f952c206bece18f7fc07385e9c4e2c6d98d079b90b0d28702',
    'T33n1716': 'aba966d8b939b85daf9abeec037e97ee6674ca6824602c50eb85a6932763eb44',
    'T46n1911': '9f5649eea3d0223da02b11efb41daed90d86ab6263ea438f9f8d5b3ed3fb3b9e',
    'T25n1509': '174410a6001e4bae0265d00c699ba52f063250d672776c0288cc28e318c3cd76',
})

MARK = re.compile('[\ue000-\ue7ff][\ue800-\uf7ff]')   # 行号记号：两个私用区字，写出前一律取走


class Book(oy.Book):
    """与蕅益大师文库同一个取文程序，另把大正藏的行号（lb）夹在字里带出来"""

    def __init__(self, root):
        self.lbs = ['']        # 依原书次序的行号
        self.depth = 0
        super().__init__(root)
        self.where = []        # 每行一份 [(字位, 行号)]，与 lines 对齐
        self.names = [x for x in self.mulu if not re.fullmatch(r'\d*', x[2])]
        for i, (k, t) in enumerate(self.lines):
            out, pos, n = [], [], 0
            for seg in re.split('([\ue000-\ue7ff][\ue800-\uf7ff])', t):
                if MARK.fullmatch(seg):
                    at = self.lbs[((ord(seg[0]) - 0xE000) << 12) + ord(seg[1]) - 0xE800]
                    if pos and pos[-1][0] == n:
                        pos.pop()
                    pos.append((n, at))
                else:
                    out.append(seg)
                    n += len(seg)
            s = ''.join(out)
            lead = len(s) - len(s.lstrip('\u3000'))
            s = s.strip('\u3000')
            self.lines[i] = (k, s)
            pos = [(max(0, p - lead), at) for p, at in pos if p - lead < len(s)]
            self.where.append([x for j, x in enumerate(pos) if j + 1 == len(pos) or pos[j + 1][0] != x[0]])

    def mark(self) -> str:
        i = len(self.lbs) - 1
        return chr(0xE000 + (i >> 12)) + chr(0xE800 + (i & 4095))

    def inline(self, el) -> str:
        head = self.mark() if self.depth == 0 else ''
        self.depth += 1
        try:
            return head + super().inline(el)
        finally:
            self.depth -= 1

    def see(self, el):
        if local(el) == 'lb' and el.get('ed') == 'T':
            self.lbs.append(el.get('n').lstrip('0'))

    def inline_el(self, c) -> str:
        k = local(c)
        if k == 'lb':
            self.see(c)
            return self.mark()
        if k in ('title', 'fan', 'zi', 'yin', 'orig'):      # 书名、注音：只是标记，文字照出
            return self.inline(c)
        return super().inline_el(c)

    def add(self, kind, text):
        if MARK.sub('', text).strip():
            super().add(kind, text)

    def block(self, c, orig):
        self.see(c)
        if local(c) == 'mulu':
            name = MARK.sub('', self.tidy(self.inline(c)))
            lv = int(c.get('level') or 0)
            if c.get('type') != '卷':
                self.mulu.append((len(self.lines), lv, name))
            # 「之二」是同一品跨卷，仍按品题排
            self.level = 1 if name.startswith('之') else lv
            return
        if local(c) == 'juan' and c.get('fun') == 'open':
            self.level = 0
        super().block(c, orig)
        if local(c) == 'juan':          # 《大智度论》有些卷的造译者署名写在卷题标记里面
            for x in c:
                if local(x) not in ('mulu', 'jhead'):
                    self.block(x, orig)
            if c.get('fun') == 'close':
                self.last_close = len(self.lines)


def join_labels(bk: Book):
    """《大智度论》：【經】到【論】之间标作所注经文；独占一行的提头与下一行接成一段。mulu 与卷的起点跟着挪"""
    label = re.compile(r'(?:問曰|答曰|釋曰|問|答)：|【經】|【論】')
    lines, where, remap, jing, hold = [], [], {}, False, None
    fixed = {at for at, *_ in bk.opens} | {bk.last_close}
    for i, ((k, t), pos) in enumerate(zip(bk.lines, bk.where)):
        remap[i] = len(lines) if hold is None else len(lines) - 1
        if k != '' or i in fixed:
            hold = None
            jing = jing and i not in fixed
            remap[i] = len(lines)
        if k == '':
            if t.startswith('【經】'):
                jing, hold = True, None
            elif t.startswith('【論】'):
                jing, hold = False, None
            remap[i] = len(lines) if hold is None else len(lines) - 1
            if hold is not None:
                n = len(lines[-1][1])
                lines[-1] = (lines[-1][0], lines[-1][1] + t)
                add = [(p + n, at) for p, at in pos]
                if where[-1][-1][1] == add[0][1]:
                    add = add[1:]
                where[-1] += add
            else:
                lines.append(('>' if jing else '', t))
                where.append(list(pos))
            hold = True if label.fullmatch(t) else None
        else:
            if k in ('##', '###'):
                jing = False
            lines.append(('>' if jing and k == '|' else k, t))
            where.append(list(pos))
    remap[len(bk.lines)] = len(lines)
    bk.lines, bk.where = lines, where
    bk.opens = [(remap[a], n, x) for a, n, x in bk.opens]
    bk.names = [(remap[a], lv, x) for a, lv, x in bk.names]
    bk.last_close = remap.get(bk.last_close)


def chapters(bk: Book, juans: int, title: str):
    """→ [(章号, 章名, 卷, 起, 止)]。章号 = 卷号；卷首 0；卷末 = 卷数 + 1"""
    cuts = [] if bk.opens[0][0] == 0 else [(0, 0, None)]
    for at, n, _ in bk.opens:
        j = int(re.match(r'\d+', n)[0])
        if not cuts or cuts[-1][2] != j:       # 卷下接在卷上之后，同一章
            cuts.append((at, j, j))
    if bk.last_close is not None and bk.last_close < len(bk.lines):
        cuts.append((bk.last_close, juans + 1, None))
    bare = lambda m: re.sub(r'^\d+\s*', '', m).replace('稱讚其命', '稱讚其名')   # 目录点误字，正文标题作「其名」
    out = []
    for i, (at, n, j) in enumerate(cuts):
        to = cuts[i + 1][0] if i + 1 < len(cuts) else len(bk.lines)
        heads = [t for k, t in bk.lines[at:to] if k == '##']
        if j is None:
            name = ('卷首' if n == 0 else '卷末') + '\u3000' + ('、'.join(heads) or '識語')   # 《往生論註》卷末是历代抄校者的题记
        else:
            name = ('卷上', '卷下')[j - 1] if juans == 2 else f'卷{zh_num2(j)}' if juans > 1 else '全一卷'
            tops = [h.replace(title, '') for h in heads if '品第' in h and juans != 100]   # 《瓔珞經》品题前冠着经名，目录里不重复
            if not tops:          # 品名、分题只在 CBETA 目录点里的（《观经疏》《大智度论》）
                here = [(lv, bare(m)) for p, lv, m in bk.names if at <= p < to and not m.startswith('之')]
                tops = [m for lv, m in here if lv == 2] if any(lv == 2 for lv, _ in here) and juans == 100 else []
                tops = [m for lv, m in here if lv == 1 and not (m == '序品' and tops)] + tops if juans == 100 else [m for lv, m in here if lv == 1]
                if juans == 100 and not any(p <= at + 3 for p, lv, m in bk.names if at <= p < to):   # 上一卷没讲完的接着讲
                    before = [bare(m) for p, lv, m in bk.names if p < at and lv]
                    tops = before[-1:] + tops
            if tops and juans > 1:
                tops = list(dict.fromkeys(tops))
                name += '\u3000' + '、'.join(tops)
        out.append((n, name, j, at, to))
    return out


def extra_sections(bk: Book, at: int, to: int) -> list:
    """正文里没有标题、只在目录点里的章节名 → [[行, 名]]。跨卷的，卷首先写上一卷末了的那个名"""
    bare = lambda m: re.sub(r'^\d+\s*', '', m).replace('稱讚其命', '稱讚其名')   # 目录点误字，正文标题作「其名」
    heads = {i for i in range(at, to) if bk.lines[i][0] in ('##', '###')}
    if any(bk.lines[i][0] == '##' for i in heads) and not any('釋論' in m for _, _, m in bk.names):
        return []
    before = [bare(m) for p, lv, m in bk.names if p < at and not m.startswith('之') and '序' != bare(m)]
    here = [[p - at, bare(m)] for p, lv, m in bk.names if at <= p < to and not m.startswith('之')]
    return ([[0, before[-1]]] if before and not (here and here[0][0] <= 3) else []) + here


def zh_num2(n: int) -> str:
    if n <= 20:
        return zh_num(n) if n < 20 else '二十'
    if n == 100:
        return '一百'
    a, b = divmod(n, 10)
    return oy.NUM[a] + '十' + (oy.NUM[b] if b else '')


def build(write_dir: Path | None = None, verbose=True):
    series, total = [], 0
    for sid, cb, canon, title, simp, juans, grp in BOOKS:
        raw = oy.fetch(cb)
        xml = re.sub(r'<!--.*?-->', '', raw.decode('utf-8'), flags=re.S)
        root = ET.fromstring(raw)
        head = root.find(T + 'teiHeader')
        bk = Book(root)
        if sid == 'jl11':
            join_labels(bk)
        cb_title = next(t.text.strip() for t in head.iter(T + 'title') if t.get('level') == 'm')
        if cb_title != CB_TITLE.get(sid, title):
            raise SystemExit(f'{cb} 题名不符：{cb_title}')
        chs = chapters(bk, juans, title)
        if [c[2] for c in chs if c[2]] != list(range(1, juans + 1)):
            raise SystemExit(f'{cb} 卷数不符：{[c[2] for c in chs]}')
        render = lambda at, to: '\n'.join((k + ' ' if k else '') + t for k, t in bk.lines[at:to])
        chars, notes, figs = verify(cb, xml, bk, [render(at, to) for *_, at, to in chs])
        index, files, used = [], [], set()
        for n, name, j, at, to in chs:
            text = render(at, to)
            used |= {b for b in bk.used.values() if b in text}
            page = [[i, p, lb] for i, pos in enumerate(bk.where[at:to]) for p, lb in pos]
            c = {'n': n, 'title': name, 'path': f'{sid}/{n:02d}.txt',
                 'chars': sum(len(re.sub(r'\s', '', t)) for _, t in bk.lines[at:to]), 'pg': page[0][2]}
            if j:
                c['juan'] = j
            ts = simplify(name)
            if ts != name:
                c['ts'] = ts
            index.append(c)
            files.append((c['path'], text, page, extra_sections(bk, at, to)))
        got = sum(c['chars'] for c in index)
        total += got
        punct = head.find(f'.//{T}punctuation')
        proj = next(p for p in head.iter(T + 'p') if p.get(X + 'lang') == 'zh-Hant')
        series.append({
            'id': sid, 'num': 200 + int(sid[2:]), 'title': title, 'ts': simp, 'lib': LIB, 'grp': grp,
            'count': len(index), 'juans': juans,
            'src': {
                'cb': cb, 'canon': canon, 'author': head.find(f'.//{T}author').text.strip(),
                **({'title': CB_TITLE[sid]} if sid in CB_TITLE else {}),
                'ver': VERSION, 'rev': head.find(f'.//{T}publicationStmt/{T}date').text.strip()[:10],
                'punct': punct.get('resp'), 'by': proj.text.strip(),
                'gaiji': [[a, b] for a, b in sorted(bk.used.items()) if b in used],
            },
            'chapters': index,
        })
        if write_dir:
            d = write_dir / sid
            d.mkdir(parents=True, exist_ok=True)
            for old in [*d.glob('*.txt'), *d.glob('*.lb.json')]:
                old.unlink()
            for path, text, page, sec in files:
                (write_dir / path).write_text(text, 'utf-8')
                (write_dir / path).with_suffix('.lb.json').write_text(
                    json.dumps({'vol': cb[:3], 'no': cb[4:].lstrip('0'), 'lb': page, **({'sec': sec} if sec else {})}, ensure_ascii=False, separators=(',', ':')), 'utf-8')
        if verbose:
            print(f'  {sid} {cb} {title}：{juans} 卷 {len(index)} 章，{chars} 字逐字相符，夹注 {notes}，代字 {len(series[-1]["src"]["gaiji"])} 种')
    if verbose:
        print(f'  共 {len(series)} 部 {sum(s["count"] for s in series)} 章 {total} 字')
    return sorted(series, key=lambda s: GROUPS.index(s['grp']))


def source_page(series: list):
    """出处与版权页，版面与蕅益大师文库的那一页相同"""
    tpl = (ROOT / 'public' / 'ouyi-source.html').read_text('utf-8')
    style = re.search(r'<style>.*?</style>', tpl, re.S)[0]
    rows = []
    for s in series:
        c = s['src']
        g = ''
        if c['gaiji']:
            g = '<p>缺字：' + '；'.join(f'{e(a)} 作「{e(b)}」' if a != b else f'{e(a)} 无通用字，照写组字式' for a, b in c['gaiji']) + '。</p>'
        alt = f'CBETA 题作<span lang="zh-Hant">《{e(c["title"])}》</span>。' if 'title' in c else ''
        rows.append(f'''<section id="{s['id']}">
<h3 lang="zh-Hant"><a href="/wkseries/{s['id']}">{e(s['title'])}</a></h3>
<p><span lang="zh-Hant">{e(c['author'])}</span>。{s['juans']} 卷。{alt}底本：{e(c['canon'])}，CBETA 编号 {e(c['cb'])}，{e(c['ver'])}（档案修订 {e(c['rev'])}）。</p>
<p>CBETA 注明的资料来源：<span lang="zh-Hant">{e(c['by'])}</span>。标点：{PUNCT[c['punct']]}。</p>
{g}</section>''')
    html = f'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>经论文库 · 出处与版权 · 佛乐</title>
<meta name="description" content="佛乐「经论文库」各书的底本、CBETA 编号、版本、授权与文字处理说明。">
<link rel="canonical" href="https://foyue.org/jinglun-source.html">
<link rel="stylesheet" href="/fonts/ouyi.css">
<link rel="stylesheet" href="/fonts/jinglun.css">
<!-- 由 scripts/build_jinglun.py 生成，勿手改 -->
{style}
</head>
<body>
<main>
<p><a class="home-cta" href="/#wenku/jinglun">‹ 返回经论文库</a></p>
<h1>经论文库 · 出处与版权</h1>
<h2>原文与电子文本</h2>
<p>所收佛经与古德论疏早已进入公有领域。本站所用的电子文本，由财团法人佛教电子佛典基金会（CBETA，中华电子佛典协会）输入、校对、标点，取自其公开的 XML P5 档案 <a href="https://github.com/cbeta-org/xml-p5" rel="noopener">cbeta-org/xml-p5</a>，版本 {VERSION}（commit {COMMIT[:7]}），本站取用日期 {FETCHED}。</p>
<p>底本都是《大正新脩大藏经》，列在 CBETA 版权宣告的「类别 A：随本站以创用 CC 条款共同开放之文献」。</p>
<h2>授权</h2>
<ul>
<li>电子文本依 <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans" rel="noopener license">知识共享 署名-非商业性使用-相同方式共享 4.0（CC BY-NC-SA 4.0）</a> 授权使用；本站为排版所加的章节划分与格式，同样依此授权释出。</li>
<li>只限个人或团体非营利使用，不得贩售。转载请保留本说明与版本信息，并以不改变实质内容为原则。</li>
<li>CBETA 版权宣告全文：<a href="https://www.cbeta.org/copyright" rel="noopener">www.cbeta.org/copyright</a>。文字若有疑问，请以 CBETA 与原书为准；发现错误，可向 CBETA 反映，也请告诉我们（lebang001@qq.com）。</li>
</ul>
<h2>本站怎样处理文字</h2>
<ul>
<li>正文保留繁体原文，没有改字、没有转成简体，也没有另加标点。每部书都与 CBETA 的 XML 逐字比对，全部相符。</li>
<li>一卷一章，章号就是卷号；卷首的序另成一章，章号为 0。</li>
<li>正文里的小字「778b」是大正藏的页与栏，由 CBETA 的行号标出，不是原书文字。</li>
<li>CBETA 校订过的字，以校订后的字为准；校勘记没有收录，可到 CBETA 查看。</li>
<li>夹注放在（）里，字小一号。所注的经论原文，左边加一道竖线；《大智度论》依原书的【經】【論】分辨。「問曰」「答曰」等提头与后面的话接成一段。</li>
<li>字库里没有的字，用 CBETA 所给的通用字代替；没有通用字的，写成组字式。每部书用到的，都列在下面。</li>
</ul>
<h2>各书底本</h2>
{chr(10).join(rows)}
</main>
</body>
</html>
'''
    (ROOT / 'public' / 'jinglun-source.html').write_text(html, 'utf-8')


def merge(series: list):
    lib = json.loads(OUT_INDEX.read_text('utf-8'))
    lib['series'] = [s for s in lib['series'] if s.get('lib') != LIB] + series
    lib['jinglunAt'] = FETCHED
    OUT_INDEX.write_text(json.dumps(lib, ensure_ascii=False, indent=1), 'utf-8')


if __name__ == '__main__':
    check = '--check' in sys.argv
    s = build(None if check else OUT_TEXT)
    if not check:
        merge(s)
        source_page(s)
        print('✓ 已写入 public/text/jl*/、public/library.json 与 public/jinglun-source.html')
