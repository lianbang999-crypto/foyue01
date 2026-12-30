#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全站插画（2026-12-30 换图）：由四张原画裁出网页要用的各种大小。

  丹 brand/situ/dan.webp    丹霞行鹿   朱红地 · 跃鹿、日、群山、河
  月 brand/situ/yue.webp    月下鹿眠   深蓝地 · 卧鹿、月、枝上鸟
  川 brand/situ/chuan.webp  青川双岸   纸色地 · 青绿河、彩山、小鹿
  莲 brand/situ/lian.webp   一池白莲   墨绿地 · 白莲、莲叶

原画上半幅有题字（繁体标题、诗句、「莲宝」款），站上是简体、品牌是佛乐，所以只取画面不取字：
题字处用同一张画的底色纹理盖平。画面本身不改；横幅比原画宽的地方，用原画边上的山、岸、水接出去。

产出在 public/img/art/（WebP）。图片缓存很长（见 public/_headers），改图请换文件名。
用法：python3 scripts/build-art.py      依赖：pillow numpy opencv-python-headless
"""
import os
import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public/img/art')
os.makedirs(OUT, exist_ok=True)


def load(n):
    return np.asarray(Image.open(f'{ROOT}/brand/situ/{n}.webp').convert('RGB')).copy()


def mirror(tile, h, w):
    """把一小块底纹来回翻折，铺满 h×w"""
    th, tw = tile.shape[:2]
    yi = np.abs((np.arange(h) + th) % (2 * th) - th).clip(0, th - 1)
    xi = np.abs((np.arange(w) + tw) % (2 * tw) - tw).clip(0, tw - 1)
    return tile[yi][:, xi]


def blend(base, top, mask):
    m = mask[..., None].astype(np.float32)
    return np.rint(base * (1 - m) + top * m).astype(np.uint8)


def soft(poly, h, w, r=2):
    """多边形选区，边缘略羽化"""
    m = Image.new('L', (w, h), 0)
    ImageDraw.Draw(m).polygon(poly, fill=255)
    return cv2.GaussianBlur(np.asarray(m, np.float32) / 255, (0, 0), r)


def erase_rect(im, box, tex):
    x0, y0, x1, y1 = box
    h, w = im.shape[:2]
    m = soft([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], h, w, 6)
    return blend(im, mirror(tex, h, w), m)


def join(a, b, f=24):
    """左右两块相接：末尾 f 像素叠化，免得有一道缝。b 的头 f 列与 a 的末 f 列重叠"""
    k = np.linspace(0, 1, f)[None, :, None]
    mid = np.rint(a[:, -f:] * (1 - k) + b[:, :f] * k).astype(np.uint8)
    return np.concatenate([a[:, :-f], mid, b[:, f:]], 1)


def save(name, arr, size=None, q=78):
    im = arr if isinstance(arr, Image.Image) else Image.fromarray(arr)
    if size:
        im = im.resize(size, Image.LANCZOS)
    p = f'{OUT}/{name}.webp'
    im.save(p, quality=q, method=6)
    print(f'{name:14s} {im.size[0]}x{im.size[1]}  {os.path.getsize(p) / 1024:.0f} KB')


def crop(im, x0, y0, x1, y1):
    return im[y0:y1, x0:x1]


# —— 去题字 ——
dan, yue, chuan, lian = map(load, ('dan', 'yue', 'chuan', 'lian'))
T_dan, T_yue, T_lian = dan[190:290, 20:200], yue[860:1000, 40:360], lian[640:860, 20:420]
dan = erase_rect(dan, (180, 120, 850, 640), T_dan)
yue = erase_rect(yue, (320, 120, 680, 850), T_yue)
lian = erase_rect(lian, (410, 120, 810, 705), T_lian)
chuan = erase_rect(chuan, (240, 195, 800, 715), chuan[722:812, 240:800])


# —— 丹霞行鹿：左边从青山顶对折接出一段群山，右边从墨山顶对折收住 ——
#    （接出的部分把山以上的鹿蹄抹成底色，免得成双）
def dan_wide(e=560, ax=54, bx=1009, r=70):
    h = dan.shape[0]
    L = dan[:, ax:ax + e].copy()
    pts = [(40, 0), (40, 1110), (72, 1110), (97, 1198), (126, 1221), (240, 1221), (250, 1262), (555, 1262), (586, 1222), (640, 1222), (640, 0)]
    L = blend(L, mirror(T_dan, h, e), soft([(x - ax, y) for x, y in pts], h, e, 1))
    R = dan[:, bx - r:bx].copy()
    pts = [(900, 0), (900, 1250), (948, 1250), (978, 1196), (1000, 1160), (1040, 1160), (1040, 0)]
    R = blend(R, mirror(T_dan, h, r), soft([(x - bx + r, y) for x, y in pts], h, r, 1))
    return np.concatenate([L[:, ::-1], dan[:, ax:bx], R[:, ::-1]], 1)      # 宽 560+955+70 = 1585；原画 x=0 在 506


# —— 月下鹿眠：向右接出湖岸与远山 ——
def yue_wide():
    h = yue.shape[0]

    def sky(src, y):
        w = src.shape[1]
        return blend(src, mirror(T_yue, h, w), soft([(-9, 0), (w + 9, 0), (w + 9, y), (-9, y)], h, w, 1))
    r = sky(yue[:, 964:].copy(), 1286)                       # 墨山对折，止于青山顶
    g = yue[:, 290:386].copy()                               # 青山的另一面坡：略拉高，与左半同高
    up = cv2.resize(g[1320:1404], (96, 112), interpolation=cv2.INTER_CUBIC)
    g = sky(g, 1286)
    g[1292:1404] = up
    g = sky(g, 1290)
    dark = mirror(yue[1350:1385, 985:1015], h, g.shape[1])   # 墨山的山脚接着往下斜，压在青山前面
    g = blend(g, dark, soft([(-9, 1343), (0, 1349), (8, 1367), (20, 1384), (41, 1406), (-9, 1406)], h, g.shape[1], .7))
    t = sky(yue[:, 150:386].copy(), 1266)
    out = np.concatenate([yue, r[:, ::-1]], 1)
    out = join(out, g, 8)
    return np.concatenate([out, t[:, ::-1], t, t[:, ::-1]], 1)


DAN, YUE = dan_wide(), yue_wide()
CHUAN = np.concatenate([chuan, chuan[:, ::-1]], 1)      # 双岸：两岸相对，两只小鹿隔河相望
LIAN = np.concatenate([lian, lian[:, ::-1]], 1)         # 一池：左右对开

# —— 页首横幅 ——
save('home', crop(DAN, 0, 768, 1585, 1447), (1200, 514), 76)
save('live', crop(chuan, 0, 800, 1024, 1247), None, 72)
save('live-w', crop(CHUAN, 0, 800, 2048, 1290), (1700, 407), 72)
save('mine', crop(YUE, 0, 1002, 1456, 1450), (1170, 360), 76)
save('mine-w', crop(YUE, 0, 1002, YUE.shape[1], 1456), None, 74)
save('nianfo', crop(lian, 0, 1015, 1024, 1350), None, 74)
save('nianfo-w', crop(LIAN, 0, 884, 2048, 1436), (1500, 404), 74)


# 电脑首页：四张并排
def four():
    pw, ph, gap = 520, 534, 28
    boxes = [(dan, 84, 766, 748), (yue, 350, 838, 650), (chuan, 0, 806, 640), (lian, 0, 880, 560)]
    W = pw * 4 + gap * 3
    im = Image.new('RGBA', (W, ph), (0, 0, 0, 0))
    for i, (src, x, y, w) in enumerate(boxes):
        hh = min(1536 - y, round(w * ph / pw))
        w = round(hh * pw / ph)
        x = min(x, 1024 - w)
        p = Image.fromarray(crop(src, x, y, x + w, y + hh)).resize((pw, ph), Image.LANCZOS)
        m = Image.new('L', (pw * 2, ph * 2), 0)
        ImageDraw.Draw(m).rounded_rectangle((0, 0, pw * 2 - 1, ph * 2 - 1), 64, fill=255)
        im.paste(p, (i * (pw + gap), 0), m.resize((pw, ph), Image.LANCZOS))
    return im


save('home-w', four(), None, 74)

# —— 播放器封面与鹿头小图 ——
save('player', crop(dan, 74, 774, 834, 1534), (560, 560), 78)
save('thumb', crop(dan, 268, 778, 508, 1018), (150, 150), 80)


# —— 拱窗小插图 ——
def arch(src, x, y, w):
    W, H, S = 480, 560, 3
    h = round(w * H / W)
    p = Image.fromarray(crop(src, x, y, x + w, y + h)).resize((W, H), Image.LANCZOS).convert('RGBA')

    def shape(i):
        m = Image.new('L', (W * S, H * S), 0)
        d = ImageDraw.Draw(m)
        r = (W / 2 - i) * S
        cx, cy = W / 2 * S, W / 2 * S
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=255)
        d.rectangle((i * S, cy, (W - i) * S - 1, (H - i) * S - 1), fill=255)
        return m.resize((W, H), Image.LANCZOS)
    out = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    out.paste((214, 150, 76, 255), (0, 0), shape(0))
    out.paste((250, 246, 238, 255), (0, 0), shape(6))
    out.paste(p, (0, 0), shape(14))
    return out


for name, a in {
    'arch-deer': (dan, 84, 660, 748),        # 跃鹿
    'arch-river': (chuan, 330, 826, 600),    # 青川
    'arch-lotus': (lian, 0, 886, 470),       # 白莲
    'arch-sleep': (yue, 350, 786, 642),      # 卧鹿
    'arch-bud': (lian, 376, 852, 330),       # 莲苞
    'arch-bird': (yue, 0, 992, 372),        # 枝上鸟与月
}.items():
    save(name, arch(*a), None, 78)


# —— 花边：小山一排（取自一池白莲底边）、水纹（取自月下鹿眠） ——
def hills():
    y0, y1 = 1430, 1524
    s = lian[y0:y1].astype(np.int16)
    m = ((s[..., 0] - s[..., 1]) > 14).astype(np.uint8)            # 山是朱、赭、米；叶与水是绿
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(m)
    keep = np.zeros_like(m)
    for i in range(1, n):
        if st[i, 1] + st[i, 3] >= 1512 - y0 and st[i, 4] > 200:
            keep[lab == i] = 1
    keep = cv2.dilate(keep, np.ones((3, 3), np.uint8)).astype(np.float32)
    base = mirror(T_lian, y1 - y0, 1024)
    out = blend(base, lian[y0:y1], cv2.GaussianBlur(keep, (0, 0), .8))
    return np.concatenate([out, out[:, ::-1]], 1)


b = hills()
save('band-hills', b, (round(b.shape[1] * 90 / b.shape[0]), 90), 80)
w = yue[1424:1508]
w = np.concatenate([w, w[:, ::-1]], 1)
save('band-water', w, None, 74)

# —— 分享海报用（只在做海报时才下载） ——
save('poster-dan', crop(DAN, 0, 536, 1585, 1536), None, 76)
save('poster-yue', crop(YUE, 0, 536, YUE.shape[1], 1536), None, 76)
save('poster-chuan', crop(chuan, 0, 536, 1024, 1536), None, 74)
save('poster-lian', crop(lian, 0, 536, 1024, 1536), None, 74)

# —— 莲宝：开头与空状态用一池白莲；朱砂海报用丹霞行鹿抠出来的鹿与群山 ——
save('lianbao', crop(lian, 0, 962, 1024, 1356), None, 74)
save('lianbao-low', crop(lian, 0, 1096, 1024, 1348), None, 74)


def cut(im, top=False):
    """朱红地抠成透明：离底色越远越实；外轮廓以内一律填实（鹿身的花点、描线不穿孔）"""
    g = np.median(T_dan.reshape(-1, 3), 0)
    d = np.abs(im.astype(np.float32) - g).max(-1)
    a = ((d - 22) / 46).clip(0, 1)
    m = cv2.morphologyEx((a > .5).astype(np.uint8), cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    cs, _ = cv2.findContours(m, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    n, lab, st, _ = cv2.connectedComponentsWithStats(m)
    keep = np.isin(lab, [i for i in range(1, n) if st[i, 4] > 900 and not (top and st[i, 1] == 0)])   # top：丢掉从上缘伸进来的鹿腿
    inv = (~keep).astype(np.uint8)                       # 小洞填上，大洞（腿间、河湾）留着
    n, lab, st, _ = cv2.connectedComponentsWithStats(inv, connectivity=4)
    hole = np.isin(lab, [i for i in range(1, n) if st[i, 4] < 260])
    solid = keep | hole
    near = cv2.dilate(solid.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    a = np.where(cv2.erode(solid.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0, 1, np.where(near, a, 0))
    return Image.fromarray(np.dstack([im, np.rint(a * 255).astype(np.uint8)]))


d = crop(dan, 104, 786, 838, 1276).copy()
# 只留鹿：蹄下的山尖抹掉
d = blend(d, mirror(T_dan, *d.shape[:2]), soft([(0, 418), (330, 418), (330, 474), (400, 474), (470, 436), (600, 436), (640, 456), (672, 476), (700, 492), (0, 492)], *d.shape[:2], .6))
deer = cut(d)
save('deer', deer, None, 86)
save('ridge', cut(crop(DAN, 0, 1112, 1585, 1432), True), (1440, 291), 82)
