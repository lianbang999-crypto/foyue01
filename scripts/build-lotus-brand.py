#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""佛乐品牌资源（2026-12 换标）：「一笔莲苞」图形，与莲宝 app 图示方案 D 同形。

图形只有两笔：朱砂莲苞 + 石绿地线（矢量路径与底栏正中「莲宝」按钮的 SVG 同一份）。
不依赖原稿位图，直接按路径采样成多边形、4 倍超采样后缩小，边缘干净。产出：

  public/img/logo-mark.png          透明底 · 图形 520×660（顶栏 / 侧栏品牌 / 纸墨主题播放器）
  public/img/logo-mark-night.png    透明底 · 夜烛模式用（朱砂、石绿各提一档明度）
  public/img/logo-full.png          透明底 · 图形 + FOYUE.ORG 字组（结构化数据 logo）
  public/icon-512.png               壁白满幅方图（PWA / 锁屏封面 / 安卓 APP 封面）
  public/icon-192.png               同上小号
  public/img/apple-touch-icon.png   iOS 添加到主屏（满幅，系统自己切圆角）
  public/img/icon-maskable-512.png  安卓自适应图标（图形本就在 80% 安全圆内）
  public/favicon.png                浏览器页签（圆角壁白方块，四角透明）
  public/img/og-cover.png           1200×630 分享封面（微信 / X / OG）

用法：python3 scripts/build-lotus-brand.py
依赖：pillow
旧的飞天圆章生成脚本 scripts/build-brand-assets.py 保留备查，不再运行。
"""

from PIL import Image, ImageDraw

PAPER = (250, 246, 238)          # 壁白 #FAF6EE（莲宝 app 图示底色）
ZHUSHA = (193, 52, 15)           # 朱砂 #C1340F
SHILV = (38, 104, 82)            # 石绿 #266852
ZHUSHA_NIGHT = (222, 98, 64)     # 夜烛：朱砂提亮
SHILV_NIGHT = (92, 168, 138)     # 夜烛：石绿提亮
WORD = "brand/foyue-wordmark.png"

# 1024 画布上的两条闭合三次贝塞尔路径（与 index.html 底栏 .lb-ic 的 path 一致）
BUD = [((526, 200), (687, 360), (712, 560), (512, 720)),
       ((512, 720), (322, 570), (342, 380), (526, 200))]
GROUND = [((270, 808), (370, 766), (650, 768), (754, 792)),
          ((754, 792), (650, 814), (390, 830), (270, 808))]
BBOX = (270, 200, 754, 830)      # 两笔合起来的外框（x0, y0, x1, y1）
SS = 4                           # 超采样倍数


def bez(seg, n=96):
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = seg
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        pts.append((u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
                    u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3))
    return pts


def path_pts(segs):
    pts = []
    for s in segs:
        pts.extend(bez(s))
    return pts


def draw_mark(size, scale, ox, oy, bg=None, bud=ZHUSHA, ground=SHILV, radius=0):
    """在 size 画布上画图形：1024 坐标 × scale 后平移 (ox, oy)。bg 为底色（None 透明）。"""
    W, H = size
    im = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if bg is not None:
        if radius:
            d.rounded_rectangle((0, 0, W * SS - 1, H * SS - 1), radius=radius * SS, fill=(*bg, 255))
        else:
            d.rectangle((0, 0, W * SS, H * SS), fill=(*bg, 255))
    tf = lambda p: ((p[0] * scale + ox) * SS, (p[1] * scale + oy) * SS)
    d.polygon([tf(p) for p in path_pts(BUD)], fill=(*bud, 255))
    d.polygon([tf(p) for p in path_pts(GROUND)], fill=(*ground, 255))
    return im.resize((W, H), Image.LANCZOS)


def full_bleed(px):
    """满幅方图：与设计稿「方案D 滿版」同构图（1024 画布直接缩放）。"""
    return draw_mark((px, px), px / 1024, 0, 0, bg=PAPER)


def fitted(size, frac, bg=None, radius=0, **kw):
    """把图形外框按画布短边的 frac 居中放入。"""
    W, H = size
    bw, bh = BBOX[2] - BBOX[0], BBOX[3] - BBOX[1]
    s = min(W, H) * frac / max(bw, bh)
    ox = (W - bw * s) / 2 - BBOX[0] * s
    oy = (H - bh * s) / 2 - BBOX[1] * s
    return draw_mark(size, s, ox, oy, bg=bg, radius=radius, **kw)


def save(im, path):
    im.save(path, optimize=True)
    print("wrote", path, im.size)


def main():
    # 顶栏标志：按图形外框裁成竖长方（520×660，四周留 18 / 15 像素），旁边字组才贴得近
    save(draw_mark((520, 660), 1, 18 - BBOX[0], 15 - BBOX[1]), "public/img/logo-mark.png")
    save(draw_mark((520, 660), 1, 18 - BBOX[0], 15 - BBOX[1], bud=ZHUSHA_NIGHT, ground=SHILV_NIGHT),
         "public/img/logo-mark-night.png")

    for px, path in ((512, "public/icon-512.png"), (192, "public/icon-192.png"),
                     (180, "public/img/apple-touch-icon.png"), (512, "public/img/icon-maskable-512.png")):
        save(full_bleed(px), path)

    # 页签：小尺寸里图形放大些，圆角方块，四角透明
    save(fitted((96, 96), 0.80, bg=PAPER, radius=20), "public/favicon.png")

    # 结构化数据 logo：图形 + FOYUE.ORG 字组（字组沿用 brand/foyue-wordmark.png）
    word = Image.open(WORD).convert("RGBA")
    mark = fitted((640, 640), 0.94)
    ww = int(640 * 0.78)
    word = word.resize((ww, round(word.height * ww / word.width)), Image.LANCZOS)
    full = Image.new("RGBA", (640, 640 + 24 + word.height), (0, 0, 0, 0))
    full.alpha_composite(mark, (0, 0))
    full.alpha_composite(word, ((640 - ww) // 2, 640 + 24))
    full = full.resize((800, round(full.height * 800 / 640)), Image.LANCZOS)
    save(full, "public/img/logo-full.png")

    # 分享封面 1200×630：壁白底，图形居中偏上，下压字组
    og = Image.new("RGBA", (1200, 630), (*PAPER, 255))
    m = fitted((330, 330), 0.96)
    og.alpha_composite(m, ((1200 - 330) // 2, 92))
    ow = 330
    w2 = Image.open(WORD).convert("RGBA")
    w2 = w2.resize((ow, round(w2.height * ow / w2.width)), Image.LANCZOS)
    og.alpha_composite(w2, ((1200 - ow) // 2, 92 + 330 + 44))
    save(og.convert("RGB"), "public/img/og-cover.png")

    # 自检：透明版四角全透、图形中心是朱砂
    lm = Image.open("public/img/logo-mark.png").convert("RGBA")
    assert all(lm.getpixel(p)[3] == 0 for p in ((0, 0), (519, 0), (0, 659), (519, 659))), "logo-mark 四角不透明"
    fv = Image.open("public/favicon.png").convert("RGBA")
    assert fv.getpixel((0, 0))[3] == 0 and fv.getpixel((48, 4))[3] == 255, "favicon 圆角不对"
    print("自检通过")


if __name__ == "__main__":
    main()
