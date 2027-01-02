// 莲宝（原「问法」「问道」，2026-12 改名）：文库 RAG 问答（检索 → 流式作答 → 引用跳原文）。
// 依据五选一（A3）：大安法师文库、蕅益大师文库、经论文库（本站 /api/ask，后两者带 lib:'oy'、lib:'jl'）/ 印光法师文钞（文钞站的问答服务）/
// 大安与文钞都看。一答只依一位大德的文字，「都看」也是分节各答各的 —— 谁的话归谁，不可混。
//
// 2026-09 重做为独占整屏的请益堂：语录式「问／答」、出处卡、往问（本机近 30 段）。
// 2026-12-29 再改（稿：项目资料夹 莲宝聊天設計/）：答话先给结论，接着是一段原文（谁说的标明白），
// 其余分节收起；连着的角标并成一枚「出处 1、2」；出处逐篇可翻、标出依据的那几句；分享做成朱砂海报。
//
// 对话状态（往问各段与在途请求）只此一处用得着，故随模块一起走；
// 事件层（app.js）要摸它时走下面几个访问器，不直接改状态，免得两处各记一份。
// 繁简转换与海报由外部注入：在此 import 简繁那套，依赖链会绕回 app.js 成环。

import { $, esc, toast, setLS, delLS } from './util.js';
import { makeAskQuote, makeAskAnswer } from './poster-ask.js';
import { whoSaid, isMixed, isSutra } from './sources.js';
import { bjParts } from './station.js';
import { announce } from './a11y.js';
import { askWenchao } from './wenchao.js';
import { isOy, isCbPath } from './oytext.js';
import { bindMic } from './mic.js';

/* ================= 状态 ================= */
const LS_KEY = 'fy.chats';
const MAX_THREADS = 30;   // 往问最多留几段
const MAX_MSGS = 40;      // 每段最多留几条（问答各算一条）

let threads = [];         // 往问：[{ id, ts, msgs: [{ role, content, sources?, verify?, keys?, best? }] }]
let cur = null;           // 当前这一段（也在 threads 里）
let streaming = false;
let askCtrl = null;       // 流式请求控制器（停止生成用）
let live = null;          // 正在作答的那一则（还没入历史）：角标要查得到出处
let lib = null;           // 文库目录：今日一问从问答里取，由 buildWenda 注入

// 繁简转换由外部注入：海报走 canvas，不经 DOM 转换器，得自己转一道
let trans = () => (x) => x;
export function initAsk(o) {
  trans = o.trans || trans;
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const freshThread = () => ({ id: newId(), ts: Date.now(), msgs: [] });
// 「答过了」不算护栏定句：被拒的一问之后，输入框该提示重新问，而不是「接着问」
const answered = (t) => t.msgs.some((m) => m.role === 'assistant' && !refusalKind(m));
const firstQ = (t) => t.msgs.find((m) => m.role === 'user')?.content || '';
// 往问只留答过东西的段：只挨了一句护栏定句的（离题、检索坏了）不值得留，当前这段除外
const listed = () => threads.filter((t) => t.msgs.length && (t === cur || answered(t))).sort((a, b) => b.ts - a.ts);

// 常问：栏目眉标 + 问句。问句要是文库里答得出的，别放一句好听但检索不到的
const STARTERS = [
  ['念佛', '如何对治念佛时的昏沉散乱？'],
  ['信愿', '什么是信愿行三资粮？'],
  ['临终', '临终助念应该注意什么？'],
  ['经论', '《往生论注》讲了什么？'],
  ['入门', '初学净土，应如何下手？'],
];

// 依据选了蕅益大师文库时换这一组
const STARTERS_OY = [
  ['净土', '《阿弥陀经要解》怎样讲信愿行？'],
  ['持名', '什么是事持，什么是理持？'],
  ['教观', '藏、通、别、圆四教怎样分别？'],
  ['戒律', '《梵网经》十重戒是哪十条？'],
  ['修心', '蕅益大师怎样讲现前一念心？'],
];

// 依据选了经论文库时换这一组
const STARTERS_JL = [
  ['教观', '《天台四教仪》怎样讲圆教初住？'],
  ['位次', '别教初住断什么惑？'],
  ['净土', '《往生论注》怎样讲五念门？'],
  ['观经', '善导大师怎样讲至诚心？'],
  ['止观', '《摩诃止观》讲的十乘观法是哪十种？'],
];

/* ================= 依据（A3） ================= */
const BASIS_NOTE = {
  daan: () => `讲记与问答${lib ? ` ${corpusSize(lib)} 篇` : ''}，白话，初学易懂`,
  wc: () => '书信与文章，浅近文言',
  oy: () => `著述${lib ? ` ${lib.series.filter(isOy).length} 部` : ''}，文言，引文照原书用繁体`,
  jl: () => `佛经与论疏${lib ? ` ${lib.series.filter((s) => s.lib === 'jl').length} 部` : ''}，文言，引文用繁体`,
  both: () => '分两节作答，各依各的原文',
};
const BASES = { daan: '大安法师文库', wc: '印光法师文钞', oy: '蕅益大师文库', jl: '经论文库', both: '大安与文钞都看' };
export function askBasis() { const b = localStorage.getItem('fy.askBasis'); return BASES[b] ? b : 'daan'; }
export function setAskBasis(b) {
  if (!BASES[b]) return;
  setLS('fy.askBasis', b, true);
  syncBasisUI();
}
export function syncBasisUI() {
  const el = $('#askBasisName');
  if (!el) return;
  el.textContent = BASES[askBasis()];
  $('#askBasisBtn').setAttribute('aria-label', `选择依据，现在是${BASES[askBasis()]}`);
}
/** 选依据的抽屉（#cntSheet，mode='basis'）：写全名，并说明是白话还是文言 */
export function basisSheetHtml() {
  const b = askBasis();
  return `<div role="radiogroup" aria-label="依据">${Object.keys(BASES).map((k) => `<button class="bs-opt${k === b ? ' on' : ''}" role="radio" aria-checked="${k === b}" data-basis="${k}">
    <i aria-hidden="true"></i><span><b>${BASES[k]}</b><small>${esc(BASIS_NOTE[k]())}</small></span></button>`).join('')}</div>
    <p class="lb-tip">从下一问起改用新选的文库，前面的问答不变。</p>`;
}

/* ================= 日期 ================= */
const CN = '零一二三四五六七八九';
const cnDay = (d) => d < 10 ? CN[d] : d < 20 ? '十' + (d % 10 ? CN[d % 10] : '') : CN[Math.floor(d / 10)] + '十' + (d % 10 ? CN[d % 10] : '');
const cnMonth = (m) => m < 11 ? CN[m] : '十' + CN[m - 10];
const bjKey = (ms) => { const p = bjParts(ms); return `${p.y}-${p.mo}-${p.d}`; };
const cnDate = (ms) => { const p = bjParts(ms); return `${cnMonth(p.mo)}月${cnDay(p.d)}日`; };

/** 今天 / 昨天 / 更早（group=true）或具体日期 */
function dayLabel(ms, group = false) {
  const now = Date.now();
  if (bjKey(ms) === bjKey(now)) return '今天';
  if (bjKey(ms) === bjKey(now - 86400000)) return '昨天';
  return group ? '更早' : cnDate(ms);
}

/* ================= 持久化 =================
   fy.chats = { cur, threads }：往问最多 30 段、每段 40 条，按最近提问倒序。
   旧版只存一段（fy.chat），首次读到时并进来，不丢用户手上那段对话。
   刻意不随莲号同步（见 sync.js）：属私事且量大。 */
export function saveChat() {
  const list = listed().slice(0, MAX_THREADS)
    .map((t) => ({ id: t.id, ts: t.ts, msgs: t.msgs.slice(-MAX_MSGS) }));
  setLS(LS_KEY, JSON.stringify({ cur: cur && cur.msgs.length ? cur.id : null, threads: list }), true);
}

export function loadChat() {
  let data = null;
  try { data = JSON.parse(localStorage.getItem(LS_KEY)); } catch { /* 没有或坏了 */ }
  threads = Array.isArray(data?.threads)
    ? data.threads.filter((t) => t && t.id && Array.isArray(t.msgs) && t.msgs.length)
    : [];
  cur = threads.find((t) => t.id === data?.cur) || null;
  // 旧版单段对话并入；当时正在看的就是它，接着看
  try {
    const old = JSON.parse(localStorage.getItem('fy.chat'));
    if (old?.msgs?.length) {
      const t = { id: newId(), ts: Date.now(), msgs: old.msgs };
      threads.unshift(t);
      if (!cur) cur = t;
    }
  } catch { /* 没有旧数据 */ }
  delLS('fy.chat');
  if (!cur) { cur = freshThread(); threads.unshift(cur); }
  renderLog();
  // 回到上次那一段：停在最近一答，接着问
  if (cur.msgs.length) { const el = $('#askLog'); el.scrollTop = el.scrollHeight; }
  syncAskUI();
}

/* ================= 段落（往问） ================= */
function tidy() { threads = threads.filter((t) => t.msgs.length || t === cur); }

/** 新问：旧对话自动存入往问，不再弹窗确认 */
export function newThread() {
  if (streaming) abortAsk();
  if (!cur.msgs.length) { renderLog(); return; }   // 已是空段，不必再开
  const had = answered(cur);
  cur = freshThread();
  threads.unshift(cur);
  tidy(); saveChat(); renderLog(); syncAskUI();
  if (had) toast('已存入往问');
  $('#askText')?.focus({ preventScroll: true });
}

export function openThread(id) {
  const t = threads.find((x) => x.id === id);
  if (!t || t === cur) return;
  if (streaming) abortAsk();
  cur = t;
  tidy(); saveChat(); renderLog(); syncAskUI();
}

export function clearThreads() {
  threads = [];
  cur = freshThread();
  threads.unshift(cur);
  saveChat(); renderLog(); syncAskUI();
}

/** 往问抽屉正文（复用念佛弹层 #cntSheet，mode='asklog'） */
export function histSheetHtml() {
  const list = listed();
  if (!list.length) return '<p class="hist-empty">还没有往问。问过的，会留在这里。</p>';
  let h = '', g = '';
  for (const t of list) {
    const gl = dayLabel(t.ts, true);
    if (gl !== g) { g = gl; h += `<p class="ask-eyebrow hist-d">${gl}</p>`; }
    const n = t.msgs.filter((m) => m.role === 'user').length;
    h += `<button class="hist-i${t === cur ? ' cur' : ''}" data-load-thread="${t.id}">
      <span>${esc(firstQ(t))}</span><small>${t === cur ? '当前' : n + ' 问'}</small></button>`;
  }
  return h + '<p class="hist-note">只存在本机，近 30 段；清除浏览器数据即失</p>'
    + '<button class="hist-clear" data-clear-threads>清空往问</button>';
}

/* ================= 页面态 ================= */
/** 发送键是否可按、停止态、输入框提示语，都由这一处统一刷新 ——
    分散在各调用点必漏，漏掉的那次就是一个死键。 */
export function syncAskUI() {
  const btn = $('#askSend');
  const inp = $('#askText');
  if (!btn || !inp) return;
  const over = overBy();
  btn.disabled = !streaming && (!inp.value.trim() || over > 0);
  const mic = $('#askMic');
  if (mic) mic.disabled = streaming;      // 作答时「停止」要一直按得到，录音条不来占位
  syncLeft(over);
  btn.classList.toggle('stop', streaming);
  const label = streaming ? '停止' : '提问';
  if (btn.dataset.t !== label) { btn.dataset.t = label; btn.textContent = label; }
  btn.setAttribute('aria-label', streaming ? '停止作答' : '提问');
  inp.placeholder = streaming ? '莲宝正在整理' : cur && answered(cur) ? '接着问' : '点这里写您的问题';
}

/* —— 字数 ——
   服务器只收 300 字。原先靠 maxlength，写满就打不进去、粘贴和语音转来的多出部分悄悄没了，人不知道。
   现在多写的都留着：快满时说还能写几字，超了说超出几字，删短了才能提问。 */
const MAX_Q = 300;
const NEAR = 50;           // 剩这么多字起才显示，平常不打扰
const overBy = () => $('#askText').value.trim().length - MAX_Q;
let wasOver = false;
function syncLeft(over) {
  const el = $('#askLeft');
  if (!el) return;
  const show = over > -NEAR;
  el.hidden = !show;
  $('.ask-note').hidden = show;
  el.classList.toggle('over', over > 0);
  // 数字单放一格：前后的话不变，外文界面就不必每打一个字翻译一次
  el.innerHTML = !show ? '' : over > 0 ? `超出 <b>${over}</b> 字，请删短些` : over === 0 ? '写满 300 字了' : `还能写 <b>${-over}</b> 字`;
  if (over > 0 && !wasOver) announce(`超出 ${over} 字，请删短些再提问`);   // 只在刚超出时念一次，不逐字念
  wasOver = over > 0;
}

/* —— 草稿 ——
   写到一半刷新、关掉再开，字还在。只存本机，提问后清掉。 */
const DRAFT_KEY = 'fy.askDraft';
let draftT = 0;
function keepDraft(now = false) {
  clearTimeout(draftT);
  const put = () => { const v = $('#askText').value; if (v.trim()) setLS(DRAFT_KEY, v); else delLS(DRAFT_KEY); };
  if (now) put(); else draftT = setTimeout(put, 300);
}
/** 输入框里的字变了（打字、粘贴、语音转来）：长高、字数、草稿一并跟上。 */
export function onAskInput() { growInput(); syncAskUI(); keepDraft(); }
/** 开页时把上次没问出去的字放回来。 */
export function initDraft() {
  const box = $('#askText');
  let v = null;
  try { v = localStorage.getItem(DRAFT_KEY); } catch { /* 存储不可用 */ }
  if (v && !box.value) { box.value = v; growInput(); syncAskUI(); }
  // 手机切走或关页时，300 毫秒的那一拍可能来不及，补存一次
  window.addEventListener('pagehide', () => keepDraft(true));
}
/** 从输入框提问（按钮与 Enter 共用）。超了字数不送，字留着。 */
export function askFromBox() {
  if (streaming) return;
  if (overBy() > 0) { toast(`超出 ${overBy()} 字，请删短些再提问`); return; }
  sendQuestion($('#askText').value);
}

/** 输入框随字数长高。上限只写在 CSS（.ask-composer textarea 的 max-height），
    此处不复述那个数字；超上限后 textarea 自己出滚动条。传 reset 则回到单行。 */
export function growInput(reset = false) {
  const el = $('#askText');
  if (!el) return;
  el.style.height = '';
  if (reset) return;
  el.style.height = el.scrollHeight + 'px';
}

/* —— 供事件层使用的访问器（不外露可变状态） —— */
export const isAsking = () => streaming;
export const abortAsk = () => askCtrl?.abort();
export const chatMsg = (i) => cur?.msgs[i];
export const chatCount = () => cur?.msgs.length || 0;

/* —— 作答时的滚动跟随 ——
   会话卷自己滚（不再是整页）。判断沿用聊天室那套「贴底才跟、翻看前文不打断」。 */
const STICK_SLACK = 120;   // 距底多少像素之内算「还贴着底」
const logEl = () => $('#askLog');
function nearBottom() {
  const el = logEl();
  return el.scrollHeight - el.clientHeight - el.scrollTop < STICK_SLACK;
}
let stickRaf = 0;
let stickCap = null;   // 本轮问答的那一则：跟随只跟到它的问题顶到上沿为止
function stickToBottom() {
  // 逐字追加会密集触发，合并到下一帧滚一次；用瞬时而非平滑 —— 连续发起平滑滚动会彼此打架，反而抖。
  // 回答长过一屏时不再一路追到底：问题停在上沿，从回答开头读起（长辈不必再往回翻）
  cancelAnimationFrame(stickRaf);
  stickRaf = requestAnimationFrame(() => {
    const el = logEl();
    let to = el.scrollHeight;
    if (stickCap && stickCap.isConnected) {
      const top = stickCap.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8;
      to = Math.min(to, Math.max(0, top));
    }
    el.scrollTop = to;
  });
}

/* —— 软键盘 ——
   fixed 满屏的面不随软键盘缩（iOS 与新版安卓 Chrome 都只缩可视视口），
   输入框会被键盘压在底下。按可视视口把面收一收，键盘收起再放回去。 */
if (window.visualViewport) {
  const fit = () => {
    const v = $('#view-wenda');
    if (!v) return;
    const vv = window.visualViewport;
    const shrunk = document.body.dataset.view === 'wenda' && vv.height < window.innerHeight - 100;
    const stick = shrunk && nearBottom();
    v.style.height = shrunk ? `${vv.height}px` : '';
    v.style.top = shrunk ? `${vv.offsetTop}px` : '';
    if (stick) stickToBottom();
  };
  window.visualViewport.addEventListener('resize', fit);
  window.visualViewport.addEventListener('scroll', fit);
}

/* ================= 渲染 ================= */

// 文库规模由调用方给出：问法模块不持有目录数据，免得和 app.js 各存一份
/** 莲宝查得到的篇数：只算已进检索索引的讲记与问答，免得说大了 */
const corpusSize = (l) => l.series.reduce((n, s) => n + (s.lib ? 0 : s.count), 0) + l.qaCount;

export function buildWenda(library) {
  lib = library;
  syncBasisUI();
  if (cur && !cur.msgs.length) renderLog();   // 空态里的「今日一问」要等目录到了才有
}

export function pathToHash(path) {
  if (path.startsWith('qa/')) return '#qa/' + Number(path.slice(3).replace('.txt', ''));
  if (path.startsWith('wc/')) return '#wc/' + path.slice(3);
  const m = path.match(/^(\w+)\/(\d+)\.txt$/);
  return m ? `#read/${m[1]}/${Number(m[2])}` : '#wenku';
}

/** 今日一问：从《学佛问答》有文字稿的条目里按北京日期确定性取一条（与排播同一思路，天下同题）。
    只取问句形的标题 —— 「法要逗机」这类语录式标题拿来当问题会问得莫名其妙。 */
const qaPool = () => (Array.isArray(lib?.qa) ? lib.qa : []).filter((i) => (i.path || i.text) && i.title   // library.json 里的问答条目是 { n, title, path }
  && (/[？?]$/.test(i.title) || /如何|怎样|怎么|为什么|为何|是否|能否|可否|什么|吗/.test(i.title)));
function todayQuestion() {
  const pool = qaPool();
  if (!pool.length) return null;
  let h = 0;
  for (const ch of bjKey(Date.now())) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[h % pool.length];
}

/** 常问三条。换一批：头一批是挑好的，往后从《学佛问答》里随取（都答得出）；蕅益大师文库、经论文库各在自家五条里轮 */
let starterTurn = 0;
function starters() {
  const own = { oy: STARTERS_OY, jl: STARTERS_JL }[askBasis()];
  if (own) return [0, 1, 2].map((i) => own[(starterTurn * 3 + i) % own.length][1]);
  const pool = starterTurn ? qaPool().filter((i) => i.title.length >= 8 && i.title.length <= 20).map((i) => i.title) : [];
  if (pool.length < 3) return [0, 1, 2].map((i) => STARTERS[(starterTurn * 3 + i) % STARTERS.length][1]);
  const out = new Set();
  while (out.size < 3) out.add(pool[Math.floor(Math.random() * pool.length)]);
  return [...out];
}
const askRow = (q) => `<button class="ask-row" data-q="${esc(q)}"><span>${esc(q)}</span><i>问</i></button>`;
const startersHtml = () => starters().map(askRow).join('');
export function moreStarters() {
  starterTurn++;
  const box = $('#askStarters');
  if (box) box.innerHTML = startersHtml();
}

function emptyHtml() {
  const old = ['oy', 'jl'].includes(askBasis());
  const today = old ? null : todayQuestion();   // 今日一问取自大安法师的《学佛问答》，不拿去问蕅益大师文库、经论文库
  const last = listed().find((t) => t !== cur && answered(t));
  return `<div class="ask-empty">
    <div class="ask-art" aria-hidden="true"></div>
    <h2 class="ask-h">您想问什么？</h2>
    <p class="ask-lead">莲宝翻阅原典作答，每句都能点开原文。</p>
    ${today ? `<section class="ask-today">
      <div><small>今日一问 · ${cnDate(Date.now())}</small><b>${esc(today.title)}</b></div>
      <button data-q="${esc(today.title)}">问这题</button>
    </section>` : ''}
    <section class="ask-group">
      <p class="ask-lab">大家常问<button data-more-q>换一批</button></p>
      <div id="askStarters">${startersHtml()}</div>
    </section>
    ${last ? `<button class="ask-last" data-load-thread="${last.id}"><small>接着上次的</small><span>${esc(firstQ(last))}</span></button>` : ''}
  </div>`;
}

const oldSrc = (s) => isCbPath(s.path || '');   // 蕅益大师文库与经论文库：繁体原文，不过字表
const raw = (s) => (oldSrc(s) ? ' data-raw' : '');

// 答里抄录的繁体原文：选了繁体界面时别再过一遍字表，否则「經云」会变成「經雲」。只看有没有常见的繁体专用字
const TRAD_RE = /[無說經義為於觀眾應與釋證實則總滅覺禪淨業寶體論種聞見處讀從時來過個們這對發願戒歸總緣諸學頓漸圓藏別]/;
const rawQuotes = (h) => h.replace(/「[^「」]{4,}」|“[^“”]{4,}”/g, (q) => (TRAD_RE.test(q) ? `<span data-raw>${q}</span>` : q));

/* ================= 出处 ================= */
/** 篇名常以书名起头（「复永嘉某居士昆季书 第3讲」），书名号里已写了一遍，这里去掉重复的那截 */
function srcTitle(s) {
  const t = String(s.title || '');
  const ser = String(s.series || '').trim();
  // 书名常带讲经地点的括注（「佛说阿弥陀经（新加坡）」），篇名里却不带，故两种都比一比
  const bare = ser.replace(/\s*[（(][^（）()]*[）)]\s*$/, '');
  for (const head of [ser, bare]) {
    if (head && t.startsWith(head)) {
      const rest = t.slice(head.length).replace(/^[\s·・:：、,，-]+/, '');
      if (rest && !/^[（(]/.test(rest)) return rest;   // 剩下只是括注的，不算去重
    }
  }
  return t;
}
/** 经论文库的出处写「卷十九 · 十行品第二十一之一」：同名的位次靠章节（sec）分清是哪一教。
 *  篇名里列的整卷品目不必再写；只有一卷的书不写「全一卷」 */
function placeOf(s) {
  const t = srcTitle(s);
  if (!s.sec) return t;
  const juan = t.split('\u3000')[0];
  return juan === '全一卷' ? s.sec : `${juan} · ${s.sec}`;
}
/** 经文照印祖校订本，停顿原是「．」；摆给人看时换成今天的逗号，字一个不动 */
const modern = (s, t) => (isSutra(s.path) ? t.replace(/．/g, '，') : t);
/** 160 字的摘录是硬截的，常从半句开始：去掉问答的题头与开头那半句 */
function cleanX(s) {
  let t = String(s.x || '').trim();
  const a = t.match(/答[：:]\s*(.+)$/s);
  if (s.kind === '问答' && a && a[1].length > 12) return a[1];
  if (/^[，。、；：！？”’」』）]/.test(t)) t = t.replace(/^[^。！？]*[。！？”’」』）]+/, (m) => (m.length < t.length - 20 ? '' : m));
  else {
    const m = t.match(/^[^。！？]{0,50}[。！？][”’」』）]*/);
    if (m && s.kind !== '佛经' && t.length > 150 && t.length - m[0].length > 40) t = t.slice(m[0].length);
  }
  return t.replace(/^[，。、；：！？”’」』）\s]+/, '');
}
/** 摆在卡片上的一句：有服务端挑好的原句就用它，没有（文钞、旧的往问）才用摘录 */
const lineOf = (s, m) => {
  const k = m?.keys?.[s.n];
  return modern(s, k || (cleanX(s) + (cleanX(s) ? '…' : '')));
};
const tagHtml = (w) => (w.tag ? `<span class="k k-${w.k || 'x'}">${w.tag}</span>` : '');
const whoHtml = (s, extra = '') => { const w = whoSaid(s); return `<div class="lb-who">${tagHtml(w)}${w.who ? `<b${raw(s)}>${esc(w.who)}</b>` : ''}${extra}</div>`; };
const nameHtml = (s) => `<span${raw(s)}>《${esc(s.series)}》${esc(placeOf(s))}</span>`;

/** 角标与出处卡点开的是哪一答：右栏的算最近一答，正在作答的还没入历史 */
function msgOf(el) {
  if (el.closest('#askRail')) return [...cur.msgs].reverse().find((m) => m.sources?.length);
  const mi = el.closest('.ex')?.dataset.mi;
  return mi === undefined ? live : cur.msgs[Number(mi)];
}
export function citedOf(m) {
  const n = new Set([...String(m?.content || '').matchAll(/\[(\d{1,2})\]/g)].map((x) => Number(x[1])));
  const used = (m?.sources || []).filter((s) => n.has(s.n));
  return used.length ? used : m?.sources || [];
}

function inline(h, sources, cited) {
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');   // 最简 Markdown：加粗
  if (sources.some(oldSrc)) h = rawQuotes(h);
  // [1][2][6] → 一枚「出处 1、2、6」：三个小方块手指难点准，并成一枚好按
  return h.replace(/(?:\s*\[\d{1,2}\])+/g, (run) => {
    const ns = [...new Set([...run.matchAll(/\d+/g)].map((x) => Number(x[0])))];
    const ok = ns.filter((n) => sources[n - 1]);
    if (!ok.length) return run;
    ok.forEach((n) => cited.add(n));
    return `<button class="cite" data-cites="${ok.join(',')}" aria-label="看出处 ${ok.join('、')}">出处 ${ok.join('、')}</button>`;
  });
}

/** 答话拆成块：小标题 h、段落 p、要点 li（head 是要点开头加粗的那几个字） */
export function blocksOf(text) {
  // 模型有时把小标题又加粗，写成「**## 标题**」：去掉外面那层，才认得出是标题
  const lines = String(text).split(/\n+/).map((x) => x.trim().replace(/^\*\*\s*(#{1,4}\s.*?)\s*(?:\*\*)?$/, '$1')).filter(Boolean);
  const out = [];
  let last = 0;   // 这一节里上一条要点的号：中间隔了段落，也接着往下数，不会一路都是「1.」
  for (const ln of lines) {
    const li = ln.match(/^(?:([-•]|\*(?!\*))|[（(]?(\d{1,2})[.、)）])\s*(.+)$/);
    const hd = ln.match(/^#{1,4}\s*(.+?)\s*#*$/);
    if (hd) { out.push({ t: 'h', text: hd[1] }); last = 0; }
    else if (li) {
      const n = li[2] ? (Number(li[2]) > last ? Number(li[2]) : last + 1) : 0;
      if (n) last = n;
      out.push({ t: 'li', text: li[3], n });
    } else out.push({ t: 'p', text: ln });
  }
  return out;
}

/** 把块排成 HTML。lead：开头第一段（结论），单独放大；其余分节收在 details 里 */
function renderText(text, sources, streaming) {
  const cited = new Set();
  const blocks = blocksOf(text);
  const flow = (list) => {
    let out = '', open = '';
    const close = () => { if (open) { out += `</${open}>`; open = ''; } };
    for (const b of list) {
      const h = inline(esc(b.text), sources, cited);
      if (b.t !== 'li') { close(); out += `<p>${h}</p>`; continue; }
      const kind = b.n ? 'ol' : 'ul';
      if (open !== kind) { close(); out += `<${kind}>`; open = kind; }
      out += `<li${b.n ? ` value="${b.n}"` : ''}>${h}</li>`;
    }
    close();
    return out;
  };
  const first = blocks.findIndex((b) => b.t === 'h');
  const intro = first < 0 ? blocks : blocks.slice(0, first);
  let lead = '';
  if (intro[0]?.t === 'p' && plain(intro[0].text).length <= 150) lead = `<p class="a-lead">${inline(esc(intro.shift().text), sources, cited)}</p>`;
  let rest = intro.length ? `<div class="a-text">${flow(intro)}</div>` : '';
  if (first >= 0) {
    const secs = [];
    for (const b of blocks.slice(first)) { if (b.t === 'h') secs.push({ h: b.text, list: [] }); else secs[secs.length - 1].list.push(b); }
    // 末尾收束的一两段（「总之 …」）不随最后一节收起
    const end = secs[secs.length - 1], cutAt = end.list.findLastIndex ? end.list.findLastIndex((b) => b.t === 'li') : -1;
    const tail = cutAt >= 0 ? end.list.splice(cutAt + 1) : [];
    rest += secs.map((c, i) => {
      const n = c.list.filter((b) => b.t === 'li').length;
      return `<details class="a-sec"${streaming || !i ? ' open' : ''}><summary><b>${inline(esc(c.h), sources, cited)}</b><span class="sec-m">展开${n > 1 ? ` ${n} 条` : ''}</span><span class="sec-l">收起</span></summary>
        <div class="a-text">${flow(c.list)}</div></details>`;
    }).join('') + (tail.length ? `<div class="a-text a-end">${flow(tail)}</div>` : '');
  }
  if (streaming) {
    const end = /(<\/(?:p|li|b)>)(?![\s\S]*<\/(?:p|li|b)>)/, caret = '<span class="caret"></span>$1';
    if (rest) rest = rest.replace(end, caret); else lead = lead.replace(end, caret);
  }
  return { lead, rest, cited };
}
/** 去掉编号与加粗符，剩下给人看的字 */
const plain = (t) => String(t || '').replace(/\s*\[\d{1,2}\]/g, '').replace(/\*\*/g, '').trim();

const aiHead = (n) => `<div class="lb-who"><span class="k k-ai">莲宝整理</span>AI 依${n ? ` ${n} 篇` : ''}原文归纳</div>`;

/** 原文卡：这一答最要紧的一句原话，谁说的写在前头 */
function origHtml(m) {
  const s = m.best && m.sources?.[m.best - 1];
  const k = s && m.keys?.[m.best];
  if (!k) return '';
  return `<div class="lb-orig">${whoHtml(s)}<p class="lb-t"${raw(s)}>${esc(modern(s, k))}</p><p class="lb-s">${nameHtml(s)}</p>
    <div class="lb-row"><button data-cites="${s.n}">看原文</button><button data-share-one="${s.n}">把这句做成海报</button></div></div>`;
}

function srcRow(s, m) {
  const x = lineOf(s, m);
  return `<button class="src" data-cites="${s.n}" data-n="${s.n}"><span class="src-n">${s.n}</span><span class="src-t">${nameHtml(s)}${x ? `<small${raw(s)}>${esc(x)}</small>` : ''}</span></button>`;
}
/** 出处：按「谁说的」分组，佛经在前；列三篇，其余点开 */
function renderSources(m, all = false) {
  const list = citedOf(m);
  if (!list.length) return '';
  const groups = [];
  for (const s of list) {
    const w = whoSaid(s), key = w.tag + w.who;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push(g = { key, k: w.k, list: [] });
    g.list.push(s);
  }
  groups.sort((a, b) => ['jing', 'zu', 'shi', ''].indexOf(a.k) - ['jing', 'zu', 'shi', ''].indexOf(b.k));
  let left = all ? 99 : 3, hidden = 0;
  const html = groups.map((g) => {
    const show = g.list.slice(0, Math.max(left, 0)), rest = g.list.slice(show.length);
    left -= show.length;
    hidden += rest.length;
    return `<div class="src-g${show.length ? '' : ' src-r'}">${whoHtml(g.list[0], `<em>${g.list.length} 篇</em>`)}${show.map((s) => srcRow(s, m)).join('')}
      ${rest.length ? `<div class="src-r">${rest.map((s) => srcRow(s, m)).join('')}</div>` : ''}</div>`;
  }).join('');
  return `<div class="srcs">${html}${hidden ? `<button class="srcs-more" data-more>再看 ${hidden} 篇</button>` : ''}</div>`;
}

/* —— 出处抽屉（#cntSheet，mode='cite'）——
   一篇一篇翻；从正文里现取那一段，标出这一答依据的句子。 */
let citeAt = null;   // { m, list, i }
export function openCite(el) {
  const m = msgOf(el);
  if (!m) return '';
  const n = Number(String(el.dataset.cites).split(',')[0]);
  const list = citedOf(m);
  let i = list.findIndex((s) => s.n === n);
  if (i < 0) { list.push(m.sources.find((s) => s.n === n)); i = list.length - 1; }
  citeAt = { m, list, i };
  return citeHtml();
}
export function stepCite(d) {
  const n = citeAt.list.length;
  citeAt.i = (citeAt.i + d + n) % n;
  return citeHtml();
}
export const citeNow = () => citeAt?.list[citeAt.i];
export const citeMsg = () => citeAt?.m;
function citeHtml() {
  const { m, list, i } = citeAt;
  const s = list[i], key = m.keys?.[s.n];
  return `<div class="lb-orig lb-cite">${whoHtml(s)}<p class="lb-s">${nameHtml(s)}</p>
    <p class="lb-t" id="citeText"${raw(s)}>${esc(lineOf(s, m)) || '相关段落见原文'}</p></div>
    <p class="lb-tip" id="citeTip"${key ? '' : ' hidden'}>底色标出的，是莲宝这一答依据的句子。</p>
    <div class="lb-two"><button class="lb-big" data-cite-open="${esc(s.path)}" data-cite-a="${esc(s.a || '')}">恭读全文</button>${
      key && !isMixed(s.path) ? `<button class="lb-big ln" data-share-one="${s.n}">做成海报</button>` : ''}</div>
    ${list.length > 1 ? `<div class="lb-pg"><button data-cite-step="-1">上一篇</button><span>第 ${i + 1} 篇，共 ${list.length} 篇</span><button data-cite-step="1">下一篇</button></div>` : ''}`;
}
/** 取正文，把依据的句子放回上下文里。取不到就留着那一句 */
export async function fillCite() {
  const at = citeAt, s = citeNow(), key = at?.m.keys?.[s.n];
  if (!key || s.path.startsWith('wc/')) return;
  let text;
  try {
    const r = await fetch('/text/' + s.path.split('/').map(encodeURIComponent).join('/'));
    if (!r.ok) return;
    text = await r.text();
  } catch { return; }
  const el = $('#citeText');
  if (!el || citeAt !== at || citeNow() !== s) return;   // 已翻到别篇
  const i = text.indexOf(key);
  if (i < 0) return;
  const a0 = text.lastIndexOf('\n', i - 1) + 1, z0 = (text.indexOf('\n', i) + 1 || text.length + 1) - 1;
  const stop = (from, to) => { for (let j = from; j < to; j++) if ('。！？'.includes(text[j])) return j + 1; return -1; };
  let a = a0, z = z0;
  if (i - a0 > 120) { const j = stop(i - 120, i); a = j > 0 ? j : i; }
  const e = i + key.length;
  if (z0 - e > 160) { const j = stop(e + 60, z0); z = j > 0 ? j : z0; }
  const show = (t) => esc(modern(s, oldSrc(s) ? t.replace(/^(?:#{2,3}|[~>|-]) /gm, '') : t));
  el.innerHTML = `${a > a0 ? '…' : ''}${show(text.slice(a, i))}<mark>${show(key)}</mark>${show(text.slice(e, z))}${z < z0 ? '…' : ''}`;
}

/* —— 引用核验徽标 ——
   服务端答毕会做一道纯字符串自检：方括号编号有没有越出资料范围、加引号的直引
   能不能在所标那一段里逐字找到。把结果摆到用户眼前，是「可核验优先」该有的样子 ——
   机器自己都对不上的地方，先说出来，别等人读完了才发现引错。
   注意它只是信号，不改动已经答出的字；拿不准的一律请人点开出处自己核。 */
const V_OK = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
const V_WARN = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>';

export function verifyBadge(v) {
  if (!v || !v.cited) return '';       // 没标出处就没什么可核的，不摆空徽标
  if (v.sutraBad) {
    return `<div class="ans-verify warn">${V_WARN}答话里引的经文与经本不全相同，请以原文为准</div>`;
  }
  if (!v.faithful) {
    return `<div class="ans-verify warn" title="回答里的方括号编号有越界，或直引原文未能与所标出处逐字对上，请点开出处核对">${V_WARN}部分引用请核对原文</div>`;
  }
  if (v.quoteChecked > 0) {
    return `<div class="ans-verify ok" title="回答里 ${v.quoteChecked} 处加引号的话，已与原文逐字比对一致">${V_OK}${v.quoteChecked} 处直引已与出处逐字对上</div>`;
  }
  return `<div class="ans-verify ok" title="回答已标注 ${v.cited} 处出处编号，均在检索资料范围内，可点开逐条核对">${V_OK}已附 ${v.cited} 处出处，可点开核对</div>`;
}

// 每条回答尾部的操作行（纯图标：复制 / 朗读 / 有益 / 答偏了 / 分享）
const A_ICON = {
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8.6" y="8.6" width="11" height="11" rx="2"/><path d="M15.4 5.4a2 2 0 0 0-2-2H6.4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2"/></svg>',
  speak: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3l5 4z"/><path d="M16 9a3.5 3.5 0 0 1 0 6M19 6.5a7 7 0 0 1 0 11"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 14.5V3.6"/><path d="M8.2 7.2 12 3.5l3.8 3.7"/><path d="M8 10.5H5.5v10h13v-10H16"/></svg>',
};

export function ansActs() {
  return `<div class="ans-acts">
  <button data-ans-speak><span class="i">${A_ICON.speak}</span><span class="t">朗读</span></button>
  <button data-ans-copy><span class="i">${A_ICON.copy}</span><span class="t">复制</span></button>
  <button data-ans-share class="pri"><span class="i">${A_ICON.share}</span><span class="t">分享</span></button>
</div>
<div class="ans-fb"><span>这一答对您有帮助吗？</span><button data-ans-fb="up">有帮助</button><button data-ans-fb="down">答偏了</button></div>`;
}

/** 《学佛问答》里相近的题：按字对重合挑两条，不够像就不列 */
function nearHtml(q) {
  if (!Array.isArray(lib?.qa) || ['oy', 'jl'].includes(askBasis())) return '';
  const grams = (t) => { const c = [...t.replace(/[^\p{Script=Han}]/gu, '').replace(/什么|怎么|怎样|如何|是否|可以|为什么|请问|我们|他们|时候/g, ' ')]; const g = new Set(); for (let i = 1; i < c.length; i++) if (c[i] !== ' ' && c[i - 1] !== ' ') g.add(c[i - 1] + c[i]); return g; };
  const a = grams(q), same = q.replace(/[？?\s]/g, '');
  const top = lib.qa.filter((i) => i.path && i.title && i.title.replace(/[？?\s]/g, '') !== same).map((i) => {
    const b = grams(i.title);
    let hit = 0;
    b.forEach((x) => { if (a.has(x)) hit++; });
    return { t: i.title, hit, v: hit / Math.sqrt((b.size || 1) * (a.size || 1)) };
  }).filter((x) => x.hit >= 3 && x.v >= 0.3).sort((x, y) => y.v - x.v).slice(0, 2);
  return top.length ? `<div class="near"><p class="ask-lab">文库里相近的问答</p>${top.map((x) => askRow(x.t)).join('')}</div>` : '';
}

/* —— 护栏定句 ——
   服务端两种情形（文库里确实没有 / 检索坏了）都以一句定句作答、不带出处。
   前端认出来单独排：不列出处、不给核验与操作行，定句后给两枚去路。 */
function refusalKind(m) {
  if (m.sources && m.sources.length) return '';
  if (/^(文库中未找到|经论文库中未找到|文钞中未见)/.test(m.content)) return 'none';
  if (/^抱歉，(文库|文钞)检索(服务)?暂时不可用/.test(m.content)) return 'down';
  return '';
}
function refuseHtml(kind, text, q) {
  const i = text.indexOf('。');
  const lead = i > 0 ? text.slice(0, i + 1) : text;
  const hint = i > 0 ? text.slice(i + 1).trim() : '';
  if (kind === 'down') {
    return `<div class="ask-art low" aria-hidden="true"></div><p class="a-lead">莲宝暂时没连上。</p>
      <p class="lb-sub">您的问题还在，不用重写。${esc(lead.replace(/^抱歉，/, ''))}</p>
      <button class="lb-big" data-retry="${esc(q)}">再问一次</button><button class="lb-big ln" data-browse>先去读原文</button>`;
  }
  const others = Object.keys(BASES).filter((b) => b !== askBasis() && b !== 'both');
  return `<div class="ask-art low" aria-hidden="true"></div><p class="a-lead">${esc(lead)}</p>
    <p class="lb-sub">${esc(hint) || '莲宝只在文库里找依据，找不到就不勉强作答。'}</p>
    <button class="lb-big" data-refocus>换个说法再问</button>
    <p class="ask-lab">用同一句话，换一家文库问</p>
    ${others.map((b) => `<button class="bs-opt" data-rebasis="${b}" data-retry="${esc(q)}"><span><b>${BASES[b]}</b><small>${esc(BASIS_NOTE[b]())}</small></span></button>`).join('')}`;
}

function answerHtml(m, q) {
  const kind = refusalKind(m);
  if (kind) return refuseHtml(kind, m.content, q);
  const { lead, rest, cited } = renderText(m.content, m.sources || [], false);
  return aiHead(cited.size) + lead + origHtml(m) + rest + renderSources(m) + verifyBadge(m.verify) + ansActs() + nearHtml(q);
}

/** 等的时候：做到哪一步看得见，找到的篇目先列出来 */
function waitHtml(sources) {
  const name = askBasis() === 'both' ? '大安法师文库与印光法师文钞' : BASES[askBasis()];
  const step = (st, t) => `<p class="${st}"><i aria-hidden="true">${st === 'ok' ? V_OK : ''}</i>${t}</p>`;
  return `<div class="steps">${step(sources ? 'ok' : 'now', `${sources ? '' : '正在'}翻阅${name}`)}${
    sources ? (sources.length ? step('ok', `找到 ${sources.length} 篇相关的原文`) : '') + step('now', '正在整理成答复') : ''}</div>${
    sources?.length ? `<p class="ask-lab">先看看找到的原文</p><div class="found">${sources.slice(0, 4).map((s) => `<p>${nameHtml(s)}</p>`).join('')}</div>` : ''}`;
}

// 刷新时正在作答、或答失败后的残问：留个重试，不让人对着一句没下文的问发愣
const danglingHtml = (q) =>
  `<p class="lb-sub">这一问还没有得到回答。</p><button class="lb-big chat-retry" data-retry="${esc(q)}">再问一次</button>`;
/** 没连上：问句还在，一个大钮再问 */
const failHtml = (q, why) => `<div class="ask-art low" aria-hidden="true"></div><p class="a-lead">莲宝暂时没连上。</p>
  <p class="lb-sub">您的问题还在，不用重写。网络好了，点一下就再问。</p>${why ? `<p class="lb-tip">${esc(why)}</p>` : ''}
  <button class="lb-big chat-retry" data-retry="${esc(q)}">再问一次</button><button class="lb-big ln" data-browse>先去读原文</button>`;

function exchangeHtml(q, bodyHtml, mi, fresh) {
  return `<article class="ex${fresh ? ' ex-new' : ''}"${mi >= 0 ? ` data-mi="${mi}"` : ''}>
    <div class="ex-q"><span class="seal seal-q">问</span><p>${esc(q)}</p></div>
    <div class="ex-body">${bodyHtml}</div>
  </article>`;
}

function renderLog() {
  const log = logEl();
  if (!log) return;
  if (!cur.msgs.length) { log.innerHTML = emptyHtml(); log.scrollTop = 0; renderRail(); return; }
  let html = '';
  for (let i = 0; i < cur.msgs.length; i++) {
    const m = cur.msgs[i];
    if (m.role !== 'user') continue;
    const a = cur.msgs[i + 1]?.role === 'assistant' ? cur.msgs[i + 1] : null;
    html += exchangeHtml(m.content, a ? answerHtml(a, m.content) : danglingHtml(m.content), a ? i + 1 : -1, false);
  }
  log.innerHTML = html;
  log.scrollTop = 0;
  renderRail();
}

/** 桌面右栏：本答出处 + 往问。手机上 display:none，渲染很便宜，不做条件判断 */
function renderRail() {
  const rail = $('#askRail');
  if (!rail) return;
  const last = [...cur.msgs].reverse().find((m) => m.role === 'assistant' && m.sources?.length);
  let h = '<p class="ask-eyebrow">这一答的出处</p>';
  h += last ? renderSources(last, true) : '<p class="rail-empty">发问后，这一答的出处会列在这里。</p>';
  const list = listed().slice(0, 8);
  h += '<p class="ask-eyebrow rail-hist">往问</p>';
  h += list.length
    ? list.map((t) => `<button class="hist-i${t === cur ? ' cur' : ''}" data-load-thread="${t.id}"><span>${esc(firstQ(t))}</span><small>${esc(dayLabel(t.ts, true))}</small></button>`).join('')
    : '<p class="rail-empty">还没有往问。</p>';
  rail.innerHTML = h;
}

/* ================= 发问 ================= */
export async function sendQuestion(q) {
  q = q.trim();
  if (!q || streaming) return;
  const th = cur;                       // 记住是哪一段：作答中若切去别段，答案仍归原段
  streaming = true;
  askCtrl = new AbortController();
  mic?.cancel();            // 录到一半点了别的问题：话筒关掉
  // 只清掉问出去的那几句；点的是常问或「再问一次」时，框里自己写到一半的字留着
  const box = $('#askText');
  if (box.value.trim() === q) { box.value = ''; growInput(true); keepDraft(true); }
  syncAskUI();              // 发送键转入「停止」态

  const log = logEl();
  if (!th.msgs.length) log.innerHTML = '';   // 空态让位
  th.msgs.push({ role: 'user', content: q });
  th.ts = Date.now();                        // 段的时间 = 最近一次提问
  saveChat();
  log.insertAdjacentHTML('beforeend', exchangeHtml(q, waitHtml(null), -1, true));
  const art = log.lastElementChild;
  const body = art.querySelector('.ex-body');
  stickCap = art;
  stickToBottom();

  let sources = [];
  let answer = '';
  let done = {};                      // 答毕随 done 事件到：verify 引文核对、keys 各篇原句、best 最要紧的一篇
  live = { role: 'assistant', content: '', sources };
  // 作答时自己往下翻过的，答毕就不替他收起后面几节，免得正读着的那一段忽然不见
  let moved = false;
  const onMove = () => { moved = true; };
  for (const ev of ['wheel', 'touchmove', 'keydown']) log.addEventListener(ev, onMove, { passive: true });
  // 回答落定：入历史 + 渲染 + 出处卡 + 核验徽标 + 操作行
  const settle = () => {
    const stick = nearBottom();
    const m = { role: 'assistant', content: answer, sources, verify: done.verify || null, ...(done.keys ? { keys: done.keys, best: done.best || 0 } : {}) };
    th.msgs.push(m);
    art.dataset.mi = th.msgs.length - 1;
    const before = body.offsetHeight, wasAt = log.scrollTop;
    body.innerHTML = answerHtml(m, q);
    if (moved) {
      body.querySelectorAll('details').forEach((d) => { d.open = true; });
      const orig = body.querySelector('.lb-orig');
      // 原文卡插在上头，把底下的字往下推了多少，就跟着滚多少
      if (orig && before && orig.getBoundingClientRect().top < log.getBoundingClientRect().top) log.scrollTop = wasAt + orig.offsetHeight + 14;
    }
    saveChat();
    if (stick && !moved) stickToBottom();   // 出处卡与操作行一并落地，别把它们顶到屏外
    if (th === cur) renderRail();
  };
  try {
    const history = th.msgs.slice(-7, -1).map((m) => ({ role: m.role, content: m.content }));
    const basis = askBasis();
    const onSources = (list, offset = 0) => {
      sources = sources.concat(list.map((x) => ({ ...x, n: x.n + offset })));
      const stick = nearBottom();
      live.sources = sources;
      // 检索阶段反馈：让人知道系统正翻文库。零命中时不报「找到 0 篇」，等护栏定句
      if (!answer) body.innerHTML = waitHtml(sources);
      if (stick) stickToBottom();
    };
    const onDelta = (t) => {
      answer += t;
      const stick = nearBottom();   // 必须在重渲染前问，渲染后高度就变了
      live.content = answer;
      const v = renderText(answer, sources, true);
      body.innerHTML = aiHead(0) + v.lead + v.rest;
      if (stick) stickToBottom();
    };
    if (basis !== 'wc') {
      if (basis === 'both') answer = '## 大安法师讲记\n';
      done = await askLib(basis === 'oy' || basis === 'jl' ? basis : 'daan', q, history, askCtrl.signal, (l) => onSources(l), onDelta);
    }
    if (basis === 'wc' || basis === 'both') {
      // 大安与文钞都看：文钞的编号接在讲记之后，角标不撞号
      const offset = sources.length;
      if (basis === 'both') onDelta('\n## 印光法师文钞\n');
      let wcAns = '';
      try {
        const v = await askWenchao(
          [...history, { role: 'user', content: q }], askCtrl.signal,
          (l) => onSources(l, offset),
          (t) => { wcAns += t; onDelta(offset ? t.replace(/\[(\d{1,2})\]/g, (_, n) => `[${Number(n) + offset}]`) : t); },
        );
        if (basis === 'wc') done = { verify: v };
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        if (basis === 'wc') throw new Error('印光法师文钞的问答暂时接不上，请先选「大安法师文库」');
        onDelta('（印光法师文钞的问答暂时接不上，以上只依大安法师讲记作答。）');
      }
      if (basis === 'both' && !wcAns) done.verify = null;
    }
    if (answer) settle();
    else {
      th.msgs.pop();
      saveChat();
      body.innerHTML = failHtml(q, '这一次没有生成回答，也可以换个说法再问。');
    }
  } catch (e) {
    if (answer) settle();   // 中途停止：保留已生成的部分
    else {
      th.msgs.pop();        // 失败的问题不入历史
      saveChat();
      body.innerHTML = (e && e.name === 'AbortError')
        ? `<p class="lb-sub">已停止。</p><button class="lb-big ln chat-retry" data-retry="${esc(q)}">再问一次</button>`
        : failHtml(q, /[\u4e00-\u9fff]/.test(e?.message || '') ? e.message.slice(0, 120) : '');
    }
  }
  streaming = false;
  askCtrl = null;
  live = null;
  for (const ev of ['wheel', 'touchmove', 'keydown']) log.removeEventListener(ev, onMove);
  syncAskUI();
  // 流式作答是逐字追加的，读屏不会主动读；答毕整段播报一次
  announce(body.querySelector('.chat-retry')
    ? '作答失败，可重试'
    : '作答完毕。' + body.textContent.trim().slice(0, 200));
}

/** 大安法师文库（daan）或蕅益大师文库（oy）：本站 /api/ask（SSE：sources / delta / done） */
async function askLib(libId, q, history, signal, onSources, onDelta) {
  const res = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q, history, lib: libId }),
    signal,
  });
  if (!res.ok) throw new Error(await res.text() || res.status);
  const rd = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', done0 = {};
  while (true) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const frames = buf.split('\n\n');
    buf = frames.pop();
    for (const frame of frames) {
      const ev = frame.match(/^event: (\w+)/m)?.[1];
      const dataLine = frame.match(/^data: (.*)$/m)?.[1];
      if (!ev || !dataLine) continue;
      const data = JSON.parse(dataLine);
      if (ev === 'sources') onSources(data);
      else if (ev === 'delta') onDelta(data.text);
      else if (ev === 'done') done0 = data || {};
    }
  }
  return done0;
}

/* —— 语音提问（A8）：录音与转文字见 js/mic.js。结果接在已写的字后面，不自动发送，长辈可先看一眼。 */
let mic = null;
export function initMic() {
  const btn = $('#askMic');
  if (!btn) return;
  mic = bindMic(btn, {
    host: btn.parentElement,
    onText: (t) => {
      const box = $('#askText');
      box.value += t;
      onAskInput();
      const over = overBy();
      return over > 0 ? `已转成文字，都留着。超出 ${over} 字，请删短些再提问` : '';
    },
  });
}

/** 重试：把那一则连同它在历史里的痕迹一并撤掉，再问一遍 */
export function retryExchange(art, q) {
  if (streaming) return;
  const mi = Number(art?.dataset.mi);
  if (art && Number.isInteger(mi) && cur.msgs[mi]?.role === 'assistant') cur.msgs.splice(mi - 1, 2);
  else {
    // 没答成的那一问：失败时已经从历史里弹掉；刷新后残留的那种还在末尾，顺手清掉
    const last = cur.msgs[cur.msgs.length - 1];
    if (last?.role === 'user' && last.content === q) cur.msgs.pop();
  }
  saveChat();
  if (cur.msgs.length) renderLog();
  sendQuestion(q);
}

/* —— 出处角标的悬停预览与联动（只给有真鼠标的桌面）——
   手机维持原样：点一下弹出处卡片。桌面上「非点不可」是多余的一步 ——
   核对出处本该像看脚注一样，眼睛扫过去就见着，不该打断读回答的节奏。
   触屏没有真悬停，hover 在那边会变成「点一下才触发、再点别处才消失」，反而碍事，
   故用 pointer:fine 挡住。悬停角标时，同一则里与右栏里对应的出处卡一并点亮。 */
const canHover = () => window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
let citeTip = null;

function hideCiteTip() {
  if (citeTip) { citeTip.remove(); citeTip = null; }
  document.querySelectorAll('.src.hi').forEach((s) => s.classList.remove('hi'));
}

function showCiteTip(btn) {
  hideCiteTip();
  const m = msgOf(btn);
  const ns = String(btn.dataset.cites).split(',').map(Number);
  const list = ns.map((n) => m?.sources.find((s) => s.n === n)).filter(Boolean);
  if (!list.length) return;
  for (const n of ns) {
    btn.closest('.ex')?.querySelectorAll(`.src[data-n="${n}"]`).forEach((s) => s.classList.add('hi'));
    $('#askRail')?.querySelectorAll(`.src[data-n="${n}"]`).forEach((s) => s.classList.add('hi'));
  }
  citeTip = document.createElement('div');
  citeTip.className = 'cite-tip';
  citeTip.innerHTML = list.slice(0, 3).map((s) => `<b>${s.n} ${nameHtml(s)}</b><span${raw(s)}>${esc(lineOf(s, m).slice(0, 90))}</span>`).join('');
  document.body.appendChild(citeTip);
  // 贴着角标放，越出视口就往回收 —— 靠右的角标不该把卡片顶出屏幕。
  // 会话面是 fixed 满屏，视口坐标即页面坐标，不再加 scrollY
  const r = btn.getBoundingClientRect();
  const w = citeTip.offsetWidth;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
  const above = r.top > citeTip.offsetHeight + 16;
  citeTip.style.position = 'fixed';
  citeTip.style.left = `${left}px`;
  citeTip.style.top = above ? `${r.top - citeTip.offsetHeight - 8}px` : `${r.bottom + 8}px`;
}

if (canHover()) {
  document.addEventListener('mouseover', (e) => {
    const btn = e.target.closest?.('.cite');
    if (btn) showCiteTip(btn);
  });
  document.addEventListener('mouseout', (e) => {
    if (e.target.closest?.('.cite')) hideCiteTip();
  });
  // 会话卷一滚，卡片就与角标脱节，直接收掉，不做跟随
  document.addEventListener('scroll', hideCiteTip, { passive: true, capture: true });
}

/* ================= 回答朗读 =================
   复用讲记那条 /api/tts（CosyVoice2，服务端已按文本做边缘缓存，同一段不重复计费）。
   那个接口单次上限 600 字，而回答可能到七百字，故按句切成不超过 550 字的几段依次播；
   接口不通时降级到本机 speechSynthesis —— 有声总比没有强。 */
let speakAudio = null;
let speakToken = 0;

export const isSpeaking = () => !!speakAudio || (window.speechSynthesis?.speaking ?? false);

export function stopSpeak() {
  speakToken++;                       // 作废在途回调，免得切走后又冒出声来
  if (speakAudio) { speakAudio.pause(); speakAudio = null; }
  try { window.speechSynthesis?.cancel(); } catch { /* 不支持就算了 */ }
  document.querySelectorAll('[data-ans-speak].on').forEach((b) => {
    b.classList.remove('on');
    b.innerHTML = `<span class="i">${A_ICON.speak}</span><span class="t">朗读</span>`;
  });
}

/** 去掉角标、加粗符与小标题的井号：朗读时念出「方括号三」是滑稽的 */
export function speakable(t) {
  return String(t || '').replace(/\[\d{1,2}\]/g, '').replace(/\*\*/g, '')
    .replace(/^[#\s]+/gm, '').replace(/\s+/g, ' ').trim();
}

function speakPieces(t) {
  const out = [];
  let cur2 = '';
  for (const s of t.split(/(?<=[。！？；])/)) {
    if (cur2.length + s.length > 550 && cur2) { out.push(cur2); cur2 = s; } else cur2 += s;
  }
  if (cur2.trim()) out.push(cur2);
  return out;
}

export async function speakAnswer(text, btn) {
  if (isSpeaking()) { stopSpeak(); return; }
  const clean = speakable(text);
  if (!clean) return;
  const my = ++speakToken;
  btn.classList.add('on');
  btn.innerHTML = `<span class="i">${A_ICON.stop}</span><span class="t">停</span>`;
  const done = () => { if (my === speakToken) stopSpeak(); };

  try {
    for (const piece of speakPieces(clean)) {
      if (my !== speakToken) return;
      const r = await fetch('/api/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: piece }),
      });
      if (!r.ok) throw new Error('tts');
      const url = URL.createObjectURL(await r.blob());
      if (my !== speakToken) { URL.revokeObjectURL(url); return; }
      await new Promise((resolve, reject) => {
        speakAudio = new Audio(url);
        speakAudio.onended = resolve;
        speakAudio.onerror = reject;
        speakAudio.play().catch(reject);
      }).finally(() => URL.revokeObjectURL(url));
    }
    done();
  } catch {
    // 降级本机合成：音色差些，但断网或接口受限时仍读得出来
    if (my !== speakToken) return;
    try {
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = 'zh-CN';
      u.onend = done;
      u.onerror = done;
      window.speechSynthesis.speak(u);
    } catch { toast('朗读暂不可用'); done(); }
  }
}

// 阅读时长明细只留近 7 天
export function pruneRt() {
  const p = bjParts(Date.now() - 6 * 86400000);
  const cut = `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  const stale = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('fy.rt.') && k.slice(6) < cut) stale.push(k);
  }
  for (const k of stale) delLS(k);
}

/* ================= 分享（#cntSheet，mode='askshare'） =================
   一句原文 / 这一问答 / 回答全文，都是朱砂海报（poster-ask.js）。 */
let share = null;      // { m, q, what, n }
let shareSeq = 0;
let shareBlob = null, shareUrl = '';

/** 从哪儿来：data-share-one 是「把这句做成海报」，其余是操作行的「分享」 */
export function openAskShare(el, m, q) {
  const n = Number(el?.dataset.shareOne) || (m.best && m.keys?.[m.best] ? m.best : 0);
  share = { m, q, n, what: n ? 'one' : 'qa' };
  return shareHtml();
}
export function setAskShare(what) { share.what = what; return shareHtml(); }
function shareHtml() {
  const tabs = [...(share.n ? [['one', '一句原文']] : []), ['qa', '这一问答'], ['all', '回答全文']];
  return `<div class="lb-seg" role="group" aria-label="分享什么">${tabs.map(([k, t]) => `<button class="${k === share.what ? 'on' : ''}" aria-pressed="${k === share.what}" data-share-what="${k}">${t}</button>`).join('')}</div>
    <div class="lb-pv busy${share.what === 'one' ? '' : ' long'}" id="sharePv" tabindex="0" role="group" aria-label="海报预览"><img id="shareImg" alt="海报预览"></div>
    <div class="lb-two"><button class="lb-big" data-share-save>保存图片</button><button class="lb-big ln" data-share-send${canSend() ? '' : ' hidden'}>转发</button></div>
    <p class="lb-tip mid">在微信里，长按图片就能转发或保存</p>`;
}
function canSend() {
  try { return !!navigator.canShare?.({ files: [new File([''], 'x.png', { type: 'image/png' })] }); } catch { return false; }
}

/** 海报上的一句：挑好的原句若是两三句连着、又太长，只取头一句（最贴题的就是它），字一个不改 */
function posterLine(t) {
  const parts = t.match(/[^。！？]+[。！？]+[”’」』）]*/g) || [t];
  return t.length > 64 && [...parts[0]].length >= 12 ? parts[0] : t;
}
function pageOf(s) {   // 二维码直达那一篇
  if (s.path.startsWith('wc/')) return `${location.origin}/#${s.path}`;
  const m = s.path.match(/^(\w+)\/(\d+)\.txt$/);
  return !m ? `${location.origin}/#wenda` : m[1] === 'qa' ? `${location.origin}/qa/${Number(m[2])}` : `${location.origin}/read/${m[1]}/${Number(m[2])}`;
}
function drawShare() {
  const { m, q, what, n } = share;
  const s = n && m.sources.find((x) => x.n === n), T = trans();
  const w = s && whoSaid(s);
  if (what === 'one') {
    return makeAskQuote({
      T, raw: oldSrc(s), kind: w.k, tag: w.tag, who: w.who, quote: modern(s, posterLine(m.keys[n])),
      src: isSutra(s.path) ? [`《${s.series}》`] : [`《${s.series}》`, placeOf(s)],
      url: pageOf(s), brand: '佛乐 · 净土法音', cta: w.k === 'jing' ? '扫码恭读经文' : s.kind === '问答' ? '扫码恭读这一问答' : '扫码恭读原文',
    });
  }
  const blocks = blocksOf(m.content).map((b) => {
    const h = b.t === 'li' && b.text.match(/^\*\*([^*]+)\*\*\s*([：:]?)/);
    return h ? { ...b, head: plain(h[1]) + (h[2] || ''), text: plain(b.text.slice(h[0].length)) } : { ...b, text: plain(b.text) };
  });
  const lead = blocks[0]?.t === 'p' ? blocks.shift().text : '';
  // 只有一段结论、没有分节的短答，全文就是它；结论空着（一上来就是要点）时，问答款也得有字
  const used = citedOf(m), names = [...new Set(used.map((x) => `《${x.series}》`))].slice(0, 3).join('');
  const quote = s && !isMixed(s.path) ? { kind: w.k, tag: w.tag, who: w.who, raw: oldSrc(s), text: modern(s, m.keys[n]), src: isSutra(s.path) ? `《${s.series}》` : `《${s.series}》${placeOf(s)}` } : null;
  return makeAskAnswer({
    T, q, lead: lead || (what === 'all' ? '' : blocks.filter((b) => b.t !== 'h').slice(0, 3).map((b) => (b.head || '') + b.text).join(' ')), blocks, quote, full: what === 'all',
    srcs: used.length ? `依据：${names}等 ${used.length} 篇`.replace(/》等 (\d+) 篇$/, (x, c) => (Number(c) > 1 ? x : '》')) : '',
    url: `${location.origin}/#wenda`, brand: '佛乐 · 莲宝', cta: '扫码问莲宝',
  });
}
/** 画好放进预览。换款、关掉都会作废在途的一张 */
export async function fillAskShare() {
  const my = ++shareSeq;
  shareBlob = null;
  let blob = null;
  try {
    const cv = await drawShare();
    blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  } catch { /* 下面统一提示 */ }
  if (my !== shareSeq) return;
  const img = $('#shareImg');
  if (!img) return;
  $('#sharePv').classList.remove('busy');
  if (!blob) { toast('海报没画出来，请再试一次'); return; }
  shareBlob = blob;
  if (shareUrl) URL.revokeObjectURL(shareUrl);
  img.src = shareUrl = URL.createObjectURL(blob);
}
export function closeAskShare() {
  shareSeq++;
  shareBlob = null;
  if (shareUrl) { URL.revokeObjectURL(shareUrl); shareUrl = ''; }
}
export function saveAskShare(send) {
  if (!shareBlob) { toast('海报还在画，请稍等'); return; }
  if (send) { navigator.share({ files: [new File([shareBlob], 'lianbao.png', { type: 'image/png' })] }).catch(() => { /* 用户取消 */ }); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(shareBlob);
  a.download = '莲宝海报.png';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
