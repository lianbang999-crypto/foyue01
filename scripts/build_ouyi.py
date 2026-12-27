#!/usr/bin/env python3
"""蕅益大师文库构建：CBETA XML（cbeta-org/xml-p5）→ public/text/oyNN/ + library.json 里 lib=oy 的各部。

与《净土五经》同一条铁律：**原文逐字保真**，不改字、不转简体、不重新标点。脚本只做四件事：
取正文、按卷切章、给每行标上「是标题 / 是经文 / 是偈颂」、把夹注放进（）。

  · 校勘：CBETA P5 的正文即其校订后的读法，校勘记在 <back>，不混入正文
  · 缺字 <g>：有 Unicode 用 Unicode；没有的用 CBETA 自己给的通用字；连通用字都没有才写组字式，
    如 [勝-力+天]。凡不是原字的，逐条写进 library.json 的 src.gaiji，书目页照实列出
  · CJK 兼容字（U+2F835 一类）按 Unicode 规范等价收成常用码位（NFC），字形字义不变
  · CBETA 另加的目录点 <cb:mulu>、经号 <cb:docNumber> 不是原书文字，不入正文（目录点用来取章名）
  · 音义、后序、跋各归其位：卷后音义跟着该卷，全书之后的跋文另成「卷末」一章

每次构建都做两道校验，任何一字对不上就中止、不写文件（见 verify）。

正文行首记号（public/js/oytext.js 认同一套，网页与 Worker 共用）：
  「## 」「### 」标题  「~ 」卷题与署名  「> 」所注的经论原文  「| 」偈颂  「- 」目次与音义条目
  「! 」插图（文件名）  其余即普通段落。夹注一律在（）里。

XML 原档不入本仓库（约 9 MB）：首次运行时从下面固定的 commit 取到 .cbeta-src/，并核对 sha256。
用法：
  python3 scripts/build_ouyi.py            # 重建正文并更新 library.json
  python3 scripts/build_ouyi.py --check    # 只校验，不写文件
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
import unicodedata
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / '.cbeta-src'
OUT_TEXT = ROOT / 'public' / 'text'
OUT_INDEX = ROOT / 'public' / 'library.json'
IMG_DIR = ROOT / 'public' / 'img' / 'oy'

LIB = 'oy'
COMMIT = '7a838f655fbcc8232caccf9c155857e658452779'
VERSION = 'CBETA 2026.R3'          # 该 commit 的说明，2026-12-02
FETCHED = '2026-12-27'
RAW = f'https://raw.githubusercontent.com/cbeta-org/xml-p5/{COMMIT}/'

# (系列 id, CBETA 编号, 底本, 简体书名（搜索与界面用）, 卷数)
# id 一经上线不再改动：选佛谱等站外引文会按「书 + 卷」链进来。新书往后接着编，不插号。
BOOKS = [
    ('oy01', 'T37n1762', '大正藏第 37 册', '阿弥陀经要解', 1),
    ('oy02', 'J36nB348', '嘉兴藏第 36 册', '灵峰蕅益大师宗论', 10),
    ('oy03', 'T46n1939', '大正藏第 46 册', '教观纲宗', 1),
    ('oy04', 'X57n0974', '卍续藏第 57 册', '教观纲宗释义', 1),
    ('oy05', 'X13n0285', '卍续藏第 13 册', '楞严经文句', 10),
    ('oy06', 'X38n0694', '卍续藏第 38 册', '梵网经合注', 7),
    ('oy07', 'X21n0370', '卍续藏第 21 册', '占察善恶业报经玄义', 1),
    ('oy08', 'X51n0824', '卍续藏第 51 册', '成唯识论观心法要', 10),
    ('oy09', 'X21n0377', '卍续藏第 21 册', '盂兰盆经新疏', 1),
    ('oy10', 'X44n0749', '卍续藏第 44 册', '佛说斋经科注', 1),
    ('oy11', 'X60n1121', '卍续藏第 60 册', '沙弥十戒威仪录要', 1),
    ('oy12', 'X44n0745', '卍续藏第 44 册', '四分律藏大小持戒犍度略释', 1),
    ('oy13', 'X40n0719', '卍续藏第 40 册', '重治毗尼事义集要', 17),
    ('oy14', 'B24n0136', '大藏经补编第 24 册', '选佛谱', 6),
]
# 暂不公开陈列的书：不进 library.json（书目、搜索、部数、sitemap 因此都没有它），也不进出处页；
# 目录另存 public/text/<id>/index.json，只有带着 /read/<id>/<章> 的引文链接才打得开，页面标 noindex。
# 要公开时从这里拿掉再重建即可，章节网址不变
HIDDEN = {'oy13'}
SHA256 = {
    'B24n0136': '5e7281e18789fe197d5a78892937e7a01a3d3d1be33b761749340f2f3d64c318',
    'J36nB348': '59564f35e0e0122d48309d6fcf54da6cf0d4670d0d8571ef897870d1bf904841',
    'T37n1762': 'ae3fe8642ab0a76e0c14946ae4c53c4d8eacf5ede99ae4c2d935a9fe5dc2e72c',
    'T46n1939': '82f8a1d4ce66cc7e05f1e552a0d43e5ffc2d3c576d85f7c7bd29912dd5202e0a',
    'X13n0285': '13eafe1a0bd0595c6696994b6b93e28f059f4faf5e11e3f4e1a7b48f0fa4d130',
    'X21n0370': '100ec4c304bf7a85837af9f3e977e500759aaaa90234dbd64a86cb7c22639140',
    'X21n0377': '67c216e24ab8fb045a68b0912d71180435f3d83b7f2436e6322393bce3b98037',
    'X38n0694': '59491fdccfb4b97365303595ab0924d335bc3caca04016f141167513c9481389',
    'X40n0719': 'e0f867fa2a5d54656489ddd81abd155f4b888aaa4a721ae8cfe7bb303d80a95a',
    'X44n0745': '92238ba03fc34b1f2d7a9e2b1d9eed8b28bc951b791ba5f26800464a28adbeea',
    'X44n0749': '0dbcde7b03a8bbd84fcac873111908962f0d3b4d8b5508e0ec346faaf5f94ae5',
    'X51n0824': '597b3ad8191f62e810fa4949dfbcfd96d41c9d81e32126f9365d3d5735f97bb7',
    'X57n0974': 'e2fddc427777e7e9a0d332416c8d93ff2dab5d669408a81defa94a2c8351ced1',
    'X60n1121': 'b8a19c97469a05f1ed6977d44a2871bd119486c8ec08ece2489c79415e798edb',
}

T = '{http://www.tei-c.org/ns/1.0}'
C = '{http://www.cbeta.org/ns/1.0}'
X = '{http://www.w3.org/XML/1998/namespace}'
# 卍续藏给附文另编的号（No. 285-A 之类）与经号同类，是编藏者加的，不是原书文字
XU_NO = re.compile(r'No\. \d+-[A-Z]\s*')
NUM = '零一二三四五六七八九十'


def zh_num(n: int) -> str:
    return NUM[n] if n <= 10 else '十' + (NUM[n - 10] if n > 10 else '')


def local(el) -> str:
    return el.tag.split('}')[1]


def path_of(cb: str) -> str:
    m = re.match(r'([A-Z]+)(\d+)n', cb)
    return f'{m[1]}/{m[1]}{m[2]}/{cb}.xml'


def fetch(cb: str) -> bytes:
    SRC.mkdir(exist_ok=True)
    f = SRC / f'{cb}.xml'
    if not f.exists():
        print(f'  取 {cb} …')
        with urllib.request.urlopen(RAW + path_of(cb), timeout=120) as r:
            f.write_bytes(r.read())
    raw = f.read_bytes()
    got = hashlib.sha256(raw).hexdigest()
    if SHA256.get(cb) != got:
        raise SystemExit(f'{cb} 的 sha256 与登记不符：{got}\n若确为换用新版底本，核对无误后更新 SHA256 与 COMMIT。')
    return raw


def gaiji_table(root) -> dict:
    """CB 码 → (显示的字, 组字式, 是否原字)"""
    out = {}
    for ch in root.iter(T + 'char'):
        props = {}
        for p in ch.iter():
            if local(p) == 'charProp':
                kids = {local(k): (k.text or '').strip() for k in p}
                props[kids.get('localName')] = kids.get('value')
        maps = {m.get('type'): (m.text or '').strip() for m in ch.iter(T + 'mapping')}
        uni = lambda k: chr(int(maps[k][2:], 16)) if maps.get(k, '').startswith('U+') else None
        comp = props.get('composition') or ''
        cid = ch.get(X + 'id')
        if uni('unicode'):
            out[cid] = (uni('unicode'), comp, True)
        elif uni('normal_unicode'):
            out[cid] = (uni('normal_unicode'), comp, False)
        elif props.get('normalized form'):
            out[cid] = (props['normalized form'], comp, False)
        elif comp:
            out[cid] = (comp, comp, False)
        else:
            raise SystemExit(f'缺字 {cid} 没有任何可用写法')
    return out


# 只换行、只作标记、不含文字的元素
MARKS = {'lb', 'pb', 'anchor', 'milestone'}


class Book:
    """顺着原书的次序，把正文拆成 (种类, 文字) 的行，并记下每一卷从哪一行起。"""

    def __init__(self, root):
        self.gaiji = gaiji_table(root)
        self.used = {}            # 实际用到的非原字：组字式 → 显示的字
        self.lines = []           # [(kind, text)]
        self.opens = []           # [(行号, 卷 n, 目录点给的卷名)]
        self.last_close = None    # 最后一次「卷终」之后的行号
        self.mulu = []            # [(行号, 层级, 名)]
        self.notes = 0
        self.buf = None
        self.level = 0
        body = root.find(f'{T}text/{T}body')
        self.children(body, False)

    # —— 行内 ——
    def inline(self, el) -> str:
        s = [el.text or '']
        for c in el:
            if local(c) == 'caesura' and re.search(r'[，。、；：？！]\s*$', ''.join(s)):
                s.append(c.tail or '')        # 句间已有标点，不再空一格
                continue
            s.append(self.inline_el(c))
            s.append(c.tail or '')
        return ''.join(s)

    def inline_el(self, c) -> str:
        k = local(c)
        if k in MARKS or k == 'space':
            return ''
        if k == 'caesura':
            return '\u3000'           # 偈颂句间：原书空格
        if k == 'g':
            ch, comp, own = self.gaiji[c.get('ref').lstrip('#')]
            if not own:
                self.used[comp] = ch
            return ch
        if k == 'note':
            if c.get('place') != 'inline':
                raise SystemExit(f'正文里出现非夹注的 note：{ET.tostring(c, "unicode")[:120]}')
            self.notes += 1
            return '（' + self.inline(c) + '）'
        if k == 'unclear':
            return self.inline(c) or '□'
        raise SystemExit(f'未处理的行内元素 <{k}>')

    @staticmethod
    def tidy(s: str) -> str:
        s = re.sub(r'[\n\r\t ]+', '', XU_NO.sub('', s))
        return unicodedata.normalize('NFC', s).strip('\u3000')

    def add(self, kind: str, text: str):
        t = self.tidy(text)
        if t:
            self.lines.append((kind, t))

    # —— 块 ——
    def children(self, el, orig):
        if (el.text or '').strip():
            raise SystemExit(f'<{local(el)}> 里有散落的文字：{el.text.strip()[:30]}')
        for c in el:
            self.block(c, orig)
            if (c.tail or '').strip():
                raise SystemExit(f'<{local(c)}> 之后有散落的文字：{c.tail.strip()[:30]}')

    def block(self, c, orig):
        k = local(c)
        if k in MARKS or k == 'docNumber':
            return
        if k == 'mulu':
            self.mulu.append((len(self.lines), int(c.get('level') or 0), self.tidy(self.inline(c))))
            self.level = int(c.get('level') or 0)
            return
        if k == 'juan':
            m, h = c.find(C + 'mulu'), c.find(C + 'jhead')
            if c.get('fun') == 'open':
                self.opens.append((len(self.lines), c.get('n'), self.tidy(m.text or '') if m is not None else ''))
                self.last_close = None
            if h is not None:
                self.add('~', self.inline(h))
            if c.get('fun') == 'close':
                self.last_close = len(self.lines)
            return
        if k == 'div':
            keep = self.level
            self.children(c, orig or c.get('type') == 'orig')
            self.level = keep
            return
        if k == 'head':
            self.add('##' if self.level <= 1 else '###', self.inline(c))
        elif k == 'byline':
            self.add('~', self.inline(c))
        elif k == 'p':
            fig = c.find(T + 'figure')
            if fig is not None:
                if self.tidy(''.join(c.itertext())):
                    raise SystemExit('插图段落里另有文字')
                self.lines.append(('!', Path(fig.find(T + 'graphic').get('url')).stem))
                return
            head = c.get(C + 'type') == 'head2'
            self.add('###' if head else '>' if orig else '', self.inline(c))
        elif k == 'lg':
            for x in c:
                if local(x) == 'l':
                    self.add('>' if orig else '|', self.inline(x))
                elif local(x) not in MARKS:
                    raise SystemExit(f'<lg> 里有 <{local(x)}>')
        elif k == 'list':
            for it in c:
                if local(it) in MARKS:
                    continue
                if local(it) != 'item':
                    raise SystemExit(f'<list> 里有 <{local(it)}>')
                self.item(it, orig)
        elif k in ('dialog', 'sp'):
            self.children(c, orig)
        elif k == 'entry':
            form, body = c.find(T + 'form'), c.find(C + 'def')
            self.add('-', self.inline(form) + '\u3000' + '\u3000'.join(self.inline(p) for p in body if local(p) == 'p'))
        elif k == 'table':
            # 全库只有《选佛谱》一张小表：竖排跨行的格子各起一行，右边的格子接在后面
            row_line = None
            for row in c:
                if local(row) != 'row':
                    continue
                for cell in row:
                    if local(cell) != 'cell':
                        continue
                    if cell.get('rows'):
                        self.add('|', self.inline(cell))
                        row_line = len(self.lines) - 1
                    else:
                        kd, t = self.lines[row_line]
                        self.lines[row_line] = (kd, t + '\u3000' + self.tidy(self.inline(cell)))
        else:
            raise SystemExit(f'未处理的元素 <{k}>')

    def item(self, it, orig):
        """目次条目可以套着下一层目次：先出自己的文字，再出下一层"""
        own = [it.text or '']
        subs = []
        for c in it:
            if local(c) == 'list':
                subs.append(c)
            elif local(c) == 'p':
                own.append(self.inline(c))
            else:
                own.append(self.inline_el(c))
            own.append(c.tail or '')
        self.add('-', ''.join(own))
        for s in subs:
            self.block(s, orig)


def raw_text(xml: str, gaiji: dict) -> str:
    """校验用的另一条路：不走解析树，直接在 XML 字符串上抹标签。与 Book 互不依赖。"""
    b = xml[xml.index('<body'):xml.index('</body>')]
    b = re.sub(r'<cb:mulu\b[^>]*/>', '', b)
    b = re.sub(r'<cb:mulu\b.*?</cb:mulu>', '', b, flags=re.S)
    b = re.sub(r'<cb:docNumber>.*?</cb:docNumber>', '', b, flags=re.S)
    b = re.sub(r'<g ref="#(\w+)"[^>]*>.*?</g>|<g ref="#(\w+)"[^>]*/>', lambda m: gaiji[m[1] or m[2]][0], b, flags=re.S)
    b = re.sub(r'<unclear></unclear>|<unclear/>', '□', b)
    b = re.sub(r'<[^>]+>', '', b)
    b = XU_NO.sub('', b)
    b = b.replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&')
    return b


squash = lambda s: re.sub(r'[\s（）]', '', unicodedata.normalize('NFC', s))


def verify(cb: str, xml: str, bk: Book, files: list):
    """① 写出的全部文字（去行首记号与夹注括号）须与 XML 抹标签后的文字逐字相同；
       ② 夹注的条数、插图的张数须与 XML 相同。"""
    out, figs, paren = [], 0, 0
    for text in files:
        for line in text.split('\n'):
            if line.startswith('! '):
                figs += 1
                continue
            t = re.sub(r'^(#{2,3}|[~>|\-]) ', '', line)
            paren += t.count('（')
            out.append(t)
    got, want = squash(''.join(out)), squash(raw_text(xml, bk.gaiji))
    if got != want:
        i = next((i for i, (a, b) in enumerate(zip(got, want)) if a != b), min(len(got), len(want)))
        raise SystemExit(f'{cb} 逐字校验失败，第 {i} 字起：\n  源  …{want[max(0, i-20):i+20]}…\n  写出…{got[max(0, i-20):i+20]}…')
    body = xml[xml.index('<body'):xml.index('</body>')]
    n_note, n_fig = body.count('<note place="inline"'), body.count('<figure')
    if paren != n_note + re.sub(r'<[^>]+>', '', body).count('（') or figs != n_fig:
        raise SystemExit(f'{cb} 夹注或插图数目不符：{paren}/{n_note}，{figs}/{n_fig}')
    return len(want), n_note, n_fig


def rejoin(text: str) -> str:
    """《教观纲宗》的总图在原书版面上插在一句话中间（「兼說別｜〔图〕｜教。約化儀名頓。」）。
    网页上把这句接回一段，图挪到这段之后；字与次序之外什么都不动。"""
    a = '正說圓教，兼說別\n'
    fig = '## 五時八教權實總圖\n! T46p0937_01\n'
    b = '教。約化儀名頓。\n'
    if text.count(a + fig + b) != 1:
        raise SystemExit('《教觀綱宗》总图处与预期不符，请核对')
    return text.replace(a + fig + b, a[:-1] + b + fig)


def chapters(bk: Book, juans: int):
    """按卷切章 → [(章名, 卷, [行])]"""
    opens = bk.opens
    cuts = []
    first = opens[0][0]
    if first > 0:
        cuts.append((0, '卷首', None))
    for at, n, name in opens:
        j = int(re.match(r'\d+', n)[0])
        title = name or (f'卷{zh_num(j)}' if juans > 1 else '全一卷')
        cuts.append((at, title, j))
    # 卷末：最后一次卷终之后，若是另起标题的后序、跋、附文，单成一章
    end = bk.last_close
    if end is not None and end < len(bk.lines):
        cuts.append((end, '卷末', None))
    out = []
    for i, (at, title, j) in enumerate(cuts):
        to = cuts[i + 1][0] if i + 1 < len(cuts) else len(bk.lines)
        rows = bk.lines[at:to]
        # 《宗论》分卷再分篇类，卷名之后带上篇类（愿文、法语、答问……）；卷首卷末带上所收篇名
        tops = [n for p, lv, n in bk.mulu if at <= p < to and lv == 1]
        if j is None or '之' in title:
            tops = list(dict.fromkeys(tops))
            if j is None and len(tops) > 4:
                tops = tops[:3] + ['等']
                title += '\u3000' + '、'.join(tops[:-1]) + tops[-1]
            elif tops:
                title += '\u3000' + '、'.join(tops)
        out.append((title, j, rows))
    return out


def simplify(s: str) -> str:
    """繁→简只用在搜索用的章名上，正文一字不转"""
    js = (ROOT / 'public' / 'js' / 'zh-t.js').read_text('utf-8')
    a, b = (re.search(rf'T2S_{k} = "(.*?)"', js)[1] for k in ('FROM', 'TO'))
    return s.translate({ord(x): y for x, y in zip(a, b)})


def build(write_dir: Path | None = None, verbose=True):
    """→ library.json 用的各部条目。write_dir 为 None 时只校验。"""
    series = []
    total = 0
    for sid, cb, canon, simp, juans in BOOKS:
        raw = fetch(cb)
        xml = raw.decode('utf-8')
        root = ET.fromstring(raw)
        head = root.find(T + 'teiHeader')
        bk = Book(root)
        title = next(t.text.strip() for t in head.iter(T + 'title') if t.get('level') == 'm')
        if len({j for *_, j in [(0, int(re.match(r'\d+', n)[0])) for _, n, _ in bk.opens]}) != juans:
            raise SystemExit(f'{cb} 卷数不符：{[n for _, n, _ in bk.opens]}')
        chs = chapters(bk, juans)
        files, index = [], []
        for n, (name, j, rows) in enumerate(chs, 1):
            text = '\n'.join((k + ' ' if k else '') + t for k, t in rows)
            files.append(text)
            c = {'n': n, 'title': name, 'path': f'{sid}/{n:02d}.txt',
                 'chars': sum(len(re.sub(r'\s', '', t)) for k, t in rows if k != '!')}
            if j:
                c['juan'] = j
            ts = simplify(name)
            if ts != name:
                c['ts'] = ts
            index.append(c)
        chars, notes, figs = verify(cb, xml, bk, files)
        if cb == 'T46n1939':
            files[0] = rejoin(files[0])
        total += chars
        for k, t in bk.lines:
            if k == '!' and not (IMG_DIR / f'{t}.webp').exists():
                raise SystemExit(f'缺插图 public/img/oy/{t}.webp')
        punct = head.find(f'.//{T}punctuation')
        proj = next(p for p in head.iter(T + 'p') if p.get(X + 'lang') == 'zh-Hant')
        series.append({
            'id': sid, 'num': 100 + int(sid[2:]), 'title': title, 'ts': simp, 'lib': LIB,
            'count': len(index), 'juans': juans,
            'src': {
                'cb': cb, 'canon': canon, 'author': head.find(f'.//{T}author').text.strip(),
                'ver': VERSION, 'rev': head.find(f'.//{T}publicationStmt/{T}date').text.strip()[:10],
                'punct': punct.get('resp'), 'by': proj.text.strip(),
                'gaiji': [[a, b] for a, b in sorted(bk.used.items())],
            },
            'chapters': index,
            **({'hidden': True} if sid in HIDDEN else {}),
        })
        if write_dir:
            d = write_dir / sid
            d.mkdir(parents=True, exist_ok=True)
            for old in d.glob('*.txt'):
                old.unlink()
            for c, text in zip(index, files):
                (write_dir / c['path']).write_text(text, 'utf-8')
            (d / 'index.json').unlink(missing_ok=True)
            if sid in HIDDEN:
                (d / 'index.json').write_text(json.dumps(series[-1], ensure_ascii=False, indent=1), 'utf-8')
        if verbose:
            print(f'  {sid} {cb} {title}：{juans} 卷 {len(index)} 章，{chars} 字逐字相符，夹注 {notes}，插图 {figs}，代字 {len(bk.used)} 种')
    if verbose:
        print(f'  共 {len(series)} 部 {sum(s["count"] for s in series)} 章 {total} 字')
    return series


PUNCT = {'AI': 'AI 自动标点初稿（古籍酷），未经逐句校订，仅供参考', 'orig': '依原书句读，未加新式标点', 'CBETA': '新式标点'}


def source_page(series: list):
    """出处与版权页：CBETA 要求成品附上版权说明与版本资讯，集中写在这一页，各章末尾都链过来"""
    from html import escape as e
    rows = []
    for s in series:
        c = s['src']
        g = ''
        if c['gaiji']:
            g = ('<p>缺字：' + '；'.join(f'{e(a)} 作「{e(b)}」' if a != b else f'{e(a)} 无通用字，照写组字式' for a, b in c['gaiji']) + '。</p>')
        rows.append(f'''<section id="{s['id']}">
<h3 lang="zh-Hant"><a href="/wkseries/{s['id']}">{e(s['title'])}</a></h3>
<p><span lang="zh-Hant">{e(c['author'])}</span>。{s['juans']} 卷。底本：{e(c['canon'])}，CBETA 编号 {e(c['cb'])}，{e(c['ver'])}（档案修订 {e(c['rev'])}）。</p>
<p>CBETA 注明的资料来源：<span lang="zh-Hant">{e(c['by'])}</span>。标点：{PUNCT[c['punct']]}。</p>
{g}</section>''')
    html = f'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>蕅益大师文库 · 出处与版权 · 佛乐</title>
<meta name="description" content="佛乐「蕅益大师文库」各书的底本、CBETA 编号、版本、授权与文字处理说明。">
<link rel="canonical" href="https://foyue.org/ouyi-source.html">
<link rel="stylesheet" href="/fonts/ouyi.css">
<!-- 由 scripts/build_ouyi.py 生成，勿手改 -->
<style>:root{{color-scheme:light dark}}body{{margin:0;padding:24px 18px 64px;font-family:-apple-system,"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif,"FY Rare";font-size:17px;line-height:1.85;color:#342821;background:#faf5ec}}main{{max-width:720px;margin:0 auto}}h1{{font-size:24px;margin:10px 0}}h2{{font-size:20px;margin:32px 0 8px}}h3{{font-size:18px;margin:22px 0 4px}}p,li{{margin:8px 0;overflow-wrap:anywhere}}a{{color:#266852}}.home-cta{{display:inline-block;padding:10px 0;text-decoration:none}}section{{border-top:1px solid #0002;scroll-margin-top:12px}}@media(prefers-color-scheme:dark){{body{{color:#f0e4d2;background:#1f1a17}}a{{color:#7cc4a0}}section{{border-color:#fff2}}}}</style>
</head>
<body>
<main>
<p><a class="home-cta" href="/#wenku/ouyi">‹ 返回蕅益大师文库</a></p>
<h1>蕅益大师文库 · 出处与版权</h1>
<h2>原文与电子文本</h2>
<p>蕅益智旭大师（1599–1655）的著作早已进入公有领域。本站所用的电子文本，由财团法人佛教电子佛典基金会（CBETA，中华电子佛典协会）输入、校对、标点，取自其公开的 XML P5 档案 <a href="https://github.com/cbeta-org/xml-p5" rel="noopener">cbeta-org/xml-p5</a>，版本 {VERSION}（commit {COMMIT[:7]}），本站取用日期 {FETCHED}。</p>
<p>大正藏、卍续藏、嘉兴藏、大藏经补编四种底本，都列在 CBETA 版权宣告的「类别 A：随本站以创用 CC 条款共同开放之文献」。</p>
<h2>授权</h2>
<ul>
<li>电子文本依 <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans" rel="noopener license">知识共享 署名-非商业性使用-相同方式共享 4.0（CC BY-NC-SA 4.0）</a> 授权使用；本站为排版所加的章节划分与格式，同样依此授权释出。</li>
<li>只限个人或团体非营利使用，不得贩售。转载请保留本说明与版本信息，并以不改变实质内容为原则。</li>
<li>CBETA 版权宣告全文：<a href="https://www.cbeta.org/copyright" rel="noopener">www.cbeta.org/copyright</a>。文字若有疑问，请以 CBETA 与原书为准；发现错误，可向 CBETA 反映，也请告诉我们（lebang001@qq.com）。</li>
</ul>
<h2>本站怎样处理文字</h2>
<ul>
<li>正文保留繁体原文，没有改字、没有转成简体，也没有另加标点。每部书都与 CBETA 的 XML 逐字比对，全部相符。</li>
<li>按原书分卷成章。《灵峰宗论》每卷再依原书「之一」「之二」分开。卷首的序与目次、卷末的跋文另成一章。</li>
<li>CBETA 校订过的字，以校订后的字为准；校勘记没有收录，可到 CBETA 查看。</li>
<li>夹注放在（）里，字小一号。所注的经论原文，左边加一道竖线。「□」是原书字迹不明之处。</li>
<li>《教观纲宗》的总图原来插在一句话中间，本站移到该段之后。</li>
<li>字库里没有的字，用 CBETA 所给的通用字代替；没有通用字的，写成组字式，例如 [勝-力+天] 是把「勝」字的「力」换成「天」。每部书用到的，都列在下面。</li>
</ul>
<h2>各书底本</h2>
{chr(10).join(rows)}
</main>
</body>
</html>
'''
    (ROOT / 'public' / 'ouyi-source.html').write_text(html, 'utf-8')


def merge(series: list):
    lib = json.loads(OUT_INDEX.read_text('utf-8'))
    lib['series'] = [s for s in lib['series'] if s.get('lib') != LIB] + series
    lib['ouyiAt'] = FETCHED
    OUT_INDEX.write_text(json.dumps(lib, ensure_ascii=False, indent=1), 'utf-8')


if __name__ == '__main__':
    check = '--check' in sys.argv
    s = [x for x in build(None if check else OUT_TEXT) if not x.get('hidden')]
    if not check:
        merge(s)
        source_page(s)
        print('✓ 已写入 public/text/oy*/ 与 public/library.json')
