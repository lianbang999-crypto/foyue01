// 莲宝：佛经原文直查、引文核对、出处里挑原句。都是纯字符串运算，不调用模型，不连外网。
//
// 为什么要直查：问「《阿弥陀经》里执持名号那段原文」，《净土五经》明明在库里，却排不进前八 ——
// 讲记里提到「执持名号」的有两百多段，经文自己排在四十名开外（2026-12-29 量过）。
// 问的既是经文，就直接到那一部经里去找，摆在资料第一条。

import { SUTRAS, isMixed, isSutra } from '../public/js/sources.js';
import { foldHan, cjkBigrams } from './zh.js';

/** 比对用：字形归一，去掉标点空白。净土五经照印祖原书句读，停顿用「．」，也得去掉 */
export function normForMatch(s) {
  // 〔…〕是喂资料时我们自己加的标注，不是原文；星号是模型给引文加粗用的
  return foldHan(String(s || '').replace(/〔[^〕]*〕/g, ''))
    .replace(/[\s，。、；：！？「」『』“”"'‘’（）()【】\[\]《》〈〉·．.,;:!?—\-…*]/g, '');
}

/* ================= 经文 ================= */
let texts = null;   // path → 正文；同一 isolate 内只取一次
export async function loadSutras(env, origin) {
  if (texts) return texts;
  const got = new Map();
  await Promise.all(SUTRAS.map(async ({ path }) => {
    try {
      const r = await env.ASSETS.fetch(new Request(`${origin}/text/${path}`));
      if (r.ok) got.set(path, (await r.text()).replace(/\n+/g, '\n').trim());
    } catch { /* 取不到就少一部，不耽误作答 */ }
  }));
  if (got.size === SUTRAS.length) texts = got;   // 没取全就不留着，下一问再取
  return got;
}

const namedIn = (s) => SUTRAS.filter((x) => x.re.test(s));
const QUOTED = /[「『“"‘]([^「」『』“”"‘’]{2,60})[」』”"’]/g;
const WANTS_TEXT = /经文|原文|原句|经上|经里|经中|哪[一几]?[段句]|那[一几]?[段句]|怎[么样]说|出自|全文|背诵/;

/** 去标点的正文 + 每个字在原文里的位置：找得到，也指得回去 */
const flatCache = new Map();
function flat(text) {
  let f = flatCache.get(text);
  if (f) return f;
  let s = '';
  const at = [];
  for (let i = 0; i < text.length; i++) {
    const n = normForMatch(text[i]);
    if (n) { s += n; for (let k = 0; k < n.length; k++) at.push(i); }
  }
  f = { s, at };
  if (flatCache.size > 40) flatCache.clear();
  flatCache.set(text, f);
  return f;
}

/** 两句里最长的一段相同文字（都已去标点），短于 min 不算 */
function longestCommon(q, s, min) {
  for (let n = Math.min(q.length, 24); n >= min; n--) {
    for (let i = 0; i + n <= q.length; i++) {
      const at = s.indexOf(q.slice(i, i + n));
      if (at >= 0) return { at, n };
    }
  }
  return null;
}

/** 从命中的字往外扩到整句：前头到上一个句号，后头够 size 字再收在句号上 */
function passageAt(text, i, size = 260) {
  const from = Math.max(text.lastIndexOf('。', i - 1), text.lastIndexOf('\n', i - 1)) + 1;
  let to = text.indexOf('。', Math.min(text.length, from + size));
  const nl = text.indexOf('\n', i);
  if (nl >= 0 && nl - from > 60 && (to < 0 || nl < to)) return text.slice(from, nl);
  to = to < 0 ? text.length : to + 1;
  return text.slice(from, to);
}

/** 提问里点了经名、又引了经句或问原文的，直接到经里找那一段。
 *  没点经名时，只有引了一句（六字以上）且五经里逐字有，才算。找不到回 null，照旧检索。 */
export function findSutra(question, sutras) {
  const q = foldHan(question);
  const named = namedIn(q);
  const pool = (named.length ? named : SUTRAS).filter((x) => sutras.has(x.path));
  const clauses = [...q.matchAll(QUOTED)].flatMap((m) => m[1].split(/[，。、；：！？．,…]+/))
    .map(normForMatch).filter((c) => c.length >= (named.length ? 4 : 6) && !SUTRAS.some((x) => x.re.test(c)));
  let best = null;
  for (const x of pool) {
    const text = sutras.get(x.path);
    const f = flat(text);
    const hits = clauses.map((c) => f.s.indexOf(c)).filter((n) => n >= 0);
    if (hits.length && (!best || hits.length > best.score)) best = { x, text, i: f.at[hits[0]], score: hits.length };
  }
  if (!best && named.length && WANTS_TEXT.test(q)) {
    // 没加引号：「阿弥陀经里不可以少善根那段原文」—— 找提问与经文最长的相同一段
    let rest = q;
    for (const x of named) rest = rest.replace(new RegExp(x.re.source, 'g'), ' ');
    const parts = rest.split(/[^\p{Script=Han}]+/u).filter((p) => p.length >= 4);
    for (const x of pool) {
      const text = sutras.get(x.path);
      const f = flat(text);
      for (const p of parts) {
        const hit = longestCommon(p, f.s, 4);
        if (hit && (!best || hit.n > best.score)) best = { x, text, i: f.at[hit.at], score: hit.n };
      }
    }
  }
  if (!best) return null;
  return {
    id: `sutra:${best.x.path}`,
    metadata: { t: passageAt(best.text, best.i), title: best.x.name, series: '净土五经', path: best.x.path, kind: '佛经' },
  };
}

/* ================= 引文核对 =================
   只作信号，不改写已经流式发出去的内容。查三件事：
   一、[n] 有没有越出资料范围；
   二、加引号的直引能不能在资料里逐字找到。紧跟着编号的只比那一段；没跟编号的（八字以上）比全部资料 ——
       从前没跟编号的一概不看，一句引错了、另一句短的对上了，照样报「已逐字对上」；
   三、说成是经文的，还要拿经文本身来对。讲记里常把「执持名号……一心不乱」缩成一句来讲，
       只比讲记就对得上，可它不是经文原样。 */
const QRE = /[「“"]([^「」“”"\n]{2,160})[」”"]\s*((?:\[\d{1,2}\]\s*)*)/g;
const SAYS_SUTRA = /经文|原文|经云|经言|经上|经里|经中/;

/** 引文里的省略号把它分成几截：每截都要有，次序也不能颠倒 */
function inOrder(quote, hay) {
  const segs = String(quote).split(/…+|\.{3,}|⋯+/).map(normForMatch).filter(Boolean);
  let from = 0;
  for (const s of segs) {
    const i = hay.indexOf(s, from);
    if (i < 0) return false;
    from = i + s.length;
  }
  return segs.length > 0;
}

export function validateCitations(reply, ctxTexts, { q = '', sutras = new Map() } = {}) {
  const text = String(reply || '');
  const N = ctxTexts.length;
  const nums = [...text.matchAll(/\[(\d{1,2})\]/g)].map((m) => +m[1]);
  const invalid = nums.filter((n) => n < 1 || n > N).length;
  const ctx = ctxTexts.map(normForMatch);
  const nq = normForMatch(q);
  const named = namedIn(foldHan(q));
  let quoteChecked = 0, quoteOk = 0, sutraBad = 0;
  for (const m of text.matchAll(QRE)) {
    const quote = m[1], n = normForMatch(quote);
    if (n.length < 2) continue;
    const refs = [...m[2].matchAll(/\d+/g)].map((x) => +x[0]);
    // 说成经文的：前头这半句里点了经名或说「经文」「原文」，且经名认得出
    const lead = text.slice(Math.max(0, m.index - 26), m.index).split(/[。\n！？]/).pop();
    const by = namedIn(foldHan(lead));
    const claim = by.length ? by : SAYS_SUTRA.test(foldHan(lead)) ? named : [];
    const books = claim.map((x) => sutras.get(x.path)).filter(Boolean);
    if (n.length >= 6 && books.length && /[，。、；：．…]/.test(quote)) {
      quoteChecked++;
      if (books.some((t) => inOrder(quote, flat(t).s))) quoteOk++; else sutraBad++;
      continue;
    }
    if (refs.length) {
      quoteChecked++;
      if (refs.some((r) => r >= 1 && r <= N && inOrder(quote, ctx[r - 1]))) quoteOk++;
    } else if (n.length >= 8 && !nq.includes(n)) {
      quoteChecked++;
      if (ctx.some((c) => inOrder(quote, c)) || [...sutras.values()].some((t) => inOrder(quote, flat(t).s))) quoteOk++;
    }
  }
  return {
    cited: nums.length, invalid, quoteChecked, quoteOk, ...(sutraBad ? { sutraBad } : {}),
    faithful: invalid === 0 && quoteOk === quoteChecked,
  };
}

/* ================= 出处里挑原句 =================
   出处卡、原文卡与海报都要一句完整的原话。160 字的摘录是硬截的，常从半句开始；
   这里从命中的那一段里挑与「提问 + 引用它的那几句答话」最贴的一到三句，**逐字取自原文，一字不改**。 */
const SENT = /[^。！？\n]+[。！？]+[”’」』）]*/g;

/** 论疏常设「問曰……答曰……」：問的那几句是假设别人来难的话，不是作者的主张，单引出来就成了颠倒。
 *  切块从半中间起、先碰到「答」的，前头那截也算問。 */
function askedRanges(t) {
  const marks = [...t.matchAll(/(問|答)(?:曰|：|。)/g)];
  const out = [];
  if (marks[0]?.[1] === '答') out.push([0, marks[0].index]);
  marks.forEach((m, i) => { if (m[1] === '問') out.push([m.index, marks[i + 1]?.index ?? t.length]); });
  return out;
}

/** 这一段里可以单独引出来的整句：不要提问的话、卷题、所注的经文 */
function sentencesOf(m) {
  const t = String(m.metadata.t || '');
  const path = m.metadata.path || '';
  const old = /^(?:oy|jl)\d+\//.test(path);
  const asked = old ? askedRanges(t) : [];
  const intact = isSutra(path) || m.stage || (path.startsWith('qa/') && t.length < 650);
  const out = [];
  let at = 0;
  t.split('\n').forEach((line, li) => {
    const from = at;
    at += line.length + 1;
    if (old && /^(?:(?:#{2,3}|[~>|!-]) |[△○◎▲□])/.test(line)) return;   // 标题、署名、所注经文、偈颂、科判都不单引
    if (/^\s*问[：:]/.test(line) || /^——/.test(line.trim())) return;
    if (!li && path.startsWith('qa/')) return;   // 问答的头一行是题目
    const ln = line.replace(/^\s*(?:大安法师|大安|法师|师)?答[：:]\s*/, '');
    (ln.match(SENT) || []).forEach((s, si) => {
      if (!li && !si && !intact) return;   // 切块的头一句多半是半句
      const c = s.trim();
      const pos = from + line.indexOf(c);
      if (old && /^(?:[一二三四五六七八九十○]+、)?「[^」]*」(?:至「[^」]*」)?[者]?下，/.test(c)) return;   // 「二、『又先』下，约……释」是科文
      if (asked.some(([a, z]) => pos >= a && pos < z)) return;
      // 括号、引号要成对，否则一定是截断的
      if ((c.match(/[“「『（《]/g) || []).length !== (c.match(/[”」』）》]/g) || []).length) return;
      out.push({ s: c, li, si });
    });
  });
  return out;
}

export function keySentences(matches, question, answer) {
  const keys = {};
  let best = 0, bestScore = 0;
  const parts = String(answer || '').split(/(?<=[。！？\n])/);
  const quotes = [...String(answer || '').matchAll(QRE)].map((x) => normForMatch(x[1])).filter((x) => x.length >= 8);
  const grams = (s) => new Set(cjkBigrams(foldHan(s)));
  const gq = grams(question);
  matches.forEach((m, i) => {
    const n = i + 1;
    const said = parts.filter((p) => p.includes(`[${n}]`)).join('');
    if (!said && !(i === 0 && isSutra(m.metadata.path))) return;
    const gs = grams(said);
    const list = sentencesOf(m);
    let top = null;
    list.forEach((o, j) => {
      const g = [...grams(o.s)];
      if (g.length < 5 || o.s.length > 170 || /？[”’」』）]*$/.test(o.s)) return;   // 设问的话不单引
      const hit = g.reduce((v, b) => v + (gq.has(b) ? 1.8 : 0) + (gs.has(b) ? 1 : 0), 0);
      const quoted = quotes.some((x) => normForMatch(o.s).includes(x)) ? 6 : 0;
      const score = hit / Math.sqrt(g.length + 6) + quoted;
      if (!top || score > top.score) top = { score, j };
    });
    if (!top) return;
    // 短句补上紧接着的一两句，意思才完整；不跨段
    let k = top.j, s = list[k].s;
    while (s.length < (isSutra(m.metadata.path) ? 90 : 46) && list[k + 1] && list[k + 1].li === list[k].li && list[k + 1].si === list[k].si + 1 && !/？[”’」』）]*$/.test(list[k + 1].s)
      && s.length + list[k + 1].s.length <= 130) s += list[++k].s;
    keys[n] = s;
    if (isMixed(m.metadata.path)) return;   // 合刊里几个人的话混在一起，不单抽出来署名
    if (m.pinned && !said) return;          // 经文列在资料里、答话却没引到，就不当作这一答的依据
    const times = said ? parts.filter((p) => p.includes(`[${n}]`)).length : 0;
    const w = top.score * (1 + 0.12 * times) + (m.pinned ? 100 : 0);
    if (w > bestScore) { bestScore = w; best = n; }
  });
  return { keys, best };
}

/* ================= 字形 =================
   蕅益大师文库的资料是繁体，模型抄着抄着，自己的话也跟着写成繁体，提问的人用的却是简体。
   引号与书名号里的照原书不动，其余转成简体。逐字流式，记住上一段停在引号里还是外。 */
export function plainSimplifier(toSimplified) {
  const close = { '「': '」', '『': '』', '“': '”', '《': '》' };
  let stack = [];
  return (chunk) => {
    let out = '';
    for (const ch of chunk) {
      if (ch === '\n') stack = [];                       // 引号没配对也只错这一行
      if (stack.length && ch === stack[stack.length - 1]) { stack.pop(); out += ch; continue; }
      if (close[ch]) { stack.push(close[ch]); out += ch; continue; }
      out += stack.length || ch === '乾' ? ch : toSimplified(ch);   // 「乾坤」的乾不转成干
    }
    return out;
  };
}
