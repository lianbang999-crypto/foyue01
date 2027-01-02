#!/usr/bin/env python3
"""繁体原文两个文库的补字切片：
  python3 scripts/build-ouyi-font.py            蕅益大师文库 → public/fonts/ouyi/ 与 public/fonts/ouyi.css
  python3 scripts/build-ouyi-font.py jinglun    经论文库     → public/fonts/jinglun/ 与 public/fonts/jinglun.css
      （只切蕅益那一份也没有的字；读经论文库时两张表都挂。这样添经论新书，不必让读蕅益大师文库的人重下字体）

全站的文楷切片（build-font-subset.py）按简体语料切，蕅益大师文库是繁体原文，有几百个字不在其中。
重切全站会让所有读者重新下载字体，故只把缺的字另切几片，且只在打开蕅益大师文库时才挂上这张表：
  · 文楷里有、站内切片没收的字：接在同一字族名下，补成「wk-oy-*」
  · 文楷里也没有的僻字（多在 Unicode 扩展 B 以后，手机多半显示成方框）：取自花园明朝，字族名 FY Rare，
    排在各主题正文字体之后兜底

依赖：pip install fonttools brotli
源字体：.fontsrc/LXGWWenKaiGBScreen.ttf（build-font-subset.py 会自动下载）
        .fontsrc/HanaMinB.ttf（花园明朝，Debian 包 fonts-hanazono 里的那一份）
只有这两个文库收新书时才需重跑；蕅益那一份重跑之后，经论那一份也要跟着重跑。
"""
import hashlib
import importlib.util
import json
import re
import shutil
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('fs', ROOT / 'scripts' / 'build-font-subset.py')
fs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fs)

JL = sys.argv[1:] == ['jinglun']
NAME, LIB, WHO = ('jinglun', 'jl', '经论文库') if JL else ('ouyi', 'oy', '蕅益大师文库')
OUT = ROOT / 'public' / 'fonts' / NAME
CSS = ROOT / 'public' / 'fonts' / f'{NAME}.css'
RARE = ROOT / '.fontsrc' / 'HanaMinB.ttf'


def covered() -> set:
    cov = set()
    css = fs.OUT_CSS.read_text('utf-8')
    if JL:
        css += (ROOT / 'public' / 'fonts' / 'ouyi.css').read_text('utf-8')
    for r in re.findall(r'unicode-range:([^}]*)}', css):
        for a in r.split(','):
            lo, _, hi = a[2:].partition('-')
            cov.update(range(int(lo, 16), int(hi or lo, 16) + 1))
    return cov


def main():
    from fontTools.ttLib import TTFont
    fs.ensure_source()
    lib = json.loads((ROOT / 'public' / 'library.json').read_text('utf-8'))
    freq = Counter()
    hidden = [json.loads(p.read_text('utf-8')) for p in sorted((ROOT / 'public' / 'text').glob(f'{LIB}*/index.json'))]
    for s in lib['series'] + hidden:
        if s.get('lib') != LIB:
            continue
        freq.update(json.dumps(s, ensure_ascii=False))
        for c in s['chapters']:
            freq.update((ROOT / 'public' / 'text' / c['path']).read_text('utf-8'))
    have = covered()
    need = [ch for ch, _ in sorted(freq.items(), key=lambda x: (-x[1], x[0])) if ord(ch) > 0x7F and ord(ch) not in have and not ch.isspace()]
    wk = set(TTFont(fs.SRC).getBestCmap())
    hana = set(TTFont(RARE).getBestCmap())
    a = [ch for ch in need if ord(ch) in wk]
    b = [ch for ch in need if ord(ch) not in wk]
    lost = [ch for ch in b if ord(ch) not in hana]
    if lost:
        raise SystemExit(f'两种字体都没有这些字，读者会看到方框：{"".join(lost)}')
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    blocks = []

    def cut(src, chars, name, family):
        tmp = OUT / f'{name}.woff2'
        fs.subset(src, tmp, ''.join(chars), 'woff2')
        h = hashlib.sha1(tmp.read_bytes()).hexdigest()[:8]
        dest = OUT / f'{name}-{h}.woff2'
        tmp.rename(dest)
        blocks.append(f"@font-face{{font-family:'{family}';font-style:normal;font-weight:400;font-display:swap;"
                      f"src:url(/fonts/{NAME}/{dest.name}) format('woff2');unicode-range:{fs.unicode_range(''.join(chars))}}}")

    for i in range(0, len(a), fs.TAIL_SIZE):
        cut(fs.SRC, a[i:i + fs.TAIL_SIZE], f'wk-{LIB}-{i // fs.TAIL_SIZE:02d}', fs.FAMILY)
    if b:
        cut(RARE, b, 'rare', 'FY Rare')
    CSS.write_text(f'/* {WHO}补字：霞鹜文楷 GB Screen（SIL OFL 1.1）与花园明朝（Hanazono Font License）。\n'
                   f'   scripts/build-ouyi-font.py 生成，勿手改；只在打开{WHO}时加载。 */\n' + '\n'.join(blocks) + '\n', 'utf-8')
    shutil.copy(ROOT / 'scripts' / 'OFL-wenkai.txt', OUT / 'OFL.txt')
    (OUT / 'HANAZONO.txt').write_text(
        'rare-*.woff2 is a subset of HanaMinB (Hanazono Mincho), Copyright 2008-2017 GlyphWiki Project.\n\n'
        'Hanazono Font License\nThis font is a free software.\nUnlimited permission is granted to use, copy, and distribute it, with\n'
        'or without modification, either commercially and noncommercially.\nTHIS FONT IS PROVIDED "AS IS" WITHOUT WARRANTY.\n', 'utf-8')
    size = sum(f.stat().st_size for f in OUT.glob('*.woff2'))
    print(f'补字 {len(a)}（文楷）+ {len(b)}（花园明朝：{"".join(b)}），{len(blocks)} 片 {size / 1024:.0f}KB')


if __name__ == '__main__':
    main()
