// 分享海报（2026-12 改版，对齐 foyue新版/海报 四张设计稿）：
// 听经（我正在听 / 我正在读）、直播、念佛回向、摘句（今日一句 · 法布施 · 莲宝问答）。
//
// 版式：上半幅九色鹿长卷插画（自 /img/jsl/scroll.webp 按画面取景，渐隐入壁白纸）→ 内容 →
// 朱砂印「佛乐」+ 站名 + foyue.org + 二维码 → 底边山形带。三种尺寸可换：9:16 / 4:5 / 1:1。
// 画面只取长卷里的鹿、山、车马与人物，不用佛菩萨像（淨土顧問的用法守则）。
//
// 与应用状态无涉：输入一个 payload，输出一张画布（异步：要先等插画与文楷字形到位）。
// 繁简转换由调用方以 p.T 传入 —— 若在此 import 简繁模块，依赖链会绕回 app.js 形成环。

import { $, toast } from './util.js';
import { bjParts } from './station.js';

/* 配色：九色鹿主题浅色（jsl.css）原值。分享落地的聊天窗背景不可控，海报一律用浅底。 */
const POSTER = {
  paper: '#F6EFE4',
  ink: '#2E241B',
  ink2: '#5F5244',
  ink3: '#8A7B69',
  zhusha: '#C1340F',
  zhushaWash: 'rgba(193, 52, 15, 0.10)',
  green: '#266852',
  track: '#E4DACA',
  rule: '#DCCFBB',
  sealInk: '#FAF6EE',
  qr: '#1F1914',                         // 二维码模块：功能色，扫码要的是尽可能深
};
const KAI = '"LXGW WenKai GB Screen", "Kaiti SC", "STKaiti", "KaiTi", "Noto Serif SC", "Songti SC", serif';

/* 尺寸：宽一律 1080（朋友圈、小红书原图宽），高按比例 */
export const RATIOS = { '9:16': 1920, '4:5': 1350, '1:1': 1080 };
const W = 1080;

/* 插画取景（长卷 2172×522 上的焦点与取景宽）：与设计稿四张海报同一处画面 */
const ART = {
  // x0–x1：取景不出这一段（右边是骑马的国王与殿中人物，不入海报）
  quote: { cx: 630, cy: 147, w: 300, x0: 300, x1: 780 },    // 卧鹿与回首立鹿
  listen: { cx: 458, cy: 289, w: 611, x0: 0, x1: 780 },     // 溺人得救、跪谢的一幕
  count: { cx: 468, cy: 100, w: 600, x0: 120, x1: 780 },    // 卧鹿、乌鸦与青山
  live: { cx: 1480, cy: 269, w: 480, x0: 1180, x1: 1760 },  // 白马与车驾
};
// 各尺寸下插画占的高度（占全幅比例）
const ART_H = {
  quote: { '9:16': 0.52, '4:5': 0.44, '1:1': 0.36 },
  listen: { '9:16': 0.50, '4:5': 0.47, '1:1': 0.36 },
  count: { '9:16': 0.42, '4:5': 0.36, '1:1': 0.33 },
  live: { '9:16': 0.40, '4:5': 0.34, '1:1': 0.28 },
};

const imgCache = {};
function loadImg(src) {
  if (!imgCache[src]) {
    imgCache[src] = new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => { delete imgCache[src]; rej(new Error('img')); };
      im.src = src;
    });
  }
  return imgCache[src];
}
// 文楷：纸墨主题下站内没挂字体表，海报现挂；只等本张用到的字
async function ensureKai(text) {
  if (!document.getElementById('wkFont')) {
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = '/fonts/wenkai.css'; l.id = 'wkFont';
    document.head.appendChild(l);
    await new Promise((r) => { l.onload = r; l.onerror = r; setTimeout(r, 3000); });
  }
  try {
    await Promise.race([
      document.fonts.load(`40px "LXGW WenKai GB Screen"`, text),
      new Promise((r) => setTimeout(r, 3500)),   // 字体取不到就用系统楷体/宋体，不卡住海报
    ]);
  } catch { /* 无 FontFace API */ }
}

function canvasOf(H) {
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  return { cv, ctx: cv.getContext('2d') };
}

/* 上半幅插画：按目标宽高比自长卷取景，底部 26% 渐隐入纸色 */
function drawArt(ctx, im, kind, bh) {
  const a = ART[kind];
  const ratio = W / bh;
  let cw = a.w, ch = cw / ratio;
  if (ch > im.height) { ch = im.height; cw = ch * ratio; }
  if (ch < 200) { ch = 200; cw = ch * ratio; }   // 扁幅（1:1）别把局部放得太大而糊
  if (cw > a.x1 - a.x0) { cw = a.x1 - a.x0; ch = cw / ratio; }
  let sx = a.cx - cw / 2, sy = a.cy - ch / 2;
  sx = Math.max(a.x0, Math.min(a.x1 - cw, sx));
  sy = Math.max(0, Math.min(im.height - ch, sy));
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(im, sx, sy, cw, ch, 0, 0, W, bh);
  const fade = Math.round(bh * 0.26);
  const g = ctx.createLinearGradient(0, bh - fade, 0, bh);
  g.addColorStop(0, 'rgba(246, 239, 228, 0)');
  g.addColorStop(1, POSTER.paper);
  ctx.fillStyle = g;
  ctx.fillRect(0, bh - fade, W, fade + 1);
}

/* 朱砂印「佛乐」：白文方印，内一道壁白细框 */
function drawSeal(ctx, x, y, s) {
  rrPath(ctx, x, y, s, s, s * 0.14);
  ctx.fillStyle = POSTER.zhusha;
  ctx.fill();
  const i = s * 0.09;
  rrPath(ctx, x + i, y + i, s - 2 * i, s - 2 * i, s * 0.08);
  ctx.strokeStyle = POSTER.sealInk;
  ctx.lineWidth = Math.max(1.5, s * 0.035);
  ctx.stroke();
  ctx.fillStyle = POSTER.sealInk;
  ctx.font = `600 ${Math.round(s * 0.34)}px ${KAI}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('佛', x + s / 2, y + s * 0.33);
  ctx.fillText('乐', x + s / 2, y + s * 0.68);
  ctx.textBaseline = 'alphabetic';
}

/* 页脚：印 + 站名 + 网址（左）、二维码（右）、底边山形带（band-m）。返回页脚顶边 y（内容区的下限） */
function drawFooter(ctx, H, p, band, T) {
  const bandH = 56;
  if (band) {
    const tw = band.width * (bandH / band.height);
    for (let x = 0; x < W; x += tw - 1) ctx.drawImage(band, x, H - bandH, tw, bandH);
  }
  const q = H >= 1300 ? 176 : 150;
  const qx = W - 60 - q, qy = H - bandH - 44 - q;
  const hasQR = p.url && drawQR(ctx, p.url, qx, qy, q);
  const s = 68;
  const sy = qy + q - s - (hasQR ? 34 : 0);
  drawSeal(ctx, 60, sy, s);
  ctx.textAlign = 'left';
  ctx.fillStyle = POSTER.ink;
  ctx.font = `32px ${KAI}`;
  ctx.fillText(T('佛乐 · 净土法音'), 60 + s + 28, sy + 30);
  ctx.fillStyle = POSTER.ink3;
  ctx.font = `26px ${KAI}`;
  ctx.fillText('foyue.org', 60 + s + 28, sy + 66);
  if (hasQR) {
    ctx.textAlign = 'center';
    ctx.fillStyle = POSTER.ink3;
    ctx.font = `22px ${KAI}`;
    ctx.fillText(T(p.cta || '扫码打开'), qx + q / 2, qy + q + 32);
  }
  return Math.min(qy, sy) - 30;
}

/** 共用骨架：纸底 → 插画 → 页脚；返回 { cv, ctx, top, bottom } 供各版填内容 */
async function frame(kind, ratio, p, text, artScale = 1) {
  const H = RATIOS[ratio] || RATIOS['9:16'];
  const T = p.T || ((s) => s);
  const [im, band] = await Promise.all([
    loadImg('/img/jsl/scroll.webp').catch(() => null),
    loadImg('/img/jsl/band-m.webp').catch(() => null),
    ensureKai(T(text) + '佛乐净土法音foyue.org0123456789扫码打开'),
  ]);
  const { cv, ctx } = canvasOf(H);
  ctx.fillStyle = POSTER.paper;
  ctx.fillRect(0, 0, W, H);
  const bh = Math.round(H * ART_H[kind][ratio] * artScale);
  if (im) drawArt(ctx, im, kind, bh);
  const bottom = drawFooter(ctx, H, p, band, T);
  return { cv, ctx, H, T, top: bh + (ratio === '1:1' ? 24 : 48), bottom };
}

/* 短句（今日一句一类）按逗号断行：「语虽拙朴，义本佛经，」整句不拆；单句太长才退回逐字断 */
function wrapPhrases(ctx, text, maxW) {
  const parts = text.match(/[^，。；！？、]+[，。；！？、]?/g) || [text];
  const out = [];
  let line = '';
  for (const ph of parts) {
    if (line && ctx.measureText(line + ph).width > maxW) { out.push(line); line = ''; }
    if (ctx.measureText(ph).width > maxW) { out.push(...wrapLines(ctx, line + ph, maxW, 99)); line = ''; continue; }
    line += ph;
  }
  if (line) out.push(line);
  return out;
}

/* 多行文字：自 maxSize 往下试，直到 maxLines 行以内放得下（再不行就截断加省略号） */
function fitLines(ctx, text, maxW, maxH, maxSize, minSize, lh, weight = '') {
  for (let fs = maxSize; fs >= minSize; fs -= 2) {
    ctx.font = `${weight}${fs}px ${KAI}`;
    const lines = [];
    for (const para of String(text).split('\n')) {
      if (!para.trim()) { if (lines.length) lines.push(''); continue; }
      lines.push(...(para.length <= 40 ? wrapPhrases(ctx, para, maxW) : wrapLines(ctx, para, maxW, 999)));
    }
    if (lines.length * fs * lh <= maxH || fs === minSize) {
      const fit = Math.max(1, Math.floor(maxH / (fs * lh)));
      if (lines.length > fit) {
        lines.length = fit;
        lines[fit - 1] = ellipsize(ctx, lines[fit - 1] || '', maxW);
      }
      return { lines, fs, lh: fs * lh };
    }
  }
  return { lines: [], fs: minSize, lh: minSize * lh };
}

// 逐字换行（中文无空格），超出行数截断加省略号。
// 数字与西文按整串走，否则「第01讲」会断成「第0 / 1讲」、时间与卷号同理；
// 单串本身就超过行宽时（极长英文）才退回逐字断。
function wrapLines(ctx, text, maxW, maxLines) {
  const out = [];
  let line = '';
  const tokens = String(text).match(/[0-9A-Za-z]+|[\s\S]/g) || [];
  const push = (tk) => {
    const blank = /^\s$/.test(tk);
    if (!line && blank) return;                  // 行首不留空格
    if (line && ctx.measureText(line + tk).width > maxW) {
      out.push(line);
      line = blank ? '' : tk;                    // 断在空格上时把它丢掉，别带到下一行开头
    } else line += tk;
  };
  for (const tk of tokens) {
    if (tk === '\n') { if (line) out.push(line); line = ''; continue; }
    if (tk.length > 1 && ctx.measureText(tk).width > maxW) { for (const ch of tk) push(ch); }
    else push(tk);
  }
  if (line) out.push(line);
  if (out.length > maxLines) {
    out.length = maxLines;
    out[maxLines - 1] = ellipsize(ctx, out[maxLines - 1], maxW);
  }
  return out;
}

// 把一行压进 maxW 并补省略号。按码点退（Array.from），避免把代理对切成半个字
function ellipsize(ctx, line, maxW) {
  const cs = Array.from(line);
  while (cs.length && ctx.measureText(cs.join('') + '…').width > maxW) cs.pop();
  return cs.join('') + '…';
}

// 二维码：直接落在宣纸底上（四周留白即静区），依赖 /js/qrcode.js 全局 qrcode（MIT）
function drawQR(ctx, text, x, y, size) {
  if (typeof window.qrcode !== 'function') return false;
  let qr;
  try {
    qr = window.qrcode(0, 'M');   // 0 = 按内容自动选型号
    qr.addData(text);
    qr.make();
  } catch { return false; }
  const n = qr.getModuleCount();
  const cell = Math.floor(size / n);   // 格宽取整保证边缘清晰
  const off = Math.floor((size - cell * n) / 2);   // 同样取整，否则半像素偏移把上面取整的意义抵消掉
  ctx.fillStyle = POSTER.qr;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect(x + off + c * cell, y + off + r * cell, cell, cell);
    }
  }
  return true;
}



// 圆角矩形路径（canvas 兼容旧 Safari，不依赖 ctx.roundRect）
function rrPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}




/* ================= 听经 / 恭读（通用版） =================
   我正在听（或 p.label）→《系列》→ 第几讲 → 全集进度 */
export async function makePoster(p, ratio = '4:5') {
  const big = p.source || p.title;
  const sub = p.source ? p.title : p.sub;
  const f = await frame('listen', ratio, p, `${p.label || '我正在听'}${big}${sub}${p.prog?.line || ''}`);
  const { ctx, T } = f;
  const x = 72, mw = W - 144;
  let y = f.top + 26;
  ctx.textAlign = 'left';
  ctx.fillStyle = POSTER.ink3;
  ctx.font = `30px ${KAI}`;
  ctx.fillText(T(p.label || '我正在听'), x, y);
  y += 30;
  const t = fitLines(ctx, T(big), mw, 2 * 88, 64, 44, 1.32, '600 ');
  ctx.fillStyle = POSTER.ink;
  for (const ln of t.lines) { y += t.lh; ctx.fillText(ln, x - (ln.startsWith('《') ? t.fs * 0.32 : 0), y - t.lh * 0.22); }
  if (sub) {
    ctx.fillStyle = POSTER.ink2;
    ctx.font = `34px ${KAI}`;
    y += 56;
    ctx.fillText(ellipsize2(ctx, T(sub), mw), x, y);
  }
  if (p.prog && y + 120 < f.bottom) {
    y += 52;
    rrPath(ctx, x, y, mw, 8, 4);
    ctx.fillStyle = POSTER.track;
    ctx.fill();
    rrPath(ctx, x, y, Math.max(12, mw * Math.min(1, p.prog.frac || 0)), 8, 4);
    ctx.fillStyle = POSTER.green;
    ctx.fill();
    ctx.fillStyle = POSTER.ink2;
    ctx.font = `28px ${KAI}`;
    ctx.fillText(T(p.prog.line || ''), x, y + 54);
  }
  return f.cv;
}
function ellipsize2(ctx, s, maxW) { return ctx.measureText(s).width > maxW ? ellipsize(ctx, s, maxW) : s; }

/* ================= 直播 =================
   直播中（标签）→ 时段 →《系列》第几讲 → 与大众同闻 → 今日节目（9:16、4:5） */
export async function makeLivePoster(p, ratio = '9:16') {
  const lv = p.live;
  const head = lv ? `《${lv.series}》${lv.ep}` : '二十四时 · 佛号讲经不断';
  const nx = (lv?.next || []).map((x) => x.time + x.title).join('');
  const f = await frame('live', ratio, p, `直播中${lv?.block || ''}${head}与大众同闻今日节目北京时间${nx}`);
  const { ctx, T } = f;
  const x = 72, mw = W - 144;
  let y = f.top + 4;
  // 直播中标签
  ctx.font = `30px ${KAI}`;
  const chip = T('直播中');
  const cw = ctx.measureText(chip).width + 84;
  rrPath(ctx, x, y, cw, 56, 28);
  ctx.fillStyle = POSTER.zhushaWash;
  ctx.fill();
  ctx.fillStyle = POSTER.zhusha;
  ctx.beginPath(); ctx.arc(x + 32, y + 28, 8, 0, Math.PI * 2); ctx.fill();
  ctx.textAlign = 'left';
  ctx.fillText(chip, x + 52, y + 39);
  y += 56;
  if (lv?.block) {
    y += 64;
    ctx.fillStyle = POSTER.ink3;
    ctx.font = `30px ${KAI}`;
    ctx.fillText(T(lv.block), x, y);
  }
  const t = fitLines(ctx, T(head), mw, 2 * 80, 58, 40, 1.34, '600 ');
  ctx.fillStyle = POSTER.ink;
  y += 12;
  for (const ln of t.lines) { y += t.lh; ctx.fillText(ln, x - (ln.startsWith('《') ? t.fs * 0.32 : 0), y - t.lh * 0.22); }
  ctx.fillStyle = POSTER.ink2;
  ctx.font = `32px ${KAI}`;
  y += 48;
  ctx.fillText(T(lv && lv.online > 0 ? `${lv.online} 位同修此刻同闻` : '与大众同闻'), x, y);
  // 今日节目：放得下几行放几行
  const rows = (lv?.next || []).slice(0, 3);
  if (rows.length && y + 190 < f.bottom) {
    y += 96;
    ctx.fillStyle = POSTER.ink;
    ctx.font = `34px ${KAI}`;
    ctx.fillText(T('接下来'), x, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = POSTER.ink3;
    ctx.font = `24px ${KAI}`;
    ctx.fillText(T('北京时间'), x + mw, y);
    ctx.textAlign = 'left';
    for (const r of rows) {
      if (y + 90 > f.bottom) break;
      y += 80;
      ctx.fillStyle = POSTER.ink;
      ctx.font = `32px ${KAI}`;
      ctx.fillText(r.time, x, y);
      ctx.font = `32px ${KAI}`;
      ctx.fillText(ellipsize2(ctx, T(r.title), mw - 150), x + 150, y);
      ctx.strokeStyle = POSTER.rule;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, y + 30); ctx.lineTo(x + mw, y + 30); ctx.stroke();
    }
  }
  return f.cv;
}

/* ================= 念佛回向 =================
   今日念佛 → 大数字 → 声 · 定课圆满 · 已连续几日 → 小花界栏 → 回向偈 */
const HUIXIANG = ['愿以此功德，庄严佛净土，', '上报四重恩，下济三途苦。'];
export async function makeCountPoster(p, ratio = '1:1') {
  const today = Math.max(0, Number(p.today) || 0);
  const name = p.name || '南无阿弥陀佛';
  const label = name === '南无阿弥陀佛' ? '今日念佛' : `今日 · ${name}`;
  const st = ['声'];
  if (p.goal > 0) st.push(today >= p.goal ? '定课圆满' : `定课 ${p.goal}`);
  if (p.streak > 0) st.push(`已连续 ${p.streak} 日`);
  const f = await frame('count', ratio, p, label + st.join(' · ') + HUIXIANG.join('') + today.toLocaleString());
  const { ctx, T } = f;
  const cx = W / 2;
  const room = f.bottom - f.top;
  const k = Math.min(1, room / 470);      // 1:1 时内容区最紧，按比例收
  let y = f.top + 44 * k;
  ctx.textAlign = 'center';
  ctx.fillStyle = POSTER.ink2;
  ctx.font = `${Math.round(36 * Math.max(0.85, k))}px ${KAI}`;
  ctx.fillText(T(label), cx, y);
  const num = today.toLocaleString();
  let ns = Math.round(150 * Math.max(0.7, k));
  ctx.font = `${ns}px ${KAI}`;
  while (ns > 70 && ctx.measureText(num).width > W - 240) { ns -= 6; ctx.font = `${ns}px ${KAI}`; }
  ctx.fillStyle = POSTER.ink;
  y += ns * 1.0 + 6;
  ctx.fillText(num, cx, y);
  ctx.fillStyle = POSTER.ink2;
  ctx.font = `${Math.round(32 * Math.max(0.85, k))}px ${KAI}`;
  y += 60 * Math.max(0.8, k);
  ctx.fillText(T(st.join(' · ')), cx, y);
  // 小花界栏
  y += 54 * k;
  ctx.strokeStyle = POSTER.rule;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(cx - 240, y); ctx.lineTo(cx - 26, y); ctx.moveTo(cx + 26, y); ctx.lineTo(cx + 240, y); ctx.stroke();
  drawFlower(ctx, cx, y);
  ctx.fillStyle = POSTER.ink;
  ctx.font = `${Math.round(34 * Math.max(0.85, k))}px ${KAI}`;
  for (const ln of HUIXIANG) {
    y += 58 * Math.max(0.85, k);
    if (y > f.bottom) break;
    ctx.fillText(T(ln), cx, y);
  }
  return f.cv;
}
function drawFlower(ctx, x, y) {
  ctx.fillStyle = POSTER.zhusha;
  for (const [dx, dy] of [[0, -9], [-6, -4], [6, -4], [-3, 2], [3, 2]]) {
    ctx.beginPath(); ctx.arc(x + dx, y + dy, 3.4, 0, Math.PI * 2); ctx.fill();
  }
  ctx.strokeStyle = POSTER.green;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x, y + 4); ctx.lineTo(x, y + 14); ctx.stroke();
}

/* ================= 摘句 =================
   今日一句 · 阅读选段（法布施）· 莲宝问答：标签 → 正文（字号随长短自缩）→ 出处 → 日期 */
export async function makeQuotePoster(p, ratio = '9:16') {
  const src = p.srcLine || `—— ${p.source || p.sub || ''}${p.title ? ' · ' + p.title : ''}`;
  const label = p.label || (p.srcLine ? '问莲宝' : '恭录');
  const long = String(p.quote).length > 60;   // 长段（问答、长选段）把插画收矮，给正文让位
  const f = await frame('quote', ratio, p, `${label}${p.quote}${src}${p.date || ''}`, long ? 0.55 : 1);
  const { ctx, T } = f;
  const x = 72, mw = W - 144;
  let y = f.top + 26;
  ctx.textAlign = 'left';
  ctx.fillStyle = POSTER.zhusha;
  ctx.font = `32px ${KAI}`;
  ctx.fillText(T(label), x, y);
  const tail = 50 + 40 + (p.date ? 66 : 0);   // 出处与日期占的高度
  const box = f.bottom - y - 30 - tail;
  const t = fitLines(ctx, T(p.quote), mw, box, long ? 44 : 62, 32, 1.75);
  ctx.fillStyle = POSTER.ink;
  y += 24;
  for (const ln of t.lines) { y += t.lh; if (ln) ctx.fillText(ln, x, y - t.lh * 0.25); }
  ctx.fillStyle = POSTER.ink2;
  ctx.font = `32px ${KAI}`;
  y += 70;
  ctx.fillText(ellipsize2(ctx, T(src), mw), x, y);
  if (p.date) {
    ctx.fillStyle = POSTER.ink3;
    ctx.font = `28px ${KAI}`;
    y += 66;
    ctx.fillText(T(p.date), x, y);
  }
  return f.cv;
}

/* 今日日期一行（摘句「今日一句」用）：丙午年十一月十三 · 十二月廿一日 */
export function posterDate(ms) {
  const p = bjParts(ms);
  const N = '零一二三四五六七八九';
  const cn = (n) => n <= 10 ? (n === 10 ? '十' : N[n]) : n < 20 ? '十' + N[n % 10] : N[Math.floor(n / 10)] + '十' + (n % 10 ? N[n % 10] : '');
  const dn = (d) => d <= 10 ? '初' + cn(d) : d < 20 ? cn(d) : d === 20 ? '二十' : d < 30 ? '廿' + N[d - 20] : '三十';
  let lunar = '';
  try {
    const parts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' }).formatToParts(new Date(ms));
    const yn = parts.find((x) => x.type === 'yearName')?.value;
    const mo = parts.find((x) => x.type === 'month')?.value;
    const dd = Number(parts.find((x) => x.type === 'day')?.value);
    if (yn && mo && dd) lunar = `${yn}年${mo}${dn(dd)} · `;
  } catch { /* 老内核 */ }
  return `${lunar}${cn(p.mo)}月${dn(p.d)}日`;
}

// 选文截到上限：超长时收在最近的句读处，避免拦腰截断
export function trimQuote(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  let end = -1;
  for (const m of cut.matchAll(/[。！？；：」』]/g)) end = m.index;
  return end > max * 0.5 ? cut.slice(0, end + 1) : cut.slice(0, max - 1) + '…';
}



let posterCv = null;
let posterUrl = null;   // 预览用 objectURL，关闭海报即释放
let posterSeq = 0;      // 生成序号：异步回来时用它判断自己是否已被取代
let posterJob = null;   // { maker, p, ratio }：换尺寸时重画

/** 打开海报：maker 是上面四个 make*Poster 之一；ratio 缺省用该版的设计尺寸 */
export function openPoster(maker, p, ratio) {
  posterJob = { maker, p, ratio: ratio || DEFAULT_RATIO.get(maker) || '9:16' };
  syncSizes();
  showPoster(maker(p, posterJob.ratio));
}
const DEFAULT_RATIO = new Map([[makePoster, '4:5'], [makeLivePoster, '9:16'], [makeCountPoster, '1:1'], [makeQuotePoster, '9:16']]);
function syncSizes() {
  document.querySelectorAll('#posterSizes [data-ratio]').forEach((b) => {
    const on = posterJob && b.dataset.ratio === posterJob.ratio;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(!!on));
  });
}
export function setPosterRatio(r) {
  if (!posterJob || !RATIOS[r] || r === posterJob.ratio) return;
  posterJob.ratio = r;
  syncSizes();
  showPoster(posterJob.maker(posterJob.p, r));
}

export function showPoster(cvOrPromise) {
  const seq = ++posterSeq;          // 本次生成的序号，用来作废在途的旧回调
  let canShare = false;
  try {
    canShare = !!(navigator.canShare
      && navigator.canShare({ files: [new File([''], 'x.png', { type: 'image/png' })] }));
  } catch { /* 不支持 files 分享 */ }
  $('#posterShare').hidden = !canShare;
  $('#posterOverlay').hidden = false;
  $('#posterOverlay').classList.add('busy');
  Promise.resolve(cvOrPromise).then((cv) => {
    if (seq !== posterSeq) return;
    posterCv = cv;
    cv.toBlob((blob) => {
      if (seq !== posterSeq) return;                   // 已被更新的一次生成取代
      $('#posterOverlay').classList.remove('busy');
      if (!blob) {                                     // 编码失败：收掉空壳浮层，别让人对着白板
        $('#posterOverlay').hidden = true;
        toast('海报生成失败 · 请缩短所选文字再试');
        return;
      }
      revokePoster();
      posterUrl = URL.createObjectURL(blob);
      $('#posterImg').src = posterUrl;
    }, 'image/png');
  }).catch(() => {
    if (seq !== posterSeq) return;
    $('#posterOverlay').classList.remove('busy');
    $('#posterOverlay').hidden = true;
    toast('海报生成失败 · 请稍后再试');
  });
}
export function revokePoster() {
  if (posterUrl) { URL.revokeObjectURL(posterUrl); posterUrl = null; }
}

/** 关闭预览：作废在途回调并断开画布引用。
    不置零宽高 —— 保存正在异步编码时会存出空白图。 */
export function resetPoster() {
  posterSeq++;
  posterCv = null;
  posterJob = null;
}

/** 把当前预览画布编码成 blob 交给回调；没有画布则不调用。 */
export function posterToBlob(cb) {
  if (!posterCv) return;
  posterCv.toBlob(cb, 'image/png');
}
