#!/usr/bin/env python3
"""霞鹜文楷 GB Screen 按站内语料子集化 + 词频分层 → public/fonts/wenkai/ 与 public/fonts/wenkai.css。

九色鹿主题（2026-12 改版）的正文字体。做法照搬同门 wenchao 的 build_font_subset.py：
上游 webfont 按码位每 192 字切一片，与中文行文用字不对，一篇讲记要拉上百片；
这里改为只收站内会渲染的字、按词频排序，头片 1000 字、尾片每 250 字一档，
繁体（本站 zh-t.js 字表）排在简体之后自成连续块，简体读者不会连带下载繁体分片；
另加 GB2312 全字表兜底，莲宝回答、搜索输入里的常用字不掉字。

语料：public/text/**（讲记、经典、问答正文）+ library.json / catalog.json / qa.json
     + public/ 下 html/js/css 的中文文案；
     设了 WENCHAO_DATA（wenchao 仓库的 site/data 目录）时，印光大师文钞正文一并计入。

依赖：pip install fonttools brotli
源字体：LXGWWenKaiGBScreen.ttf（SIL OFL 1.1），放在 .fontsrc/（已 gitignore），缺失时自动下载。
用法：
    WENCHAO_DATA=../wenchao/site/data python3 scripts/build-font-subset.py
只有语料字集变了（文库收新内容、文案大改）才需重跑。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import urllib.request
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PUB = ROOT / "public"
SRC_DIR = ROOT / ".fontsrc"
SRC = SRC_DIR / "LXGWWenKaiGBScreen.ttf"
SRC_URL = "https://github.com/lxgw/LxgwWenKai-Screen/releases/download/v1.522/LXGWWenKaiGBScreen.ttf"
FONT_DIR = PUB / "fonts" / "wenkai"
OUT_CSS = PUB / "fonts" / "wenkai.css"
FAMILY = "LXGW WenKai GB Screen"

HEAD_SIZE = 1000
TAIL_SIZE = 250

CJK_RE = re.compile(r"[㐀-鿿豈-﫿]")
BASE_EXTRA = (
  "".join(chr(c) for c in range(0x20, 0x7F))
  + "".join(chr(c) for c in range(0x2000, 0x206F))
  + "".join(chr(c) for c in range(0x3000, 0x3040))
  + "".join(chr(c) for c in range(0xFE10, 0xFE20))
  + "".join(chr(c) for c in range(0xFF01, 0xFF61))
  + "×÷°±·—…‰′″￥§©"
)


def log(m: str) -> None:
  print(m, flush=True)


def ensure_source() -> None:
  SRC_DIR.mkdir(exist_ok=True)
  if SRC.exists() and SRC.stat().st_size > 1_000_000:
    return
  log("  下载源字体 …")
  req = urllib.request.Request(SRC_URL, headers={"User-Agent": "Mozilla/5.0"})
  with urllib.request.urlopen(req, timeout=600) as r, SRC.open("wb") as f:
    shutil.copyfileobj(r, f)


def collect() -> tuple[Counter, set[str]]:
  freq: Counter = Counter()
  for fp in sorted((PUB / "text").rglob("*.txt")):
    if fp.parent.name.startswith(("oy", "jl")):
      continue   # 蕅益大师文库、经论文库是繁体原文，另有补字切片（build-ouyi-font.py），不搅乱这里的词频分层
    freq.update(ch for ch in fp.read_text(encoding="utf-8", errors="ignore") if CJK_RE.match(ch))
  for name in ("library.json", "catalog.json", "qa.json"):
    src = (PUB / name).read_text(encoding="utf-8")
    if name == "library.json":
      lib = json.loads(src)
      lib["series"] = [s for s in lib["series"] if not s.get("lib")]
      src = json.dumps(lib, ensure_ascii=False)
    freq.update(ch for ch in src if CJK_RE.match(ch))
  wc = os.environ.get("WENCHAO_DATA")
  if wc and Path(wc).is_dir():
    n = 0
    for fp in Path(wc).rglob("*.json"):
      freq.update(ch for ch in fp.read_text(encoding="utf-8") if CJK_RE.match(ch))
      n += 1
    log(f"    计入文钞 {n} 个文件")
  ui: set[str] = set()
  for p in PUB.rglob("*"):
    if not p.is_file() or p.suffix not in (".html", ".js", ".css", ".webmanifest"):
      continue
    if p.name in ("zh-t.js", "qrcode.js") or "text" in p.parts or "fonts" in p.parts:
      continue
    ui.update(ch for ch in p.read_text(encoding="utf-8", errors="ignore") if CJK_RE.match(ch))
  return freq, ui


def trad_map() -> dict[str, str]:
  src = (PUB / "js" / "zh-t.js").read_text(encoding="utf-8")
  a = re.search(r'S2T_FROM = "(.*?)"', src).group(1)
  b = re.search(r'S2T_TO = "(.*?)"', src).group(1)
  return dict(zip(a, b))


def gb2312() -> set[str]:
  out = set()
  for hi in range(0xA1, 0xF8):
    for lo in range(0xA1, 0xFF):
      try:
        ch = bytes([hi, lo]).decode("gb2312")
      except UnicodeDecodeError:
        continue
      if CJK_RE.match(ch):
        out.add(ch)
  return out


def unicode_range(text: str) -> str:
  cps = sorted({ord(c) for c in text})
  parts, start, prev = [], cps[0], cps[0]
  for cp in cps[1:]:
    if cp == prev + 1:
      prev = cp
      continue
    parts.append(f"U+{start:X}" if start == prev else f"U+{start:X}-{prev:X}")
    start = prev = cp
  parts.append(f"U+{start:X}" if start == prev else f"U+{start:X}-{prev:X}")
  return ",".join(parts)


def subset(src: Path, dest: Path, text: str, flavor: str | None = None) -> None:
  from fontTools import subset as ft
  args = [str(src), f"--text={text}", f"--output-file={dest}", "--layout-features=",
          "--no-hinting", "--desubroutinize", "--drop-tables+=DSIG",
          "--name-IDs=1,2,3,4,6", "--notdef-outline"]
  if flavor:
    args.append(f"--flavor={flavor}")
  ft.main(args)


def main() -> None:
  log("==> 1/4 源字体")
  ensure_source()
  log("==> 2/4 收集字集")
  freq, ui = collect()
  simp = [ch for ch, _ in freq.most_common()]
  seen = set(simp)
  tm = trad_map()
  trad = []
  for ch in simp:
    t = tm.get(ch)
    if t and t not in seen and CJK_RE.match(t):
      seen.add(t)
      trad.append(t)
  rest = sorted((ui | gb2312()) - seen)
  order = simp + trad + rest
  tiers = ["".join(order[:HEAD_SIZE])] + ["".join(order[i:i + TAIL_SIZE]) for i in range(HEAD_SIZE, len(order), TAIL_SIZE)]
  total = sum(freq.values())
  cov = sum(c for _, c in freq.most_common(HEAD_SIZE)) / total * 100
  log(f"    语料汉字 {len(freq)}，总字集 {len(order)}，{len(tiers)} 片，头片覆盖 {cov:.1f}%")
  log("==> 3/4 子集化")
  base = SRC_DIR / "wenkai-base.ttf"
  subset(SRC, base, "".join(order) + BASE_EXTRA)
  if FONT_DIR.exists():
    shutil.rmtree(FONT_DIR)
  FONT_DIR.mkdir(parents=True)
  blocks = []
  for i, tier in enumerate(tiers):
    text = tier + (BASE_EXTRA if i == 0 else "")
    tmp = FONT_DIR / f"wk-{i:02d}.woff2"
    subset(base, tmp, text, "woff2")
    # 文件名带内容指纹：重跑后字集分层若变了，旧缓存的切片不会配上新的 unicode-range
    h = hashlib.sha1(tmp.read_bytes()).hexdigest()[:8]
    dest = FONT_DIR / f"wk-{i:02d}-{h}.woff2"
    tmp.rename(dest)
    blocks.append("@font-face{"
                  f"font-family:'{FAMILY}';font-style:normal;font-weight:400;font-display:swap;"
                  f"src:local('{FAMILY}'),url(/fonts/wenkai/{dest.name}) format('woff2');"
                  f"unicode-range:{unicode_range(text)}}}")
  size = sum(f.stat().st_size for f in FONT_DIR.glob("*.woff2"))
  log(f"    {len(tiers)} 片共 {size / 1048576:.2f}MB")
  log("==> 4/4 wenkai.css")
  head = ("/* 霞鹜文楷 GB Screen（SIL OFL 1.1）自托管切片。scripts/build-font-subset.py 生成，勿手改。\n"
          "   只在九色鹿主题下被引用：浏览器按 unicode-range 现用现取，纸墨主题一片也不下载。 */\n")
  OUT_CSS.write_text(head + "\n".join(blocks) + "\n", encoding="utf-8")
  lic = Path(__file__).parent / "OFL-wenkai.txt"
  if lic.exists():
    shutil.copy(lic, FONT_DIR / "OFL.txt")
  log(f"    {OUT_CSS.stat().st_size / 1024:.1f}KB")


if __name__ == "__main__":
  main()
