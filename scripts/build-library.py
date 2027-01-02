#!/usr/bin/env python3
# 文库构建管线：把「大安法师（讲法集）TXT」的混合格式文本（docx/doc/GBK-txt）
# 统一转为 UTF-8 纯文本，输出到 public/text/，并生成目录索引 public/library.json
#
# 经典原文（《净土五经》）由 build_sutra 模块在本管线内一并构建 —— 必须走同一个
# 入口，因为下面会 rmtree(public/text) 全量重建，另跑一个脚本产出的文本会被抹掉。
# 经文与讲记的处理规则不同（前者逐字保真、不做任何规整），故分在两个文件里。
#
# 依赖 macOS 自带 textutil（doc/docx 转换）；经典原文一路只用标准库
# 运行：python3 scripts/build-library.py

import json, os, re, subprocess, sys, unicodedata
from pathlib import Path

import build_sutra   # 同目录模块：经典原文（净土五经）
import build_daan_books   # 同目录模块：大安法师著述七种（校对定版，s39–s45）

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / '大安法师（讲法集）TXT'
OUT_TEXT = ROOT / 'public' / 'text'
OUT_INDEX = ROOT / 'public' / 'library.json'

SKIP_NAMES = {'.DS_Store', '问答来源.docx'}


def read_any(path: Path) -> str | None:
    """按格式读取为 UTF-8 文本；失败返回 None"""
    suf = path.suffix.lower()
    if suf in ('.docx', '.doc'):
        r = subprocess.run(['textutil', '-convert', 'txt', '-stdout', str(path)],
                           capture_output=True, timeout=120)
        if r.returncode != 0 or not r.stdout:
            return None
        return r.stdout.decode('utf-8', 'ignore')
    if suf == '.txt':
        raw = path.read_bytes()
        for enc in ('utf-8-sig', 'utf-8', 'gb18030', 'big5'):
            try:
                return raw.decode(enc)
            except UnicodeDecodeError:
                continue
        return raw.decode('gb18030', 'ignore')
    return None


def clean_text(t: str) -> str:
    """规整化：统一换行、去页码残渣、去多余空行"""
    t = t.replace('\r\n', '\n').replace('\r', '\n')
    t = unicodedata.normalize('NFC', t)
    lines = []
    for line in t.split('\n'):
        s = line.strip()
        if re.fullmatch(r'\d{1,3}', s):  # 独行页码
            continue
        lines.append(s)
    # 折叠 3+ 连续空行
    out, blank = [], 0
    for s in lines:
        if not s:
            blank += 1
            if blank > 1:
                continue
        else:
            blank = 0
        out.append(s)
    return '\n'.join(out).strip()


def ep_num(name: str):
    m = re.search(r'第\s*(\d+)\s*[讲集辑首]', name)
    return int(m.group(1)) if m else None


series_index = []
qa_index = []
warnings = []
written = 0

# 蕅益大师文库（oy*）、经论文库（jl*）由 build_ouyi.py、build_jinglun.py 单独构建，源头是 CBETA，
# 这里不重建也不抹掉，末尾原样并回目录
if OUT_TEXT.exists():
    import shutil
    for d in OUT_TEXT.iterdir():
        if not (d.is_dir() and d.name.startswith(('oy', 'jl'))):
            shutil.rmtree(d) if d.is_dir() else d.unlink()
OUT_TEXT.mkdir(parents=True, exist_ok=True)
old_lib = json.loads(OUT_INDEX.read_text('utf-8')) if OUT_INDEX.exists() else {}
ouyi = [s for s in old_lib.get('series', []) if s.get('lib')]

# ---- 讲法系列（编号文件夹）----
for d in sorted(SRC.iterdir()):
    if not d.is_dir():
        continue
    m = re.match(r'^(\d+)\s+(.+?)\s+\d+[讲辑]$', d.name) or re.match(r'^(\d+)\s+(.+)$', d.name)
    if not m:
        continue  # 800问 等另行处理
    if d.name == '大安法师800问':
        continue
    num, title = int(m.group(1)), m.group(2).strip()
    sid = f's{num:02d}'
    chapters = []
    files = [f for f in sorted(d.iterdir())
             if f.is_file() and f.name not in SKIP_NAMES
             and not f.name.startswith('~$') and not f.name.endswith('.downloading')]
    # 同名 txt/doc 并存时优先 txt（仅按完整文件名去重，不能按讲次去重——
    # 如《无量寿经要义》分卷上/卷下，各有 第01讲，讲次号会重复）
    by_stem = {}
    for f in files:
        stem = f.stem
        if stem not in by_stem or f.suffix.lower() == '.txt':
            by_stem[stem] = f

    def natural_key(stem):
        # 数字零填充做自然排序（"第2讲" < "第10讲"；"卷上" < "卷下" 恰合码点序）
        return re.sub(r'\d+', lambda m: m.group(0).zfill(4), stem)

    ordered = sorted(by_stem.items(), key=lambda kv: natural_key(kv[0]))
    for k, f in ordered:
        text = read_any(f)
        if not text or len(text.strip()) < 50:
            warnings.append(f'转换失败或过短: {f.relative_to(SRC)}')
            continue
        text = clean_text(text)
        n = len(chapters) + 1
        rel = f'{sid}/{n:02d}.txt'
        (OUT_TEXT / sid).mkdir(exist_ok=True)
        (OUT_TEXT / sid / f'{n:02d}.txt').write_text(text, 'utf-8')
        ctitle = f.stem
        ctitle = re.sub(r'^\d+[\s.、]*', '', ctitle)  # 去前缀序号
        chapters.append({'n': n, 'title': ctitle, 'path': rel, 'chars': len(text)})
        written += 1
    if chapters:
        series_index.append({
            'id': sid, 'num': num, 'title': title,
            'count': len(chapters), 'chapters': chapters,
        })
    else:
        warnings.append(f'系列无有效文本: {d.name}')

# ---- 大安法师著述七种（校对定版 txt，逐字保真，见 build_daan_books.py）----
books = build_daan_books.build(OUT_TEXT)
series_index.extend(books)
written += sum(b['count'] for b in books)

# ---- 单篇开示（散落根目录的 txt）----
loose = []
for f in sorted(SRC.iterdir()):
    if f.is_file() and f.suffix.lower() == '.txt' and f.name not in SKIP_NAMES:
        text = read_any(f)
        if not text or len(text.strip()) < 50:
            warnings.append(f'单篇转换失败: {f.name}')
            continue
        text = clean_text(text)
        n = len(loose) + 1
        rel = f'loose/{n:02d}.txt'
        (OUT_TEXT / 'loose').mkdir(exist_ok=True)
        (OUT_TEXT / 'loose' / f'{n:02d}.txt').write_text(text, 'utf-8')
        title = re.sub(r'^大安法师[:：]\s*', '', f.stem)
        loose.append({'n': n, 'title': title, 'path': rel, 'chars': len(text)})
        written += 1
if loose:
    series_index.append({'id': 'loose', 'num': 99, 'title': '单篇开示', 'count': len(loose), 'chapters': loose})

# ---- 经典原文：《净土五经》（印光大师校订本）----
# 列于卷首：其余各部都是围绕这几部经的讲记与开示，经为所依。
# build_sutra 内含逐字保真校验，一旦源文与写出有出入会直接中止构建。
sutra = build_sutra.build(OUT_TEXT)
if sutra:
    series_index.insert(0, sutra)
    written += sutra['count']

# ---- 大安法师800问 ----
qa_dir = SRC / '大安法师800问'
(OUT_TEXT / 'qa').mkdir(exist_ok=True)
qa_files = []
for sub in sorted(qa_dir.iterdir()):
    if sub.is_dir():
        for f in sorted(sub.iterdir()):
            if (f.is_file() and f.name not in SKIP_NAMES and not f.name.startswith('~$')
                    and not f.name.endswith('.downloading')):
                qa_files.append(f)

seen_titles = set()
for f in qa_files:
    stem = f.stem
    m = re.match(r'^(\d+)\s*(.*)$', stem)
    num = int(m.group(1)) if m else None
    title = (m.group(2) if m else stem).strip() or stem
    norm = re.sub(r'[\s？?。．.，,！!“”"\'（）()]', '', title)
    if norm in seen_titles:
        continue  # 跨文件夹重复问题去重
    text = read_any(f)
    if not text or len(text.strip()) < 30:
        warnings.append(f'800问转换失败: {f.relative_to(SRC)}')
        continue
    text = clean_text(text)
    seen_titles.add(norm)
    qid = len(qa_index) + 1
    rel = f'qa/{qid:03d}.txt'
    (OUT_TEXT / 'qa' / f'{qid:03d}.txt').write_text(text, 'utf-8')
    qa_index.append({'n': qid, 'title': title, 'path': rel})
    written += 1

library = {
    'generatedAt': __import__('datetime').date.today().isoformat(),
    'seriesCount': len(series_index),
    'chapterCount': sum(s['count'] for s in series_index),
    'qaCount': len(qa_index),
    'series': series_index + ouyi,   # 上面三个数目只算大安法师文库，蕅益大师文库与经论文库另计
    'qa': qa_index,
}
for k in ('ouyiAt', 'jinglunAt'):
    if old_lib.get(k):
        library[k] = old_lib[k]
OUT_INDEX.write_text(json.dumps(library, ensure_ascii=False, indent=1), 'utf-8')

total_mb = sum(f.stat().st_size for f in OUT_TEXT.rglob('*.txt')) / 1e6
print(f'✓ 文库构建完成：{len(series_index)} 个系列 / {library["chapterCount"]} 章 + 问答 {len(qa_index)} 条，'
      f'共写出 {written} 个文件（{total_mb:.1f} MB）')
if warnings:
    print(f'\n⚠ 警告 {len(warnings)} 条：')
    for w in warnings[:30]:
        print('  ' + w)
