// 莲宝的分享海报 ·「朱砂」款（2026-12-29 站主选定）。
// 三种：一句原文（直排大字）· 这一问答（结论 + 一段原文）· 回答全文（不截断，图随文字变长）。
//
// 守两条：原文与「莲宝整理」分开写、各标各的名；鹿是完整的一只，只作插画（见 brand/jiuselu 用法守则）。
// 与应用状态无涉：输入 payload，输出画布。繁简由调用方经 p.T 传入；p.raw 的（蕅益大师原书）不转。

import { KAI, loadImg, ensureKai, drawLotusTile, drawQR } from './poster.js';

const W = 1080;
const FOOT = 270;
const C = {
  paper: '#F6EFE4', sunk: '#EFE2CB', card: '#FFFDF6', ink: '#2E241B', ink2: '#5F5244', ink3: '#6E5E52',
  red: '#C1340F', redTop: '#C8380F', redLow: '#B52D0C', green: '#266852', rule: '#DCCFBB', cream: '#FFF6E4', gold: '#F6D9A8',
};
const KIND = { jing: '#3D5768', zu: '#8A4A0E', shi: '#266852' };
const SHORT = { jing: '佛经', zu: '祖师', shi: '法师' };

/* ================= 文字 ================= */
const font = (x, px) => { x.font = `${px}px ${KAI}`; };
/** 文楷只有一个字重：大字描一道同色细边，比浏览器合成的粗体匀 */
function bold(x, t, a, b, px, k = 0.036) {
  font(x, px);
  x.lineJoin = 'round';
  x.lineWidth = px * k;
  x.strokeStyle = x.fillStyle;
  x.strokeText(t, a, b);
  x.fillText(t, a, b);
}
const NO_START = /^[，。；：！？、」』）》”’…．]$/;
const NO_END = /^[「『（《“‘]$/;
function wrap(x, text, w, px) {
  font(x, px);
  const out = [];
  for (const para of String(text).split('\n')) {
    let l = '';
    for (const ch of para.match(/[0-9A-Za-z.]+|[\s\S]/gu) || []) {
      if (l && x.measureText(l + ch).width > w && !NO_START.test(ch)) {
        let carry = '';
        while (l.length > 1 && NO_END.test(l.slice(-1))) { carry = l.slice(-1) + carry; l = l.slice(0, -1); }
        out.push(l);
        l = carry + ch;
      } else l += ch;
    }
    out.push(l);
  }
  // 末行只剩一个字：从上一行匀一个下来
  const n = out.length;
  if (n > 1 && out[n - 1].replace(/[，。；：！？、」』）》”’…]/g, '').length === 1) {
    const a = out[n - 2];
    if (a.length > 5 && !NO_START.test(a.slice(-1))) { out[n - 2] = a.slice(0, -1); out[n - 1] = a.slice(-1) + out[n - 1]; }
  }
  return out;
}

/* —— 直排 —— */
const V_POINT = '，。、；：！？．';
const V_TURN = '《》（）「」『』“”‘’—…';
const vlen = (s) => [...s].reduce((n, c) => n + (V_POINT.includes(c) ? 0.55 : 1), 0);
function column(x, s, cx, top, px, sp, heavy) {
  font(x, px);
  x.textAlign = 'center';
  let y = top;
  for (const ch of s) {
    if (V_POINT.includes(ch)) x.fillText(ch, cx + px * 0.36, y + px * 0.3);
    else if (V_TURN.includes(ch)) {
      x.save(); x.translate(cx, y + px * 0.5); x.rotate(Math.PI / 2); x.fillText(ch, 0, px * 0.36); x.restore();
    } else if (heavy) bold(x, ch, cx, y + px * 0.86, px);
    else x.fillText(ch, cx, y + px * 0.86);
    y += (V_POINT.includes(ch) ? 0.55 : 1) * px * sp;
  }
  x.textAlign = 'left';
}
/** 从 at 起往两边找最近的词界，免得把「名号」「著述」拆开；浏览器没有分词就照原处断 */
let segr;
function wordEnds(s) {
  if (segr === undefined) { try { segr = new Intl.Segmenter('zh', { granularity: 'word' }); } catch { segr = null; } }
  return segr && new Set([...segr.segment(s)].map((g) => [...s.slice(0, g.index)].length));
}
/** 按句读切开；一句太长再匀成几截 */
function clauses(t, max = 8) {
  const parts = t.match(/[^，。；！？、：．]+[，。；！？、：．]*[”’」』）》]*/g) || [t];
  return parts.flatMap((s) => {
    const a = [...s], n = [...s.replace(/[，。；！？、：．]+$/, '')].length;
    if (n <= max) return [s];
    const k = Math.ceil(n / max), z = Math.ceil(n / k), ends = wordEnds(s), cut = [0];
    for (let i = 1; i < k; i++) {
      const at = i * z;
      const hit = ends && [at, at - 1, at + 1].find((v) => ends.has(v) && v - cut[i - 1] <= max + 1 && v < n);
      cut.push(hit || at);
    }
    return cut.map((v, i) => a.slice(v, cut[i + 1] ?? a.length).join(''));
  });
}
/** 直排的字号与分列：自大往小试，句读不拆到两列。放不下回 null */
function planColumns(t, aw, ah, max, min, pitch, most, cut = 8) {
  const cs = clauses(t, cut);
  for (let f = max; f >= min; f -= 2) {
    const p = f * pitch, n = Math.min(most, Math.floor((aw + p - f) / p));
    for (let r = 3; r <= ah / (f * 1.1); r += 0.5) {
      const cols = [];
      let cur = '', ok = true;
      for (const s of cs) {
        if (vlen(s) > r + 0.6) { ok = false; break; }
        if (cur && vlen(cur + s) > r + 0.6) { cols.push(cur); cur = ''; }
        cur += s;
      }
      if (!ok) continue;
      cols.push(cur);
      if (cols.length <= n) return { f, p, cols, h: Math.max(...cols.map(vlen)) * f * 1.1, w: (cols.length - 1) * p + f };
    }
  }
  return null;
}

/* ================= 图 ================= */
function flower(x, a, b, s, dot = C.cream, stem = '#8FB9A0') {
  x.save();
  x.translate(a, b); x.scale(s, s);
  x.strokeStyle = stem; x.lineWidth = 3; x.lineCap = 'round';
  x.beginPath();
  x.moveTo(0, -14); x.lineTo(0, 42);
  x.moveTo(0, 26); x.quadraticCurveTo(-8, 18, -17, 4);
  x.moveTo(0, 26); x.quadraticCurveTo(8, 18, 17, 4);
  x.stroke();
  x.fillStyle = dot;
  for (const [c, d, r] of [[0, -30, 6.5], [-13, -17, 6.5], [13, -17, 6.5], [-15, 1, 6], [15, 1, 6], [0, -12, 5]]) {
    x.beginPath(); x.ellipse(c, d, r * 0.9, r * 1.1, 0, 0, 7); x.fill();
  }
  x.restore();
}
/** 山形带：横向接着铺；from 是从素材哪一处取起，前后两层错开才不显重复 */
function hills(x, im, y, h, from) {
  if (!im) return;
  const k = h / im.height;
  for (let a = 0, s = from % im.width; a < W;) {
    const w = Math.min((W - a) / k, im.width - s);
    x.drawImage(im, s, 0, w, im.height, a, y, w * k, h);
    a += w * k;
    if (a < W) a -= Math.min(60 * k, w * k * 0.5);   // 接缝处叠一点
    s = 0;
    if (w * k < 1) break;
  }
}
function deer(x, im, a, b, h) { if (im) x.drawImage(im, a, b, h * im.width / im.height, h); }
function box(x, a, b, w, h, r) {
  x.beginPath();
  x.moveTo(a + r, b);
  x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r);
  x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r);
  x.closePath();
}
function redGround(x, h) {
  const g = x.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, C.redTop); g.addColorStop(1, C.redLow);
  x.fillStyle = g;
  x.fillRect(0, 0, W, h);
}
/** 类别小签：佛经石青、祖师赭、法师石绿 */
function tag(x, T, kind, text, a, b, px) {
  font(x, px);
  const w = x.measureText(T(text)).width + px * 1.1;
  box(x, a, b, w, px * 1.62, 8);
  x.fillStyle = KIND[kind] || C.ink2; x.fill();
  x.fillStyle = '#FCF8F0'; x.fillText(T(text), a + px * 0.55, b + px * 1.14);
  return w;
}
function foot(x, y, o, T, bg) {
  x.fillStyle = bg; x.fillRect(0, y, W, FOOT);
  const q = 190, qx = W - 72 - q, qy = y + 38;
  box(x, qx - 14, qy - 14, q + 28, q + 28, 14);
  x.fillStyle = '#FFFDF8'; x.fill();
  drawQR(x, o.url, qx, qy, q);
  drawLotusTile(x, 72, y + 52, 92);
  x.fillStyle = C.ink; bold(x, T(o.brand), 188, y + 94, 44);
  x.fillStyle = C.red; font(x, 36); x.fillText('foyue.org', 188, y + 144);
  x.fillStyle = C.ink2; font(x, 34); x.fillText(T(o.cta), 72, y + 214);
}
function sheet(h) {
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = Math.round(h);
  return { cv, x: cv.getContext('2d') };
}
const probe = () => sheet(10).x;
async function ready(text) {
  const [stand, hill] = await Promise.all([
    loadImg('/img/jsl/deer-stand.webp').catch(() => null),
    loadImg('/img/jsl/hills.webp').catch(() => null),
    ensureKai(`${text}佛经祖师法师原文开示著述莲宝整理依归纳请以为准据等篇有人问扫码恭读这一答净土乐音·foyue.org0123456789`),
  ]);
  return { stand, hill };
}

/* ================= 一句原文 =================
   o：{ kind, tag, quote, who, src:[书, 篇], url, cta, brand, T, raw } */
export async function makeAskQuote(o) {
  const T = o.T || ((s) => s);
  const Q = o.raw ? (s) => s : T;
  const quote = Q(o.quote), who = Q(o.who), src = o.src.filter(Boolean).map(Q);
  const im = await ready(quote + who + src.join('') + T(o.cta + o.brand + '佛经祖师法师原文开示著述'));
  const H = 1440, b = H - FOOT;
  const side = 74 + 54 * src.reduce((n, s) => n + Math.ceil(s.length / 17), 0);   // 署名一侧占的宽
  const aw = 906 - side;   // 右留 84、左留 40，正文与署名隔 50
  const plan = planColumns(quote, Math.min(760, aw), 690, 164, 112, 1.46, 5)
    || planColumns(quote, Math.min(760, aw), 850, 110, 76, 1.5, 6, 10)
    || planColumns(quote, aw, 850, 90, 60, 1.5, 7);
  if (!plan || src.some((s) => s.length > 34)) return wideQuote(o, quote, who, src, im, T);

  const { cv, x } = sheet(H);
  redGround(x, b);
  const right = Math.min(W - 84, W / 2 + (plan.w + 50 + side) / 2 + 90);
  const signRight = right - plan.w - 50;
  const ar = im.stand ? im.stand.width / im.stand.height : 0.54;
  const ground = b - 66, textEnd = 86 + plan.h;
  const signEnd = 92 + Math.max(124 + who.length * 53, ...src.map((s) => Math.min(s.length, 17) * 40));
  // 鹿站在左下：能放在署名下面就放大些，否则不越过正文下缘
  let dh = Math.min(620, ground - textEnd - 6);
  const free = Math.min(620, ground - signEnd - 24);
  if (40 + free * ar < right - plan.w - 16) dh = free;
  else dh = Math.max(dh, Math.min(free, (right - plan.w - 56) / ar));
  dh = Math.max(180, dh);
  hills(x, im.hill, b - 150, 150, 150);
  deer(x, im.stand, 44, ground - dh, dh);
  hills(x, im.hill, b - 84, 84, 450);
  const low = textEnd > b - 260;   // 字行长到花的位置，花就矮一些
  flower(x, W - 150, low ? b - 176 : b - 222, low ? 0.8 : 1.25);
  flower(x, W - 420, low ? b - 168 : b - 200, low ? 0.7 : 1);
  if (dh * ar < 360) flower(x, 430, low ? b - 172 : b - 212, low ? 0.7 : 0.9);
  x.fillStyle = C.cream;
  let cx = right - plan.f / 2;
  for (const s of plan.cols) { column(x, s, cx, 86, plan.f, 1.1, true); cx -= plan.p; }
  // 署名：类别小签、名字，再是书名与篇名
  cx = signRight - 25;
  box(x, cx - 27, 92, 54, 104, 8);
  x.fillStyle = '#FFEFD2'; x.fill();
  x.fillStyle = '#A32A0B'; column(x, T(SHORT[o.kind] || '原文'), cx, 99, 40, 1.08, true);
  x.fillStyle = '#FFEFD2'; column(x, who, cx, 216, 48, 1.1, true);
  cx -= 69;
  x.fillStyle = C.gold;
  for (const s of src) {
    const k = Math.ceil(s.length / 17), z = Math.ceil(s.length / k);
    for (let i = 0; i < k; i++) { column(x, s.slice(i * z, (i + 1) * z), cx, 92, 36, 1.1); cx -= 54; }
  }
  foot(x, b, o, T, C.paper);
  return cv;
}

/** 句子太长，直排放不下：改横排，图随文字变长，一字不截 */
function wideQuote(o, quote, who, src, im, T) {
  const m = 84, w = W - m * 2, p = probe();
  const f = quote.length > 90 ? 56 : 64, lh = f * 1.62;
  const lines = wrap(p, quote, w, f);
  const srcL = wrap(p, src.join(' '), w, 36);
  const textH = 96 + lines.length * lh + 60 + 60 + srcL.length * 54;
  const b = Math.max(1440 - FOOT, textH + 470);
  const { cv, x } = sheet(b + FOOT);
  redGround(x, b);
  hills(x, im.hill, b - 150, 150, 150);
  const dh = Math.min(440, b - 66 - textH - 20);
  deer(x, im.stand, W - 60 - dh * 0.54, b - 66 - dh, dh);
  hills(x, im.hill, b - 84, 84, 450);
  flower(x, 150, b - 222, 1.2); flower(x, 420, b - 200, 1);
  x.fillStyle = C.cream;
  lines.forEach((l, i) => bold(x, l, m - (/^[《「]/.test(l) ? f * 0.5 : 0), 96 + f + i * lh, f, 0.03));
  let y = 96 + lines.length * lh + 60;
  font(x, 34);
  const t = T(o.tag), tw = x.measureText(t).width + 38;
  box(x, m, y, tw, 56, 8); x.fillStyle = '#FFEFD2'; x.fill();
  x.fillStyle = '#A32A0B'; x.fillText(t, m + 19, y + 40);
  x.fillStyle = '#FFEFD2'; bold(x, who, m + tw + 22, y + 43, 44, 0.02);
  x.fillStyle = C.gold; font(x, 36);
  srcL.forEach((l, i) => x.fillText(l, m - (/^《/.test(l) ? 14 : 0), y + 112 + i * 54));
  foot(x, b, o, T, C.paper);
  return cv;
}

/* ================= 问答 =================
   o：{ q, blocks:[{t:'h'|'p'|'li', text, head?, n?}], lead, quote:{kind,tag,text,who,src,raw}|null, srcs:'依据…', full, url, cta, brand, T } */
export async function makeAskAnswer(o) {
  const T = o.T || ((s) => s);
  const M = 76, TW = W - M * 2;
  const question = T(o.q), lead = T(o.lead);
  const qt = o.quote && { ...o.quote, text: o.quote.raw ? o.quote.text : T(o.quote.text), who: o.quote.raw ? o.quote.who : T(o.quote.who), src: o.quote.raw ? o.quote.src : T(o.quote.src) };
  const body = o.full ? o.blocks.map((k) => ({ ...k, text: T(k.text), head: T(k.head || '') })) : [];
  const im = await ready([question, lead, qt?.text, qt?.who, qt?.src, T(o.srcs), T(o.cta + o.brand + '佛经原文祖师法师开示著述莲宝整理依归纳请以为准有人问'), ...body.map((k) => k.head + k.text)].join(''));
  const p = probe();

  let qf = 74, QL;
  for (; qf >= 44; qf -= 2) { QL = wrap(p, question, 640, qf); if (QL.length <= 5) break; }
  const head = Math.max(560, 170 + QL.length * qf * 1.42 + 190);

  // 先排一遍算出总高，再落笔
  const ops = [];
  let y = 64;
  ops.push({ k: 'ai', y }); y += 78;
  const para = (text, f, lh, heavy) => { const L = wrap(p, text, TW, f); ops.push({ k: 'p', L, f, lh, y, heavy }); y += L.length * lh; };
  if (lead) { if (o.full) para(lead, 46, 78, false); else para(lead, 52, 84, true); y += 44; }
  if (qt) {
    const L = wrap(p, qt.text, TW - 92, 48);
    const S = wrap(p, qt.src, TW - 92, 34);
    const h = 84 + L.length * 78 + 28 + S.length * 52 + 36;
    ops.push({ k: 'q', y, L, S, h }); y += h + 46;
  }
  for (const b of body) {
    if (b.t === 'h') { y += 14; const L = wrap(p, b.text, TW - 60, 48); ops.push({ k: 'h', L, y }); y += L.length * 66 + 18; }
    else if (b.t === 'li') { const L = wrap(p, b.head + b.text, TW - 64, 44); ops.push({ k: 'li', L, y, n: b.n, head: b.head.length }); y += L.length * 73 + 16; }
    else { para(b.text, 44, 73, false); y += 22; }
  }
  if (o.srcs) { y += 8; const L = wrap(p, T(o.srcs), TW, 34); ops.push({ k: 's', L, y }); y += L.length * 54 + 22; }

  const { cv, x } = sheet(Math.min(head + y + FOOT + 18, 16000));   // iOS 画布单边上限一万六千多
  x.fillStyle = C.paper; x.fillRect(0, 0, W, cv.height);
  redGround(x, head);
  hills(x, im.hill, head - 128, 128, 650);
  const dh = Math.min(head - 70, 520);
  deer(x, im.stand, W - 60 - dh * 0.54, head - 46 - dh, dh);
  hills(x, im.hill, head - 72, 72, 100);
  flower(x, 690, head - 195, 1.05); flower(x, 110, head - 178, 1);
  x.fillStyle = C.gold; font(x, 40); x.fillText(T('有人问莲宝'), M, 104);
  x.fillStyle = C.cream;
  QL.forEach((l, i) => bold(x, l, M - (/^[《「]/.test(l) ? qf * 0.5 : 0), 132 + qf * 1.1 + i * qf * 1.42, qf));
  for (const k of ops) {
    const Y = head + k.y;
    if (k.k === 'ai') {
      font(x, 34);
      const t = T('莲宝整理'), w = x.measureText(t).width + 40;
      x.strokeStyle = C.red; x.lineWidth = 2.5; box(x, M, Y, w, 54, 8); x.stroke();
      x.fillStyle = C.red; x.fillText(t, M + 20, Y + 39);
      x.fillStyle = C.ink3; font(x, 32); x.fillText(T('AI 依原文归纳，请以原文为准'), M + w + 22, Y + 39);
    } else if (k.k === 'p') {
      x.fillStyle = C.ink;
      k.L.forEach((l, i) => { const b = Y + k.f * 1.08 + i * k.lh; if (k.heavy) bold(x, l, M, b, k.f, 0.022); else { font(x, k.f); x.fillText(l, M, b); } });
    } else if (k.k === 'q') {
      box(x, M, Y, TW, k.h, 18); x.fillStyle = C.card; x.fill();
      x.strokeStyle = C.rule; x.lineWidth = 2; x.stroke();
      x.fillStyle = KIND[qt.kind] || C.ink2; x.fillRect(M, Y + 26, 9, k.h - 52);
      const tw = tag(x, T, qt.kind, qt.tag, M + 44, Y + 30, 32);
      x.fillStyle = C.ink; bold(x, qt.who, M + 44 + tw + 20, Y + 69, 38, 0.022);
      k.L.forEach((l, i) => bold(x, l, M + 44 - (/^[《「]/.test(l) ? 20 : 0), Y + 156 + i * 78, 48, 0.02));
      x.fillStyle = C.ink2; font(x, 34);
      k.S.forEach((l, i) => x.fillText(l, M + 44 - (/^《/.test(l) ? 12 : 0), Y + 84 + k.L.length * 78 + 28 + 40 + i * 52));
    } else if (k.k === 'h') {
      flower(x, M + 18, Y + 34, 0.75, C.red, C.green);
      x.fillStyle = C.ink; k.L.forEach((l, i) => bold(x, l, M + 54, Y + 50 + i * 66, 48, 0.03));
    } else if (k.k === 'li') {
      font(x, 44); x.fillStyle = C.red; x.fillText(k.n ? `${k.n}.` : '·', M, Y + 46);
      x.fillStyle = C.ink;
      let left = k.head;
      k.L.forEach((l, i) => {
        const b = Y + 46 + i * 73, a = l.slice(0, left), r = l.slice(left);
        left = Math.max(0, left - l.length);
        if (a) bold(x, a, M + 64, b, 44, 0.034);
        font(x, 44); x.fillText(r, M + 64 + x.measureText(a).width, b);
      });
    } else if (k.k === 's') {
      x.fillStyle = C.ink2; font(x, 34); k.L.forEach((l, i) => x.fillText(l, M, Y + 36 + i * 54));
    }
  }
  foot(x, cv.height - FOOT, o, T, C.sunk);
  return cv;
}
