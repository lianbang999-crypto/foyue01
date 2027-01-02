// 佛乐 · 主应用
// 导航（2026-12 改版）：首页 / 听经（讲经·有声书·佛号·直播）/ 念佛 / 阅读（讲记与印光大师文钞合一）/ 我的
// 莲宝（原「问法」「问道」，文库 RAG 问答）在每页标题右侧「问莲宝」
// 播放模式：live 直播（确定性排播全网同步）/ od 点播（进度记忆）/ nianfo 佛号（循环+定课）

import {
  createStation, stationNow, fmtClock, fmtDur, fmtMMSS, bjParts,
  nowMs, setClockSkew, clockSkewMs, EPOCH_UTC_MS,
} from './station.js';
import { SERIES_INTROS } from './intros.js';
import { CB, cbOf, isCbPath, oyChapter, oyLocate, oyInline, oySource, oyPunct } from './oytext.js';
import { initI18n } from './i18n.js';
import {
  markDialog, setBackgroundInert, trapTab, initSkipLink, announce,
} from './a11y.js';
import { $, esc, esc as escText, toast, copyText, vibrate, setLS, delLS, setLSHook } from './util.js';
import { vaultPersist, vaultMirror, vaultMirrorAll, vaultRestore } from './vault.js';
import {
  syncInit, syncMarkKey, syncAccount, syncOpen, syncClaim, syncRepass,
  syncUnlink, syncRun, syncGongxiu, syncLastError,
} from './sync.js';
import { WEEK } from './const.js';
import {
  makePoster, makeLivePoster, makeQuotePoster, makeCountPoster, makeCalendarPoster, openPoster, setPosterRatio, setPosterStyle, revokePoster,
  trimQuote, resetPoster, posterToBlob,
} from './poster.js';
import {
  initAsk, buildWenda, loadChat, sendQuestion, pruneRt, pathToHash,
  isAsking, abortAsk, chatMsg, newThread, openThread, clearThreads, histSheetHtml, retryExchange,
  speakAnswer, stopSpeak, isSpeaking, speakable,
  setAskBasis, syncBasisUI, initMic, initDraft, onAskInput, askFromBox, basisSheetHtml, moreStarters,
  openCite, stepCite, fillCite, citeMsg, openAskShare, setAskShare, fillAskShare, closeAskShare, saveAskShare,
} from './ask.js';
import { textOf, audioOf, audioCountIn } from './pairs.js';
import * as WC from './wenchao.js';
import { fayuOf, isFayuFav, toggleFayuFav, removeFayuFav, fayuFavs, calInfo, lunarOf } from './fayu.js';

const audio = $('#audio');
const SITE_TITLE = '佛乐 · 净土法音';
const RATES = [1, 1.1, 1.25, 1.5, 0.8, 0.9];   // 语速：长辈常要放慢，0.8×–1.5×（A4）
const FONT_SIZES = [16, 17, 19, 22];   // 阅读字号：小 / 标准 / 大 / 特大（新用户默认「大」）
const FS_NAMES = ['小', '标准', '大', '特大'];
const FS_DEFAULT = 19;
const LINE_HEIGHTS = [1.75, 2.05, 2.4];   // 阅读行距：紧凑 / 适中 / 疏朗
const READER_SANS = '-apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif, "FY Rare"';
const TING_CATS = ['讲经', '讲座', '问答', '诗偈'];
const SHU_CATS = ['有声书', '传记', '故事'];
const BEADS = 27;                  // 一串 27 颗念珠，四串满 108

let catalog = null, library = null, qaData = null;
let station = null;
let mode = 'live';          // live | od | nianfo
let playMode = localStorage.getItem('foyue_playmode_v1') || 'list';  // list 列表循环 | one 单曲循环 | shuffle 随机
let liveItem = null;
let wantLive = false;
let liveRetry = 0;          // 直播连续失败次数，用于退避
let liveRetryT = 0;         // 在途的重试定时器
let liveWatchSec = 0;       // 播放位置已停滞几秒
let liveWatchPos = -1;      // 上一秒的播放位置
let od = null;              // 点播状态 { title, list, idx, progress, seriesId, bucket }
let schedDay = 0;
let seekPending = null;
let lastSaved = 0;
let seekDragging = false;
let nf = { tracks: [], idx: 0, timerMin: 0, deadline: null };
let msMeta = null;          // 最近一次报给系统的曲目（锁屏与 APP 通知面板共用，见 updateMediaSession）
let everPlayed = false;     // 本次打开有没有真的响过（没响过就不该在 APP 通知栏里占一条）
let sleepT = { min: 0, deadline: null };    // 睡眠定时（点播/直播共用）
const SLEEP_MINS = [0, 15, 30, 60];
let miniExpanded = localStorage.getItem('fy.miniExp') !== '0';   // 播放条两态，记住用户偏好
let nj = { total: 0, days: {} };   // 念佛计数
let reader = { chapters: null, idx: 0, path: null, backHash: '#wenku' };
let pendingReaderBack = null;      // 从问法引用跳转阅读时，返回键回问法
let askBackHash = '#home';         // 问法独占整屏，返回键回进入前的那一页
let pendingHlTarget = null;        // 从「我的划线」跳转时定位到的段落 {path, p}
let oyQuote = '';                  // 引文链接带来的引文，用一次即弃
let allChapters = null;            // 文库全部篇目（阅读页标题搜索用）
let listenAcc = 0;                 // 本月听经：尚未落盘的秒数

init();

async function init() {
  // 真实路径页（/read/… /qa/… /wkseries/… /series/…，见 worker/ssr.js）转成 hash 交给路由。
  // 只认路径、不依赖 window.__SSR：离线时 SW 回退到壳，同样能把人送到正确的篇目，
  // 区别仅在正文得自己取一次。URL 一并归一到 hash 形式，站内导航与分享沿用同一套。
  if (!location.hash) {
    const m = location.pathname.match(/^\/(read|wkseries|qa|series)\/(.+?)\/?$/);
    // 引文链接 /read/<书>/<章>?q=<引文>（蕅益大师文库、经论文库）：记下引文，正文排好后滚到那一句
    if (m) { oyQuote = new URLSearchParams(location.search).get('q') || ''; history.replaceState(null, '', `/#${m[1]}/${m[2]}`); }
  }
  // 入口域名感知（同一 Worker，不拆站）：无锚点访问默认直达对应模块
  if (!location.hash) {
    if (/^bo\./i.test(location.hostname)) location.replace('#live');          // 直播台
    else if (/^(qun|liao)\./i.test(location.hostname)) location.replace('#qun'); // 莲友共修群
  }
  // 与站方对表。跟 catalog 并行发出，不额外占首屏时间；
  // 排在 createStation 之前，好让推演与快照一开始就用对的「现在」。
  const clockReady = syncClock();
  // 首屏只等 catalog（听经/直播立即可用）；library/qa 后台预取，进相关页时再等
  try {
    catalog = await fetchJson('/catalog.json');
  } catch {
    showLoadError();
    return;
  }
  await clockReady;
  station = createStation(catalog);

  // 先从镜像捞回被清掉的要紧键（只补缺失，不覆盖），再读计数 —— 顺序不可颠倒
  const back = await vaultRestore();
  loadNj();
  if (back.includes('fy.nj')) toast('已从本机备份找回念佛记录');
  vaultPersist();      // 申请持久化配额，此后浏览器不再主动清理本站数据
  vaultMirrorAll();    // 补齐镜像（首次运行、或刚导入过备份）

  // 云同步：写盘即标脏（挂在 setLS 上，不逐个改写入点），随后后台自行推拉
  setLSHook(syncMarkKey);
  syncInit({
    onNjChanged: () => { loadNj(); renderCount(); renderWode(); },
    onAuthLost: () => toast('莲号凭据已过期 · 请到「功课 → 莲号」重新认回'),
  });
  loadChat();
  pruneRt();
  buildTing();
  buildShu();
  buildFohao();
  buildHome();
  applyThemePref();
  applyUiFs();
  $('#timeShowVal').textContent = TIME_SHOW.find((x) => x.id === timeShow())?.name || '北京 + 当地';
  bindEvents();
  initSkipLink();
  // 问道模块的繁简转换由此注入：它若自行 import 简繁那套，依赖链会绕回本文件
  initAsk({ trans: () => ((zhMap && zhTradOn()) ? (x) => zhConv(x, zhMap) : (x) => x) });
  route();
  tick();
  setInterval(tick, 1000);
  // 文库与问答数据（约 230KB）等首屏画完、手机空下来再预取，不和首屏的字体、插画抢网速；
  // 直接打开文库 / 莲宝 / 阅读页的，route() 里会立刻去取，不受这里的等待影响
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1500));
  const prefetch = () => idle(() => ensureLibrary().catch(() => { /* 预取失败静默：进入相关页时会重试 */ }), { timeout: 6000 });
  if (document.readyState === 'complete') prefetch(); else addEventListener('load', prefetch, { once: true });
  // 语言偏好：繁体走字表转换，外文走 AI 词典（均接管后续动态内容）
  const lang = getLang();
  applyLangRow(lang);
  if (lang === 't') setZhTrad(true);
  else if (lang === 'en' || lang === 'ja') initI18n(lang);
  // Service Worker：新版本接管时自动刷一次，关掉「新页面配旧样式」的错配窗口
  //（老客户端本次打开仍由旧 SW 供样式，刷这一下才见新版）。
  // 首次安装本来就没有 controller，不刷；正在放音也不刷，免得打断听经。
  //
  // 安卓 APP 内跳过：壳与正文由安装包直接供给（见 app-android 的取件台），
  // 再挂一个 SW 就成了两套缓存抢同一批地址 —— 更新完还是旧的那类问题，
  // 一旦出现极难查。离线的事那边已经办妥，这边不必再管。
  if ('serviceWorker' in navigator && !window.__fyNative) {
    const hadController = !!navigator.serviceWorker.controller;
    let swReloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || swReloaded || !audio.paused) return;
      swReloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register('/sw.js').catch(() => { /* 忽略 */ });
  }
}

async function fetchJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json();
}

// 文库与问答数据按需加载（失败可重试）；就绪后刷新依赖它们的视图
let libPromise = null;
function ensureLibrary() {
  libPromise ??= Promise.all([fetchJson('/library.json'), fetchJson('/qa.json')])
    .then(([l, q]) => {
      library = l; qaData = q;
      buildWenku();
      buildWenda(l);
      if (document.body.dataset.view === 'wode') renderWode();   // 我的页续读卡依赖 library
      if (document.body.dataset.view === 'home') buildHome();    // 首页「继续阅读」同样依赖 library
    })
    .catch((e) => { libPromise = null; throw e; });
  return libPromise;
}

function showLoadError() {
  // 目录加载失败：全屏提示 + 重试，不留白屏
  if ($('#loadErr')) return;
  const el = document.createElement('div');
  el.id = 'loadErr';
  el.innerHTML = `<div class="load-err-card">
    <p>目录加载失败，请检查网络</p>
    <button>重 试</button></div>`;
  el.querySelector('button').addEventListener('click', () => { el.remove(); init(); });
  document.body.appendChild(el);
}

function showLibError() {
  // 文库数据加载失败：浮条提示 + 重试
  if ($('#libErr')) return;
  const el = document.createElement('div');
  el.id = 'libErr';
  el.innerHTML = '<span>文库数据加载失败</span><button>重试</button>';
  el.querySelector('button').addEventListener('click', () => { el.remove(); route(); });
  document.body.appendChild(el);
}

// 外观偏好。这份清单是单一数据源 —— 设置页那一行的当前值、弹层里的选项与说明都从这里出。
// 九色鹿（2026-12 改版）是新访客的默认；纸墨与四时流转照旧可选。
const THEMES = [
  { id: 'jsl',       name: '九色鹿',      desc: '丹霞行鹿、月下鹿眠、青川双岸、一池白莲，深浅随手机设置' },
  { id: 'jsl-day',   name: '九色鹿 · 浅色', desc: '壁白底，终日不变' },
  { id: 'jsl-night', name: '九色鹿 · 深色', desc: '夜里看不刺眼' },
  { id: 'day',       name: '纸墨',        desc: '宣纸为底，终日不变' },
  { id: 'auto',      name: '四时流转',    desc: '随播出时段在晨曦·纸墨·暮色·夜烛之间流转' },
];
const THEME_PREFS = THEMES.map((t) => t.id);

function themeName(v) {
  return (THEMES.find((t) => t.id === v) || THEMES[0]).name;
}

// 读取并校正主题偏好。旧版另有「深色 night」「敦煌 dunhuang」两个固定档，
// 其 CSS 块已随主题精简删除；老用户本机还存着旧值，若不迁回，
// body[data-theme] 会落到一个没有定义的档上，--bg / --ink / --accent
// 全部无处取值，整页配色当场塌掉。故凡读这个偏好的地方一律走这里，
// 不要各自 localStorage.getItem —— 每秒的 tick() 也在读它。
// 从没选过的人（键不存在）落九色鹿；存过旧值的老用户迁回纸墨，不替人换装。
function themePref() {
  const v = localStorage.getItem('fy.theme');
  if (!v) return 'jsl';
  if (THEME_PREFS.includes(v)) return v;
  setLS('fy.theme', 'day');
  return 'day';
}

const darkMQ = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
/** 偏好 → 实际挂到 body 上的档。四时流转要看此刻的播出时段，故由调用方传入 */
function resolveTheme(pref, autoTheme) {
  if (pref === 'jsl') return darkMQ?.matches ? 'jsl-night' : 'jsl';
  if (pref === 'jsl-day') return 'jsl';
  if (pref === 'auto') return autoTheme || 'day';
  return pref;
}
function setThemeAttr(theme) {
  const jsl = theme.startsWith('jsl');
  document.body.dataset.theme = theme;
  document.body.dataset.skin = jsl ? 'jsl' : 'paper';
  document.documentElement.dataset.skin = jsl ? 'jsl' : 'paper';
  // 文楷字体表只在九色鹿时挂（纸墨仍是宋体，一片字体也不下）
  if (jsl && !$('#wkFont')) {
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = '/fonts/wenkai.css'; l.id = 'wkFont';
    document.head.appendChild(l);
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeMetaColor(theme));
}

// 外观偏好：设置页那一行的当前值在此更新；弹层里的选中态在 openTheme() 打开时现铺。
function applyThemePref() {
  const pref = themePref();
  const el = $('#themeVal');
  if (el) el.textContent = themeName(pref);
  setThemeAttr(resolveTheme(pref, pref === 'auto' ? station.liveAt(stationNow()).item.block.theme : null));
}
darkMQ?.addEventListener?.('change', () => { if (station) applyThemePref(); });

// 系统状态栏底色须与页面顶边一致，否则安全区上下露出异色条。
// 纸墨各档取 --sky 渐变的**首色**（.sky 是铺满视口的 fixed 层，顶边露出来的是渐变起点）；
// 九色鹿取页面底色。改这里时请对着 base.css / jsl.css 同步。
const THEME_BG = {
  day: '#efe7d4', dawn: '#e7dcc4', dusk: '#e7dcc4', night: '#171310',
  jsl: '#F6EFE4', 'jsl-night': '#1C1613',
};
function themeMetaColor(theme) {
  return THEME_BG[theme] || THEME_BG.day;
}

/* ================= 字号（全站）与时间显示 =================
   字号三档：标准 / 大 / 特大，管全站界面（根字号）与阅读正文。新用户默认「大」。
   时间显示：北京 + 当地（默认）/ 只看北京 / 只看当地（A9）。 */
const UI_FS = [
  { id: 'm', name: '标准', root: 16, reader: 17 },
  { id: 'l', name: '大', root: 17, reader: 19 },
  { id: 'xl', name: '特大', root: 19, reader: 22 },
];
function uiFs() { return UI_FS.find((x) => x.id === localStorage.getItem('fy.uifs')) || UI_FS[1]; }
function applyUiFs() {
  const f = uiFs();
  document.documentElement.dataset.fz = f.id;
  const el = $('#fsVal');
  if (el) el.textContent = f.name;
}
const TIME_SHOW = [
  { id: 'both', name: '北京 + 当地' },
  { id: 'bj', name: '只看北京' },
  { id: 'local', name: '只看当地' },
];
function timeShow() { return localStorage.getItem('fy.timeshow') || 'both'; }
// 当地与北京同一时区（多数大陆用户）就不重复写两遍
const LOCAL_IS_BJ = -new Date().getTimezoneOffset() === 480;
const hm = (d, tz) => d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, ...(tz ? { timeZone: tz } : {}) });
/** 一个时刻按偏好写成「北京 13:10（您当地 00:10）」之类 */
function fmtWhen(ms) {
  const d = new Date(ms);
  const bj = hm(d, 'Asia/Shanghai');
  const loc = hm(d);
  const m = timeShow();
  if (LOCAL_IS_BJ || m === 'bj') return `北京 ${bj}`;
  if (m === 'local') return `当地 ${loc}`;
  return `北京 ${bj}（您当地 ${loc}）`;
}

/* ================= 简繁转换 =================
   字表惰性加载（zh-t.js，OpenCC 字级映射）；开繁体后全量转换现有
   文本节点，并以 MutationObserver 接管后续动态内容。回简体直接重载。 */

let zhMap = null;       // 简→繁
let zhBack = null;      // 繁→简（搜索词兼容用）
let zhObserver = null;

async function ensureZh() {
  if (zhMap) return;
  const m = await import('./zh-t.js');
  // 按码点展开对齐（直接按下标取的是 UTF-16 单元，遇超平面字会整表错位）
  const pair = (a, b) => {
    const from = [...a], to = [...b], map = new Map();
    for (let i = 0; i < from.length; i++) map.set(from[i], to[i]);
    return map;
  };
  zhMap = pair(m.S2T_FROM, m.S2T_TO);
  zhBack = pair(m.T2S_FROM, m.T2S_TO);
}

function zhConv(text, map) {
  let out = '';
  for (const ch of text) out += map.get(ch) || ch;
  return out;
}

// 蕅益大师文库是繁体原文，不经字表：再转一遍会把「經云」变成「經雲」
function zhRaw(n) { return !!(n.nodeType === 1 ? n : n.parentElement)?.closest('[data-raw]'); }

function zhApply(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentNode && (['SCRIPT', 'STYLE', 'TEXTAREA'].includes(n.parentNode.nodeName) || zhRaw(n))
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const v = zhConv(n.nodeValue, zhMap);
    if (v !== n.nodeValue) n.nodeValue = v;
  }
  if (root.querySelectorAll) {
    for (const el of root.querySelectorAll('[placeholder], [aria-label], [title]')) {
      if (zhRaw(el)) continue;
      for (const attr of ['placeholder', 'aria-label', 'title']) {
        const v = el.getAttribute(attr);
        if (v) {
          const t = zhConv(v, zhMap);
          if (t !== v) el.setAttribute(attr, t);
        }
      }
    }
  }
}

function zhTradOn() { return getLang() === 't'; }

// 语言清单：单一数据源 —— 设置页那一行的当前值、弹层里的选项都从这里出。
// 加语种只需在此加一行，另在 i18n.js 的 SEED 里补上该语种的种子词典。
// 各语言一律以自身文字列出，不随界面语言翻译（见 i18n.js 的 SKIP_SEL）。
const LANGS = [
  { id: 's',  name: '简体中文' },
  { id: 't',  name: '繁體中文' },
  { id: 'en', name: 'English' },
  { id: 'ja', name: '日本語' },
];

// 语言偏好：s 简体 / t 繁體 / en English / ja 日本語（旧键 fy.zh 自动迁移）
function getLang() {
  return localStorage.getItem('fy.lang')
    || (localStorage.getItem('fy.zh') === 't' ? 't' : 's');
}

function langName(l) {
  return (LANGS.find((x) => x.id === l) || LANGS[0]).name;
}

// 设置页「语言」一行右侧的当前值。弹层里的选中态在 openLang() 打开时现铺。
function applyLangRow(l) {
  const el = $('#langVal');
  if (el) el.textContent = langName(l);
}

async function setZhTrad(on) {
  if (!on) { location.reload(); return; }   // 回简体：源数据即简体，重载最可靠
  await ensureZh();
  document.title = zhConv(document.title, zhMap);
  zhApply(document.body);
  if (!zhObserver) {
    zhObserver = new MutationObserver((muts) => {
      for (const mu of muts) {
        if (zhRaw(mu.target)) continue;
        if (mu.type === 'characterData') {
          const v = zhConv(mu.target.nodeValue, zhMap);
          if (v !== mu.target.nodeValue) mu.target.nodeValue = v;   // 值稳定则不再触发，无循环
        } else {
          for (const n of mu.addedNodes) {
            if (n.nodeType === 3) {
              const v = zhConv(n.nodeValue, zhMap);
              if (v !== n.nodeValue) n.nodeValue = v;
            } else if (n.nodeType === 1) zhApply(n);
          }
        }
      }
    });
    zhObserver.observe(document.body, { childList: true, characterData: true, subtree: true });
  }
}

/* ================= 路由 ================= */

function setSeg(s) { document.body.dataset.seg = s; }

const LIB_ROUTES = /^#(wenku|wkseries\/|read\/|qa\/|wenda|wc)/;
let routeSeq = 0;

async function route() {
  const seq = ++routeSeq;
  const h = location.hash || '#home';
  // 莲友共修群：全屏覆盖的独立模块，底层视图保持不变（可深链/子域名直达）
  if (h.startsWith('#qun')) { openChatRoom(); return; }
  chatBackHash = h;                                   // 记住底层页，供聊天室返回
  if (chatOpen) { chatOpen = false; $('#chatRoom').hidden = true; document.title = SITE_TITLE; }
  // 文库类页面依赖 library/qa 数据：未就绪则先等加载（通常预取已完成）
  if (LIB_ROUTES.test(h) && !library) {
    try { await ensureLibrary(); } catch { if (seq === routeSeq) showLibError(); return; }
    if (seq !== routeSeq) return;   // 等待期间用户已换页，本次路由作废
  }
  let view = 'home', tab = 'home';
  if (h.startsWith('#home')) { view = 'home'; tab = 'home'; fayuOff = 0; buildHome(); }   // 回首页时法语卡回到今天
  else if (h.startsWith('#ting')) { view = 'ting'; tab = 'ting'; setSeg('ting'); buildTing(); }
  else if (h.startsWith('#shu')) { view = 'ting'; tab = 'ting'; setSeg('shu'); buildShu(); }
  else if (h.startsWith('#fohao')) { view = 'ting'; tab = 'ting'; setSeg('fohao'); buildFohao(); }
  else if (h.startsWith('#series/')) {
    view = 'series'; tab = 'ting';
    const [sid, epn] = h.slice(8).split('/');   // 可带集号深链：#series/<id>/<第n集>
    openSeries(sid, epn ? Number(epn) : null);
  }
  else if (h.startsWith('#live')) { view = 'live'; tab = 'ting'; setSeg('live'); }
  else if (h.startsWith('#schedule')) { view = 'schedule'; tab = 'ting'; setSeg('live'); renderSchedule(); }
  else if (h.startsWith('#wkseries/')) { view = 'wenku'; tab = 'wenku'; openWkSeries(h.slice(10)); }
  else if (h.startsWith('#wcbook/')) { view = 'wenku'; tab = 'wenku'; openWcBook(h.slice(8)); }
  else if (h.startsWith('#wenku/ouyi')) { view = 'wenku'; tab = 'wenku'; showWkPane('oyHome'); }
  else if (h.startsWith('#wenku/jinglun')) { view = 'wenku'; tab = 'wenku'; showWkPane('jlHome'); }
  else if (h.startsWith('#wenku')) { view = 'wenku'; tab = 'wenku'; showWkPane('wkHome'); renderWkResume(); renderWcShelf(); }
  else if (h.startsWith('#read/')) { view = 'reader'; openChapter(h.slice(6)); tab = reader.backHash === '#wenda' ? 'wenda' : 'wenku'; }
  else if (h.startsWith('#wc/')) { view = 'reader'; openWcArticle(h.slice(4)); tab = reader.backHash === '#wenda' ? 'wenda' : 'wenku'; }
  else if (h.startsWith('#qa/')) { view = 'reader'; openQa(Number(h.slice(4))); tab = 'wenda'; }
  else if (h.startsWith('#count') || h.startsWith('#nianfo')) { view = 'count'; tab = 'nianfo'; renderCount(); }   // 旧链接 #nianfo 指念佛
  else if (h.startsWith('#wode')) { view = 'wode'; tab = 'wode'; renderWode(); }
  else if (h.startsWith('#wenda')) { view = 'wenda'; tab = 'wenda'; }
  // 计数器页：刷新工具态并按需申请屏幕常亮；离开则释放
  if (view === 'count') {
    if (localStorage.getItem('fy.wake') !== '0') requestWake();
    // 进页即预热音频：iOS 首次出声须在用户手势内，而「进计数页」正由点击导航触发。
    // 不预热的话第一声木鱼常是哑的 —— 偏偏就是用户初次尝试的那一声。
    primeAudio();
    startGongxiu();
  } else {
    stopGongxiu();
    if (_wakeLock) releaseWake();
    leaveNianfo();   // 离页即收：别把淡去的顶栏底栏带到别的页上
  }
  if (view !== 'reader') {
    document.body.classList.remove('rd-zen');   // 离开阅读器退出沉浸
    ttsStop();                                  // 离开阅读器停朗读
  }
  $('#quoteChip').hidden = true;
  document.body.dataset.view = view;
  if (view === 'live') {
    refreshLiveLike();   // 随喜此刻节目
    // 进入直播即自动播放：用户手势下可直接起播，被浏览器自动播放策略拦截时 loadLive 回落到「轻触莲台」
    if (mode !== 'live') backToLive();
    else if (audio.paused) { wantLive = true; loadLive(); }
  }
  syncCmtPolling();                   // 按「聊天室开 / 在直播页」决定留言轮询节奏
  document.body.dataset.tab = tab;  // 导航高亮与子栏面板显示依赖 data-tab / data-seg
  document.querySelectorAll('a[data-tab]').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  // 问法的「来处」：问法本身与由问法跳去的原文（tab 仍是 wenda）都不算
  if (tab !== 'wenda') askBackHash = h;
}

/* ── 与站方对表 ──
   排播由各客户端自行推演，靠的是大家时钟一致。本机时钟一偏，
   听到的就不是大众此刻正听的那一句 —— 而人不自知，还当自己正与大众同闻。
   问一次 /api/time，以往返时延的一半作补偿。整件事失败也不要紧：
   退回本机时钟，与从前一样，不比从前更差。 */
async function syncClock() {
  try {
    const t0 = Date.now();
    const r = await fetch('/api/time', { cache: 'no-store' });
    if (!r.ok) return;
    const server = Number(await r.text());
    const t1 = Date.now();
    if (!Number.isFinite(server) || server <= 0) return;
    const rtt = t1 - t0;
    if (rtt > 8000) return;            // 往返太久，补偿不可信，宁可不校
    setClockSkew(server + rtt / 2 - t1);
    const off = Math.abs(clockSkewMs());
    // 差得离谱才出声：多数人并不知道自己手机时间不准，说一句，也让他去系统里改
    if (off > 120000) {
      toast(`本机时间差了约 ${Math.round(off / 60000)} 分钟 · 直播已按标准时间对齐`);
    }
  } catch { /* 没网就按本机时钟走 */ }
}

/* ================= 主循环 ================= */

function tick() {
  const t = stationNow();
  const { item, offset, next } = station.liveAt(t, 3);

  const p = bjParts(nowMs());
  const dateStr =
    `${p.y}年${p.mo}月${p.d}日 · 周${WEEK[p.day]} · 北京时间 ${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`;
  $('#nowDate').textContent = dateStr;
  renderGreeting(p);

  // 外观：用户选 auto（四时流转）时随直播时段昼夜走；九色鹿随系统深浅
  const pref = themePref();
  const theme = resolveTheme(pref, item.block.theme);
  if (document.body.dataset.theme !== theme) setThemeAttr(theme);

  if (!liveItem || liveItem.start !== item.start) {
    liveItem = item;
    renderLive(item, next);
    if (mode === 'live' && wantLive) loadLive();
    if (document.body.dataset.view === 'schedule') renderSchedule();
  }

  // 直播栏目条（听经台 + 首页）：系列名优先，集号短显，不塞已播时间避免挤掉系列名
  $('#lsSeries').textContent = item.ep.seriesTitle;
  $('#lsEp').textContent = item.ep.title;
  $('#hlSeries').textContent = item.ep.seriesTitle;
  $('#hlEp').textContent = item.ep.title;
  // 首页正在播出：时段 + 本集开讲时刻（北京与您当地，A9）
  $('#hlBlock').textContent = `${item.block.name} · ${fmtWhen(nowMs() - offset * 1000)}`;

  const pct = `${Math.min(100, (offset / item.ep.dur) * 100)}%`;
  $('#liveFill').style.width = pct;
  $('#hlFill').style.width = pct;                // 首页卡底缘细线＝本集已播进度
  $('#liveElapsed').textContent = fmtMMSS(offset);
  $('#liveTotal').textContent = fmtMMSS(item.ep.dur);

  /* 与直播位置对齐。原先是「差 40 秒之内不管，超了硬跳」——
     两头都不妥：40 秒之内两位莲友听的不是同一句；一旦硬跳，
     正听着的那半句话就被切掉了，讲经不比音乐，断在句中很难受。
     改成差得多才跳，差得少用快慢慢慢找齐：4% 的速差听不出来
     （浏览器默认保音高），差十秒也就几分钟内无声无息地对上。 */
  if (mode === 'live' && !audio.paused && seekPending === null) {
    const drift = audio.currentTime - offset;   // 正＝走快了，负＝落后了
    const ad = Math.abs(drift);
    if (ad > 40) {
      audio.currentTime = offset;               // 多半是刚从后台回来，此时切一句也无妨
      audio.playbackRate = 1;
    } else if (ad > 2) {
      audio.playbackRate = drift > 0 ? 0.96 : 1.04;
    } else if (audio.playbackRate !== 1) {
      audio.playbackRate = 1;                   // 对上了，回原速
    }
  }
  watchLiveStall();   // 每秒盘一次：位置久不动即断流，不指望 stalled 事件

  if (mode === 'nianfo' && nf.deadline && !audio.paused) {
    if (Date.now() >= nf.deadline) endNianfoSession();
    else $('#nfTimerLabel').textContent = `定课剩余 ${fmtMMSS((nf.deadline - Date.now()) / 1000)}`;
  }

  // 睡眠定时（点播/直播通用）：到点轻轻暂停
  if (sleepT.deadline) {
    if (Date.now() >= sleepT.deadline) {
      audio.pause();
      if (mode === 'live') { wantLive = false; hint('定时已到 · 轻触莲台再续'); }
      setSleep(0);
    } else {
      const leftMin = Math.ceil((sleepT.deadline - Date.now()) / 60000);
      $('#sleepVal').textContent = `${leftMin}分`;
      $('#sleepVal2').textContent = `还剩 ${leftMin} 分`;
      $('#dkSleepVal').textContent = `还剩 ${leftMin} 分`;
      $('#liveSleepVal').textContent = String(leftMin);   // 工具行角标只放数字
    }
  }

  // 本月听经时长：点播在放就逐秒累计，每 30 秒落一次盘（我的页「本月听经」）
  if (mode === 'od' && !audio.paused && od?.progress) {
    listenAcc++;
    if (listenAcc >= 30) {
      const k = listenMonthKey();
      setLS(k, String((Number(localStorage.getItem(k)) || 0) + listenAcc), true);
      listenAcc = 0;
    }
  }

  // 阅读时长：恭读页且前台可见时逐秒累计（fy.rt.<日期>，我的页显示今日分钟数）
  if (document.body.dataset.view === 'reader' && document.visibilityState === 'visible' && reader.path) {
    const rk = 'fy.rt.' + bjDateKey();
    setLS(rk, String((Number(localStorage.getItem(rk)) || 0) + 1), true);
  }

  document.body.dataset.playing = String(mode === 'live' && !audio.paused);
  document.body.dataset.odPlaying = String(mode === 'od' && !audio.paused);
  document.body.dataset.nfPlaying = String(mode === 'nianfo' && !audio.paused);

  // 锁屏进度条（媒体会话位置状态）
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState
      && Number.isFinite(audio.duration) && audio.duration > 0) {
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate,
        position: Math.min(audio.currentTime, audio.duration),
      });
    } catch { /* 忽略 */ }
  }

  // 安卓 APP 的锁屏/通知面板：同样一秒一报，进度条才跟得上
  pushNativeMedia();
}

/* ================= 首页（2026-12 改版） =================
   问候与日期 → 插画 → 直播一行 → 三色入口（听经 / 念佛 / 阅读，各带进度）→ 今日法语 → 接着听。
   莲宝下载、选佛谱移到「我的 → 别院」，佛号只在「听经 → 佛号」（A7）。 */

function lastListen() {
  let last = null;
  try { last = JSON.parse(localStorage.getItem('fy.last')); } catch { /* 忽略 */ }
  if (!last) return null;
  const s = catalog.series.find((x) => x.id === last.sid);
  const ep = s?.episodes[last.idx];
  return ep ? { s, ep, idx: last.idx, saved: getProgress(ep.key) } : null;
}

/** 最后读的一篇：讲记（sid/n）或文钞（wc:<id>） */
function lastRead() {
  const spec = localStorage.getItem('fy.lastRead');
  if (!spec) return null;
  if (spec.startsWith('wc:')) {
    const id = spec.slice(3);
    const t = localStorage.getItem('fy.wcTitle.' + id) || '';
    return { hash: `#wc/${id}`, title: t || '印光大师文钞', series: '印光大师文钞', path: 'wc/' + id };
  }
  if (!library) return null;
  const [sid, nStr] = spec.split('/');
  const s = library.series.find((x) => x.id === sid);
  const c = s?.chapters.find((x) => x.n === Number(nStr));
  return c ? { hash: `#read/${spec}`, title: c.title, series: s.title, path: c.path } : null;
}

function listenCardHtml(label) {
  // 续听卡（足迹弹层用）：读 fy.last
  const L = lastListen();
  if (!L) return '';
  return `<button class="home-card" data-resume-listen>
    <span class="hc-label">${label}</span>
    <span class="hc-main"><strong>${esc(L.s.title)}</strong><em>${esc(L.ep.title)}${L.saved ? ' · 续 ' + fmtMMSS(L.saved) : ''}</em></span>
    <span class="hc-go">播放 ›</span></button>`;
}

function readCardHtml(label) {
  // 续读卡（文库页头 / 足迹弹层）：读 fy.lastRead
  const R = lastRead();
  if (!R) return '';
  const pr = readProg(R.path);
  return `<a class="home-card" href="${R.hash}">
    <span class="hc-label">${label}</span>
    <span class="hc-main"><strong>${esc(R.title)}</strong><em>《${esc(R.series)}》${pr?.pct ? ` · 读到 ${Math.round(pr.pct * 100)}%` : ''}</em></span>
    <span class="hc-go">续读 ›</span></a>`;
}

// 今日法语：句库与选句规则在 fayu.js（按北京日期，一年一轮，天下同句）。
// 首页卡可往前翻看过去 FAYU_BACK 天，翻到的那天也能收藏、分享。
const FAYU_BACK = 30;
let fayuOff = 0;   // 0 = 今天，-1 = 昨天 …
function fayuDay(off = fayuOff) {
  const ms = nowMs() + off * 86400000;
  const p = bjParts(ms);
  const key = `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  return { ms, p, key, item: fayuOf(p.y, p.mo, p.d) };
}
const FAYU_IC = {
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>',
};
function renderFayu() {
  const box = $('#todayLine');
  if (!box) return;
  const { ms, item } = fayuDay();
  const c = calInfo(ms, bjParts);
  const fav = isFayuFav(item.t);
  // 卡片一（设计稿「首页卡片 两种」）：左侧朱砂日期块 → 标题与农历 → 圣诞签（有才出）→ 法语（两行，点开看全文）→ 出处与操作
  box.innerHTML = `<div class="fy-top">
      <div class="fy-date" aria-hidden="true"><b>${c.d}</b><small>${c.week}</small></div>
      <div class="fy-meta"><span class="fy-lbl">${fayuOff === 0 ? '今日法语' : '往日法语'}</span><span class="fy-lunar">${fayuOff === 0 ? '' : `${c.monthCn}${c.d}日 · `}${esc(c.lunar)}</span></div>
      ${c.tag ? `<span class="fy-feast${c.feast ? '' : ' is-zhai'}">${esc(c.tag)}</span>` : ''}
    </div>
    <blockquote class="fy-q" tabindex="0" title="点开看全文">${esc(item.t)}</blockquote>
    <div class="fy-foot">
      <a class="tl-src" href="${item.h}">${esc(item.s)}</a>
      <span class="fy-act">`
    + `<button class="fy-nav" data-fayu-prev aria-label="前一天的法语"${fayuOff <= -FAYU_BACK ? ' disabled' : ''}>${FAYU_IC.prev}</button>`
    + `<button class="fy-nav" data-fayu-next aria-label="后一天的法语"${fayuOff >= 0 ? ' disabled' : ''}>${FAYU_IC.next}</button>`
    + `<button class="fy-nav fy-fav${fav ? ' on' : ''}" data-fayu-fav aria-pressed="${fav}" aria-label="${fav ? '取消收藏这句法语' : '收藏这句法语'}">${FAYU_IC.star}</button>`
    + `<button class="fy-share" data-share-today aria-label="把这句法语做成日历海报分享">分享日历 ›</button></span>
    </div>`;
}

// 首页问候：早安 / 午安 / 晚安 + 今天是几月几日 + 农历与星期（农历用浏览器自带的历法，不另带一张表）
const CN_NUM = '零一二三四五六七八九';
const cnN = (n) => n <= 10 ? (n === 10 ? '十' : CN_NUM[n]) : n < 20 ? '十' + CN_NUM[n % 10] : CN_NUM[Math.floor(n / 10)] + '十' + (n % 10 ? CN_NUM[n % 10] : '');
const cnDayName = (d) => d <= 10 ? '初' + cnN(d) : d < 20 ? cnN(d) : d === 20 ? '二十' : d < 30 ? '廿' + CN_NUM[d - 20] : '三十';
let greetKey = '';
function renderGreeting(p) {
  const key = `${p.y}${p.mo}${p.d}${p.h}`;
  if (key === greetKey) return;
  greetKey = key;
  const hi = p.h < 5 ? '夜深了' : p.h < 11 ? '早安' : p.h < 13 ? '午安' : p.h < 18 ? '下午好' : '晚上好';
  $('#homeHi').textContent = hi;
  $('#homeDate').textContent = `今天是${cnN(p.mo)}月${cnDayName(p.d)}日`;
  // 农历与法语卡、日历海报同一个来源（fayu.js 的 lunarOf 带着对浏览器历法差错的改正）
  const l = lunarOf(p.y, p.mo, p.d);
  const lunar = l ? `${l.yn ? l.yn + '年' : ''}${l.mo}${cnDayName(l.dd)} · ` : '';   // 老内核不认农历就只写星期
  $('#homeLunar').textContent = `${lunar}星期${WEEK[p.day]}`;
}

const TILE_IC = {
  listen: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.5"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.5"/>',
  beads: '<circle cx="12" cy="3.8" r="1.9"/><circle cx="17.6" cy="6" r="1.9"/><circle cx="19.8" cy="11.4" r="1.9"/><circle cx="17.6" cy="16.8" r="1.9"/><circle cx="6.4" cy="16.8" r="1.9"/><circle cx="4.2" cy="11.4" r="1.9"/><circle cx="6.4" cy="6" r="1.9"/><circle cx="12" cy="19.2" r="2.3"/>',
  scroll: '<path d="M5 4.5h14M5 19.5h14"/><rect x="6.5" y="4.5" width="11" height="15" rx="1"/><path d="M9.5 9h5M9.5 12h5M9.5 15h3"/>',
};
const tileSvg = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TILE_IC[k]}</svg>`;

function buildHome() {
  const L = lastListen();
  const R = lastRead();
  const today = loadNjSafe();
  const rp = R ? readProg(R.path) : null;
  const tiles = [
    { href: '#ting', cls: 't-green', ic: 'listen', name: '听经', sub: L ? (/^第\d/.test(L.ep.title) ? `听到${L.ep.title.replace(/^第0*/, '第')}` : `在听「${L.ep.title}」`) : '讲经 · 有声书' },
    { href: '#count', cls: 't-red', ic: 'beads', name: '念佛', sub: `今日 ${today} 声` },
    { href: '#wenku', cls: 't-blue', ic: 'scroll', name: '阅读', sub: rp?.pct ? `读到 ${Math.round(rp.pct * 100)}%` : '文钞 · 讲记' },
  ];
  $('#homeTiles').innerHTML = tiles.map((t) =>
    `<a class="tile ${t.cls}" href="${t.href}"><span class="tile-ic">${tileSvg(t.ic)}</span><strong>${t.name}</strong><em>${esc(t.sub)}</em></a>`).join('');

  renderFayu();

  // 接着听（主按钮）/ 接着读（次按钮）：有足迹才出现；新访客给一个「开始听经」
  let html = '';
  if (L) html += `<button class="btn-primary" data-resume-listen>接着听 · ${esc(L.s.title.replace(/[《》]/g, ''))} ${esc(L.ep.title)}</button>`;
  if (R) html += `<a class="btn-secondary" href="${R.hash}">接着读 · ${esc(R.title)}</a>`;
  if (!L && !R) html += '<a class="btn-primary" href="#ting">开始听经</a>';

  // 宽屏（≥1024）三卡：接着听 / 接着读 / 今日念佛（手机上由三色入口与按钮承担，CSS 收起）
  const goal = nj.goal || 108;
  html += `<div class="home-wide">
    <div class="hw-card">
      <p class="hw-label">接着听</p>
      ${L ? `<strong>${esc(L.s.title)}</strong><em>${esc(L.ep.title)}${L.saved ? ` · 听到 ${fmtMMSS(L.saved)} / ${fmtMMSS(L.ep.dur)}` : ''}</em>
      <span class="hw-bar"><i style="width:${Math.min(100, (L.saved / L.ep.dur) * 100) || 0}%"></i></span>
      <button class="hw-play" data-resume-listen aria-label="接着听"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></button>`
      : '<strong>还没有在听的</strong><em>到「听经」挑一部开始</em><a class="hw-link" href="#ting">去听经 ›</a>'}
    </div>
    <div class="hw-card">
      <p class="hw-label">接着读${R ? `<a class="hw-link" href="${R.hash}">续读 ›</a>` : ''}</p>
      ${R ? `<strong>${esc(R.title)}</strong><em>《${esc(R.series)}》${rp?.pct ? ` · 读到 ${Math.round(rp.pct * 100)}%` : ''}</em>
      <span class="hw-bar hw-blue"><i style="width:${Math.round((rp?.pct || 0) * 100)}%"></i></span>`
      : '<strong>还没有在读的</strong><em>文钞与讲记都在「阅读」</em><a class="hw-link" href="#wenku">去阅读 ›</a>'}
    </div>
    <div class="hw-card">
      <p class="hw-label">今日念佛</p>
      <strong class="hw-num">${today}<small> / 定课 ${goal} 声</small></strong>
      <em>已连续 ${njStreak()} 日</em>
      <a class="btn-primary hw-go" href="#count">去念佛</a>
    </div>
  </div>`;
  $('#homeCards').innerHTML = html;
}
function loadNjSafe() { try { return njDayTotal(bjDateKey()); } catch { return 0; } }

/* ================= 播放底层 ================= */

function audioUrl(bucket, key) {
  return `/audio/${bucket}/` + key.split('/').map(encodeURIComponent).join('/');
}

/* ================= 离线音频（下载后 App 内可离线恭听） =================
   音频 blob 存 IndexedDB，轻量元信息（系列/集名/大小/时间）存 localStorage，
   二者以 ep.key 对应。播放时 startOd 优先用内存里的 blob objectURL，无网也能听。 */
const ODB_NAME = 'foyue-offline', ODB_STORE = 'audio', OFF_META = 'fy.offline.meta';
let _odb = null;
const offlineURLs = {};                 // key -> objectURL（内存态，可同步取用）
const offlineDownloading = new Set();   // 正在下载的 key
const offlineProgress = {};             // key -> 0..1

function offlineDB() {
  if (_odb) return Promise.resolve(_odb);
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(ODB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ODB_STORE)) db.createObjectStore(ODB_STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => { _odb = req.result; resolve(_odb); };
    req.onerror = () => reject(req.error);
  });
}
function odbGet(key) {
  return offlineDB().then((db) => new Promise((resolve, reject) => {
    const r = db.transaction(ODB_STORE, 'readonly').objectStore(ODB_STORE).get(key);
    r.onsuccess = () => resolve(r.result ? r.result.blob : null);
    r.onerror = () => reject(r.error);
  }));
}
function odbPut(key, blob) {
  return offlineDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(ODB_STORE, 'readwrite');
    tx.objectStore(ODB_STORE).put({ key, blob });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}
function odbDel(key) {
  return offlineDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(ODB_STORE, 'readwrite');
    tx.objectStore(ODB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

function offlineMeta() { try { return JSON.parse(localStorage.getItem(OFF_META) || '{}'); } catch { return {}; } }
function saveOfflineMeta(m) { setLS(OFF_META, JSON.stringify(m), true); }
function offlineHas(key) { return !!offlineMeta()[key]; }
function offlineTotal() { const m = offlineMeta(); return Object.keys(m).reduce((s, k) => s + (m[k].size || 0), 0); }

// 启动时把已下载 blob 逐个建成 objectURL，之后 startOd 可同步取用（离线亦可）；顺带自愈丢失项
async function hydrateOfflineURLs() {
  const m = offlineMeta(); let changed = false;
  for (const key of Object.keys(m)) {
    if (offlineURLs[key]) continue;
    try {
      const blob = await odbGet(key);
      if (blob) offlineURLs[key] = URL.createObjectURL(blob);
      else { delete m[key]; changed = true; }   // 元信息在但 blob 丢了：清掉
    } catch { /* 忽略 */ }
  }
  if (changed) saveOfflineMeta(m);
}

// 下载 od 的某一集到本地（带进度）
async function downloadOffline(o, idx) {
  if (!o || !o.list[idx]) return;
  const ep = o.list[idx], key = ep.key;
  if (offlineHas(key) || offlineDownloading.has(key)) return;
  offlineDownloading.add(key); offlineProgress[key] = 0;
  updateDownloadBtn(); refreshDownloadsUI();
  try {
    const resp = await fetch(audioUrl(o.bucket, key));
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const total = Number(resp.headers.get('content-length')) || 0;
    let blob;
    if (resp.body && resp.body.getReader) {
      const reader = resp.body.getReader(); const chunks = []; let recv = 0, lastPaint = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); recv += value.length;
        offlineProgress[key] = total ? recv / total : 0;
        if (Date.now() - lastPaint > 200) { lastPaint = Date.now(); updateDownloadBtn(); }
      }
      blob = new Blob(chunks, { type: resp.headers.get('content-type') || 'audio/mpeg' });
    } else {
      blob = await resp.blob();   // 退化：不支持流式进度时整段取
    }
    await odbPut(key, blob);
    offlineURLs[key] = URL.createObjectURL(blob);
    const m = offlineMeta();
    m[key] = { sid: o.seriesId, title: o.title, sub: o.sub || '有声书', epTitle: ep.title, dur: ep.dur, size: blob.size, savedAt: Date.now() };
    saveOfflineMeta(m);
    toast('已下载 · 「我的 · 已下载」可离线恭听');
  } catch (err) {
    toast('下载失败 · ' + (err && err.message ? err.message : '请重试'));
  } finally {
    offlineDownloading.delete(key); delete offlineProgress[key];
    updateDownloadBtn(); refreshDownloadsUI();
  }
}

async function removeOffline(key) {
  try { await odbDel(key); } catch { /* 忽略 */ }
  if (offlineURLs[key]) { try { URL.revokeObjectURL(offlineURLs[key]); } catch { /* 忽略 */ } delete offlineURLs[key]; }
  const m = offlineMeta(); delete m[key]; saveOfflineMeta(m);
}
async function clearAllOffline() {
  const m = offlineMeta();
  for (const key of Object.keys(m)) {
    try { await odbDel(key); } catch { /* 忽略 */ }
    if (offlineURLs[key]) { try { URL.revokeObjectURL(offlineURLs[key]); } catch { /* 忽略 */ } delete offlineURLs[key]; }
  }
  saveOfflineMeta({});
}

// 刷新播放器「下载」键：未下载 / 下载中(%) / 已下载
function updateDownloadBtn() {
  const b = $('#btnDownload'); if (!b) return;
  const lb = b.querySelector('span');
  const key = (mode === 'od' && od && od.list[od.idx]) ? od.list[od.idx].key : null;
  b.classList.remove('on', 'loading');
  if (!key) { if (lb) lb.textContent = '下载'; return; }
  if (offlineDownloading.has(key)) {
    b.classList.add('loading');
    const p = offlineProgress[key] || 0;
    if (lb) lb.textContent = p > 0 ? Math.round(p * 100) + '%' : '下载中';
  } else if (offlineHas(key)) {
    b.classList.add('on');
    if (lb) lb.textContent = '已下载';
  } else if (lb) {
    lb.textContent = '下载';
  }
}

// iOS 且未加主屏时，离线内容可能被系统回收 —— 给一句引导（仅 iPhone 显示）
function iosOfflineHint() {
  const ua = navigator.userAgent;
  const isIOS = /iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && 'ontouchend' in document);
  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  return (isIOS && !standalone) ? '<span class="dl-ios">· iPhone 请把本站「添加到主屏幕」，离线内容更不易被系统回收</span>' : '';
}

// 渲染「我的 · 已下载」
// 离线下载清单 HTML（弹层内展示）
function downloadsHtml() {
  const m = offlineMeta();
  const keys = Object.keys(m).sort((a, b) => (m[b].savedAt || 0) - (m[a].savedAt || 0));
  const dling = [...offlineDownloading].filter((k) => !m[k]);
  if (!keys.length && !dling.length) return '<p class="bk-note">还没有离线下载。在播放器点「下载」即可离线恭听。</p>';
  let rows = keys.map((k) =>
    `<li data-dlplay="${esc(k)}" data-dlsid="${esc(m[k].sid)}">
        <span class="t">${esc(m[k].epTitle)}<small>《${esc(m[k].title)}》· ${((m[k].size || 0) / 1048576).toFixed(1)} MB</small></span>
        <button class="fav-del" data-dldel="${esc(k)}" aria-label="删除离线">✕</button></li>`).join('');
  rows += dling.map((k) => {
    const p = Math.round((offlineProgress[k] || 0) * 100);
    return `<li class="dl-ing"><span class="t">正在下载 …<small>${p}%</small></span></li>`;
  }).join('');
  return `<ol class="ep-list fav-list">${rows}</ol>
    <p class="dl-total">共 ${keys.length} 集 · ${(offlineTotal() / 1048576).toFixed(1)} MB ${iosOfflineHint()}</p>`;
}
// 离线数据变动后刷新：弹层开着重绘弹层，在我的页则更新行计数
function refreshDownloadsUI() {
  if (cntSheetMode === 'downloads') $('#cntSheetBody').innerHTML = downloadsHtml();
  if (document.body.dataset.view === 'wode') renderWode();
}

function switchMode(m) {
  mode = m;
  document.body.dataset.mode = m;
  audio.loop = (m === 'nianfo');
  if (m !== 'od') { $('#mini').hidden = true; od = null; markPlayingRow(); }
  if (m === 'nianfo') setSleep(0);   // 念佛堂有自己的定课计时，睡眠定时让位
  if (m !== 'live') {
    wantLive = false;
    // 直播为对齐进度可能正微调着快慢，走之前务必归位，
    // 否则这点速差会跟着带进点播与佛号里
    audio.playbackRate = 1;
    clearLiveWatch();
    clearTimeout(liveRetryT);
  }
}

function setSleep(min) {
  sleepT = { min, deadline: min > 0 ? Date.now() + min * 60000 : null };
  $('#sleepVal').textContent = min > 0 ? `${min}分` : '定时';   // 播放器内闹钟下方文字
  const badge = $('#liveSleepVal');                             // 直播工具行角标（图标钮）
  badge.textContent = min > 0 ? String(min) : '';
  badge.hidden = min <= 0;
  $('#btnSleep').classList.toggle('on', min > 0);
  const s2 = $('#sleepVal2');
  if (s2) { s2.textContent = min > 0 ? `定时 ${min}分` : '定时'; $('#btnSleep2').classList.toggle('on', min > 0); }
  syncDock();
  $('#btnLiveSleep').classList.toggle('on', min > 0);
}

function setMiniExpanded(v) {
  miniExpanded = v;
  setLS('fy.miniExp', v ? '1' : '0');
  $('#mini').classList.toggle('collapsed', !v);
}

function closeOd() {
  // 关闭点播条：存进度、停播、取消定时、回到直播待机（不自动开播）
  saveProgress();
  audio.pause();
  setSleep(0);
  switchMode('live');
}

function stepEpisode(d) {
  if (!od || !od.list[od.idx + d]) return;
  saveProgress();
  od.idx += d;
  startOd();
}

function playStatus(text) {
  // 缓冲/网络状态提示：点播显示在播放条，直播显示在莲台提示行
  if (mode === 'od') $('#miniStatus').textContent = text;
  else if (mode === 'live') hint(text || '正与大众同闻');
}

/* ================= 直播 ================= */

function renderLive(item, next) {
  $('#blockName').textContent = `${item.block.name} · ${item.block.sub}`;
  $('#liveSeries').textContent = item.ep.seriesTitle;
  $('#liveEp').textContent = item.ep.title + (item.filler ? ' · 间奏' : '');
  $('#nextList').innerHTML = next.map((x) =>
    `<li><time>${clockHtml(x.start)}</time><span>${esc(x.ep.seriesTitle)} ${esc(x.ep.title)}${x.filler ? '<span class="tag">间奏</span>' : ''}</span></li>`
  ).join('');
  if (mode === 'live') updateMediaSession(item.ep, '直播');
  if (document.body.dataset.view === 'live') refreshLiveLike();   // 换节目即刷新随喜态
}

// retry=true 表示这是断流后的重连：此时 URL 通常与刚才失败的那次相同，
// 只赋 src 浏览器认作没变、不会重新取流，必须显式 load() 才真的再连一次。
function loadLive(retry = false) {
  const { item } = station.liveAt(stationNow());
  const url = audioUrl(item.ep.bucket, item.ep.key);
  if (!audio.src.endsWith(url)) {
    audio.src = url;
    audio.playbackRate = 1;
  } else if (retry) {
    audio.load();
  }
  seekPending = Math.max(0, stationNow() - item.start);
  // 同一集内续播时 loadedmetadata 不会再触发：元数据已就绪则立即跳到直播位置，
  // 否则 seekPending 卡住不清，既不同步又堵死 tick 的漂移校正
  if (audio.readyState >= 1) {
    try { audio.currentTime = seekPending; } catch { /* 忽略 */ }
    seekPending = null;
  }
  updateMediaSession(item.ep, '直播');
  audio.play().catch((e) => {
    // 只有「浏览器要用户先动手」才收手。原先不分缘由一律清掉 wantLive，
    // 于是网络/解码失败时，下面 error 处理器的 if (wantLive) 永不成立 ——
    // 直播断流后既不重连、提示也被这句盖成「轻触莲台」，等于自动重连从未生效。
    if (!e || e.name === 'NotAllowedError' || e.name === 'AbortError') {
      wantLive = false;
      hint('轻触莲台 · 与大众同闻');
    }
    // 其余（NotSupportedError 等取流失败）留给 error 处理器退避重试
  });
}

function hint(text) { $('#liveHint').textContent = text; }

/* ── 直播断流：退避重连 ──
   两处会走到这里 ——
     · audio 报 error：取流明确失败；
     · 看门狗：播放位置十几秒纹丝不动。整段音频走 Range 请求，中途被掐断时
       Chrome 多半报 error，而 Safari 常常只是卡在 stalled、一声不响。
       原先只认 error，于是 iPhone 上放着听经睡去，半夜网络一抖，
       屏上「缓冲中 …」挂到天亮也接不回来。 */
function liveFail(why) {
  if (mode !== 'live' || !wantLive) return;
  clearLiveWatch();
  liveRetry = Math.min(liveRetry + 1, 4);
  const wait = 4000 * 2 ** (liveRetry - 1);          // 4s → 8s → 16s → 32s 封顶
  hint(`${why}，${Math.round(wait / 1000)} 秒后重试 …`);
  clearTimeout(liveRetryT);
  liveRetryT = setTimeout(() => {
    liveRetryT = 0;      // 归零，好让停滞盘点重新上岗
    if (mode === 'live' && wantLive) loadLive(true);
  }, wait);
}

/* 卡住判定放在 tick 里按秒盘点，不挂在 stalled/waiting 事件上 ——
   那两个事件各家浏览器给不给、什么时候给都不一样，指望它们等于把成败交给运气。
   每秒看一眼位置有没有动，十五秒纹丝不动就是断了：
   寻常缓冲几秒即回，误判不了；而真断了，事件给不给都拦得住。 */
const LIVE_STALL_SEC = 15;

function clearLiveWatch() { liveWatchSec = 0; liveWatchPos = -1; }

function watchLiveStall() {
  // 重连本就在途中时不再盘点，免得把退避的节奏打乱
  if (mode !== 'live' || !wantLive || audio.paused || liveRetryT) { clearLiveWatch(); return; }
  const now = audio.currentTime;
  if (liveWatchPos < 0 || Math.abs(now - liveWatchPos) > 0.5) {
    liveWatchPos = now;      // 还在走
    liveWatchSec = 0;
    return;
  }
  if (++liveWatchSec >= LIVE_STALL_SEC) {
    clearLiveWatch();
    liveFail('直播卡住');
  }
}

function backToLive() {
  switchMode('live');
  wantLive = true;
  loadLive();
}

// 直播播放/暂停（直播页莲台钮与首页正在播出卡共用）
// data-playing 由 tick 每秒校正，这里先乐观置位，按下即变图标，不等一秒
function toggleLive() {
  if (mode !== 'live') { backToLive(); }
  else if (audio.paused) { wantLive = true; loadLive(); hint('正与大众同闻'); }
  else {
    audio.pause(); wantLive = false;
    audio.playbackRate = 1;            // 暂停即归位，免得下次接上还带着速差
    clearLiveWatch(); clearTimeout(liveRetryT);
    hint('已暂停 · 轻触回到直播');
  }
  document.body.dataset.playing = String(wantLive);
}

/* ================= 点播 ================= */

function playEpisode(series, idx) {
  switchMode('od');
  const isLoop = series.cat === '课诵';   // 佛号 / 念诵：循环恭听，不记进度、不变速
  od = {
    title: series.title, seriesId: series.id, bucket: series.bucket, cat: series.cat,
    list: series.episodes, idx, progress: !isLoop, loop: isLoop,
  };
  setMiniExpanded(true);   // 点开某集即进入全屏播放器
  startOd();
}

function startOd() {
  const ep = od.list[od.idx];
  audio.src = offlineURLs[ep.key] || audioUrl(od.bucket, ep.key);   // 已离线则用本地 blob
  audio.loop = !!od.loop;   // 佛号循环恭听
  const saved = od.progress ? getProgress(ep.key) : 0;
  seekPending = saved && saved < ep.dur - 30 ? saved : 0;
  audio.playbackRate = od.loop ? 1 : currentRate();
  audio.play().catch(() => {});
  $('#mini').hidden = false;
  $('#mini').classList.toggle('collapsed', !miniExpanded);
  $('#miniStatus').textContent = '';
  $('#miniSeries').textContent = od.title;
  $('#miniEp').textContent = ep.title;
  $('#plSeries').textContent = od.title;
  $('#plEp').textContent = ep.title;
  $('#plTag').textContent = od.loop ? '佛号' : SHU_CATS.includes(od.cat) ? '有声书' : '听经台';
  $('#miniDur').textContent = fmtMMSS(ep.dur);
  $('#rateVal').textContent = rateLabel(currentRate());
  syncDock();
  $('#btnRate').disabled = !!od.loop;   // 佛号不变速
  updateScriptBtn();
  $('#btnPrevEp').disabled = od.idx <= 0;
  $('#btnNextEp').disabled = od.idx >= od.list.length - 1;
  syncDock();
  updateFav();
  updateDownloadBtn();
  refreshLike();
  updateMediaSession({ ...ep, seriesTitle: od.title }, od.loop ? '佛号' : '点播');
  markPlayingRow();
  plsMark();
  // 记住最后收听位置（首页"继续收听"用）
  if (od.progress && od.seriesId) {
    setLS('fy.last', JSON.stringify({ sid: od.seriesId, idx: od.idx }), true);
  }
}

function currentRate() {
  const r = Number(localStorage.getItem('fy.rate') || '1');
  return RATES.includes(r) ? r : 1;   // 旧版存过 1.75× / 2×，这一版不再提供，回到原速
}
/* 电脑宽屏底部播放条：几颗钮都转按播放器里的同名钮，状态从那里抄过来 */
function syncDock() {
  const r = $('#dkRateVal');
  if (!r) return;
  r.textContent = $('#rateVal').textContent;
  $('#dkRate').disabled = $('#btnRate').disabled;
  $('#dkSleepVal').textContent = $('#sleepVal2').textContent;
  $('#dkSleep').classList.toggle('on', $('#btnSleep2').classList.contains('on'));
  $('#dkPrev').disabled = $('#btnPrevEp').disabled;
  $('#dkNext').disabled = $('#btnNextEp').disabled;
}
const rateLabel = (r) => `${Math.round(r * 100) % 10 ? r.toFixed(2) : r.toFixed(1)}×`;

/* 讲记互通（A6）：这一集有文字稿就点亮「看文稿」 */
function updateScriptBtn() {
  const b = $('#btnScript');
  if (!b) return;
  const spec = (mode === 'od' && od) ? textOf(od.seriesId, od.idx) : null;
  b.disabled = !spec;
  b.dataset.spec = spec || '';
  b.title = spec ? '' : '这一集还没有对应的文字稿';
}
function getProgress(key) { const v = localStorage.getItem('fy.p.' + key); return v ? Number(v) : 0; }

function saveProgress() {
  if (mode !== 'od' || !od || !od.progress) return;
  const ep = od.list[od.idx];
  if (audio.currentTime > 10 && audio.currentTime < ep.dur - 30) {
    setLS('fy.p.' + ep.key, String(Math.floor(audio.currentTime)), true);
  } else if (audio.currentTime >= ep.dur - 30) {
    delLS('fy.p.' + ep.key);
    setLS('fy.done.' + ep.key, '1', true);   // 听完了：集列表标「已听完」
  }
}
const isDone = (ep) => !!localStorage.getItem('fy.done.' + ep.key);

/* 收藏（当前点播集，仅存本机；清单见「我的」页） */
function favKey() { return (mode === 'od' && od) ? 'fy.fav.' + od.list[od.idx].key : null; }
function updateFav() { const k = favKey(); $('#btnFav').classList.toggle('on', !!(k && localStorage.getItem(k))); }
function toggleFav() {
  const k = favKey(); if (!k) return;
  if (localStorage.getItem(k)) delLS(k);
  else if (!setLS(k, '1')) toast('未能收藏 · 本机存储不可写');
  updateFav();
}

function favList() {
  // 收集 fy.fav.* 并映射回目录（桶内容变更后失效的键自然跳过）
  const keyMap = new Map();
  for (const s of catalog.series) s.episodes.forEach((ep, i) => keyMap.set(ep.key, { s, i }));
  const items = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('fy.fav.')) continue;
    const hit = keyMap.get(k.slice(7));
    if (hit) items.push(hit);
  }
  items.sort((a, b) => a.s.title === b.s.title ? a.i - b.i : a.s.title.localeCompare(b.s.title, 'zh'));
  return items;
}

// 收藏总数（听经 + 阅读书签），我的页行数用
function favCount() { return favList().length + (library ? bkList().length : 0) + fayuFavs().length; }
// 收藏清单 HTML（听经 + 阅读，弹层内展示）
function favsHtml() {
  const items = favList();
  const bks = library ? bkList() : [];
  let html = items.length
    ? '<p class="sheet-cat">听经</p><ol class="ep-list fav-list">' + items.map(({ s, i }) =>
      `<li data-fs="${s.id}" data-fi="${i}">
        <span class="t">${esc(s.episodes[i].title)}<small>《${esc(s.title)}》</small></span>
        <span class="d">${fmtDur(s.episodes[i].dur)}</span>
        <button class="fav-del" data-unfav="${esc(s.episodes[i].key)}" aria-label="移除收藏">✕</button></li>`).join('') + '</ol>'
    : '';
  html += bks.length
    ? '<p class="sheet-cat">阅读</p><ol class="ep-list fav-list">' + bks.map(({ spec, s, c }) =>
      `<li data-bkr="${spec.startsWith('wc:') ? 'wc/' + spec.slice(3) : spec}">
        <span class="t">${esc(c.title)}<small>《${esc(s.title)}》</small></span>
        ${spec.startsWith('wc:') ? progLabelOf(c.path) : chapProgLabel(c)}
        <button class="fav-del" data-unbk="${spec}" aria-label="移除收藏">✕</button></li>`).join('') + '</ol>'
    : '';
  const fy = fayuFavs();
  html += fy.length
    ? '<p class="sheet-cat">法语</p><ol class="ep-list fav-list fayu-favs">' + fy.map((x, i) =>
      `<li data-fyh="${esc(x.h || '')}">
        <span class="t">${esc(x.t)}<small>${esc(x.s)}</small></span>
        <button class="fav-del" data-unfayu="${i}" aria-label="移除收藏">✕</button></li>`).join('') + '</ol>'
    : '';
  return html;
}

/* ================= 节目单 ================= */

// 电台秒数 → 时刻：按「时间显示」偏好写北京、当地或两者
const stMs = (t) => EPOCH_UTC_MS + t * 1000;
function clockHtml(t) {
  const m = timeShow();
  if (LOCAL_IS_BJ || m === 'bj') return fmtClock(t);
  const loc = hm(new Date(stMs(t)));
  return m === 'local' ? loc : `${fmtClock(t)}<small>当地 ${loc}</small>`;
}

function renderSchedule() {
  const m = timeShow();
  $('#schedNote').textContent = (LOCAL_IS_BJ || m === 'bj' ? '时间均为北京时间' : m === 'local' ? '时间均为您当地时间' : '左为北京时间，下为您当地时间')
    + ' · 长课不中断，时段起止略有浮动';
  const t = stationNow();
  const today = Math.floor(t / 86400);
  const items = station.dayItems(today + schedDay);
  const dayStart = (today + schedDay) * 86400;

  let html = '';
  let lastBlock = null;
  for (const it of items) {
    const straddle = it.start < dayStart - 60;
    if (straddle && it.end < dayStart + 60) continue;
    if (it.block !== lastBlock) {
      if (lastBlock) html += '</div>';
      lastBlock = it.block;
      html += `<div class="sched-block"><div class="sched-block-head">
        <time>${fmtClock(it.block.start)}</time><h3>${esc(it.block.name)}</h3><small>${esc(it.block.sub)}</small></div>`;
    }
    const isNow = liveItem && it.start === liveItem.start && schedDay === 0;
    html += `<div class="sched-item${it.filler ? ' filler' : ''}${isNow ? ' now' : ''}">
      <time>${straddle ? '接昨日' : clockHtml(it.start)}</time>
      <span class="t">${esc(it.ep.seriesTitle)} ${esc(it.ep.title)}${it.filler ? '<span class="tag">间奏</span>' : ''}</span>
      ${isNow ? '<span class="live-dot"></span>' : ''}</div>`;
  }
  if (lastBlock) html += '</div>';
  $('#schedList').innerHTML = html;
}

/* ================= 听经台 / 有声书 ================= */

function seriesResume(s) {
  // 该系列的收听记忆：取最靠后一集的未听完进度；若全站最后播放的正是本系列，以其集数为准
  let best = null;
  for (let i = s.episodes.length - 1; i >= 0; i--) {
    const saved = getProgress(s.episodes[i].key);
    if (saved > 0) { best = { idx: i, saved }; break; }
  }
  try {
    const last = JSON.parse(localStorage.getItem('fy.last'));
    if (last && last.sid === s.id && s.episodes[last.idx] && (!best || last.idx >= best.idx)) {
      best = { idx: last.idx, saved: getProgress(s.episodes[last.idx].key) };
    }
  } catch { /* 忽略 */ }
  return best;
}

const ARCH = ['deer', 'river', 'lotus', 'sleep', 'bud', 'bird'];
function seriesGroupsHtml(cats) {
  let archN = 0;
  // 单栏大列表（2026-12 改版）：每部一行，右侧写「听到第几讲 / 已听完 / 直播中」
  const liveSid = liveItem?.ep?.seriesId;
  let html = '';
  for (const cat of cats) {
    const list = catalog.series.filter((s) => s.cat === cat);
    if (!list.length) continue;
    html += `<div class="lib-cat"><h3>${cat}</h3><ol class="flower-list series-list">`;
    for (const s of list) {
      const r = seriesResume(s);
      const allDone = s.episodes.length && s.episodes.every(isDone);
      const tag = s.id === liveSid ? '<span class="st st-live">直播中</span>'
        : allDone ? '<span class="st">已听完</span>'
        : r ? `<span class="st st-on">听到第${r.idx + 1}${s.cat === '讲经' || s.cat === '讲座' ? '讲' : '集'}</span>` : '';
      // 宽屏卡片：左侧拱窗小插图（只作插画）+ 底部进度条（已听完的集数）
      const nDone = s.episodes.filter(isDone).length;
      const frac = allDone ? 1 : r ? Math.max(nDone, r.idx) / s.count : nDone / s.count;
      html += `<li><a class="series-card" href="/series/${encodeURIComponent(s.id)}" data-series="${s.id}">
        <span class="arch arch-${ARCH[archN++ % ARCH.length]}" aria-hidden="true"></span>
        <span class="t"><strong>${esc(s.title)}</strong><small>${s.count} ${s.cat === '讲经' || s.cat === '讲座' ? '讲' : '集'} · ${fmtDur(s.totalDur)}</small>
        ${frac > 0 ? `<span class="sc-bar" aria-hidden="true"><i style="width:${Math.round(frac * 100)}%"></i></span>` : ''}</span>
        ${tag}<span class="go" aria-hidden="true">›</span></a></li>`;
    }
    html += '</ol></div>';
  }
  return html;
}

function buildTing() { $('#tingGroups').innerHTML = seriesGroupsHtml(TING_CATS); }
function buildShu() { $('#shuGroups').innerHTML = seriesGroupsHtml(SHU_CATS); }

/* ── 听经搜索：本地匹配系列名与集名，覆盖听经台/有声书/佛号 ── */
function runSearch(qRaw) {
  let q = qRaw.trim().toLowerCase();
  if (q && zhBack && zhTradOn()) q = zhConv(q, zhBack);   // 繁体输入转回简体匹配目录
  const res = $('#searchResults');
  if (!q) {
    document.body.removeAttribute('data-searching');
    res.hidden = true; res.innerHTML = '';
    return;
  }
  document.body.setAttribute('data-searching', '');
  const cards = [];
  const eps = [];
  for (const s of catalog.series) {
    if (s.title.toLowerCase().includes(q)) {
      cards.push(`<a class="series-card" href="/series/${encodeURIComponent(s.id)}" data-series="${s.id}">
        <strong>${esc(s.title)}</strong>
        <span>${esc(s.cat)} · ${s.count} ${s.cat === '讲经' || s.cat === '讲座' ? '讲' : '集'} · ${fmtDur(s.totalDur)}</span></a>`);
    }
    for (let i = 0; i < s.episodes.length && eps.length < 60; i++) {
      const ep = s.episodes[i];
      if (ep.title.toLowerCase().includes(q)) {
        eps.push(`<li data-fs="${s.id}" data-fi="${i}">
          <span class="t">${esc(ep.title)}<small>《${esc(s.title)}》</small></span>
          <span class="d">${fmtDur(ep.dur)}</span></li>`);
      }
    }
  }
  res.innerHTML =
    (cards.length ? `<div class="lib-grid">${cards.join('')}</div>` : '') +
    (eps.length ? `<ol class="ep-list search-eps">${eps.join('')}</ol>` : '') +
    (cards.length || eps.length ? '' : '<span class="empty-art arch-river" aria-hidden="true"></span><p class="page-note empty-note">没有找到。可以换个说法，例如经名里的两三个字，或「第3讲」。</p>');
  res.hidden = false;
}

function openSeries(id, epn = null) {
  const s = catalog.series.find((x) => x.id === id);
  if (!s) { location.hash = '#ting'; return; }
  const seg = s.cat === '课诵' ? 'fohao' : SHU_CATS.includes(s.cat) ? 'shu' : 'ting';
  setSeg(seg);   // 记住来源子栏，返回键回对应栏目
  $('#btnSeriesBack').dataset.back = '#' + seg;
  $('#seriesName').textContent = s.title;
  $('#seriesMeta').textContent = `${s.count} ${s.cat === '讲经' || s.cat === '讲座' ? '讲' : '集'} · 共 ${fmtDur(s.totalDur)}`;
  const intro = s.intro || SERIES_INTROS[s.id] || '';
  $('#seriesIntro').textContent = intro;
  $('#seriesIntro').hidden = !intro;
  // 集名已含「第N讲/集/首」的专辑（目录标 noNum）不另显序号，免得与集名重复
  $('#epList').classList.toggle('no-num', !!s.noNum);
  $('#epList').innerHTML = s.episodes.map((ep, i) => {
    const saved = getProgress(ep.key);
    const done = isDone(ep) && !saved;
    const st = done ? 'done' : saved ? 'part' : 'todo';
    const hasText = textOf(s.id, i);
    return `<li data-idx="${i}" data-st="${st}" role="button" tabindex="0">
      <span class="ep-mark" aria-hidden="true"></span>
      <span class="t">${esc(ep.title)}${hasText ? '<small class="has-text">有文稿</small>' : ''}${ep.desc ? `<small class="ep-desc">${esc(ep.desc)}</small>` : ''}</span>
      ${saved ? `<span class="resume">听到 ${fmtMMSS(saved)}</span><span class="ep-bar" aria-hidden="true"><i style="width:${Math.min(100, saved / ep.dur * 100)}%"></i></span>` : done ? '<span class="d">已听完</span>' : `<span class="d">${fmtDur(ep.dur)}</span>`}</li>`;
  }).join('');
  $('#epList').dataset.series = id;
  applyEpFilter();
  // 接着听（主按钮）+ 从头播放（次按钮）
  const r = seriesResume(s);
  const unit = s.cat === '讲经' || s.cat === '讲座' ? '讲' : '集';
  $('#seriesResume').innerHTML = s.cat === '课诵'
    ? '<button class="btn-primary" data-resume="0">循环恭听</button>'
    : (r ? `<button class="btn-primary" data-resume="${r.idx}">接着听 第${r.idx + 1}${unit}${r.saved ? ` · 从 ${fmtMMSS(r.saved)}` : ''}</button>` : '')
      + `<button class="${r ? 'btn-secondary' : 'btn-primary'}" data-resume="0" data-from-start>从头播放</button>`;
  markPlayingRow();
  // 分享深链带集号：滚动定位并闪烁提示该集（setTimeout 不依赖渲染帧，后台标签也能触发）
  if (epn && s.episodes[epn - 1]) {
    const li = $('#epList').querySelector(`li[data-idx="${epn - 1}"]`);
    if (li) {
      setTimeout(() => {
        li.scrollIntoView({ block: 'center' });
        li.classList.add('flash');
        setTimeout(() => li.classList.remove('flash'), 3400);
      }, 30);
    }
  }
}

let epFilter = 'all';
function applyEpFilter() {
  document.querySelectorAll('#epFilter [data-epf]').forEach((b) => {
    b.classList.toggle('on', b.dataset.epf === epFilter);
    b.setAttribute('aria-selected', String(b.dataset.epf === epFilter));
  });
  document.querySelectorAll('#epList li').forEach((li) => {
    const st = li.dataset.st;
    li.hidden = epFilter === 'done' ? st !== 'done' : epFilter === 'todo' ? st === 'done' : false;
  });
}

function markPlayingRow() {
  const listSeries = $('#epList').dataset.series;
  document.querySelectorAll('#epList li').forEach((li) => {
    li.classList.toggle('playing',
      mode === 'od' && od && od.seriesId === listSeries && Number(li.dataset.idx) === od.idx);
  });
  markFohaoHome();
}

// 首页佛号横滑条：高亮正在循环恭听的那一首
function markFohaoHome() {
  const sec = document.querySelector('.home-fohao[data-fohao-home]');
  if (!sec) return;
  const on = mode === 'od' && od && od.seriesId === sec.dataset.fohaoHome;
  sec.querySelectorAll('.fh-chip').forEach((c) =>
    c.classList.toggle('playing', on && Number(c.dataset.fhIdx) === od.idx));
}

/* 播放器「目录」抽屉：不离开播放器快速切集 */
function openPlList() {
  if (!(mode === 'od' && od)) return;
  $('#plListTitle').textContent = od.title;
  const noNum = !!catalog.series.find((x) => x.id === od.seriesId)?.noNum;
  $('#plListEps').innerHTML = od.list.map((ep, i) =>
    `<li data-pi="${i}"${i === od.idx ? ' class="playing"' : ''}>
      ${noNum ? '' : `<span class="n">${i + 1}</span>`}
      <span class="t">${esc(ep.title)}</span>
      <span class="d">${fmtDur(ep.dur)}</span></li>`).join('');
  $('#plListSheet').hidden = false;
  // 当前集居中呈现
  $('#plListEps').querySelector('li.playing')?.scrollIntoView({ block: 'center' });
}

function plsMark() {
  // 切集后同步抽屉高亮（抽屉未开时跳过）
  if ($('#plListSheet').hidden || !od) return;
  document.querySelectorAll('#plListEps li').forEach((li) =>
    li.classList.toggle('playing', Number(li.dataset.pi) === od.idx));
}

/* ================= 文库（阅读站） ================= */

function buildWenku() {
  $('#wkSeriesCount').textContent = library.seriesCount;
  $('#wkChapterCount').textContent = library.chapterCount;
  // 大安法师文库：单栏小花列表，有录音的标「可听本讲音频」（A6）
  $('#wkGrid').innerHTML = '<ol class="flower-list">' + library.series.filter((s) => !s.lib).map((s) => {
    const na = audioCountIn(s.id);
    return `<li><a class="series-card" href="/wkseries/${encodeURIComponent(s.id)}" data-wk="${s.id}">
      <span class="t"><strong>${esc(s.title)}</strong><small>${s.count} 篇${na ? ' · 可听本讲音频' : ''}</small></span>
      <span class="go" aria-hidden="true">›</span></a></li>`;
  }).join('') + '</ol>';
  buildCb('oy');
  buildCb('jl');
  renderWkResume();
}

/* —— 蕅益大师文库、经论文库：繁体原文，出自 CBETA（版式见 oytext.js，构建见 scripts/build_ouyi.py、build_jinglun.py）—— */
const CB_FRONT = {   // 文库首页先摆这几部，其余进「全部」
  oy: ['oy01', 'oy02', 'oy03', 'oy14'],
  jl: ['jl01', 'jl11', 'jl03', 'jl05'],
};
function buildCb(lib) {
  const list = library.series.filter((s) => s.lib === lib);
  $(`#${lib}Shelf`).hidden = !list.length;
  if (!list.length) return;
  const row = (s) => `<li><a class="series-card" href="/wkseries/${encodeURIComponent(s.id)}" data-wk="${s.id}">
      <span class="t"><strong data-raw>${esc(s.title)}</strong><small>${cbSize(s)}</small></span>
      <span class="go" aria-hidden="true">›</span></a></li>`;
  const n = list.reduce((k, s) => k + s.count, 0);
  $(`#${lib}Meta`).textContent = `${list.length} 部 · ${n} 章`;
  $(`#${lib}Books`).innerHTML = list.filter((s) => CB_FRONT[lib].includes(s.id)).map(row).join('')
    + `<li><a class="series-card" href="#wenku/${CB[lib].hub}"><span class="t"><strong>全部 ${list.length} 部</strong><small>书目与出处</small></span>
      <span class="go" aria-hidden="true">›</span></a></li>`;
  $(`#${lib}AllMeta`).textContent = `${list.length} 部 · ${n} 章 · 繁体原文`;
  // 经论文库按佛经、天台、净土分组；蕅益大师文库不分
  const groups = [...new Set(list.map((s) => s.grp || ''))];
  $(`#${lib}All`).innerHTML = groups.map((g) => (g ? `<li class="fl-grp"><h3>${esc(g)}</h3></li>` : '')
    + list.filter((s) => (s.grp || '') === g).map(row).join('')).join('');
}
/** 一部书的大小：经论文库一卷一章，只说卷数 */
const cbSize = (s) => (s.lib === 'oy' ? `${s.juans} 卷 · ${s.count} 章` : `${s.juans} 卷`);

/** 补字切片只在真正打开这两个文库的书时才挂，别的读者一字节也不多下 */
function ensureCbFont(lib) {
  for (const href of CB[lib].fonts) {
    if (document.querySelector(`link[href="${href}"]`)) continue;
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = href;
    document.head.appendChild(l);
  }
}

function showWkPane(id) {
  for (const k of ['wkHome', 'wkSeries', 'wcBook', 'oyHome', 'jlHome']) $('#' + k).hidden = k !== id;
}

function renderWkResume() {
  // 接着读（最后读的一篇：讲记或文钞）
  $('#wkResume').innerHTML = readCardHtml('接着读');
}

/* —— 印光大师文钞（A2）：目录与正文经 /wc/data/ 同源转取，见 wenchao.js —— */
let wcShelfDone = false;
function renderWcShelf() {
  if (wcShelfDone) return;
  WC.loadBooks().then((books) => {
    wcShelfDone = true;
    const total = books.reduce((n, b) => n + WC.bookCount(b), 0);
    $('#wcMeta').textContent = `文白对照 · ${books.length} 部 ${total} 篇`;
    $('#wcBooks').innerHTML = books.map((b) =>
      `<li><a class="series-card" href="#wcbook/${b.id}">
        <span class="t"><strong>${esc(b.name)}</strong><small>${esc(b.group)} · ${WC.bookCount(b)} 篇</small></span>
        <span class="go" aria-hidden="true">›</span></a></li>`).join('');
  }).catch(() => {
    $('#wcBooks').innerHTML = `<li class="fl-err">文钞目录暂时没取到。<button data-wc-retry>再试一次</button>
      <a href="https://wenchao.foyue.org/" target="_blank" rel="noopener">去文钞站读 ↗</a></li>`;
  });
}

async function openWcBook(bid) {
  showWkPane('wcBook');
  $('#wcBookName').textContent = '';
  $('#wcBookBody').innerHTML = '<p class="reader-loading">目录载入中 …</p>';
  let books;
  try { books = await WC.loadBooks(); } catch {
    $('#wcBookBody').innerHTML = '<p class="reader-loading">文钞目录暂时没取到，请稍后再试</p>';
    return;
  }
  const b = books.find((x) => x.id === bid);
  if (!b) { location.hash = '#wenku'; return; }
  $('#wcBookName').textContent = b.name;
  $('#wcBookMeta').textContent = `${b.group} · ${WC.bookCount(b)} 篇 · 原文与白话对照`;
  $('#wcBookBody').innerHTML = WC.bookHtml(b, progLabelOf);
}

/** 篇目尾注（文钞用；讲记的 chapProgLabel 多一个预计分钟） */
function progLabelOf(path) {
  const pr = readProg(path);
  if (pr && pr.pct >= 0.98) return '<span class="d rd-done">已读 ✓</span>';
  if (pr && pr.pct > 0.02) return `<span class="d rd-part">读到 ${Math.round(pr.pct * 100)}%</span>`;
  return '';
}

async function openWcArticle(id) {
  const back = pendingReaderBack || `#wcbook/${id.split('-')[0]}`;
  pendingReaderBack = null;
  const path = 'wc/' + id;
  reader = {
    chapters: null, idx: 0, path, backHash: back, sid: null, wc: id,
    title: '', series: '印光大师文钞', shareHash: `#wc/${id}`,   // 分享留在本站（/#wc/…）
    bkSpec: 'wc:' + id,
  };
  $('#readerPos').textContent = '';
  $('#rdHead').innerHTML = '';
  $('#readerNextCard').innerHTML = '';
  let art;
  try {
    await WC.loadBooks().catch(() => null);
    art = await WC.loadArticle(id);
  } catch {
    $('#readerBody').innerHTML = `<p class="reader-loading">这一篇暂时没取到。<a href="https://wenchao.foyue.org/a/${esc(id)}/" target="_blank" rel="noopener">去文钞站读 ↗</a></p>`;
    return;
  }
  if (reader.wc !== id) return;   // 等待期间已换篇
  reader.title = art.title;
  setLS('fy.lastRead', 'wc:' + id, true);
  setLS('fy.wcTitle.' + id, art.title, true);   // 首页「接着读」不必再取一次正文
  updateBookmark();
  const loc = WC.locate(id);
  if (loc) {
    $('#readerPos').textContent = `${loc.idx + 1} / ${loc.items.length}`;
    reader.wcItems = loc.items;
    reader.wcBook = loc.book.name;
    reader.idx = loc.idx;
    const next = loc.items[loc.idx + 1];
    $('#readerNextCard').innerHTML = next
      ? `<a class="home-card" href="#wc/${next.id}">
          <span class="hc-label">下一篇</span>
          <span class="hc-main"><strong>${esc(next.title)}</strong><em>《${esc(loc.book.name)}》· 第 ${loc.idx + 2} / ${loc.items.length} 篇</em></span>
          <span class="hc-go">恭读 ›</span></a>`
      : `<a class="home-card" href="#wcbook/${loc.book.id}">
          <span class="hc-label">本部圆满</span>
          <span class="hc-main"><strong>已是最后一篇</strong><em>《${esc(loc.book.name)}》</em></span>
          <span class="hc-go">返回目录 ›</span></a>`;
    $('#btnPrevChap').disabled = loc.idx === 0;
  }
  document.querySelector('.reader-nav').hidden = !loc;
  await renderReader(art.title, path, art.volumeName, WC.articleHtml(art));
}

// 篇目尾注：已读 ✓ / 读至 n% / 预计分钟数
function chapProgLabel(c) {
  const pr = readProg(c.path);
  if (pr && pr.pct >= 0.98) return '<span class="d rd-done">已读 ✓</span>';
  if (pr && pr.pct > 0.02) return `<span class="d rd-part">读至 ${Math.round(pr.pct * 100)}%</span>`;
  // 至少记 1 分钟：经文里有「起诵仪」这类两三百字的短章，四舍五入会得 0
  return `<span class="d">${Math.max(1, Math.round(c.chars / 500))} 分钟</span>`;
}

function openWkSeries(sid) {
  const s = library.series.find((x) => x.id === sid);
  if (!s) { location.hash = '#wenku'; return; }
  showWkPane('wkSeries');
  $('#wkSeriesName').textContent = s.title;
  const na = audioCountIn(s.id);
  const cb = cbOf(s), oy = !!cb;
  $('#wkSeriesName').toggleAttribute('data-raw', oy);
  $('#wkChapList').toggleAttribute('data-raw', oy);
  $('#wkSeriesBack').dataset.back = oy ? `#wenku/${cb.hub}` : '#wenku';
  $('#wkSeriesBackT').textContent = oy ? `返回${cb.name}` : '返回文库';
  $('#wkSeriesMeta').innerHTML = oy
    ? `<span data-raw>${esc(s.src.author)}</span> · ${cbSize(s)}`
    : `${s.count} 篇${na ? ` · 其中 ${na} 篇可听本讲音频` : ''}`;
  $('#wkSeriesSrc').innerHTML = oy ? `${oySource(s)}<br>${oyPunct(s)}。` : '';
  if (oy) ensureCbFont(s.lib);
  $('#wkChapList').innerHTML = s.chapters.map((c) =>
    `<li data-read="${s.id}/${c.n}">
      <span class="n">${s.lib === 'jl' && !c.juan ? '附' : c.n}</span>
      <span class="t">${esc(c.title)}${audioOf(`${s.id}/${c.n}`) ? '<small class="has-text">可听</small>' : ''}</span>
      ${chapProgLabel(c)}</li>`
  ).join('');
  if (s.by) $('#wkSeriesMeta').prepend(`${s.by} · `);   // 成书的几部标明讲述、辑译者
}

// 没有陈列、只供引文链接打开的书：目录不在 library.json，跟着正文放（见 build_ouyi.py 的 HIDDEN）
const oyHidden = {};
async function loadHidden(sid) {
  if (!/^oy\d+$/.test(sid)) return null;
  return oyHidden[sid] ??= await fetchJson(`/text/${sid}/index.json`).catch(() => null);
}

async function openChapter(spec) {
  const [sid, nStr] = spec.split('/');
  let s = library.series.find((x) => x.id === sid);
  if (!s) {
    s = await loadHidden(sid);
    if (location.hash !== `#read/${spec}`) return;   // 等待期间已换页
  }
  const n = Number(nStr);
  const chap = s?.chapters.find((c) => c.n === n);
  if (!chap) { location.hash = '#wenku'; return; }
  if (s.hidden) {   // 只开引到的这一章：没有目录、上下章、收藏，也不记进「接着读」
    pendingReaderBack = null;
    reader = {
      chapters: null, idx: 0, path: chap.path, backHash: '#wenku/ouyi', sid,
      title: chap.title, series: s.title, shareHash: `#read/${spec}`, sharePath: `/read/${spec}`,
      oy: { s, chap },
    };
    updateBookmark();
    $('#readerPos').textContent = '';
    $('#readerNextCard').innerHTML = '';
    document.querySelector('.reader-nav').hidden = true;
    await renderReader(chap.title, chap.path, s.title);
    return;
  }
  const back = pendingReaderBack || `#wkseries/${sid}`;
  pendingReaderBack = null;
  reader = {
    chapters: s.chapters, idx: s.chapters.indexOf(chap), path: chap.path, backHash: back, sid,
    title: chap.title, series: s.title, shareHash: `#read/${spec}`, bkSpec: spec,   // 篇目快切/分享/书签用
    heads: chap.heads,   // 成书的几部：小标题所在的段序
    oy: cbOf(s) ? { s, chap } : null,   // 蕅益大师文库、经论文库：版式与繁简另走一路（oytext.js）
    sharePath: `/read/${spec}`,   // 对外分享用真实路径：# 之后的部分搜索引擎看不见，转不成外链
  };
  setLS('fy.lastRead', spec, true);   // 文库"继续阅读"用
  updateBookmark();
  $('#readerPos').textContent = `${reader.idx + 1} / ${s.chapters.length}`;
  await renderReader(chap.title, chap.path, s.title);
  $('#btnPrevChap').disabled = reader.idx === 0;
  // 篇末衔接卡：有下一篇给"恭读下一篇"，末篇给"本部圆满 · 返回目录"
  const next = s.chapters[reader.idx + 1];
  $('#readerNextCard').innerHTML = next
    ? `<button class="home-card" data-next-chap>
        <span class="hc-label">下一篇</span>
        <span class="hc-main"><strong>${esc(next.title)}</strong><em>《${esc(s.title)}》· 第 ${reader.idx + 2} / ${s.chapters.length} 篇</em></span>
        <span class="hc-go">恭读 ›</span></button>`
    : `<a class="home-card" href="#wkseries/${sid}">
        <span class="hc-label">本部圆满</span>
        <span class="hc-main"><strong>已是最后一篇</strong><em>《${esc(s.title)}》全 ${s.chapters.length} 篇</em></span>
        <span class="hc-go">返回目录 ›</span></a>`;
  document.querySelector('.reader-nav').hidden = false;
}

async function openQa(n) {
  const item = qaData.items[n - 1];
  if (!item || !item.text) { location.hash = '#wenda'; return; }
  reader = {
    chapters: null, idx: 0, path: item.text, backHash: '#wenda',
    title: item.title, series: '学佛问答', shareHash: `#qa/${n}`,
    sharePath: `/qa/${n}`,
  };
  pendingReaderBack = null;
  updateBookmark();
  $('#readerPos').textContent = '';
  await renderReader(item.title, item.text, '学佛问答');
  document.querySelector('.reader-nav').hidden = true;
}

async function renderReader(title, path, subtitle, html = null) {
  const body = $('#readerBody');
  ttsStop();                           // 换篇即停朗读
  $('#readLine').style.width = '0%';   // 换篇进度线归零
  applyReaderPrefs();
  body.toggleAttribute('data-raw', !!reader.oy);
  if (reader.oy) { body.lang = 'zh-Hant'; ensureCbFont(reader.oy.s.lib); } else body.removeAttribute('lang');
  // 从真实路径（/read/…、/qa/…）进来的头一篇，正文已由 Worker 写进壳里，
  // 段落结构与下面这段生成的完全一致，故直接沿用：省一次取文，也没有先空后满的闪动。
  // 用完即弃标记，站内再翻篇仍走取文。
  if (html != null) {
    body.innerHTML = html;
  } else if (window.__SSR && window.__SSR.path === path) {
    window.__SSR = null;
    document.body.removeAttribute('data-ssr');
  } else {
    body.innerHTML = '<p class="reader-loading">恭请中 …</p>';
    let text;
    try {
      text = await (await fetch('/text/' + path)).text();
    } catch {
      body.innerHTML = '<p class="reader-loading">加载失败，请稍后再试</p>';
      return;
    }
    if (reader.oy) body.innerHTML = oyChapter(text, reader.oy.s, reader.oy.chap);
    else {
    const paras = text.split('\n').map((x) => x.trim()).filter(Boolean);
    const normTitle = (x) => x.replace(/^\d+[\s.、]*/, '').replace(/\s/g, '');
    let start = 0;
    if (paras.length && normTitle(paras[0]) === normTitle(title)) start = 1;
    body.innerHTML = `<p class="reader-sub">${esc(subtitle)}</p><h2>${esc(title)}</h2>` +
      paras.slice(start).map((x) => `<p>${esc(x)}</p>`).join('');
    }
  }
  decorateReader(body, subtitle);      // 讲记：收起导入残行、原文加框（不增删子元素，进度与划线不漂移）
  renderRdHead();
  updateRdFoot();
  renderRdRail();
  applyHighlights();                   // 铺划线记号
  loadPages();                         // 经论文库：大正藏页栏
  // 恢复上次位置：从「我的划线」进来优先定位划线段；否则段落锚点（换字号/行距/设备不漂移），旧记录退回滚动比例
  // setTimeout 不依赖渲染帧，后台标签也能触发（同深链定位的做法，rAF 会拿到过期布局）
  const prog = readProg(path);
  const hlT = pendingHlTarget && pendingHlTarget.path === path ? pendingHlTarget : null;
  pendingHlTarget = null;
  const at = oyQuote ? oyLocate([...body.children].map((x) => x.textContent), oyQuote) : null;
  CSS.highlights?.delete('fy-quote');
  oyQuote = '';
  setTimeout(() => {
    const kids = body.children;
    if (at) scrollToQuote(at);
    else if (hlT && kids[hlT.p]) {
      scrollToPara(hlT.p);
    } else if (prog && prog.p != null && kids[prog.p]) {
      const topLine = ($('.reader-bar').offsetHeight || 44) + 8;
      window.scrollTo(0, Math.max(0, kids[prog.p].getBoundingClientRect().top + scrollY - topLine));
    } else if (prog && prog.pct) {
      window.scrollTo(0, prog.pct * (document.body.scrollHeight - innerHeight));
    } else {
      window.scrollTo(0, 0);
    }
  }, 30);
}

/** 滚到引文那一句并标出来。段落不长就与从前一样停在段首；长段直接停在那一句 */
function scrollToQuote({ p, s, e }) {
  const el = $('#readerBody').children[p];
  const range = textRange(el, s, e);
  if (range && window.Highlight && CSS.highlights) CSS.highlights.set('fy-quote', new Highlight(range));
  const top = range ? range.getBoundingClientRect().top - el.getBoundingClientRect().top : 0;
  scrollToPara(p, top > innerHeight * 0.4 ? top : 0);
}
/** 段内字位 → Range（不改动正文，划线与进度的字位照旧） */
function textRange(el, s, e) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const r = document.createRange();
  let n = 0, on = false;
  for (let t = w.nextNode(); t; t = w.nextNode()) {
    const len = t.data.length;
    if (!on && s < n + len) { r.setStart(t, s - n); on = true; }
    if (on && e <= n + len) { r.setEnd(t, e - n); return r; }
    n += len;
  }
  return null;
}

/* —— 经论文库的大正藏页栏：「778b」一类小字 ——
   页栏记在 /text/jlNN/<章>.lb.json，取不到就不标，不耽误看正文。
   标记是没有文字的空元素，字由 CSS 画出来，所以复制、朗读、划线的字位都不受影响。 */
async function loadPages() {
  reader.pages = null;
  const path = reader.path;
  if (reader.oy?.s.lib !== 'jl') return;
  const r = await fetchJson(`/text/${path.replace(/\.txt$/, '.lb.json')}`).catch(() => null);
  if (!r || reader.path !== path) return;
  let col = '';
  reader.pages = r.lb.filter(([, , lb]) => { const c = lb.replace(/\d\d$/, ''), turn = c !== col; col = c; return turn; })
    .map(([p, at, lb]) => [p + 2, at, lb.replace(/\d\d$/, '')]);   // 前头还有篇眉与章名两段
  markPages();
}
function markPages() {
  if (!reader.pages) return;
  const kids = $('#readerBody').children;
  $('#readerBody').querySelectorAll('i.pg').forEach((x) => x.remove());
  $('#readerBody').normalize();
  for (const [p, at, col] of [...reader.pages].reverse()) {   // 从后往前插，前面的字位不动
    const r = kids[p] && textRange(kids[p], at, at + 1);
    if (!r) continue;
    const i = document.createElement('i');
    i.className = 'pg'; i.dataset.pg = col; i.setAttribute('aria-hidden', 'true');
    r.collapse(true);
    r.insertNode(i);
  }
}

/* —— 讲记正文整理（2026-12 改版）——
   ① 篇首导入残行（「…已做」、与篇名重复的「第一讲」、系列名）收起，讲演时地单独一行淡字；
   ② 方括号里的经文/文钞原文（讲者先念原文再讲解）加框，一眼分出哪段是原文。
   只加 class 和包一层 span，不增删 #readerBody 的子元素：阅读进度与划线都按「第几段 + 字符偏移」记，
   括号字符本身也留在文本里（CSS 藏起来），偏移照旧对得上。 */
function decorateReader(body, subtitle) {
  if (reader.wc || reader.oy) return;
  const kids = [...body.children];
  const series = (subtitle || '').replace(/[《》（）()\s]/g, '');
  for (let i = 0; i < Math.min(kids.length, 5); i++) {
    const el = kids[i];
    if (el.tagName !== 'P' || el.classList.contains('reader-sub')) continue;
    const t = el.textContent.trim();
    const bare = t.replace(/[《》（）()－\-—\s]/g, '').replace(/已做$/, '');
    if (/已做$/.test(t) || (series && bare && series.includes(bare)) || /^第[一二三四五六七八九十百零〇\d]+[讲篇章]$/.test(t)) el.classList.add('rd-drop');
    else if (/^\d{4}年.{0,20}(讲于|于|讲)/.test(t) && t.length < 60) el.classList.add('rd-when');
  }
  // 成书的几部（s39–s45）小标题多，照原书目录排成标题样；段序不含篇眉与篇名，故加 2
  for (const i of reader.heads || []) {
    const el = kids[i + 2];
    if (!el) continue;
    el.classList.add('rd-h');
    el.setAttribute('role', 'heading');
    el.setAttribute('aria-level', '3');
  }
  for (const el of kids) {
    if (el.tagName !== 'P' || el.children.length) continue;
    const t = el.textContent;
    const m = t.match(/^(.{0,24}?)([\[【])([^\]】]{16,})([\]】])(.{0,40})$/s);
    if (!m) continue;
    el.classList.add('has-yw');
    el.innerHTML = `${esc(m[1])}<span class="yw"><i class="br">${m[2]}</i>${esc(m[3])}<i class="br">${m[4]}</i></span>${esc(m[5])}`;
  }
}

/** 篇头：讲演时地 + 「听本讲」（这一讲有录音时） */
function renderRdHead() {
  const spec = reader.bkSpec && !reader.wc ? reader.bkSpec : null;
  const a = spec ? audioOf(spec) : null;
  $('#rdHead').innerHTML = a
    ? `<button class="btn-chip" data-listen-this="${a.sid}#${a.idx}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>听本讲</button>`
    : '';
}

/* 电脑宽屏阅读右栏：本篇第几 / 共几、读到几成、本书目录（当前篇高亮）、字号三档、下一篇。
   讲记与文钞都有篇目序列；问答页（#qa）没有，右栏不出。窄屏 CSS 收起。 */
function renderRdRail() {
  const rail = $('#rdRail');
  if (!rail) return;
  const list = reader.wcItems
    ? reader.wcItems.map((it) => ({ title: it.title, hash: `#wc/${it.id}` }))
    : reader.chapters ? reader.chapters.map((c) => ({ title: c.title, hash: `#read/${reader.sid}/${c.n}` })) : null;
  if (!list || !list.length) { rail.hidden = true; rail.innerHTML = ''; return; }
  const i = reader.idx;
  const unit = reader.wc ? '篇' : reader.oy ? '章' : '讲';
  const next = list[i + 1];
  const fs = Number(localStorage.getItem('fy.fs')) || FS_DEFAULT;
  const chip = (id, name, px) => `<button class="btn-chip${Math.abs(px - fs) <= 1 ? ' on' : ''}" data-rail-fs="${px}">${name}</button>`;
  rail.innerHTML = `
    <p class="rr-pos">本${unit} · 第 ${i + 1} / ${list.length} ${unit}</p>
    <span class="rr-bar" aria-hidden="true"><i id="rrBar"></i></span>
    <p class="rr-pct" id="rrPct">读到 0%</p>
    <p class="rr-h">${esc(`《${(reader.wcBook || reader.series || '').replace(/^《|》$/g, '')}》目录`)}</p>
    <ol class="rr-list">${list.map((x, k) => `<li${k === i ? ' class="on" aria-current="page"' : ''}><a href="${x.hash}">${esc(x.title)}</a></li>`).join('')}</ol>
    <p class="rr-h">字号</p>
    <div class="rr-fs">${UI_FS.map((f) => chip(f.id, f.name, f.reader)).join('')}</div>
    ${next ? `<a class="btn-secondary rr-next" href="${next.hash}">下一${unit} ›</a>` : ''}`;
  rail.hidden = false;
  const on = rail.querySelector('li.on');   // 只滚右栏自己，不带动整页
  const ol = rail.querySelector('.rr-list');
  if (on) ol.scrollTop = Math.max(0, on.offsetTop - ol.clientHeight / 2);
  updateRdFoot();
}

function updateRdFoot() {
  const fs = Number(localStorage.getItem('fy.fs')) || FS_DEFAULT;
  let k = 0;
  FONT_SIZES.forEach((v, i) => { if (Math.abs(v - fs) < Math.abs(FONT_SIZES[k] - fs)) k = i; });
  $('#rdFsName').textContent = FS_NAMES[k];
  const max = document.body.scrollHeight - innerHeight;
  setReadPct(max > 0 ? Math.min(1, scrollY / max) : 0);
}
function setReadPct(f) {
  const t = `读到 ${Math.round(f * 100)}%`;
  $('#rdPct').textContent = t;
  const rp = $('#rrPct');
  if (rp) { rp.textContent = t; $('#rrBar').style.width = `${Math.round(f * 100)}%`; }
}

// 滚到某段并闪烁提示（划线回看用）
function scrollToPara(p, down = 0) {   // down：段内再往下多少像素（长段里的一句）
  const el = $('#readerBody').children[p];
  if (!el) return;
  const topLine = ($('.reader-bar').offsetHeight || 44) + 8;
  window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + down + scrollY - topLine - 30));
  if (down) return;   // 一屏装不下的长段不必整段闪，那一句自己标着色
  el.classList.add('hl-flash');
  setTimeout(() => el.classList.remove('hl-flash'), 2400);
}

/* ================= 划线（段落序号 + 字符偏移，换字号/设备不漂移） ================= */

function getHls(path) {
  try { return JSON.parse(localStorage.getItem('fy.hl.' + path)) || []; } catch { return []; }
}
function saveHls(path, arr) {
  if (arr.length) setLS('fy.hl.' + path, JSON.stringify(arr), true);
  else delLS('fy.hl.' + path);
}

// (node, off) 边界在段落 el 内的文本偏移：量 el 起点到边界的文本长度
function offsetIn(el, node, off) {
  const r = document.createRange();
  r.selectNodeContents(el);
  try { r.setEnd(node, off); } catch { return 0; }
  return r.toString().length;
}

// 选区落到各段落的字符区间（支持跨段选择）
function selParaRanges(sel) {
  const out = [];
  if (!sel || sel.isCollapsed || !sel.rangeCount) return out;
  const range = sel.getRangeAt(0);
  [...$('#readerBody').children].forEach((el, p) => {
    if (!range.intersectsNode(el) || !el.textContent.trim()) return;
    const whole = document.createRange();
    whole.selectNodeContents(el);
    const s = range.compareBoundaryPoints(Range.START_TO_START, whole) <= 0
      ? 0 : offsetIn(el, range.startContainer, range.startOffset);
    const e = range.compareBoundaryPoints(Range.END_TO_END, whole) >= 0
      ? el.textContent.length : offsetIn(el, range.endContainer, range.endOffset);
    if (e > s) out.push({ p, s, e });
  });
  return out;
}

// 同段重叠划线合并
function mergeHls(arr) {
  const byP = new Map();
  for (const h of arr) {
    if (!byP.has(h.p)) byP.set(h.p, []);
    byP.get(h.p).push(h);
  }
  const out = [];
  for (const [p, list] of byP) {
    list.sort((a, b) => a.s - b.s);
    let cur = null;
    for (const h of list) {
      if (cur && h.s <= cur.e) cur.e = Math.max(cur.e, h.e);
      else { cur = { p, s: h.s, e: h.e }; out.push(cur); }
    }
  }
  return out.sort((a, b) => a.p - b.p || a.s - b.s);
}

// 把当前篇的划线记号铺进正文（段落原文是纯文本，直接按区间重建）
function applyHighlights() {
  if (!reader.path) return;
  const arr = getHls(reader.path);
  [...$('#readerBody').children].forEach((el, p) => {
    const hls = arr.filter((h) => h.p === p).sort((a, b) => a.s - b.s);
    const txt = el.textContent;
    const esc = reader.oy ? oyInline : escText;   // 蕅益大师文库的夹注划过线仍排小一号
    if (!hls.length) {
      if (el.querySelector('mark.hl')) el.innerHTML = esc(txt);
      return;
    }
    let html = '';
    let pos = 0;
    for (const h of hls) {
      const s = Math.max(pos, Math.min(txt.length, h.s));
      const e = Math.max(s, Math.min(txt.length, h.e));
      html += esc(txt.slice(pos, s))
        + `<mark class="hl" data-hs="${h.s}">${esc(txt.slice(s, e))}</mark>`;
      pos = e;
    }
    el.innerHTML = html + esc(txt.slice(pos));
  });
  markPages();
}

function addHighlight() {
  const ranges = selParaRanges(window.getSelection());
  if (!ranges.length || !reader.path) return;
  const merged = mergeHls([...getHls(reader.path), ...ranges]);
  // 记 40 字摘句，「我的划线」列表显示用
  const kids = $('#readerBody').children;
  for (const h of merged) h.t = (kids[h.p]?.textContent || '').slice(h.s, Math.min(h.e, h.s + 40));
  saveHls(reader.path, merged);
  applyHighlights();
  window.getSelection()?.removeAllRanges();
  $('#quoteChip').hidden = true;
  toast('已划线 · 「我的」页可回看');
}

function renderHlSheet() {
  const groups = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('fy.hl.')) continue;
    const path = k.slice(6);
    let arr;
    try { arr = JSON.parse(localStorage.getItem(k)) || []; } catch { continue; }
    if (!arr.length) continue;
    // 回查篇目信息：讲记 sid/nn.txt，问答 qa/n.txt
    const m = path.match(/^(\w+)\/(\d+)\.txt$/);
    let title = '', series = '';
    if (m && m[1] === 'qa') {
      title = qaData?.items[Number(m[2]) - 1]?.title || '';
      series = '学佛问答';
    } else if (m && library) {
      const s = library.series.find((x) => x.id === m[1]);
      const c = s?.chapters.find((x) => x.n === Number(m[2]));
      if (c) { title = c.title; series = s.title; }
    }
    if (title) groups.push({ path, title, series, arr });
  }
  $('#cntSheetBody').innerHTML = groups.length
    ? groups.map((g) =>
      `<p class="hl-group">《${esc(g.series)}》· ${esc(g.title)}</p>` +
      g.arr.map((h) =>
        `<button class="sheet-row hl-row"${isCbPath(g.path) ? ' data-raw' : ''} data-hl-open="${esc(g.path)}" data-hl-p="${h.p}">
          <span class="hl-quote">${esc(h.t || '（划线段落）')} …</span></button>`).join('')).join('')
    : '<p class="bk-note">还没有划线。阅读时选中经文，点「划 线」即可留下记号。</p>';
}

/* ================= 收藏本篇（书签） ================= */

function updateBookmark() {
  const b = $('#btnBookmark');
  b.hidden = !reader.bkSpec;   // 问答页无书签
  if (reader.bkSpec) b.classList.toggle('on', !!localStorage.getItem('fy.bk.' + reader.bkSpec));
}

function bkList() {
  const items = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('fy.bk.')) continue;
    const spec = k.slice(6);
    if (spec.startsWith('wc:')) {
      const id = spec.slice(3);
      items.push({ spec, wc: id, s: { title: '印光大师文钞' }, c: { n: 0, title: localStorage.getItem('fy.wcTitle.' + id) || id, path: 'wc/' + id } });
      continue;
    }
    const [sid, nStr] = spec.split('/');
    const s = library.series.find((x) => x.id === sid);
    const c = s?.chapters.find((x) => x.n === Number(nStr));
    if (c) items.push({ spec, s, c });
  }
  items.sort((a, b) => a.s.title === b.s.title ? a.c.n - b.c.n : a.s.title.localeCompare(b.s.title, 'zh'));
  return items;
}

/* ================= 文转音频朗读（逐段合成，边播边预取） ================= */

const tts = { on: false, idx: 0, q: [], audio: null, nextUrl: null, nextIdx: -1 };

function ttsParas() {
  // 可读段落：标题与正文（跳过篇眉与加载占位）
  return [...$('#readerBody').children]
    .filter((el) => el.matches('h2, h3, h4, p:not(.reader-sub):not(.reader-loading):not(.oy-src)'));
}

// 朗读接口一次只收六百字以内，长段在句读处切开逐截念，不把段尾丢掉
function ttsQueue() {
  const out = [];
  for (const el of ttsParas()) {
    let rest = el.textContent.trim();
    while (rest.length > 560) {
      const head = rest.slice(0, 560);
      const last = (marks) => Math.max(...marks.map((c) => head.lastIndexOf(c)));
      const at = [last(['。', '！', '？', '；']), last(['，', '、'])].find((i) => i > 100) + 1 || 560;
      out.push({ el, text: rest.slice(0, at) });
      rest = rest.slice(at);
    }
    // 朗读接口不收单字（如篇名「序」），补一个句号
    if (rest) out.push({ el, text: rest.length < 2 ? rest + '。' : rest });
  }
  return out;
}

async function ttsFetch(text) {
  const r = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!r.ok) throw new Error(await r.text());
  return URL.createObjectURL(await r.blob());
}

function ttsMark(el) {
  document.querySelectorAll('.tts-cur').forEach((x) => x.classList.remove('tts-cur'));
  if (el) {
    el.classList.add('tts-cur');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

async function ttsPlayIdx(i) {
  const list = tts.q;
  if (!tts.on) return;
  if (i >= list.length) { ttsStop('本篇朗读圆满 🙏'); return; }
  tts.idx = i;
  ttsMark(list[i].el);
  $('#ttsInfo').textContent = `朗读中 · ${i + 1} / ${list.length} 段`;
  try {
    const url = (tts.nextIdx === i && tts.nextUrl)
      ? tts.nextUrl
      : await ttsFetch(list[i].text);
    tts.nextUrl = null;
    tts.nextIdx = -1;
    if (!tts.on) { URL.revokeObjectURL(url); return; }
    tts.audio.src = url;
    await tts.audio.play();
    $('#ttsBar').classList.remove('paused');
    // 预取下一段，衔接无缝
    const next = list[i + 1];
    if (next) {
      ttsFetch(next.text)
        .then((u) => { if (tts.on) { tts.nextUrl = u; tts.nextIdx = i + 1; } else URL.revokeObjectURL(u); })
        .catch(() => { /* 播到时再取 */ });
    }
  } catch (e) {
    if (e && e.name === 'NotAllowedError' && tts.audio && tts.audio.src) {
      // 移动端自动播放被拦（异步取音频丢了手势）：转待命，点播放键即开始
      $('#ttsBar').classList.add('paused');
      $('#ttsInfo').textContent = '轻触 ▶ 开始朗读';
      return;
    }
    ttsStop(String((e && e.message) || '朗读服务暂不可用').slice(0, 40));
  }
}

function ttsStart() {
  if (!reader.path) return;
  if (!audio.paused) audio.pause();   // 只留一路声音
  if (!tts.audio) {
    tts.audio = new Audio();
    tts.audio.addEventListener('ended', () => {
      const old = tts.audio.src;
      ttsPlayIdx(tts.idx + 1);
      if (old.startsWith('blob:')) URL.revokeObjectURL(old);
    });
  }
  tts.on = true;
  $('#ttsBar').hidden = false;
  $('#ttsBar').classList.remove('paused');
  $('#btnTtsToggle').classList.add('on');
  // 从视口顶部的段落读起
  const list = tts.q = ttsQueue();
  const topLine = ($('.reader-bar').offsetHeight || 44) + 8;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].el.getBoundingClientRect().bottom > topLine) { start = i; break; }
  }
  $('#ttsInfo').textContent = '合成中 …';
  ttsPlayIdx(start);
}

function ttsStop(msg) {
  if (!tts.on && !msg) return;
  tts.on = false;
  if (tts.nextUrl) URL.revokeObjectURL(tts.nextUrl);
  tts.nextUrl = null;
  tts.nextIdx = -1;
  if (tts.audio) { tts.audio.pause(); tts.audio.removeAttribute('src'); }
  $('#ttsBar').hidden = true;
  $('#btnTtsToggle').classList.remove('on');
  ttsMark(null);
  if (msg) toast(msg);
}

function applyReaderPrefs() {
  // 阅读偏好三项：字号 / 行距 / 字体（黑体为可选，默认随全站宋体）
  const el = $('#readerBody');
  el.style.fontSize = (Number(localStorage.getItem('fy.fs')) || FS_DEFAULT) + 'px';
  const lhIdx = Number(localStorage.getItem('fy.lh') ?? 1);
  el.style.lineHeight = String(LINE_HEIGHTS[lhIdx] ?? LINE_HEIGHTS[1]);
  el.style.fontFamily = localStorage.getItem('fy.ff') === 'hei' ? READER_SANS : '';
  // 宽屏三栏时右侧目录用得着当前篇，顺手同步
  document.body.dataset.rdkind = reader.wc ? 'wc' : 'jx';
}

// 阅读进度：新格式 {p:段落序号, pct:比例}；兼容旧格式（纯数字滚动比例）
function readProg(path) {
  const raw = localStorage.getItem('fy.rp.' + path);
  if (!raw) return null;
  if (raw[0] === '{') { try { return JSON.parse(raw); } catch { return null; } }
  const r = Number(raw);
  return Number.isFinite(r) && r > 0 ? { pct: r } : null;
}

function renderChaptersSheet() {
  // 本部篇目快切（点阅读器顶栏「n / 总数」弹出）
  const curN = reader.chapters[reader.idx]?.n;
  $('#cntSheetBody').innerHTML = '<ol class="ep-list chap-jump">' + reader.chapters.map((c) =>
    `<li data-jump="${reader.sid}/${c.n}"${c.n === curN ? ' class="playing"' : ''}>
      <span class="n">${c.n}</span>
      <span class="t">${esc(c.title)}</span>
      ${chapProgLabel(c)}</li>`).join('') + '</ol>';
}

function renderRdSetSheet() {
  // 阅读设置：字号 / 行距 / 字体，改动即时生效（弹层不遮正文，所见即所得）
  const fs = Number(localStorage.getItem('fy.fs')) || FS_DEFAULT;
  const lh = Number(localStorage.getItem('fy.lh') ?? 1);
  const ff = localStorage.getItem('fy.ff') || 'song';
  const chip = (k, v, label, on) => `<button data-rs="${k}:${v}"${on ? ' class="on"' : ''}>${label}</button>`;
  $('#cntSheetBody').innerHTML = `
    <div class="rd-row"><span class="rd-lbl">字号</span><div class="rd-chips">${
      FONT_SIZES.map((v, i) => chip('fs', v, FS_NAMES[i], v === fs)).join('')}</div></div>
    <div class="rd-row"><span class="rd-lbl">行距</span><div class="rd-chips">${
      ['紧凑', '适中', '疏朗'].map((l, i) => chip('lh', i, l, i === lh)).join('')}</div></div>
    <div class="rd-row"><span class="rd-lbl">字体</span><div class="rd-chips">${
      chip('ff', 'song', '宋体', ff === 'song')}${chip('ff', 'hei', '黑体', ff === 'hei')}</div></div>`;
}

async function renderStorageSheet() {
  // 存储与缓存：统计 Cache Storage 明细与占用估算，可一键清空重建
  $('#cntSheetBody').innerHTML = '<p class="bk-note">正在统计 …</p>';
  let used = 0;
  try { used = (await navigator.storage.estimate()).usage || 0; } catch { /* 部分浏览器不支持 */ }
  let ver = '—', shell = 0, texts = 0, data = 0;
  try {
    const keys = await caches.keys();
    ver = keys[0] || '—';
    for (const k of keys) {
      for (const req of await (await caches.open(k)).keys()) {
        const path = new URL(req.url).pathname;
        if (path.startsWith('/text/')) texts++;
        else if (path.endsWith('.json')) data++;
        else shell++;
      }
    }
  } catch { /* 忽略 */ }
  if (cntSheetMode !== 'storage') return;   // 统计期间弹层已切换/关闭
  $('#cntSheetBody').innerHTML = `
    <div class="st-rows">
      <p class="st-row"><span>应用本体（${esc(ver)}）</span><b>${shell} 项</b></p>
      <p class="st-row"><span>已缓存讲记</span><b>${texts} 篇</b></p>
      <p class="st-row"><span>目录与数据</span><b>${data} 项</b></p>
      <p class="st-row"><span>离线音频（已下载）</span><b>${Object.keys(offlineMeta()).length} 集 · ${(offlineTotal() / 1048576).toFixed(1)} MB</b></p>
      <p class="st-row"><span>估算占用</span><b>${(used / 1048576).toFixed(1)} MB</b></p>
    </div>
    ${Object.keys(offlineMeta()).length ? '<button class="st-clear" data-offline-clear>清 空 离 线 音 频</button>' : ''}
    <button class="st-clear" data-st-clear>清 理 缓 存</button>
    <p class="bk-note">「清空离线音频」只删已下载的音频；「清理缓存」清空页面与讲记缓存并刷新重建。<br>念佛计数、阅读进度、收藏均不受影响。</p>`;
}

// 轻提示：底部浮出一句，2.6 秒自动消隐

/* ================= 听经 · 佛号（播放，不带计数） ================= */

function buildFohao() {
  // 佛号 / 念诵（cat=课诵）：按系列列出曲目，点一条即进全屏播放器循环恭听
  const series = catalog.series.filter((s) => s.cat === '课诵');
  $('#fohaoGroups').innerHTML = series.map((s) =>
    `<div class="lib-cat"><h3>${esc(s.title)}</h3><ol class="ep-list" data-fohao="${s.id}">` +
    s.episodes.map((ep, i) =>
      `<li data-idx="${i}" role="button" tabindex="0"><span class="n">${i + 1}</span><span class="t">${esc(ep.title)}</span><span class="d">${fmtDur(ep.dur)}</span></li>`).join('') +
    '</ol></div>').join('');
}

function playNianfo() {
  switchMode('nianfo');
  const t = nf.tracks[nf.idx];
  audio.src = audioUrl(t.bucket, t.key);
  audio.loop = true;
  audio.playbackRate = 1;
  seekPending = null;
  if (nf.timerMin > 0) nf.deadline = Date.now() + nf.timerMin * 60000;
  else { nf.deadline = null; $('#nfTimerLabel').textContent = ''; }
  updateMediaSession({ title: t.title, seriesTitle: '佛号' }, '');
  audio.play().catch(() => {});
}

function endNianfoSession() {
  audio.pause();
  nf.deadline = null;
  $('#nfTimerLabel').textContent = '本座定课圆满 · 南无阿弥陀佛';
}

/* ================= 我的 · 数珠计数 ================= */

function bjDateKey() {
  const p = bjParts(nowMs());
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

const NJ_DEFAULT_ITEMS = [
  { id: 'amtf6', name: '南无阿弥陀佛' },
  { id: 'amtf4', name: '阿弥陀佛' },
];

function loadNj() {
  try { nj = JSON.parse(localStorage.getItem('fy.nj')) || null; }
  catch { nj = null; }
  if (!nj) {
    nj = { v: 2, cur: 'amtf6', goal: 108, items: [...NJ_DEFAULT_ITEMS], days: {}, totals: {} };
  } else if (!nj.v) {
    // v1 → v2 迁移：原单计数整体归入「南无阿弥陀佛」，一声不丢
    const days = {};
    for (const [k, n] of Object.entries(nj.days || {})) { if (n > 0) days[k] = { amtf6: n }; }
    nj = { v: 2, cur: 'amtf6', goal: 108, items: [...NJ_DEFAULT_ITEMS], days, totals: { amtf6: nj.total || 0 } };
    saveNj();
  }
  importOldStore();
}

// 旧站（foyue.org 一代，Pages）计数迁移：域名切到本站后同源可读旧数据，
// 把 foyue_store.counter 并入 fy.nj（累加合并，一声不丢），只执行一次。
// 旧结构：{ practice, customPractice, practices: {名称: {total, daily, dailyDate, goal}},
//          dailyLog: {'YYYY-MM-DD': {名称: 声数}} }，日期键格式与本站一致。
function importOldStore() {
  if (localStorage.getItem('fy.njOldImport')) return;
  let old = null;
  try { old = JSON.parse(localStorage.getItem('foyue_store'))?.counter; } catch { /* 忽略 */ }
  if (!old || !old.practices) return;

  const NAME_TO_ID = { '南无阿弥陀佛': 'amtf6', '阿弥陀佛': 'amtf4' };
  // '__custom__' 是旧站早期的自定义功课占位，实际名字在 customPractice
  const nameOf = (raw) => (raw === '__custom__' ? String(old.customPractice || '').trim() : raw);
  const idOf = (name) => {
    if (NAME_TO_ID[name]) return NAME_TO_ID[name];
    let it = nj.items.find((x) => x.name === name);
    if (!it) {
      it = { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: String(name).slice(0, 12) };
      nj.items.push(it);
    }
    return it.id;
  };

  for (const [raw, p] of Object.entries(old.practices)) {
    const name = nameOf(raw);
    const total = Number(p?.total) || 0;
    if (!name || total <= 0) continue;
    const id = idOf(name);
    nj.totals[id] = (nj.totals[id] || 0) + total;
  }
  for (const [date, byName] of Object.entries(old.dailyLog || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    for (const [raw, n0] of Object.entries(byName || {})) {
      const name = nameOf(raw);
      const n = Number(n0) || 0;
      if (!name || n <= 0) continue;
      const day = nj.days[date] || (nj.days[date] = {});
      const id = idOf(name);
      day[id] = (day[id] || 0) + n;
    }
  }
  const curName = nameOf(old.practice);
  if (curName && (NAME_TO_ID[curName] || nj.items.find((x) => x.name === curName))) nj.cur = idOf(curName);
  const g = Number(old.practices[old.practice]?.goal) || 0;
  if (g > 0 && g !== 108) nj.goal = g;   // 旧站默认 108 与本站一致，非默认才覆盖

  setLS('fy.njOldImport', '1');
  saveNj();
}

function saveNj() {
  // 明细仍只留近 90 天，但退场之前先并进月总数 ——
  // 原先是直接丢弃，于是三个月前的功课在日历上一片灰，
  // 一年到头究竟念了多少，再也说不清。
  // 月总数一个月才一条，攒十年也就一百二十条，留着不占什么。
  nj.months = nj.months || {};
  const keys = Object.keys(nj.days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 90))) {
    const ym = k.slice(0, 7);
    nj.months[ym] = (nj.months[ym] || 0) + njDayTotal(k);   // 须在 delete 之前取
    delete nj.days[k];
  }
  const json = JSON.stringify(nj);
  setLS('fy.nj', json, true);
  vaultMirror('fy.nj', json);   // 同步镜像一份，localStorage 若被清可捞回
}

function njItem() { return nj.items.find((x) => x.id === nj.cur) || nj.items[0]; }
function njDayTotal(k) { const d = nj.days[k]; return d ? Object.values(d).reduce((a, b) => a + b, 0) : 0; }
function njGrandTotal() { return Object.values(nj.totals).reduce((a, b) => a + b, 0); }

/* 撤销栈：记下每一笔加计，撤销按「最近一次操作」整笔退回。
   原先撤销固定 −1，误触一下「+10」要连点十次才退得干净。 */
const njUndo = [];

/* delta 正为计入、负为退回。声与震都在这里发，调用处只管自己的涟漪，
   免得「十念」「撤销」这些入口各自漏掉或重复一套反馈。
   opts.silent：不出声不震（迁移、重置、云端合并等非人为计数走这条）。 */
function addNj(delta, opts = {}) {
  const k = bjDateKey();
  const day = nj.days[k] || (nj.days[k] = {});
  const cur = njItem().id;
  const t = day[cur] || 0;
  const d = Math.max(delta, -t); // 撤销不越过零
  if (d === 0) return 0;
  const dayBefore = njDayTotal(k);
  day[cur] = t + d;
  nj.totals[cur] = Math.max(0, (nj.totals[cur] || 0) + d);
  saveNj();
  renderCount();
  if (d > 0) {
    njLastCount = Date.now();   // 供「此刻在念」的心跳判定
    if (!opts.noUndo) {
      njUndo.push({ k, id: cur, n: d });
      if (njUndo.length > 60) njUndo.shift();
    }
    if (!opts.silent) enterNianfo();   // 念起来了：杂物渐隐（见 enterNianfo）
    const tenth = Math.floor((t + d) / 10) > Math.floor(t / 10);
    const full = Math.floor((t + d) / 108) > Math.floor(t / 108);
    const round = Math.floor((t + d) / BEADS) > Math.floor(t / BEADS);   // 满一串 27 颗
    if (!opts.silent) playMuyu();
    if (!full) vibrate(round ? 30 : tenth ? 22 : 12);   // 满四串的震动归 beadFull，不在这里抢
    if (round && !full && !opts.silent && document.body.dataset.view === 'count') announce(`满一串，${t + d} 声`);
    // 十念记数的支点：印光大师十念记数法从一至十循环摄心，
    // 闭目行走时不看屏也得知道念到第几位 —— 每满十声补一记轻响，就是那个支点。
    // 满串时不补，免得与满串的双响挤成一团。
    if (tenth && !full && !opts.silent) {
      setTimeout(() => playMuyu(true), 90);
      // 十念记数的节拍原先只走耳朵（轻响）与读屏（报数），眼睛这一路空着。
      // 补上一记极轻的顿挫，视、听、读屏三条线落在同一个「十」上。
      // 只在满十动：每声都动，念快时读作抖动。
      const n = $('#njToday');
      n.classList.remove('tick'); void n.offsetWidth; n.classList.add('tick');
      // 计数页整页皆可点，最宜闭目与视障莲友，而屏上的数字对读屏是关着的。
      // 每满十声报一次数，读屏用户才有十念记数的听觉支点；明眼人听不见，无扰。
      if (document.body.dataset.view === 'count') announce(`${t + d} 声`);
    }
    if (full) beadFull();
    // 定课圆满：当日总声数首次达标（跨功课合计）
    if (nj.goal > 0 && dayBefore < nj.goal && dayBefore + d >= nj.goal) goalDone();
  }
  return d;
}

// 撤销一笔：退回最近一次加计（那一天那一门功课），不是死减一声
// quiet：不出提示（静念的双指收起会顺手撤掉手势自己带出的那一声）
function undoNj(opts = {}) {
  const last = njUndo.pop();
  if (!last) { if (!opts.quiet) toast('没有可撤销的计数'); return; }
  const day = nj.days[last.k];
  const have = (day && day[last.id]) || 0;
  const back = Math.min(last.n, have);   // 期间被重置过就只退还剩下的
  if (back <= 0) { if (!opts.quiet) toast('这笔计数已不在'); return; }
  day[last.id] = have - back;
  nj.totals[last.id] = Math.max(0, (nj.totals[last.id] || 0) - back);
  saveNj();
  renderCount();
  if (!opts.quiet) { vibrate(10); toast(`已撤销 ${back} 声`); }
}


/* ── 入念即隐 ──
   极简不是少放东西，是「该在的时候才在」。
   这一页的用途是留下来念，而屏上常驻的两层顶栏与底部导航（共占屏高三成）
   全是「离开这一页」的东西 —— 底部那条尤其要紧：整页皆可点，唯独最底下
   四个入口点了就跳走，而闭目单手握机时，手掌正落在那一带。

   故连念三声之后把它们连同辅助件一并淡去，只剩佛号、数字、一道环；
   停手五秒再淡回。左上返回键不淡 —— 想走随时能走，不必等。
   隐去要慢（0.6s，不打断），淡回要快（0.25s，要用了）。 */
const NIANFO_ENTER = 3;      // 前两声还在试，第三声才算念起来了
const NIANFO_REST = 5000;    // 停手多久算歇了
let njRun = 0;
let njRestT = 0;

function enterNianfo() {
  if (document.body.dataset.view !== 'count') return;
  clearTimeout(njRestT);
  njRestT = setTimeout(leaveNianfo, NIANFO_REST);
  if (++njRun >= NIANFO_ENTER) document.body.setAttribute('data-nianfo', '');
}

function leaveNianfo() {
  clearTimeout(njRestT); njRestT = 0; njRun = 0;
  document.body.removeAttribute('data-nianfo');
}

function beadFull() {
  vibrate([24, 60, 36]);
  setTimeout(playMuyu, 150);   // 正声已由 addNj 发出，这里补第二响，合成「哒—哒」
  // 满串靠震动与木鱼提示，读屏用户两者都收不到，补一句播报
  announce(`满四串，一百零八声。今日共 ${njDayTotal(bjDateKey())} 声`);
  lianTip();   // 攒到分量了才劝开莲号，每满一串顺路看一眼
  for (const el of [$('#btnBead')]) {
    el.classList.remove('full');
    void el.offsetWidth;   // 重启动画
    el.classList.add('full');
  }
}

/* ── 全站共念 ──
   只报数目与此刻在念的人数，不设个人排名：
   共修是彼此增上，不是比谁念得多。

   这一行原先常驻计数页页脚，有两处不妥：
   一是数目本身不实 —— 只算了开过莲号的人，而开号要攒到万声才劝，
   自己刚念了几千声却见「莲友共念七百声」，一望即知是假的（已在 sync.js 与
   worker/lian.js 两头改正：没开号的也报数，「此刻同在」不再把自己数进去）。
   二是位置不对 —— 念佛这一页是留下来念的，页脚挂一行别人的数目，眼睛总要去够它；
   何况这一页「入念即隐」，真念起来它就淡掉了，等于只在没念时才看得见。

   故此处只留上报（别人的「此刻同在」得靠它才真），数目移到回向偈那一页：
   回向本是把功德分与众生，正在那一刻看见同念的人，才相应。 */
let gxTimer = null;
let njLastCount = 0;
let gxData = null;      // 最近一次取回的共念数目，供回向偈先显后刷

/** 上报并取回共念数目。计数页每分钟一次，只报不显。 */
async function gxPing() {
  // 三分钟内计过数才报心跳，免得把「开着页面发呆」也算成在念
  const d = await syncGongxiu(Date.now() - njLastCount < 180000, njDayTotal(bjDateKey()));
  if (d) gxData = d;
  return d;
}

function startGongxiu() {
  gxPing();
  clearInterval(gxTimer);
  gxTimer = setInterval(gxPing, 60000);
}
function stopGongxiu() { clearInterval(gxTimer); gxTimer = null; }

/* ── 回向偈 ──
   偈末缀两行共念数目。先拿上一次取回的显出来，再去取新的 ——
   开层就转圈等网络，是让人对着空处站着。 */
function openHuixiang() {
  renderHxGx();
  $('#hxOverlay').hidden = false;
  gxPing().then(() => { if (!$('#hxOverlay').hidden) renderHxGx(); });
}

function renderHxGx() {
  const live = $('#hxLive'), sum = $('#hxSum');
  const d = gxData;
  // 「此刻 N 位同在」的 N 已不含自己：独自念时无人同在，这一行就不出现 ——
  // 不拿一个「1」来充数，那个 1 本就是看它的人自己
  const hasLive = !!(d && d.live > 0);
  const hasSum = !!(d && d.total > 0);
  live.hidden = !hasLive;
  if (hasLive) live.textContent = `此刻 ${d.live} 位莲友同在`;
  sum.hidden = !hasSum;
  if (hasSum) sum.textContent = `今日共念 ${(d.today || 0).toLocaleString()} 声 · 累计 ${d.total.toLocaleString()} 声`;
  // 两行都无（尚未取到数目）时连那道金线一并收掉，免得偈末凭空多一道横线
  $('#hxGx').hidden = !(hasLive || hasSum);
}

/* 攒到一定分量再劝人开莲号：一上来就弹，是打扰；
   念到几万声还只存在一台手机里，才是真要紧的事。只说一次。 */
function lianTip() {
  if (syncAccount() || localStorage.getItem('fy.lianTip')) return;
  if (njGrandTotal() < 10000 && njStreak() < 7) return;
  setLS('fy.lianTip', '1');
  toast('功课已积起来了 · 到「功课 → 莲号」开一枚，换手机也不丢');
}


function goalDone() {
  vibrate([40, 80, 60, 80, 90]);
  announce('今日定课圆满');
  // 静念中不弹全屏层：它压在静念层之上（z40 对 z38），闭目念的下一声
  // 会先去关它，那一声就丢了，而人还当是计上了。改浮一条不拦点击的提示。
  $('#gdOverlay').hidden = false;
}

function njStreak() {
  // 连续用功天数：今日未计则从昨日起算，不因"今天还没念"清零
  let n = 0;
  let i = njDayTotal(bjDateKey()) > 0 ? 0 : 1;
  for (; i < 400; i++) {
    const p = bjParts(nowMs() - i * 86400000);
    const k = `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
    if (njDayTotal(k) > 0) n++; else break;
  }
  return n;
}

let njLastDay = null;

/* 念珠圈：27 颗，念一声亮一颗，满一串（27 声）整圈亮一拍再化开，四串满 108。
   满串之后不能「倒着熄」—— 声音在报满串，画面却在演退回，恰是最该讲究的一刻；
   故先整圈亮着停一拍，再一起淡去，淡完才无声归零（与原先进度环同一个讲究）。 */
let ringDoneT = 0;
const noMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
function buildBeads() {
  const g = $('#njBeads');
  if (!g || g.childElementCount) return g;
  let h = '';
  for (let i = 0; i < BEADS; i++) {
    const a = (-90 + i * 360 / BEADS) * Math.PI / 180;   // 从正上方起，顺时针
    h += `<circle class="bd c${i % 4}" cx="${(60 + 50 * Math.cos(a)).toFixed(2)}" cy="${(60 + 50 * Math.sin(a)).toFixed(2)}" r="4.6"/>`;
  }
  g.innerHTML = h;
  return g;
}
function lightBeads(n) {
  const g = buildBeads();
  if (!g) return;
  [...g.children].forEach((c, i) => c.classList.toggle('on', i < n));
}
function ringZero() {
  $('#njBeads')?.classList.remove('round-done');
  lightBeads(0);
}

function renderCount() {
  // 念佛计数器（极简）：当前功课 + 大念珠今日声数 + 本串进度（环）+ 定课一行
  const it = njItem();
  const k = bjDateKey();
  // 跨零点归零是对的，但不打一声招呼就清空，晚课念到深夜的人会以为白念了。
  // 日界按北京时间（全站共修同一个「今日」），海外莲友尤其要这一句。
  if (njLastDay && njLastDay !== k) {
    const y = njDayTotal(njLastDay);
    if (y > 0) toast(`已入次日 · 昨日 ${y.toLocaleString()} 声已归档`);
  }
  njLastDay = k;
  const mine = (nj.days[k] || {})[it.id] || 0;
  const dayTotal = njDayTotal(k);
  $('#countName').textContent = it.name;
  $('#njToday').textContent = mine;

  const beads = mine % BEADS;
  const g = buildBeads();
  // 第几串 · 本串几颗（满串那一声记作本串 27 / 27）
  const roundEl = $('#njRound');
  if (roundEl) {
    roundEl.hidden = mine === 0;
    roundEl.textContent = mine ? `第 ${Math.ceil(mine / BEADS)} 串 · ${beads || BEADS} / ${BEADS}` : '';
  }
  if (mine > 0 && beads === 0) {
    // 满一串：整圈亮着停一拍，再整圈化开（CSS 的 round-done），化开之后才无声归零
    clearTimeout(ringDoneT);
    lightBeads(BEADS);
    if (noMotion()) {
      // 减弱动效下动画被压到几乎为零，那就不演这一出，亮满即归零
      ringZero();
    } else {
      g?.classList.add('round-done');
      ringDoneT = setTimeout(() => { ringZero(); ringDoneT = 0; }, 900);
    }
  } else {
    // 化开还没走完就又念了一声（或撤销了）：立刻收尾，别让新的一声从整圈往回退
    if (ringDoneT) { clearTimeout(ringDoneT); ringDoneT = 0; g?.classList.remove('round-done'); }
    lightBeads(beads);
  }

  // 本串进度原也写作「本串 6 / 108」，与念珠环是同一份数据，删去；
  // 这一行自此只管定课一件事 —— 它本就是点开定课设置的那个键。
  // 定课圆满之后再报分数，分母已经失效（曾出现「定课 4326 / 1080」）。
  $('#countSub').textContent = !nj.goal ? '设每日定课'
    : dayTotal >= nj.goal ? `定课已圆满 · ${dayTotal.toLocaleString()} 声`
      : `定课 ${dayTotal.toLocaleString()} / ${nj.goal.toLocaleString()}`;

  // 「轻触屏上任意处 · 计一声」是教一次的话，念到五百声还常驻着就只是噪声了。
  // 不另存标记：累计声数本身就说明这人早已知道怎么念。
  $('.cnt-tip').hidden = njGrandTotal() >= 500;
}

/* ── 木鱼音效（Web Audio 合成，无需音频文件） ──
   原先是一条 triangle 波从 640 滑到 170：那是电子音，不是木头。
   木鱼是掏空的木腔，敲下去分两截 ——
     一截是槌头触木的「哒」：几毫秒的宽频噪声，木字全在这里；
     一截是木腔的余响：木非丝弦，泛音不按整数倍排，故三条分音各走各的频率与衰减。
   两截叠起来才像木鱼。全程合成，不取音频文件。 */
let _audioCtx = null;
let _muyuNoise = null;

function audioCtx() {
  try {
    _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (_audioCtx.state === 'suspended') _audioCtx.resume();   // 不 await：随后排程的音会等 resume 完自行出声
    return _audioCtx;
  } catch { return null; }   // 无音频环境
}

/* 进计数页即预热：iOS 首次出声必须发生在用户手势内，
   而「进入计数页」本身由点击导航触发，正落在手势里。
   不预热的话，第一声木鱼常常是哑的 —— 恰恰是用户初次尝试的那一声。 */
function primeAudio() {
  const ctx = audioCtx();
  if (!ctx || _muyuNoise) return;
  const n = Math.ceil(ctx.sampleRate * 0.05);
  _muyuNoise = ctx.createBuffer(1, n, ctx.sampleRate);
  const ch = _muyuNoise.getChannelData(0);
  for (let i = 0; i < n; i++) ch[i] = Math.random() * 2 - 1;
  // 播一记 0 增益的空音，把音频管线整条走通（iOS 解锁）
  const s = ctx.createBufferSource();
  const g = ctx.createGain();
  g.gain.value = 0;
  s.buffer = _muyuNoise;
  s.connect(g).connect(ctx.destination);
  s.start(); s.stop(ctx.currentTime + 0.01);
}

// soft=true 用于满十声的轻点（十念记数的支点），音量收一半，不抢正声
function playMuyu(soft = false) {
  if (localStorage.getItem('fy.muyu') === '0') return;   // 默认开：念佛计数没有木鱼声，等于哑的
  const ctx = audioCtx();
  if (!ctx) return;
  try {
    if (!_muyuNoise) primeAudio();
    const t0 = ctx.currentTime + 0.001;
    const out = ctx.createGain();
    out.gain.value = soft ? 0.45 : 1;
    out.connect(ctx.destination);

    // 一、槌头触木：极短噪声过带通，「哒」的那一下
    if (_muyuNoise) {
      const n = ctx.createBufferSource();
      const nf = ctx.createBiquadFilter();
      const ng = ctx.createGain();
      n.buffer = _muyuNoise;
      nf.type = 'bandpass'; nf.frequency.value = 2000; nf.Q.value = 1.1;
      ng.gain.setValueAtTime(0.42, t0);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.03);
      n.connect(nf).connect(ng).connect(out);
      n.start(t0); n.stop(t0 + 0.05);
    }

    // 二、木腔余响：[频率, 相对音量, 衰减秒数]，频率刻意不成整数倍
    for (const [f, amp, dur] of [[548, 1, 0.21], [934, 0.4, 0.13], [1495, 0.18, 0.07]]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(f * 1.055, t0);                    // 起振略高，20ms 内落定：
      o.frequency.exponentialRampToValueAtTime(f, t0 + 0.02);       // 敲击时木头被压住又弹回的那点「啵」
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.3 * amp, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(out);
      o.start(t0); o.stop(t0 + dur + 0.02);
    }
  } catch { /* 无音频环境 */ }
}

/* ── 屏幕常亮（Wake Lock） ── */
let _wakeLock = null;
async function requestWake() {
  try { if ('wakeLock' in navigator) _wakeLock = await navigator.wakeLock.request('screen'); }
  catch { /* 被拒或不支持 */ }
}
async function releaseWake() { try { await _wakeLock?.release(); } catch { /* 忽略 */ } _wakeLock = null; }

/* ── 点击涟漪（大念珠与静念全屏共用） ── */
function spawnBeadRipple(host, e) {
  const r = host.getBoundingClientRect();
  const x = (e.clientX || r.left + r.width / 2) - r.left;
  const y = (e.clientY || r.top + r.height / 2) - r.top;
  const s = document.createElement('span');
  s.className = 'bead-ripple';
  s.style.left = x + 'px'; s.style.top = y + 'px';
  host.appendChild(s);
  setTimeout(() => s.remove(), 620);
}

/* ── 计数器弹层（功课 / 定课 / 历史 共用一个 sheet） ── */
const GOAL_PRESETS = [0, 108, 216, 540, 1080, 3000];
let cntSheetMode = null;
let calYM = null;

function openCntSheet(mode, title) {
  leaveNianfo();   // 开弹层就是不念了：先把淡去的顶栏底栏放回来
  cntSheetMode = mode;
  $('#cntSheetTitle').textContent = title;
  $('#cntSheet').hidden = false;
}
function closeCntSheet() {
  if (cntSheetMode === 'askshare') closeAskShare();   // 放掉预览图
  $('#cntSheet').hidden = true; cntSheetMode = null;
}

function renderPracticeSheet() {
  // 功课列表：每项显示各自的今日/累计声数（每个功课单独计数）
  const k = bjDateKey();
  $('#cntSheetBody').innerHTML = nj.items.map((x) => {
    const today = (nj.days[k] || {})[x.id] || 0;
    return `<button class="sheet-row${x.id === nj.cur ? ' on' : ''}" data-item="${x.id}">
      <span class="pr-main"><span>${esc(x.name)}</span>
        <small class="pr-stat">今日 ${today.toLocaleString()} · 累计 ${(nj.totals[x.id] || 0).toLocaleString()}</small></span>
      ${x.id.startsWith('c') ? '<span class="sheet-del" data-del="' + x.id + '">删除</span>'
        : (x.id === nj.cur ? '<span class="sheet-tick">✓</span>' : '')}</button>`;
  }).join('') + '<button class="sheet-add" data-add>＋ 添加功课</button>';
}

/* 器物开关的缺省：三项都默认开。
   此表原先散在三处各写一遍，且写法互不相同 —— renderHubSheet 传 def=true、
   playMuyu 读 !== '0'（即开），而点击处理器写的是 key !== 'fy.muyu'（即木鱼默认关）。
   于是新用户想关木鱼时，第一下把「开」又写了一遍「开」，看着毫无反应，须点两下。
   缺省只此一处，三边同读。 */
const HUB_SWITCHES = [
  ['fy.muyu', '木鱼音效'],
  ['fy.wake', '屏幕常亮'],
  ['fy.vib', '计数震动'],
];
function hubSwitchOn(key) {
  const v = localStorage.getItem(key);
  return v === null ? true : v === '1';
}

function renderHubSheet() {
  /* 功课中心原有九项，逐条看下来有两项是重复的入口：
     「功课管理」＝主屏点佛号，「每日定课」＝主屏点定课那一行 —— 同一个弹层，
     而且主屏那条路更短。一件事一个入口，两行删去。
     「重置今日」是唯一的破坏性操作，却与「回向偈」长得一模一样，
     移进「念佛历史」—— 看数字与改数字本就该在一处。
     余下六项分作两组：点得进去的留 ›，就地切换的不留，箭头自此开始有意思。 */
  const sw = ([key, label]) => {
    const on = hubSwitchOn(key);
    return `<button class="sheet-row hub-sw" role="switch" aria-checked="${on}" data-hubtg="${key}">
      <span class="pr-main"><span>${label}</span></span>
      <span class="sw-state">${on ? '开' : '关'}</span></button>`;
  };
  $('#cntSheetBody').innerHTML = `
    <button class="sheet-row" data-hub="history"><span class="pr-main"><span>念佛历史</span>
      <small class="pr-stat">累计 ${njGrandTotal().toLocaleString()} 声 · 连续 ${njStreak()} 日</small></span><span class="hub-go">›</span></button>
    <button class="sheet-row" data-hub="lian"><span class="pr-main"><span>莲号</span>
      <small class="pr-stat">${lianStatLine()}</small></span><span class="hub-go">›</span></button>
    <button class="sheet-row" data-hub="huixiang"><span class="pr-main"><span>回向偈</span></span><span class="hub-go">›</span></button>
    <div class="hub-group">${HUB_SWITCHES.map(sw).join('')}</div>`;
}
/* ── 莲号：跨设备认回功课 ──
   计数原先只在本机 localStorage，清一次缓存、换一台手机就没了。
   认人只要一枚莲号加一道六位护念码 —— 不收邮箱手机，抄纸上即可。
   莲友多是上了年纪的人，越少的字越好。 */

const fmtLian = (s) => String(s || '').replace(/(.{4})(.{4})/, '$1-$2');

function lianStatLine() {
  const a = syncAccount();
  if (!a) return '未开号 · 换手机或清缓存将丢失记录';
  const err = syncLastError();
  return `已接通 ${fmtLian(a.lian)}${err ? ' · ' + err : ''}`;
}

function renderLianSheet() {
  const a = syncAccount();
  if (!a) {
    $('#cntSheetBody').innerHTML = `
      <p class="lian-lead">功课眼下只存在这一台手机里。清一次浏览器缓存、换一台手机，
        几万几十万声就找不回来了。开一枚莲号，功课便同时存在云端。</p>
      <p class="lian-lead lian-quiet">不收邮箱，不收手机号。只有一枚莲号与一道六位护念码，
        抄在纸上或拍张照就行。</p>
      <button class="lian-main" data-lian="open">开 一 枚 莲 号</button>
      <button class="sheet-add" data-lian="claim">我已有莲号 · 认回功课</button>
      <div class="lian-form" id="lianForm" hidden>
        <input id="lianIn" placeholder="莲号 八位" autocomplete="off" maxlength="9" spellcheck="false">
        <input id="passIn" placeholder="护念码 六位数字" autocomplete="off" inputmode="numeric" maxlength="6">
        <button data-lian="do-claim">认 回</button>
        <p class="lian-msg" id="lianMsg"></p>
      </div>`;
    return;
  }
  $('#cntSheetBody').innerHTML = `
    <div class="lian-on">
      <p class="lian-row"><span>莲号</span><b>${fmtLian(a.lian)}</b></p>
      <p class="lian-lead lian-quiet">功课已在云端。换手机时，用这枚莲号与护念码即可认回
        念佛计数、阅读进度、收藏划线与听经足迹。</p>
      <p class="lian-msg" id="lianMsg">${esc(syncLastError() || '')}</p>
    </div>
    <button class="sheet-row" data-lian="sync"><span class="pr-main"><span>立即同步一次</span></span><span class="hub-go">›</span></button>
    <button class="sheet-row" data-lian="repass"><span class="pr-main"><span>换一道护念码</span>
      <small class="pr-stat">须先报出现用的那道</small></span><span class="hub-go">›</span></button>
    <button class="sheet-row" data-lian="unlink"><span class="pr-main"><span>在本机解除</span>
      <small class="pr-stat">云端功课与本机数据都不删，随时可再认回</small></span><span class="hub-go">›</span></button>`;
}

/** 开号/换码后展示凭据。护念码只此一次露面，站方不留明文。 */
function showLianCard(lian, pass, title) {
  $('#cntSheetTitle').textContent = title;
  $('#cntSheetBody').innerHTML = `
    <div class="lian-card">
      <p class="lc-note">请把这两行抄下来，或截一张图存好</p>
      <p class="lian-row"><span>莲 号</span><b>${fmtLian(lian)}</b></p>
      <p class="lian-row"><span>护念码</span><b>${esc(pass)}</b></p>
      <p class="lc-warn">护念码只此一次显示。站方只存散列、不留明文，丢了便找不回来。</p>
    </div>
    <button class="lian-main" data-lian="copy" data-l="${esc(lian)}" data-p="${esc(pass)}">复 制 这 两 行</button>
    <button class="sheet-add" data-lian="done">已经存好了</button>`;
}

/* 重置今日＝当前功课今日归零（累计同步扣除），须确认。
   主屏不留破坏性按键；它现在住在「念佛历史」的末尾 —— 看数字与改数字在一处。 */
function njResetToday() {
  const it = njItem();
  const mine = (nj.days[bjDateKey()] || {})[it.id] || 0;
  if (!mine) { toast('「' + it.name + '」今日尚未计数'); return; }
  if (!window.confirm(`将「${it.name}」今日 ${mine} 声清零？\n累计将同步扣除这 ${mine} 声。`)) return;
  addNj(-mine);
  closeCntSheet();
  toast('今日计数已清零');
}

function renderGoalSheet() {
  $('#cntSheetBody').innerHTML = '<div class="goal-grid">' + GOAL_PRESETS.map((g) =>
    `<button class="goal-cell${(nj.goal || 0) === g ? ' on' : ''}" data-goal="${g}">${g === 0 ? '不设' : g.toLocaleString()}</button>`).join('')
    + '</div><button class="sheet-add" data-custom>＋ 自定数量</button>';
}
function renderCalendar() {
  const { y, m } = calYM;
  const startDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const todayKey = bjDateKey();
  // 每日明细只保留近 90 天：更早日期显示为「无记录」而非 0，以免误读为没念
  const p90 = bjParts(nowMs() - 89 * 86400000);
  const cutoffKey = `${p90.y}-${String(p90.mo).padStart(2, '0')}-${String(p90.d).padStart(2, '0')}`;
  let monthTotal = 0, cells = '', hasGone = false;
  for (let i = 0; i < startDow; i++) cells += '<span class="cal-cell empty"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (key < cutoffKey) {
      hasGone = true;
      cells += `<span class="cal-cell gone"><i>${d}</i></span>`;
      continue;
    }
    const v = njDayTotal(key);
    monthTotal += v;
    const lvl = v === 0 ? 0 : v < 108 ? 1 : v < 540 ? 2 : 3;
    const vs = v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v;
    cells += `<span class="cal-cell lvl${lvl}${key === todayKey ? ' today' : ''}"><i>${d}</i>${v ? `<b>${vs}</b>` : ''}</span>`;
  }
  // 明细退场时已并进月总数，故本月合计＝还留着的日明细 + 已归档的那部分
  const ym = `${y}-${String(m).padStart(2, '0')}`;
  monthTotal += (nj.months || {})[ym] || 0;
  const dows = ['日', '一', '二', '三', '四', '五', '六'].map((d) => `<span class="cal-dow">${d}</span>`).join('');
  $('#cntSheetBody').innerHTML =
    `<div class="cal-nav"><button data-cal="-1" aria-label="上月">‹</button><strong>${y} 年 ${m} 月</strong><button data-cal="1" aria-label="下月">›</button></div>
    <div class="cal-grid">${dows}${cells}</div>
    <p class="cal-total">本月共 ${monthTotal.toLocaleString()} 声</p>` +
    `<p class="cal-note">日界以北京时间零点为准${hasGone ? '<br>灰色日期的逐日明细只留 90 天 · 当月与累计总数都照旧算数' : ''}</p>`
    + njYearsHtml()
    // 重置今日从功课中心移来：看数字与改数字在一处。
    // 它是这一带唯一的破坏性操作，故不与别项等重 —— 无边框、字小、退到最末。
    + `<button class="cal-reset" data-hub="reset">重置今日计数</button>`;
}

/* 历年月账：逐日明细满 90 天即归档为月总数，永久留着。
   一年到头念了多少、哪几个月精进、哪几个月松了，都在这一栏里。 */
function njYearsHtml() {
  const ms = nj.months || {};
  const keys = Object.keys(ms).filter((k) => ms[k] > 0).sort().reverse();
  if (!keys.length) return '';
  const byYear = {};
  for (const k of keys) (byYear[k.slice(0, 4)] ||= []).push(k);
  const years = Object.keys(byYear).sort().reverse().map((yy) => {
    const total = byYear[yy].reduce((a, k) => a + ms[k], 0);
    const cells = byYear[yy].sort().map((k) =>
      `<span class="yr-m"><i>${Number(k.slice(5, 7))}月</i><b>${ms[k].toLocaleString()}</b></span>`).join('');
    return `<div class="yr-row"><p class="yr-head">${yy} 年 · 共 ${total.toLocaleString()} 声</p>
      <div class="yr-grid">${cells}</div></div>`;
  }).join('');
  return `<div class="yr-wrap"><p class="yr-title">历年月账</p>${years}</div>`;
}

/* ── 备份与迁移：本机全部数据（fy.*）导出/导入 ── */

function backupText() {
  const data = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('fy.')) data[k] = localStorage.getItem(k);
  }
  const json = JSON.stringify({ v: 1, t: Date.now(), data });
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return 'FY1.' + btoa(bin);
}

function restoreBackup(code) {
  const bin = atob(code.slice(4).trim());
  const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  const obj = JSON.parse(json);
  if (!obj || obj.v !== 1 || !obj.data) throw new Error('bad');
  const keys = Object.keys(obj.data).filter((k) => k.startsWith('fy.'));
  if (!keys.length) throw new Error('empty');
  // 逐项记成败：换机恢复时存储写不进（配额满、隐私模式）不能报「已恢复」，
  // 否则用户以为记录回来了，实则一项没落地
  let ok = 0;
  for (const k of keys) { if (setLS(k, obj.data[k])) ok++; }
  return { ok, total: keys.length };
}


function renderBackupSheet() {
  $('#cntSheetBody').innerHTML = `
    <p class="bk-note">念佛计数、收听与阅读进度、收藏与偏好都只保存在本机。换手机、换浏览器或清理数据前，请先导出备份。</p>
    <button class="sheet-add" data-bk="copy">导出 · 复制备份码</button>
    <button class="sheet-add" data-bk="file">导出 · 下载备份文件</button>
    <button class="sheet-add" data-bk="import">导入 · 粘贴备份码恢复</button>
    <p class="bk-note bk-msg" id="bkMsg"></p>`;
}

function renderWode() {
  // 我的页：修行概览（定课进度环 + 今日/累计/连续）+ 足迹 + 收藏
  const k = bjDateKey();
  const t = njDayTotal(k);
  $('#wcName').textContent = njItem().name;
  // 「声」由下行统计承载，进度行收短避免窄屏折出孤字
  $('#wcProgress').textContent = nj.goal ? `今日 ${t} / 定课 ${nj.goal}` : `今日 ${t} 声`;
  $('#whToday').textContent = t >= 10000 ? (t / 1000).toFixed(1) + 'k' : t;
  const tot = njGrandTotal();
  $('#whTotal').textContent = tot >= 100000 ? Math.round(tot / 10000) + '万' : tot.toLocaleString();
  $('#whListen').textContent = listenMonthLabel();
  // 还没有任何记录（没念过、本月没听过）：收起满屏的 0，换一张「今天念第一声」引导卡
  const fresh = tot === 0 && !(Number(localStorage.getItem(listenMonthKey())) > 0) && njStreak() === 0;
  $('#wodeStats').hidden = fresh;
  $('#wodeStart').hidden = !fresh;
  $('#wodeNote').textContent = fresh ? '资料只存在这台手机上' : `念佛已连续 ${njStreak()} 日 · 资料只存在这台手机上`;
  const rtMin = Math.floor((Number(localStorage.getItem('fy.rt.' + k)) || 0) / 60);
  // 段内空格用不断行空格：窄屏折行只许断在「·」上，
  // 否则会折出「连续 1 ／ 日」这样数与量词分家的孤字
  const NB = '\u00A0';   // 不断行空格（写成转义，免得被编辑器/格式化吃成普通空格）
  const stats = [
    `累计${NB}${njGrandTotal().toLocaleString()}${NB}声`,
    `连续${NB}${njStreak()}${NB}日`,
  ];
  if (rtMin > 0) stats.push(`今日恭读${NB}${rtMin}${NB}分`);
  // 分隔点用不断行空格粘在上一段尾部，折行时「·」留在行末而非行首（避头尾）
  $('#whStats').textContent = stats.join(`${NB}· `);
  // 进度环：设了定课按定课走，未设按本串（108）走
  const frac = nj.goal ? Math.min(1, t / nj.goal) : (t % 108) / 108;
  const len = 2 * Math.PI * 32;
  $('#whRing').style.strokeDasharray = String(len);
  $('#whRing').style.strokeDashoffset = String(len * (1 - frac));

  // 我的内容：只铺有内容的行（足迹 / 收藏 / 离线下载 / 划线），点击开弹层
  const hasTrail = !!(listenCardHtml('') || readCardHtml(''));
  const favN = favCount();
  const dlN = Object.keys(offlineMeta()).length;
  const dling = [...offlineDownloading].filter((x) => !offlineMeta()[x]).length;
  const hn = hlCount();
  const row = (act, icon, label, meta) => `<button class="wode-row" data-wact="${act}">
    <span class="wr-ic">${icon}</span><span class="wr-t">${label}</span>
    <span class="wr-n">${meta || ''}</span><span class="wr-go">›</span></button>`;
  // 2026-12 改版：几行常驻（没有内容时点开是空状态，比找不到入口好）
  let rows = '';
  rows += row('count', WODE_IC.beads, '念佛计数与记录', `今日 ${loadNjSafe()} 声`);   // 念佛不在底栏后，入口在首页与这里；记录在念佛页里
  rows += row('trail', WODE_IC.trail, '足迹（最近听、最近读）', hasTrail ? '' : '暂无');
  rows += row('asklog', WODE_IC.ask, '我问莲宝的记录', '');
  rows += row('favs', WODE_IC.star, '我的收藏', favN ? String(favN) : '');
  rows += row('downloads', WODE_IC.download, '已下载的讲经', dlN ? `${dlN} 集` : dling ? '下载中' : '');
  if (hn) rows += row('myhl', WODE_IC.hl, '我的划线', `${hn} 处`);
  $('#wodeContentGroup').innerHTML = rows;
  $('#wodeContentGroup').hidden = !rows;
  $('#wodeContentSub').hidden = !rows;
}

// 我的内容行图标（描边线形）
const WODE_IC = {
  trail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M12 8v4.4l3 1.8"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.6l2.5 5.15 5.7.83-4.1 4 .97 5.66L12 17.9l-5.04 2.7.97-5.66-4.1-4 5.7-.83z"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10"/><path d="M8 11l4 4 4-4"/><path d="M5 19h14"/></svg>',
  hl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 19.5h13"/><path d="M8.5 13.2 15.2 6.5a1.9 1.9 0 0 1 2.7 2.7l-6.7 6.7-3.6.9z"/></svg>',
  ask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5a8.5 8.5 0 0 1 0 17c-1.5 0-2.8-.3-4-.9L4 20.5l1-3.6A8.5 8.5 0 0 1 12 3.5Z"/><path d="M9.8 9.5a2.3 2.3 0 1 1 3.4 2c-.8.5-1.2 1-1.2 1.8"/></svg>',
  beads: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="3.8" r="1.9"/><circle cx="17.6" cy="6" r="1.9"/><circle cx="19.8" cy="11.4" r="1.9"/><circle cx="17.6" cy="16.8" r="1.9"/><circle cx="6.4" cy="16.8" r="1.9"/><circle cx="4.2" cy="11.4" r="1.9"/><circle cx="6.4" cy="6" r="1.9"/><circle cx="12" cy="19.2" r="2.3"/></svg>',
};

/* 本月听经时长：点播每 30 秒记一笔（fy.lm.<年-月> 秒数），我的页显示「12 时」 */
function listenMonthKey() { const p = bjParts(nowMs()); return `fy.lm.${p.y}-${String(p.mo).padStart(2, '0')}`; }
function listenMonthLabel() {
  const sec = Number(localStorage.getItem(listenMonthKey())) || 0;
  return sec >= 3600 ? `${Math.floor(sec / 3600)} 时` : `${Math.floor(sec / 60)} 分`;
}

// 我的内容弹层：足迹 / 收藏 / 离线下载（划线复用 renderHlSheet）
function renderTrailSheet() {
  $('#cntSheetBody').innerHTML = (listenCardHtml('最近在听') + readCardHtml('最近在读')) || '<span class="empty-art arch-sleep" aria-hidden="true"></span><p class="bk-note empty-note">还没有足迹。听过、读过的会记在这里，下次接着来。</p>';
}
function renderFavsSheet() {
  $('#cntSheetBody').innerHTML = favsHtml()
    || '<span class="empty-art arch-bud" aria-hidden="true"></span><p class="bk-note empty-note">还没有收藏。听经时点「收藏」、阅读时点书签、首页法语点星，就会收在这里。</p>';
}
function renderDownloadsSheet() { $('#cntSheetBody').innerHTML = downloadsHtml(); }

// 续听（首页 / 足迹弹层共用）
// 换依据时，若这段还没问过，空态里的说明跟着换
/** 莲宝的分享抽屉：el 上带 data-share-one 的是「把这句做成海报」 */
function showAskShare(el, m) {
  if (!m) return;
  const q = [...document.querySelectorAll('#askLog .ex')].find((x) => chatMsg(Number(x.dataset.mi)) === m)?.querySelector('.ex-q p')?.textContent || '';
  $('#cntSheetBody').innerHTML = openAskShare(el, m, q);
  openCntSheet('askshare', '分享');
  fillAskShare();
}
function newThreadIfEmpty() { if (!document.querySelector('#askLog .ex')) loadChat(); }

function resumeListen() {
  try {
    const last = JSON.parse(localStorage.getItem('fy.last'));
    const s = catalog.series.find((x) => x.id === last.sid);
    if (s && s.episodes[last.idx]) playEpisode(s, last.idx);
  } catch { /* 忽略 */ }
}

// 划线总条数（跨所有篇目，我的页入口显示）
function hlCount() {
  let n = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith('fy.hl.')) continue;
    try { n += (JSON.parse(localStorage.getItem(key)) || []).length; } catch { /* 忽略 */ }
  }
  return n;
}

/* ================= 分享（法布施） ================= */

const RAW_SKIP = /[\s…—·《》]/g;
// 海报文字要跟着当前语种走，而 canvas 不经 DOM 转换器，故把转换函数随 payload 一并交给
// 海报模块。转换逻辑留在这边：海报模块若反向 import 简繁那套，依赖链会绕回 app.js 成环。
function posterPayload(p) {
  const isRaw = (s) => { const b = String(s).replace(RAW_SKIP, ''); return !!p.raw && !!b && p.raw.includes(b); };
  // raw：蕅益大师文库的摘句与书名已是繁体原文，不再过字表
  return (zhMap && zhTradOn()) ? { ...p, T: (s) => (isRaw(s) ? s : zhConv(s, zhMap)) } : p;
}

let sharePayload = null;

function playerShare() {
  // 分享当前点播集：深链 #series/<id>/<第n集>，对方打开定位到该集
  if (!(mode === 'od' && od)) return null;
  const ep = od.list[od.idx];
  return {
    title: ep.title,
    sub: `《${od.title}》· 佛乐净土法音`,
    source: `《${od.title}》`,
    text: `与您分享《${od.title}》${ep.title}`,
    quote: (catalog.series.find((x) => x.id === od.seriesId)?.intro || SERIES_INTROS[od.seriesId] || '').slice(0, 76),
    url: `${location.origin}/series/${encodeURIComponent(od.seriesId)}/${od.idx + 1}`,
    cta: '扫码 一同恭听',
    label: '我正在听',
    // 海报上的全集进度：听到第几讲 / 全集几讲
    prog: { frac: (od.idx + 1) / od.list.length, line: `一同恭听，全集 ${od.list.length} ${od.cat === '讲经' || od.cat === '讲座' ? '讲' : '集'}` },
  };
}

function readerShare() {
  if (!reader.path || !reader.title) return null;
  const firstP = document.querySelector(reader.oy ? '#readerBody > p:not([class])' : '#readerBody h2 ~ p')?.textContent || '';
  return {
    title: reader.title,
    sub: `《${reader.series}》· 佛乐净土法音`,
    source: `《${reader.series}》`,
    text: `与您分享《${reader.series}》${reader.title}`,
    quote: firstP.slice(0, 76),
    url: location.origin + (reader.sharePath || '/' + reader.shareHash),
    cta: '扫码 恭读原文',
    label: '我正在读',
    ...(reader.oy ? { raw: `${$('#readerBody').textContent}《${reader.series}》`.replace(RAW_SKIP, '') } : {}),
  };
}

/* 念佛分享海报：把这一页的念珠原样画成一张可转发的图。
   不是晒数目 —— 站内「不设排名」那条在图上照旧算数，故海报以佛号与念珠为主，
   数目退作一行小字；末了一句「若有见闻者，悉发菩提心」，正说着看见这张图的人。 */
function countShare() {
  return {
    kind: 'count',
    name: njItem().name,               // 当前功课的佛号
    today: njDayTotal(bjDateKey()),
    goal: nj.goal || 0,
    total: njGrandTotal(),
    streak: njStreak(),
    title: '念佛计数 · 佛乐净土法音',
    text: '与您共念一句佛号',
    url: location.origin + '/#count',
    cta: '扫二维码 同念佛号',
  };
}

function liveShare() {
  // 分享直播：深链 #live，对方打开即入二十四时排播，与大众同闻
  const ep = liveItem ? liveItem.ep : null;
  // 系列名可能自带书名号，去掉后统一补一层，避免《《…》》
  const series = ep ? ep.seriesTitle.replace(/^《|》$/g, '') : '';
  const nowLine = ep ? `《${series}》${ep.title}` : '';
  return {
    kind: 'live',   // 海报走直播专版（当下播放内容 + 进度 + 二维码）
    title: '佛乐 · 净土法音直播',
    sub: ep ? `此刻恭听${nowLine}` : '二十四时 · 佛号讲经不断',
    source: '佛乐直播',
    text: ep ? `正与大众同闻${nowLine}，一起来听` : '佛乐净土法音 · 二十四时直播，随时同闻',
    quote: '二十四时 · 佛号讲经不断，随时可入，与大众同闻。',
    url: `${location.origin}/#live`,
    cta: '扫二维码 听经闻法',
    live: ep ? {
      series, ep: ep.title,
      block: liveItem.block ? liveItem.block.name : '',
      elapsed: Math.max(0, Math.min(ep.dur, stationNow() - liveItem.start)),
      dur: ep.dur,
      online: liveOnlineN,   // 真实在线数，0 不上海报
      // 海报「接下来」：后三档节目（北京时间）
      next: station.liveAt(stationNow(), 3).next.map((x) => ({ time: fmtClock(x.start), title: `《${x.ep.seriesTitle.replace(/^《|》$/g, '')}》${x.ep.title}` })),
    } : null,
  };
}

function chatShare() {
  // 分享莲友共修群：深链 #qun，对方打开即进群同修
  const n = liveOnlineN;
  return {
    title: '莲友共修群',
    sub: n > 0 ? `${n} 位莲友正在群中 · 以法相会` : '与全球莲友以法相会 · 同称佛号',
    source: '莲友共修群',
    text: '一起来「莲友共修群」，与全球莲友以法相会、同称佛号',
    url: `${location.origin}/#qun`,
    cta: '扫二维码 进群共修',
  };
}

function openShare(p) {
  if (!p) return;
  sharePayload = p;
  $('#sharePrev').innerHTML = `<strong>${esc(p.title)}</strong><em>${esc(p.sub)}</em>`;
  $('#shareSys').hidden = !navigator.share;
  $('#shareMsg').textContent = '';
  $('#shareSheet').hidden = false;
}

/* ================= 莲友共修群（聊天室）与直播留言 ================= */

let cmtLastId = 0;
let cmtLastTs = 0;      // 上一条留言时间：超过 10 分钟插一枚时间戳（微信式）
let cmtTimer = 0;
let cmtFast = null;     // 当前轮询节奏（快=聊天室开着），避免重复重置计时器
let cmtBusy = false;
let chatOpen = false;   // 共修群全屏层是否打开（开着时轮询加密到 6 秒）
let chatBackHash = '#home';   // 聊天室关闭后返回的底层页
let chatUnseen = 0;    // 翻看历史期间到达的新消息数（浮标用）
let liveOnlineN = 0;    // 最近一次真实在线人数（直播海报用）

// 本机匿名设备标识（封禁用）与自动法名（莲友·两字清净名）
function devId() {
  let d = localStorage.getItem('fy.dev');
  if (!d) {
    d = crypto.randomUUID ? crypto.randomUUID()
      : 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    setLS('fy.dev', d);
  }
  return d;
}
function dharmaName() {
  let n = localStorage.getItem('fy.fname');
  if (!n) {
    const A = ['静', '慧', '明', '安', '和', '清', '悟', '善', '慈', '定', '莲', '净', '朗', '素', '澄', '恒'];
    n = '莲友·' + A[Math.floor(Math.random() * A.length)] + A[Math.floor(Math.random() * A.length)];
    setLS('fy.fname', n);
  }
  return n;
}

async function pollCmt() {
  // 共修群开着或身处直播页时才轮询（拉留言 + 在线心跳 + 喂弹幕）
  if (!chatOpen && document.body.dataset.view !== 'live') return;
  try {
    const qs = new URLSearchParams({ dev: devId() });   // 附带设备标识：既拉留言，又上报在线心跳、标记自己的发言
    if (cmtLastId) qs.set('after', cmtLastId);
    const r = await fetch('/api/cmt?' + qs.toString());
    if (!r.ok) return;
    const d = await r.json();
    setLiveOnline(d.online);
    const notice = (d.notice || '').trim();
    $('#liveNotice').textContent = notice;
    $('#liveNotice').hidden = !notice;
    $('#crNotice').textContent = notice;
    $('#crNotice').hidden = !notice;
    if (d.items && d.items.length) {
      const list = $('#cmtList');
      const first = !cmtLastId;
      if (first) initChatList();
      cmtLastId = d.items[d.items.length - 1].id;
      const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
      appendCmts(d.items);
      if (first || nearBottom) { scrollChatBottom(); hideChatJump(); }
      else { chatUnseen += d.items.length; showChatJump(); }   // 翻看历史时新消息进浮标
    }
  } catch { /* 网络波动静默，下轮再试 */ }
}

// 追加一批留言：跨 10 分钟插时间戳；超上限裁剪最早；返回追加的 DOM 数
function appendCmts(items) {
  const list = $('#cmtList');
  const empty = list.querySelector('.cmt-empty');
  if (empty) empty.remove();
  let html = '';
  for (const c of items) {
    if (c.ts - cmtLastTs > 600000) html += cmtTimeHtml(c.ts);
    cmtLastTs = c.ts;
    html += cmtRowHtml(c);
  }
  list.insertAdjacentHTML('beforeend', html);
  while (list.children.length > 200) {
    const f = list.firstChild;
    if (f.classList && f.classList.contains('lc-sys')) break;   // 保留进群语
    list.removeChild(f);
  }
}

// 首次铺列表：清空并置顶进群语
function initChatList() {
  $('#cmtList').innerHTML = '<p class="lc-sys">莲友共修群 · 以法相会，敬请爱语，同称佛号</p>';
  cmtLastTs = 0;
}

function scrollChatBottom() { const l = $('#cmtList'); l.scrollTop = l.scrollHeight; }
function showChatJump() {
  const b = $('#crJump'); if (!b) return;
  $('#crJumpN').textContent = chatUnseen > 0 ? `${chatUnseen > 99 ? '99+' : chatUnseen} 条新消息` : '新消息';
  b.hidden = false;
}
function hideChatJump() { chatUnseen = 0; const b = $('#crJump'); if (b) b.hidden = true; }

// 时间戳分隔（北京时间）：今日只显时分，往日带月日
function cmtTimeHtml(ts) {
  const p = bjParts(ts);
  const hm = `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`;
  const key = `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  return `<p class="lc-time">${key === bjDateKey() ? hm : `${p.mo}月${p.d}日 ${hm}`}</p>`;
}

// 头像取色：按法名哈希取一色，同一人恒定（微信式一人一色）
// 留言头像的八色印。与全站同批降饱和（原值是改造前的高彩度矿色，
// 排在低饱和的纸墨里格外跳），并压低明度保证白字对比都在 4.5:1 以上。
const AV_COLORS = ['#8c5649', '#936343', '#63755c', '#526671', '#7a6644', '#725a52', '#636141', '#89574d'];
function avColor(seed) {
  const s = String(seed || '莲'); let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AV_COLORS[h % AV_COLORS.length];
}
// 一行留言气泡：法名取「·」后首字作莲印（按名取色）；自己的发言靠右朱砂气泡（服务端按设备标识判定）
function cmtRowHtml(c) {
  const dn = c.name.includes('·') ? c.name.split('·').pop() : c.name;
  const av = esc([...String(dn)][0] || '莲');
  return `<div class="lc-row${c.mine ? ' mine' : ''}">`
    + `<span class="lc-av" aria-hidden="true" style="background:${avColor(c.name)}">${av}</span>`
    + `<span class="lc-msg"><b>${esc(c.name)}</b><span>${esc(c.text)}</span></span></div>`;
}
// 同时在线人数：真实心跳统计，0 人时不显示（直播莲台 + 共修群头部同步）
function setLiveOnline(n) {
  n = Number(n) || 0;
  liveOnlineN = n;
  const box = $('#liveOnline');
  if (box) {
    if (n > 0) { $('#liveOnlineN').textContent = n; box.hidden = false; }
    else box.hidden = true;
  }
  $('#crSub').innerHTML = n > 0 ? `<b>${n}</b> 位莲友在此 · 敬请爱语` : '以法相会 · 敬请爱语';
  const hq = $('#hqSub');
  if (hq) hq.innerHTML = n > 0 ? `<b>${n}</b> 位莲友正在群中 · 以法相会` : '与全球莲友以法相会 · 同称佛号';
}

// 留言轮询节奏：共修群开着 6 秒近实时；只在直播页 30 秒（喂弹幕/在线数）；都不在则停
function syncCmtPolling() {
  // 在线心跳搭在这趟轮询上。原先只认「在直播页或聊天室开着」，
  // 于是在首页「正在播出」卡里听的人一概不计，报出来的人数偏少。
  const want = chatOpen || document.body.dataset.view === 'live'
    || (mode === 'live' && !audio.paused);
  if (!want) {
    if (cmtTimer) { clearInterval(cmtTimer); cmtTimer = 0; }
    cmtFast = null; setLiveOnline(0);
    return;
  }
  const fast = chatOpen;
  if (!cmtTimer) { $('#cmtWho').textContent = dharmaName(); pollCmt(); }
  if (fast !== cmtFast) {
    if (cmtTimer) clearInterval(cmtTimer);
    cmtTimer = setInterval(pollCmt, fast ? 6000 : 30000);
    cmtFast = fast;
  }
}

/* ── 莲友共修群全屏层（#qun 路由进入） ── */
function openChatRoom() {
  if (!chatOpen) {
    chatOpen = true;
    $('#chatRoom').hidden = false;
    document.title = '莲友共修群 · 佛乐';
    const list = $('#cmtList');
    if (!list.querySelector('.lc-row')) {   // 首开且无历史：先垫进群语 + 虚位以待
      list.innerHTML = '<p class="lc-sys">莲友共修群 · 以法相会，敬请爱语，同称佛号</p>'
        + '<p class="cmt-empty">虚位以待 · 说一句随喜，与全球莲友同修共勉</p>';
    }
  }
  $('#cmtWho').textContent = dharmaName();
  updateCmtCount();
  syncCmtPolling();
  setTimeout(scrollChatBottom, 20);   // preview 无 rAF，用 setTimeout 触底
}

async function sendCmt() {
  const input = $('#cmtText');
  const text = input.value.replace(/\s+/g, ' ').trim();
  if (!text || cmtBusy) return;
  cmtBusy = true;
  $('#btnCmtSend').disabled = true;
  $('#cmtNote').textContent = '';
  try {
    const r = await fetch('/api/cmt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dev: devId(), name: dharmaName(), text,
        ep: (document.body.dataset.view === 'live' && liveItem)
          ? `${liveItem.ep.seriesTitle}·${liveItem.ep.title}` : '共修群',
      }),
    });
    if (r.ok) {
      input.value = '';
      updateCmtCount();
      // 自己的发言即刻上屏（用返回 id，next poll 用 after=id 不会重复）
      const d = await r.json().catch(() => ({}));
      if (d && d.id) {
        if (!cmtLastId) initChatList();
        cmtLastId = d.id;
        appendCmts([{ id: d.id, name: dharmaName(), text, ts: Date.now(), mine: 1 }]);
        scrollChatBottom(); hideChatJump();
      } else { await pollCmt(); }
    } else $('#cmtNote').textContent = (await r.text()) || '发送失败，请稍后再试';
  } catch { $('#cmtNote').textContent = '网络不畅，请稍后再试'; }
  cmtBusy = false;
  $('#btnCmtSend').disabled = false;
}

// 字数计数：接近上限时提示剩余
function updateCmtCount() {
  const el = $('#cmtCount'); if (!el) return;
  const n = ($('#cmtText').value || '').length;
  if (n > 120) { el.textContent = `${n} / 150`; el.classList.toggle('warn', n >= 150); }
  else { el.textContent = ''; el.classList.remove('warn'); }
}

/* ================= 按集：随喜 + 闻法留言 ================= */

// 集标识：稳定、简短（seriesId#idx），供随喜计数与留言归类
function epTag() { return (mode === 'od' && od) ? `${od.seriesId}#${od.idx}` : ''; }

// —— 随喜（点赞）——
const likeCache = {};
function setLikeUI(d) {
  const b = $('#btnLike'); if (!b) return;
  d = d || { count: 0, liked: false };
  b.classList.toggle('on', !!d.liked);
  const badge = $('#likeCount');
  if (badge) {
    const show = d.count > 0;
    badge.hidden = !show;
    badge.textContent = show ? (d.count > 999 ? '999+' : String(d.count)) : '';
  }
}
async function refreshLike() {
  if (!(mode === 'od' && od)) return;
  const ep = epTag();
  setLikeUI(likeCache[ep]);   // 先用缓存，避免闪烁
  try {
    const r = await fetch(`/api/like?ep=${encodeURIComponent(ep)}&dev=${encodeURIComponent(devId())}`);
    if (!r.ok) return;
    const d = await r.json();
    likeCache[ep] = d;
    if (epTag() === ep) setLikeUI(d);
  } catch { /* 网络波动静默 */ }
}
async function toggleLike() {
  if (!(mode === 'od' && od)) { toast('请先选择要随喜的音频'); return; }
  const ep = epTag();
  const cur = likeCache[ep] || { count: 0, liked: false };
  const optimistic = { count: Math.max(0, cur.count + (cur.liked ? -1 : 1)), liked: !cur.liked };
  likeCache[ep] = optimistic; setLikeUI(optimistic);   // 乐观更新
  try {
    const r = await fetch('/api/like', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ep, dev: devId() }),
    });
    if (!r.ok) throw new Error();
    const d = await r.json();
    likeCache[ep] = d;
    if (epTag() === ep) setLikeUI(d);
    if (d.liked) toast('随喜功德 · 南无阿弥陀佛');
  } catch {
    likeCache[ep] = cur; setLikeUI(cur);   // 回滚
    toast('网络不畅，请稍后再试');
  }
}

// —— 直播随喜（此刻节目）——
// 与点播用同一集标识（seriesId#idx），直播随喜与点播随喜同集合并计数
function liveEpTag() {
  if (mode !== 'live' || !liveItem) return '';
  const ep = liveItem.ep;
  const s = catalog.series.find((x) => x.id === ep.seriesId);
  const idx = s ? s.episodes.findIndex((e) => e.key === ep.key) : -1;
  return idx >= 0 ? `${ep.seriesId}#${idx}` : '';
}
function setLiveLikeUI(d) {
  const b = $('#btnLiveLike'); if (!b) return;
  d = d || { count: 0, liked: false };
  b.classList.toggle('on', !!d.liked);
  const badge = $('#liveLikeN');
  if (badge) {
    badge.hidden = !(d.count > 0);
    badge.textContent = d.count > 0 ? (d.count > 999 ? '999+' : String(d.count)) : '';
  }
}
async function refreshLiveLike() {
  const ep = liveEpTag();
  if (!ep) { setLiveLikeUI(null); return; }
  setLiveLikeUI(likeCache[ep]);
  try {
    const r = await fetch(`/api/like?ep=${encodeURIComponent(ep)}&dev=${encodeURIComponent(devId())}`);
    if (!r.ok) return;
    const d = await r.json();
    likeCache[ep] = d;
    if (liveEpTag() === ep) setLiveLikeUI(d);
  } catch { /* 网络波动静默 */ }
}
async function toggleLiveLike() {
  const ep = liveEpTag();
  if (!ep) { toast('稍候即可随喜此刻节目'); return; }
  const cur = likeCache[ep] || { count: 0, liked: false };
  const optimistic = { count: Math.max(0, cur.count + (cur.liked ? -1 : 1)), liked: !cur.liked };
  likeCache[ep] = optimistic; setLiveLikeUI(optimistic);
  try {
    const r = await fetch('/api/like', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ep, dev: devId() }),
    });
    if (!r.ok) throw new Error();
    const d = await r.json();
    likeCache[ep] = d;
    if (liveEpTag() === ep) setLiveLikeUI(d);
    if (d.liked) toast('随喜功德 · 南无阿弥陀佛');
  } catch {
    likeCache[ep] = cur; setLiveLikeUI(cur);
    toast('网络不畅，请稍后再试');
  }
}

// —— 闻法留言（按集）——
function openCmtSheet() {
  if (!(mode === 'od' && od)) { toast('请先选择要留言的音频'); return; }
  $('#cmtSheetEp').textContent = `${od.title} · ${od.list[od.idx].title}`;
  $('#cmtSheetName').textContent = dharmaName();
  $('#cmtSheetInput').value = '';
  $('#cmtSheetNote').textContent = '';
  $('#cmtSheetList').innerHTML = '<p class="cmt-empty">正在加载 …</p>';
  $('#cmtSheet').hidden = false;
  loadEpCmt();
}
async function loadEpCmt() {
  const ep = epTag();
  try {
    const r = await fetch(`/api/cmt?ep=${encodeURIComponent(ep)}&dev=${encodeURIComponent(devId())}`);
    if (!r.ok) throw new Error();
    const d = await r.json();
    if (epTag() !== ep) return;   // 加载期间已切集
    const list = $('#cmtSheetList');
    if (!d.items || !d.items.length) {
      list.innerHTML = '<p class="cmt-empty">还没有留言 · 来说一句闻法心得</p>';
      return;
    }
    list.innerHTML = d.items.map(cmtRowHtml).join('');
  } catch {
    $('#cmtSheetList').innerHTML = '<p class="cmt-empty">加载失败 · 请稍后再试</p>';
  }
}
let cmtSheetBusy = false;
async function sendEpCmt() {
  const input = $('#cmtSheetInput');
  const text = input.value.replace(/\s+/g, ' ').trim();
  if (!text || cmtSheetBusy) return;
  cmtSheetBusy = true;
  $('#cmtSheetSend').disabled = true;
  $('#cmtSheetNote').textContent = '';
  try {
    const r = await fetch('/api/cmt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dev: devId(), name: dharmaName(), text, ep: epTag() }),
    });
    if (r.ok) { input.value = ''; loadEpCmt(); }
    else $('#cmtSheetNote').textContent = (await r.text()) || '发送失败，请稍后再试';
  } catch { $('#cmtSheetNote').textContent = '网络不畅，请稍后再试'; }
  cmtSheetBusy = false;
  $('#cmtSheetSend').disabled = false;
}
// 改法名：极简弹层（取代 window.prompt）
function renameDharma() {
  const inp = $('#nameInput');
  inp.value = dharmaName();
  $('#nameOverlay').hidden = false;
  setTimeout(() => { inp.focus(); inp.select(); }, 30);
}
function saveDharma() {
  const name = ($('#nameInput').value || '').replace(/\s+/g, ' ').trim().slice(0, 12);
  if (name.length < 2) { toast('法名至少 2 字'); return; }
  setLS('fy.fname', name);
  $('#cmtSheetName').textContent = name;
  $('#cmtWho').textContent = name;
  $('#nameOverlay').hidden = true;
  toast('已改名 · ' + name);
}

/* ================= 事件 ================= */

function bindEvents() {
  window.addEventListener('hashchange', route);

  /* 禁双击放大：CSS 的 touch-action: manipulation 在部分 iOS 上仍会「智能缩放」，补一道守卫。
     只拦非交互区域的第二次轻触——按钮/链接/输入一律放行，故念珠连点、佛号连点、发送连点均不受影响；
     长按选字与双指缩放照常保留（老莲友要放大看经，不可一刀切禁缩放）。 */
  let lastTapT = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    if (now - lastTapT <= 320
      && !e.target.closest('button, a, input, textarea, select, label, [contenteditable]')) {
      e.preventDefault();
    }
    lastTapT = now;
  }, { passive: false });

  document.querySelectorAll('.back-btn[data-back]').forEach((b) =>
    b.addEventListener('click', () => { location.hash = b.dataset.back; }));
  $('#btnSeriesBack').addEventListener('click', () => { location.hash = $('#btnSeriesBack').dataset.back || '#ting'; });

  // 续听卡（首页 / 足迹弹层共用 resumeListen 模块函数）
  $('#homeCards').addEventListener('click', (e) => { if (e.target.closest('[data-resume-listen]')) resumeListen(); });
  // 今日法语：前后翻日、收藏、展开全文、做成日历海报分享（三种版式两种尺寸，二维码指到原文）
  $('#todayLine').addEventListener('click', (e) => {
    if (e.target.closest('[data-fayu-prev]')) { fayuOff = Math.max(-FAYU_BACK, fayuOff - 1); renderFayu(); return; }
    if (e.target.closest('[data-fayu-next]')) { fayuOff = Math.min(0, fayuOff + 1); renderFayu(); return; }
    if (e.target.closest('[data-fayu-fav]')) {
      const { key, item } = fayuDay();
      const on = toggleFayuFav(item, key, setLS);
      toast(on ? '已收进「我的收藏」' : '已取消收藏');
      renderFayu();
      return;
    }
    const q = e.target.closest('.fy-q');
    if (q) { q.classList.toggle('open'); return; }
    if (!e.target.closest('[data-share-today]')) return;
    const { ms, item } = fayuDay();
    const label = fayuOff === 0 ? '今日法语' : '法语';
    sharePayload = {
      title: label, label, quote: item.t, source: item.s, cal: calInfo(ms, bjParts),
      text: `${label}：${item.t}（${item.s}）`, url: `${location.origin}/${item.h}`, cta: '扫码 读原文',
    };
    openPoster(makeCalendarPoster, posterPayload(sharePayload));   // 版式默认「撕页日历」，预览里可换月夜横幅 / 直排
  });

  // 同修在此：发送留言 + 轻触法名改名
  $('#btnCmtSend').addEventListener('click', sendCmt);
  $('#cmtWho').addEventListener('click', renameDharma);
  $('#cmtText').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendCmt(); }
  });

  // 直播：莲台大钮（直播页）与首页「正在播出」卡上的小钮同一行为
  $('#btnLive').addEventListener('click', toggleLive);

  // 音频事件
  audio.addEventListener('loadedmetadata', () => {
    if (seekPending !== null) {
      try { audio.currentTime = seekPending; } catch { /* 忽略 */ }
      seekPending = null;
    }
  });
  audio.addEventListener('ended', () => {
    if (mode === 'live') { if (wantLive) loadLive(); }
    else if (mode === 'od' && od) {
      const ep = od.list[od.idx];
      if (od.progress) delLS('fy.p.' + ep.key);
      const n = od.list.length;
      if (playMode === 'one') {
        startOd();                                        // 单曲循环：重播本集
      } else if (playMode === 'shuffle' && n > 1) {
        let j = od.idx; while (j === od.idx) j = Math.floor(Math.random() * n);
        od.idx = j; startOd();                            // 随机播放
      } else {
        od.idx = (od.idx + 1) % n; startOd();             // 列表循环：末集回到首集
      }
    }
  });
  audio.addEventListener('error', () => {
    if (mode === 'live' && wantLive) {
      // 出声说明，并逐次拉长间隔 —— 源站真出故障时，固定 4 秒会一直空转
      liveFail('网络不稳');
    } else if (mode === 'od' && od) {
      playStatus('网络不稳，正在重试 …');
      const pos = audio.currentTime || 0;
      setTimeout(() => {
        if (mode !== 'od' || !od) return;
        seekPending = pos > 5 ? pos : (getProgress(od.list[od.idx].key) || 0);
        audio.load();
        audio.play().then(() => playStatus('')).catch(() => playStatus('网络不稳 · 轻触播放重试'));
      }, 4000);
    }
  });
  // 缓冲与恢复反馈。直播另布看门狗：卡着不动而又不报 error 的那种断流，
  // 光靠 error 处理器永远等不到（Safari 尤其如此）
  audio.addEventListener('waiting', () => playStatus('缓冲中 …'));
  audio.addEventListener('stalled', () => playStatus('缓冲中 …'));
  audio.addEventListener('playing', () => {
    liveRetry = 0;   // 接上了就把退避清零，下次断流仍从 4 秒起
    clearLiveWatch();
    playStatus('');
    everPlayed = true;   // 真响过了，APP 的通知面板此刻才该出现
    pushNativeMedia();
  });
  // 暂停即存进度（含睡眠定时暂停），不留 5 秒空窗
  audio.addEventListener('pause', () => { saveProgress(); pushNativeMedia(); });
  audio.addEventListener('timeupdate', () => {
    if (mode !== 'od' || !od) return;
    const ep = od.list[od.idx];
    if (!seekDragging) {
      $('#miniSeek').value = String(Math.floor((audio.currentTime / ep.dur) * 1000));
      $('#miniCur').textContent = fmtMMSS(audio.currentTime);
      $('#dockTime').textContent = `${fmtMMSS(audio.currentTime)} / ${fmtMMSS(ep.dur)}`;
      $('#miniLine').style.width = `${Math.min(100, (audio.currentTime / ep.dur) * 100)}%`;
    }
    if (Date.now() - lastSaved > 5000) { saveProgress(); lastSaved = Date.now(); }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { saveProgress(); return; }   // 熄屏/切后台立即存
    if (mode === 'live' && wantLive && !audio.paused) loadLive();
    // 回到前台且在计数器页时，重新申请屏幕常亮（Wake Lock 隐藏即失效）
    if (document.body.dataset.view === 'count' && localStorage.getItem('fy.wake') !== '0') requestWake();
  });

  // 节目单
  $('#btnToday').addEventListener('click', () => { schedDay = 0; toggleDay(); });
  $('#btnTomorrow').addEventListener('click', () => { schedDay = 1; toggleDay(); });
  function toggleDay() {
    $('#btnToday').classList.toggle('on', schedDay === 0);
    $('#btnTomorrow').classList.toggle('on', schedDay === 1);
    renderSchedule();
  }

  // 听经搜索
  let searchTimer = 0;
  $('#tingSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch($('#tingSearch').value), 160);
  });
  $('#searchResults').addEventListener('click', (e) => {
    const card = e.target.closest('.series-card');
    if (card) { e.preventDefault(); location.hash = '#series/' + card.dataset.series; return; }
    const li = e.target.closest('li[data-fs]');
    if (!li) return;
    const s = catalog.series.find((x) => x.id === li.dataset.fs);
    if (s) playEpisode(s, Number(li.dataset.fi));
  });

  // 我的内容：足迹 / 收藏 / 离线下载 / 划线 —— 点行开对应弹层（清单操作在弹层内处理）
  $('#wodeContentGroup').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wact]');
    if (!b) return;
    const a = b.dataset.wact;
    if (a === 'count') { location.hash = '#count'; }
    else if (a === 'trail') { renderTrailSheet(); openCntSheet('trail', '足迹'); }
    else if (a === 'favs') { renderFavsSheet(); openCntSheet('favs', '我的收藏'); }
    else if (a === 'asklog') { $('#cntSheetBody').innerHTML = histSheetHtml(); openCntSheet('asklog', '我问莲宝的记录'); }
    else if (a === 'njlog') { renderCalendar(); openCntSheet('history', '念佛记录'); }
    else if (a === 'downloads') { renderDownloadsSheet(); openCntSheet('downloads', '离线下载'); }
    else if (a === 'myhl') {
      try { await ensureLibrary(); } catch { /* 离线时仍展示可解析的部分 */ }
      renderHlSheet(); openCntSheet('myhl', '我的划线');
    }
  });
  hydrateOfflineURLs();   // 启动即把已下载 blob 建成可用的 objectURL（离线亦可）

  // 听经台 / 有声书 / 系列
  $('#tingGroups').addEventListener('click', seriesCardClick);
  $('#shuGroups').addEventListener('click', seriesCardClick);
  function seriesCardClick(e) {
    const card = e.target.closest('.series-card');
    // 卡片是真链接（爬虫据此深入），点击仍走 hash 路由，不整页刷新
    if (card) { e.preventDefault(); location.hash = '#series/' + card.dataset.series; }
  }
  $('#epList').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    const s = catalog.series.find((x) => x.id === $('#epList').dataset.series);
    playEpisode(s, Number(li.dataset.idx));
  });
  $('#seriesResume').addEventListener('click', (e) => {
    const b = e.target.closest('[data-resume]');
    if (!b) return;
    const s = catalog.series.find((x) => x.id === $('#epList').dataset.series);
    if (!s) return;
    // 从头播放：第一集从 0 秒起（不沿用上回的进度）
    if (b.hasAttribute('data-from-start')) delLS('fy.p.' + s.episodes[0].key);
    playEpisode(s, Number(b.dataset.resume));
  });
  $('#epFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-epf]');
    if (!b) return;
    epFilter = b.dataset.epf;
    applyEpFilter();
  });

  // 文库
  $('#wkGrid').addEventListener('click', (e) => {
    const card = e.target.closest('.series-card');
    if (card) { e.preventDefault(); location.hash = '#wkseries/' + card.dataset.wk; }
  });
  $('#wcBooks').addEventListener('click', (e) => {
    if (e.target.closest('[data-wc-retry]')) { wcShelfDone = false; renderWcShelf(); }
  });
  $('#wcBookBody').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-wc]');
    if (li) location.hash = '#wc/' + li.dataset.wc;
  });
  $('#wkChapList').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (li) location.hash = '#read/' + li.dataset.read;
  });

  // 阅读器
  $('#btnReaderBack').addEventListener('click', () => { location.hash = reader.backHash; });
  $('#btnPrevChap').addEventListener('click', () => stepChapter(-1));
  $('#readerNextCard').addEventListener('click', (e) => {
    if (e.target.closest('[data-next-chap]')) stepChapter(1);
  });
  function stepChapter(d) {
    if (reader.wcItems) {
      const it = reader.wcItems[reader.idx + d];
      if (it) location.hash = '#wc/' + it.id;
      return;
    }
    if (!reader.chapters) return;
    const next = reader.chapters[reader.idx + d];
    if (next) location.hash = `#read/${reader.sid}/${next.n}`;
  }
  const openRdSet = () => { renderRdSetSheet(); openCntSheet('rdset', '阅读设置'); };
  $('#btnRdSet').addEventListener('click', openRdSet);
  $('#btnRdFootAa').addEventListener('click', openRdSet);
  // 右栏字号：与「我的 → 字号」同三档，只换阅读正文
  $('#rdRail').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rail-fs]');
    if (!b) return;
    setLS('fy.fs', b.dataset.railFs);
    applyReaderPrefs();
    updateRdFoot();
    $('#rdRail').querySelectorAll('[data-rail-fs]').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('#rdHead').addEventListener('click', (e) => {
    const b = e.target.closest('[data-listen-this]');
    if (!b) return;
    const [sid, idx] = b.dataset.listenThis.split('#');
    const s = catalog.series.find((x) => x.id === sid);
    if (s) playEpisode(s, Number(idx));
  });
  $('#btnChapList').addEventListener('click', () => {
    if (reader.wc) { location.hash = `#wcbook/${reader.wc.split('-')[0]}`; return; }
    if (!reader.chapters) return;
    renderChaptersSheet();
    openCntSheet('chapters', `《${reader.series}》篇目`);
  });

  // 沉浸阅读：轻触正文收起/恢复顶栏与底栏（避开链接按钮、选中文字与划线记号）
  $('#readerBody').addEventListener('click', (e) => {
    const mk = e.target.closest('mark.hl');
    if (mk) {
      // 点划线记号：确认后取消该条
      if (!window.confirm('取消这条划线？')) return;
      const p = [...$('#readerBody').children].indexOf(mk.parentElement);
      const s = Number(mk.dataset.hs);
      saveHls(reader.path, getHls(reader.path).filter((h) => !(h.p === p && h.s === s)));
      applyHighlights();
      return;
    }
    if (e.target.closest('a, button')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const zen = document.body.classList.toggle('rd-zen');
    if (zen && !localStorage.getItem('fy.zenTip')) {
      setLS('fy.zenTip', '1');
      toast('已进入沉浸阅读 · 轻触正文恢复');
    }
  });

  // 收藏本篇（书签）
  $('#btnBookmark').addEventListener('click', () => {
    if (!reader.bkSpec) return;
    const k = 'fy.bk.' + reader.bkSpec;
    if (localStorage.getItem(k)) { delLS(k); toast('已取消收藏'); }
    // 存不进就别报「已收藏」——那比不出声更误导
    else toast(setLS(k, '1') ? '已收藏 · 「我的」页可回看' : '未能收藏 · 本机存储不可写');
    updateBookmark();
  });

  // 朗读（文转音频）：开/停、暂停/继续
  $('#btnTtsToggle').addEventListener('click', () => { if (tts.on) ttsStop(); else ttsStart(); });
  $('#ttsStopBtn').addEventListener('click', () => ttsStop());
  $('#ttsPlay').addEventListener('click', () => {
    if (!tts.on || !tts.audio) return;
    if (tts.audio.paused) { tts.audio.play().catch(() => { /* 忽略 */ }); $('#ttsBar').classList.remove('paused'); }
    else { tts.audio.pause(); $('#ttsBar').classList.add('paused'); }
  });
  // 听经开播时让位（只留一路声音）
  // 讲经一起播，就把正在读的停下 —— 两个声音叠着，哪个都听不清。
  // 讲记朗读与问道回答朗读各有一套，两边都要收。
  audio.addEventListener('play', () => { if (tts.on) ttsStop(); if (isSpeaking()) stopSpeak(); });

  // 我的划线（我的页入口）；文库数据未就绪则先等一拍
  // 文库标题搜索：即时过滤全库篇目
  // 与听经搜索同一节奏防抖：这里每次按键要全量扫 241 篇再重写 innerHTML，
  // 而中文输入法组字期间 input 会连发十几次，不防抖等于每敲一个拼音字母就重排一次列表
  let wkSearchTimer = 0;
  $('#wkSearch').addEventListener('input', () => {
    clearTimeout(wkSearchTimer);
    wkSearchTimer = setTimeout(runWkSearch, 160);
  });
  function runWkSearch() {
    let q = $('#wkSearch').value.trim();
    const res = $('#wkSearchResults');
    const shelves = document.querySelectorAll('#wkHome .shelf, #wkHome .bloom-rule');
    if (!q || !library) {
      res.hidden = true;
      $('#wkGrid').hidden = false;
      $('#wkResume').hidden = false;
      shelves.forEach((x) => { x.hidden = false; });
      return;
    }
    shelves.forEach((x) => { x.hidden = true; });
    if (zhBack && zhTradOn()) q = zhConv(q, zhBack);   // 繁体输入转回简体匹配
    if (!allChapters) {
      allChapters = [];
      for (const s of library.series) for (const c of s.chapters) allChapters.push({ s, c });
    }
    // ts：蕅益大师文库的书名、章名是繁体，另存一份简体供搜索
    const hits = allChapters.filter(({ s, c }) =>
      [c.title, c.ts, s.title, s.ts].some((x) => x?.includes(q))).slice(0, 30);
    // 文钞篇名（目录已到才搜得着；没到就只搜讲记）
    const wcHits = WC.booksNow() ? WC.flatItems().filter((it) => it.title.includes(q)).slice(0, 30) : [];
    res.innerHTML = (hits.length || wcHits.length)
      ? hits.map(({ s, c }) =>
        `<li data-read="${s.id}/${c.n}">
          <span class="n">${s.lib === 'jl' && !c.juan ? '附' : c.n}</span>
          <span class="t"${cbOf(s) ? ' data-raw' : ''}>${esc(c.title)}<small>《${esc(s.title)}》</small></span>
          ${chapProgLabel(c)}</li>`).join('')
        + wcHits.map((it) =>
        `<li data-read="wc/${it.id}">
          <span class="n">钞</span>
          <span class="t">${esc(it.title)}<small>《${esc(it.book.name)}》</small></span>
          ${progLabelOf('wc/' + it.id)}</li>`).join('')
      : '<li class="wk-none"><span class="empty-art arch-bird" aria-hidden="true"></span>没有找到这一篇。可以只输入篇名里的两三个字。</li>';
    res.hidden = false;
    $('#wkGrid').hidden = true;
    $('#wkResume').hidden = true;
  }
  $('#wkSearchResults').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-read]');
    if (!li) return;
    const v = li.dataset.read;
    location.hash = v.startsWith('wc/') ? '#wc/' + v.slice(3) : '#read/' + v;
  });

  // 滑动翻篇：横扫快划切上/下一篇（避让屏幕边缘的系统手势与文字选择）
  let swipeStart = null;
  $('#readerBody').addEventListener('touchstart', (e) => {
    swipeStart = null;
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    if (t.clientX < 28 || t.clientX > innerWidth - 28) return;
    swipeStart = { x: t.clientX, y: t.clientY, t: Date.now() };
  }, { passive: true });
  $('#readerBody').addEventListener('touchend', (e) => {
    const st = swipeStart;
    swipeStart = null;
    if (!st || Date.now() - st.t > 550) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const dx = e.changedTouches[0].clientX - st.x;
    const dy = e.changedTouches[0].clientY - st.y;
    if (Math.abs(dx) < 72 || Math.abs(dx) < Math.abs(dy) * 2.2) return;
    stepChapter(dx < 0 ? 1 : -1);
  }, { passive: true });
  let scrollTimer = 0;
  const prefetched = new Set();
  function prefetchNext() {
    // 读至八成静默预取下一篇文本，翻篇零等待（经 SW 落入缓存，离线亦可读）
    const next = reader.chapters?.[reader.idx + 1];
    if (!next || prefetched.has(next.path)) return;
    prefetched.add(next.path);
    fetch('/text/' + next.path).catch(() => prefetched.delete(next.path));
  }
  function saveReadPos() {
    if (document.body.dataset.view !== 'reader' || !reader.path) return;
    const max = document.body.scrollHeight - innerHeight;
    if (max <= 200) return;
    const pct = Math.min(1, scrollY / max);
    // 段落锚点：顶栏下缘处的段落序号，恢复时不受字号/行距/设备影响
    const topLine = ($('.reader-bar').offsetHeight || 44) + 8;
    const kids = $('#readerBody').children;
    let p = 0;
    for (let i = 0; i < kids.length; i++) {
      if (kids[i].getBoundingClientRect().bottom > topLine) { p = i; break; }
    }
    setLS('fy.rp.' + reader.path,
      JSON.stringify({ p, pct: Math.round(pct * 1000) / 1000 }), true);
    if (pct > 0.8) prefetchNext();
  }
  window.addEventListener('scroll', () => {
    if (document.body.dataset.view !== 'reader' || !reader.path) return;
    const max = document.body.scrollHeight - innerHeight;
    // 阅读进度线即时走，进度记忆去抖存
    $('#readLine').style.width = `${max > 0 ? Math.min(100, (scrollY / max) * 100) : 0}%`;
    setReadPct(max > 0 ? Math.min(1, scrollY / max) : 0);
    $('#btnTop').hidden = scrollY < innerHeight * 1.5;   // 读深了才出现回顶按钮
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(saveReadPos, 400);
  }, { passive: true });
  $('#btnTop').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

  // 阅读器：点顶栏「n / 总数」弹本部篇目快切
  $('#readerPos').addEventListener('click', () => {
    if (!reader.chapters) return;
    renderChaptersSheet();
    openCntSheet('chapters', `《${reader.series}》篇目`);
  });

  // 佛号：循环曲目列表 → 点一条进全屏播放器（循环恭听）
  $('#fohaoGroups').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    const ol = li.closest('[data-fohao]');
    const s = ol && catalog.series.find((x) => x.id === ol.dataset.fohao);
    if (s) playEpisode(s, Number(li.dataset.idx));
  });

  /* 念佛计数器：补十声 · 撤销 · 重置
     （计一声的那一路已并到下面「整页皆是念珠」处统一收口，
       念珠自己不再单独绑 pointerdown —— 否则点珠会先由它计一声、
       再冒泡到页面上又计一声，一点两响。） */
  $('#btnTen').addEventListener('click', () => addNj(10));
  $('#btnUndo').addEventListener('click', () => undoNj());   // 不直接挂：事件对象会被当成 opts

  // 静念全屏：整屏皆是念珠，轻触任意处计一声（闭目、行走念佛不必找珠）
  /* ========== 浮层的键盘出入口 ==========
     全站十来个浮层原先只能用指针关：没有 Esc、焦点也不归还，
     键盘与读屏用户一旦进去就出不来（#hxOverlay 内更是一个可聚焦元素都没有）。
     这里统一补两件事，且都不改各浮层自己的关闭逻辑 ——
     能点关闭钮的就去点它（复用原有副作用），没有钮的才直接置 hidden。 */
  const OVERLAYS = [
    // 顺序即栈序，靠后的压在上面；Esc 关最上面那一个
    // name 供读屏播报浮层身份（role=dialog 的可及名称）
    { el: '#cmtSheet', x: '#cmtSheetX', name: '闻法留言' },
    { el: '#plListSheet', x: '#plListX', name: '本系列目录' },
    { el: '#cntSheet', x: '#cntSheetX', name: '念佛功课' },
    { el: '#aboutOverlay', x: '#btnAboutClose', name: '关于本站' },
    // 主题与语言改弹层后一直漏在此清单外，故这两个至今没有 Esc、焦点也不归还
    { el: '#themeOverlay', x: '#btnThemeClose', name: '主题' },
    { el: '#langOverlay', x: '#btnLangClose', name: '语言' },
    { el: '#chatRoom', x: '#chatRoomX', name: '莲友共修群' },
    { el: '#nameOverlay', x: '#nameCancel', name: '改法名' },
    { el: '#shareSheet', x: '#shareX', name: '分享 · 法布施' },
    { el: '#posterOverlay', x: '#posterClose', name: '分享海报' },
    { el: '#gdOverlay', name: '今日定课圆满' },
    { el: '#hxOverlay', name: '回向偈' },
  ];
  let lastFocus = null;
  // 浮层显隐由各处直接改 hidden，故用属性观察统一接管焦点存还，
  // 免得去改十几个打开点、漏掉哪个又成新的不一致
  const openSet = new Set();
  for (const o of OVERLAYS) {
    const el = $(o.el);
    if (!el) continue;
    markDialog(el, o.name);   // role=dialog + aria-modal + 可及名称
    new MutationObserver(() => {
      if (!el.hidden && !openSet.has(el)) {
        openSet.add(el);
        if (!lastFocus) lastFocus = document.activeElement;
        // 背景置 inert：只靠 aria-modal 时部分读屏仍会读到背后的页面
        setBackgroundInert(openSet);
        // 让焦点落进浮层，否则读屏还停在背后的页面上
        const first = el.querySelector('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])');
        if (first) first.focus({ preventScroll: true });
        else { el.setAttribute('tabindex', '-1'); el.focus({ preventScroll: true }); }
      } else if (el.hidden && openSet.has(el)) {
        openSet.delete(el);
        setBackgroundInert(openSet);   // 须先解 inert，否则来处还在 inert 里，聚不回去
        if (!openSet.size && lastFocus) { try { lastFocus.focus({ preventScroll: true }); } catch { /* 已移除 */ } lastFocus = null; }
      }
    }).observe(el, { attributes: true, attributeFilter: ['hidden'] });
  }
  // 最上层浮层：Esc 与 Tab 循环都只作用于它
  const topOverlay = () => {
    for (let i = OVERLAYS.length - 1; i >= 0; i--) {
      const el = $(OVERLAYS[i].el);
      if (el && !el.hidden) return { el, x: OVERLAYS[i].x && $(OVERLAYS[i].x) };
    }
    return null;
  };
  // 集数清单每行是 role=button 的 li：回车、空格同点一下（读屏与键盘用户才点得开）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const li = e.target.closest?.('.ep-list li[role="button"]');
    if (!li || e.target !== li) return;
    e.preventDefault();
    li.click();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { trapTab(e, topOverlay()?.el); return; }
    if (e.key !== 'Escape') return;
    const top = topOverlay();
    if (!top) return;
    if (top.x) top.x.click(); else top.el.hidden = true;   // 有关闭钮就复用它，副作用一并跑到
    e.preventDefault();
  });

  /* 计数页整页皆是念珠：轻触任意空处即计一声，闭目、行走皆可念。
     这原是「静念」全屏模式的做法，如今就是本页本身，省掉一次进出。
     沿用静念那几处斟酌过的细节：
       · pointerdown 即计，不等 click —— 念得快时那点延迟很显
       · 50ms 内的重复触点多半是衣料摩擦或手抖。念得再快一秒七八声，
         间隔也在 130ms 上下，这道闸挡不着正经念佛
       · 键盘（空格/回车）走 click 且 e.detail 为 0，不与指针重复计 */
  let tapLast = 0;
  const hallTap = (e) => {
    const now = Date.now();
    if (now - tapLast < 50) return;
    tapLast = now;
    // 点在念珠上就以念珠为宿主（它是 overflow:hidden 的圆，涟漪被裁成圆更好看），
    // 点在空处才落到整页
    const bead = $('#btnBead');
    spawnBeadRipple(e.target && bead.contains(e.target) ? bead : $('#view-count'), e);
    addNj(1);
  };
  // 页面上原有的控件（返回 / 功课 / 换功课 / 定课 / 补计 / 撤销）各司其职，不当作计数
  const tapExempt = (t) => !!(t.closest('.cnt-top, .cnt-practice, .cnt-goal, .nj-actions'));
  // 挂在 <main> 而不是本页节点上：本页撑满后，外面还剩 <main> 那一圈内边距，
  // 落在那儿的触点本页收不到，而闭目念佛时手正是会落在边上。
  $('main').addEventListener('pointerdown', (e) => {
    if (document.body.dataset.view !== 'count') return;
    if (!e.isPrimary || tapExempt(e.target)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    hallTap(e);
  });
  // 大念珠仍是键盘与读屏的入口（它带 aria-label），指针那一路已被上面接走
  $('#btnBead').addEventListener('click', (e) => { if (e.detail === 0) hallTap(e); });
  $('#btnBeadBig').addEventListener('click', (e) => { if (e.detail === 0) hallTap(e); });

  /* 入念之后顶栏底栏淡去且不可点，那两条带子便成了死区。
     落在上面的触点在这里接住：唤回杂物，但不跳转 ——
     想走的人再按一下就是了，而闭目念佛时手掌扫过底边不会把人带走。 */
  document.addEventListener('pointerdown', (e) => {
    if (!document.body.hasAttribute('data-nianfo')) return;
    if (e.target?.closest?.('main')) return;   // 页内的触点归上面那路计数
    leaveNianfo();
  }, true);

  // 功课中心（管理 / 定课 / 历史 / 回向 / 器物开关）+ 主屏快捷入口
  $('#btnHub').addEventListener('click', () => { renderHubSheet(); openCntSheet('hub', '功课'); });
  $('#btnPractice').addEventListener('click', () => { renderPracticeSheet(); openCntSheet('practice', '功课管理'); });
  $('#btnGoal').addEventListener('click', () => { renderGoalSheet(); openCntSheet('goal', '每日定课'); });

  // 弹层：关闭（× 或点遮罩）
  $('#cntSheetX').addEventListener('click', closeCntSheet);
  $('#cntSheet').addEventListener('click', (e) => { if (e.target === $('#cntSheet')) closeCntSheet(); });

  // 弹层内容：按当前 mode 分派（单一委托，避免重复开弹层堆积监听器）
  $('#cntSheetBody').addEventListener('click', (e) => {
    if (cntSheetMode === 'practice') {
      const del = e.target.closest('[data-del]');
      if (del) {
        if (window.confirm('删除此功课？已计声数仍保留在累计中。')) {
          nj.items = nj.items.filter((x) => x.id !== del.dataset.del);
          if (nj.cur === del.dataset.del) nj.cur = 'amtf6';
          saveNj(); renderPracticeSheet(); renderCount();
        }
        return;
      }
      if (e.target.closest('[data-add]')) {
        const name = (window.prompt('功课名称（如：心经、大悲咒、观音圣号）') || '').trim().slice(0, 12);
        if (!name) return;
        let it = nj.items.find((x) => x.name === name);
        if (!it) { it = { id: 'c' + Date.now().toString(36), name }; nj.items.push(it); }
        nj.cur = it.id; saveNj(); closeCntSheet(); renderCount();
        return;
      }
      const row = e.target.closest('[data-item]');
      if (!row) return;
      nj.cur = row.dataset.item; saveNj(); closeCntSheet(); renderCount();
    } else if (cntSheetMode === 'goal') {
      if (e.target.closest('[data-custom]')) {
        const v = parseInt(window.prompt('每日定课声数（如 300）') || '', 10);
        if (v > 0) { nj.goal = v; saveNj(); closeCntSheet(); renderCount(); }
        return;
      }
      const b = e.target.closest('[data-goal]');
      if (!b) return;
      nj.goal = Number(b.dataset.goal); saveNj(); closeCntSheet(); renderCount();
    } else if (cntSheetMode === 'history') {
      const nav = e.target.closest('[data-cal]');
      if (nav && calYM) {
        calYM.m += Number(nav.dataset.cal);
        if (calYM.m < 1) { calYM.m = 12; calYM.y--; }
        if (calYM.m > 12) { calYM.m = 1; calYM.y++; }
        renderCalendar();
      }
      if (e.target.closest('[data-hub="reset"]')) njResetToday();
    } else if (cntSheetMode === 'backup') {
      const b = e.target.closest('[data-bk]');
      if (!b) return;
      const msg = (s) => { const el = $('#bkMsg'); if (el) el.textContent = s; };
      if (b.dataset.bk === 'copy') {
        copyText(backupText()).then((ok) =>
          msg(ok ? '已复制备份码 · 可存入备忘录，或发给自己保存' : '复制失败，请改用下载方式'));
      } else if (b.dataset.bk === 'file') {
        const p = bjParts(nowMs());
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([backupText()], { type: 'text/plain' }));
        a.download = `佛乐备份-${p.y}${String(p.mo).padStart(2, '0')}${String(p.d).padStart(2, '0')}.txt`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        msg('已开始下载备份文件');
      } else {
        const code = (window.prompt('粘贴备份码（FY1. 开头）') || '').trim();
        if (!code) return;
        if (!code.startsWith('FY1.')) { msg('备份码无效，应以 FY1. 开头'); return; }
        if (!window.confirm('导入将覆盖本机现有的计数与进度记录，确定恢复？')) return;
        try {
          const { ok, total } = restoreBackup(code);
          if (!ok) { msg('本机存储不可写，未能恢复 · 请检查浏览器存储设置'); return; }
          msg(ok === total
            ? `已恢复 ${ok} 项数据，即将刷新 …`
            : `仅恢复 ${ok} / ${total} 项，本机存储可能已满，即将刷新 …`);
          setTimeout(() => location.reload(), ok === total ? 900 : 2200);
        } catch { msg('备份码无效或不完整，请重新复制'); }
      }
    } else if (cntSheetMode === 'chapters') {
      const li = e.target.closest('li[data-jump]');
      if (!li) return;
      closeCntSheet();
      location.hash = '#read/' + li.dataset.jump;
    } else if (cntSheetMode === 'rdset') {
      const b = e.target.closest('[data-rs]');
      if (!b) return;
      const [k, v] = b.dataset.rs.split(':');
      setLS('fy.' + k, v);
      applyReaderPrefs();
      renderRdSetSheet();
      updateRdFoot();
    } else if (cntSheetMode === 'storage') {
      if (e.target.closest('[data-offline-clear]')) {
        if (!window.confirm('清空全部离线音频？已下载的集将需要重新下载。')) return;
        clearAllOffline().then(() => { renderStorageSheet(); refreshDownloadsUI(); updateDownloadBtn(); toast('已清空离线音频'); });
        return;
      }
      if (!e.target.closest('[data-st-clear]')) return;
      if (!window.confirm('清空全部缓存并刷新页面？\n念佛计数、阅读进度、收藏不受影响。')) return;
      caches.keys()
        .then((ks) => Promise.all(ks.map((k) => caches.delete(k))))
        .then(() => location.reload());
    } else if (cntSheetMode === 'cite') {
      const st = e.target.closest('[data-cite-step]');
      if (st) { $('#cntSheetBody').innerHTML = stepCite(Number(st.dataset.citeStep)); fillCite(); return; }
      const one = e.target.closest('[data-share-one]');
      if (one) { showAskShare(one, citeMsg()); return; }
      const b = e.target.closest('[data-cite-open]');
      if (!b) return;
      closeCntSheet();
      pendingReaderBack = '#wenda';
      oyQuote = b.dataset.citeA || '';   // 打开后滚到所引的那一段
      location.hash = pathToHash(b.dataset.citeOpen);
    } else if (cntSheetMode === 'basis') {
      const b = e.target.closest('[data-basis]');
      if (!b) return;
      setAskBasis(b.dataset.basis);
      closeCntSheet();
      if (!isAsking()) newThreadIfEmpty();
    } else if (cntSheetMode === 'askshare') {
      const w = e.target.closest('[data-share-what]');
      if (w) { $('#cntSheetBody').innerHTML = setAskShare(w.dataset.shareWhat); fillAskShare(); return; }
      if (e.target.closest('[data-share-save]')) saveAskShare(false);
      else if (e.target.closest('[data-share-send]')) saveAskShare(true);
    } else if (cntSheetMode === 'asklog') {
      // 往问：点一段接着看；清空是这里唯一的破坏性操作，问一句
      const ld = e.target.closest('[data-load-thread]');
      if (ld) { closeCntSheet(); openThread(ld.dataset.loadThread); return; }
      if (!e.target.closest('[data-clear-threads]')) return;
      if (!window.confirm('清空全部往问？此操作不可恢复。')) return;
      clearThreads();
      closeCntSheet();
    } else if (cntSheetMode === 'myhl') {
      const b = e.target.closest('[data-hl-open]');
      if (!b) return;
      closeCntSheet();
      const target = pathToHash(b.dataset.hlOpen);
      if (location.hash === target) scrollToPara(Number(b.dataset.hlP));   // 已在本篇：直接定位
      else {
        pendingHlTarget = { path: b.dataset.hlOpen, p: Number(b.dataset.hlP) };
        location.hash = target;
      }
    } else if (cntSheetMode === 'hub') {
      const tg = e.target.closest('[data-hubtg]');
      if (tg) {
        // 器物开关：缺省一律走 hubSwitchOn（三项都默认开），不在这里另写一套
        const key = tg.dataset.hubtg;
        const on = hubSwitchOn(key);
        setLS(key, on ? '0' : '1');
        if (key === 'fy.muyu' && !on) playMuyu();          // 刚开：先响一记，让人听见开的是什么
        if (key === 'fy.wake') { if (on) releaseWake(); else requestWake(); }
        renderHubSheet();
        return;
      }
      const nav = e.target.closest('[data-hub]');
      if (!nav) return;
      if (nav.dataset.hub === 'history') {
        const p = bjParts(nowMs());
        calYM = { y: p.y, m: p.mo };
        renderCalendar(); openCntSheet('history', '念佛历史');
      } else if (nav.dataset.hub === 'lian') {
        renderLianSheet(); openCntSheet('lian', '莲号 · 功课同步');
      } else if (nav.dataset.hub === 'huixiang') {
        closeCntSheet();
        openHuixiang();
      }
    } else if (cntSheetMode === 'lian') {
      const b = e.target.closest('[data-lian]');
      if (!b) return;
      const act = b.dataset.lian;
      const msg = (s) => { const el = $('#lianMsg'); if (el) el.textContent = s; };

      if (act === 'claim') { $('#lianForm').hidden = false; $('#lianIn').focus(); return; }

      if (act === 'open') {
        b.disabled = true; b.textContent = '开 号 中 …';
        syncOpen(devId())
          .then((r) => showLianCard(r.lian, r.pass, '莲号已开'))
          .catch((err) => { b.disabled = false; b.textContent = '开 一 枚 莲 号'; msg(err.message || '开号未成'); });
        return;
      }
      if (act === 'do-claim') {
        const l = ($('#lianIn').value || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
        const p = ($('#passIn').value || '').replace(/\D/g, '');
        if (l.length !== 8 || p.length !== 6) { msg('莲号八位，护念码六位数字'); return; }
        b.disabled = true; msg('认回中 …');
        syncClaim(l, p).then(() => {
          loadNj(); renderCount(); renderWode();
          renderLianSheet();
          toast('功课已认回');
        }).catch((err) => { b.disabled = false; msg(err.message || '认回未成'); });
        return;
      }
      if (act === 'copy') {
        copyText(`佛乐 · 莲号 ${fmtLian(b.dataset.l)}　护念码 ${b.dataset.p}`)
          .then((ok) => toast(ok ? '已复制 · 请存到稳妥处' : '复制未成，请手抄'));
        return;
      }
      if (act === 'done') { $('#cntSheetTitle').textContent = '莲号 · 功课同步'; renderLianSheet(); return; }
      if (act === 'sync') {
        msg('同步中 …');
        syncRun({ now: true }).then((ok) => {
          loadNj(); renderCount(); renderWode();
          msg(ok ? '已同步' : (syncLastError() || '同步未成'));
        });
        return;
      }
      if (act === 'repass') {
        const p = (window.prompt('请先报出现用的护念码（六位数字）') || '').replace(/\D/g, '');
        if (p.length !== 6) return;
        syncRepass(syncAccount().lian, p)
          .then((r) => showLianCard(r.lian, r.pass, '护念码已换'))
          .catch((err) => msg(err.message || '未能更换'));
        return;
      }
      if (act === 'unlink') {
        if (!window.confirm('在本机解除莲号？\n云端功课与本机记录都不删，随时可以再认回。')) return;
        syncUnlink(); renderLianSheet(); toast('已在本机解除');
      }
    } else if (cntSheetMode === 'trail') {
      // 足迹：续听（按钮）/ 续读（锚点）—— 均关闭弹层
      if (e.target.closest('[data-resume-listen]')) { closeCntSheet(); resumeListen(); }
      else if (e.target.closest('a[href^="#"]')) closeCntSheet();   // 续读锚点自然跳转
    } else if (cntSheetMode === 'favs') {
      const del = e.target.closest('[data-unfav]');
      if (del) { delLS('fy.fav.' + del.dataset.unfav); updateFav(); renderFavsSheet(); renderWode(); return; }
      const unbk = e.target.closest('[data-unbk]');
      if (unbk) { delLS('fy.bk.' + unbk.dataset.unbk); renderFavsSheet(); renderWode(); return; }
      const unfy = e.target.closest('[data-unfayu]');
      if (unfy) { const x = fayuFavs()[Number(unfy.dataset.unfayu)]; if (x) removeFayuFav(x.t, setLS); renderFavsSheet(); renderWode(); renderFayu(); return; }
      const fyh = e.target.closest('li[data-fyh]');
      if (fyh) { if (fyh.dataset.fyh) { closeCntSheet(); location.hash = fyh.dataset.fyh; } return; }
      const bkr = e.target.closest('li[data-bkr]');
      if (bkr) { closeCntSheet(); const v = bkr.dataset.bkr; location.hash = v.startsWith('wc/') ? '#wc/' + v.slice(3) : '#read/' + v; return; }
      const li = e.target.closest('li[data-fs]');
      if (!li) return;
      const s = catalog.series.find((x) => x.id === li.dataset.fs);
      if (s) { closeCntSheet(); playEpisode(s, Number(li.dataset.fi)); }
    } else if (cntSheetMode === 'downloads') {
      const del = e.target.closest('[data-dldel]');
      if (del) { removeOffline(del.dataset.dldel).then(() => { renderDownloadsSheet(); renderWode(); updateDownloadBtn(); toast('已删除离线文件'); }); return; }
      const li = e.target.closest('li[data-dlplay]');
      if (!li) return;
      const s = catalog.series.find((x) => x.id === li.dataset.dlsid);
      if (!s) { toast('该系列已更新，请重新下载'); return; }
      const i = s.episodes.findIndex((x) => x.key === li.dataset.dlplay);
      if (i >= 0) { closeCntSheet(); playEpisode(s, i); }
    }
  });

  // 回向偈（入口在功课中心）：轻触任意处返回，唯独分享键不算
  $('#hxOverlay').addEventListener('click', (e) => {
    if (!e.target.closest('#btnHxShare')) $('#hxOverlay').hidden = true;
  });
  $('#btnHxShare').addEventListener('click', () => {
    sharePayload = countShare();
    openPoster(makeCountPoster, posterPayload(sharePayload));
  });

  // 定课圆满层：轻触返回，或转入回向
  $('#gdOverlay').addEventListener('click', (e) => {
    if (!e.target.closest('#btnGdHx')) $('#gdOverlay').hidden = true;
  });
  $('#btnGdHx').addEventListener('click', () => {
    $('#gdOverlay').hidden = true;
    openHuixiang();
  });

  // 备份与迁移（我的）
  $('#btnBackup').addEventListener('click', () => { renderBackupSheet(); openCntSheet('backup', '备份与迁移'); });

  // 存储与缓存（我的）
  $('#btnStorage').addEventListener('click', () => { openCntSheet('storage', '存储与缓存'); renderStorageSheet(); });

  // 播放器「目录」抽屉：不离开播放器快速切集；「前往系列页」保留旧跳转
  $('#btnPlaylist').addEventListener('click', openPlList);
  $('#plListX').addEventListener('click', () => { $('#plListSheet').hidden = true; });
  $('#plListSheet').addEventListener('click', (e) => { if (e.target === $('#plListSheet')) $('#plListSheet').hidden = true; });
  $('#plListEps').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-pi]');
    if (!li || !od) return;
    const i = Number(li.dataset.pi);
    if (i === od.idx) return;
    saveProgress();
    od.idx = i;
    startOd();
  });
  $('#plListGo').addEventListener('click', () => {
    $('#plListSheet').hidden = true;
    if (od && od.seriesId) { setMiniExpanded(false); location.hash = '#series/' + od.seriesId; }
  });

  // 分享（法布施）：播放器与阅读器入口 + 分享抽屉
  $('#btnShare').addEventListener('click', () => openShare(playerShare()));
  $('#btnReaderShare').addEventListener('click', () => openShare(readerShare()));
  $('#btnLiveShare').addEventListener('click', () => openShare(liveShare()));

  // 莲友共修群（独立模块，#qun 路由）：直播「留言」入口、返回、新消息浮标
  $('#btnLiveChat').addEventListener('click', () => { location.hash = '#qun'; });
  $('#chatRoomX').addEventListener('click', () => { location.hash = chatBackHash || '#home'; });
  $('#crShare').addEventListener('click', () => openShare(chatShare()));   // 头部「…」分享共修群
  $('#crJump').addEventListener('click', () => { scrollChatBottom(); hideChatJump(); });
  $('#cmtText').addEventListener('input', updateCmtCount);

  // 改法名弹层：保存 / 取消 / 回车 / 点遮罩关
  $('#nameSave').addEventListener('click', saveDharma);
  $('#nameCancel').addEventListener('click', () => { $('#nameOverlay').hidden = true; });
  $('#nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveDharma(); } });
  $('#nameOverlay').addEventListener('click', (e) => { if (e.target === $('#nameOverlay')) $('#nameOverlay').hidden = true; });

  // 分享法布施：阅读器内选中经文（上限 800 字），浮标一点生成长图
  let quoteText = '';
  let selT = 0;
  document.addEventListener('selectionchange', () => {
    clearTimeout(selT);
    selT = setTimeout(() => {
      const chip = $('#quoteChip');
      const sel = window.getSelection();
      const inReader = document.body.dataset.view === 'reader'
        && sel && !sel.isCollapsed && sel.rangeCount
        && $('#readerBody').contains(sel.anchorNode);
      // 保留段落换行，只压平段内多余空白
      const text = inReader
        ? sel.toString().replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
        : '';
      if (text.length < 6) { chip.hidden = true; return; }
      quoteText = trimQuote(text, 800);
      $('#chipShare').textContent = `❝ 分享 · ${quoteText.length} 字`;
      const r = sel.getRangeAt(0).getBoundingClientRect();
      chip.hidden = false;
      const w = chip.offsetWidth || 190;
      chip.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2))}px`;
      chip.style.top = `${Math.max(12, Math.min(innerHeight - 64, r.bottom + 14))}px`;
    }, 220);
  });
  $('#chipHl').addEventListener('click', addHighlight);
  $('#chipShare').addEventListener('click', () => {
    $('#quoteChip').hidden = true;
    const base = readerShare();
    if (!base || !quoteText) return;
    sharePayload = { ...base, quote: quoteText };
    openPoster(makeQuotePoster, posterPayload(sharePayload));
    window.getSelection()?.removeAllRanges();
  });
  $('#shareX').addEventListener('click', () => { $('#shareSheet').hidden = true; });
  $('#shareSheet').addEventListener('click', (e) => { if (e.target === $('#shareSheet')) $('#shareSheet').hidden = true; });
  $('#shareSys').addEventListener('click', () => {
    const p = sharePayload;
    if (p) navigator.share({ title: p.title, text: `${p.text}\n`, url: p.url }).catch(() => { /* 用户取消 */ });
  });
  $('#shareCopy').addEventListener('click', async () => {
    const p = sharePayload;
    if (!p) return;
    const ok = await copyText(`${p.text}\n${p.url}`);
    $('#shareMsg').textContent = ok ? '已复制 · 粘贴给莲友即可' : '复制失败，请手动复制链接';
  });
  $('#sharePoster').addEventListener('click', () => {
    if (!sharePayload) return;
    // 直播分享走专版海报（带当下播放内容与进度），其余走通用版
    const pp = posterPayload(sharePayload);
    openPoster(pp.kind === 'live' ? makeLivePoster : makePoster, pp);
  });
  const closePoster = () => {
    $('#posterOverlay').hidden = true;
    $('#posterImg').removeAttribute('src');
    revokePoster();
    resetPoster();      // 作废在途回调，免得它给已关闭的预览挂上 src 又钉住一个 blob
  };
  $('#posterClose').addEventListener('click', closePoster);
  // 海报尺寸：9:16（朋友圈、小红书竖图）/ 4:5 / 1:1
  $('#posterSizes').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ratio]');
    if (b) setPosterRatio(b.dataset.ratio);
  });
  $('#posterStyles').addEventListener('click', (e) => {
    const b = e.target.closest('[data-style]');
    if (b && !b.disabled) setPosterStyle(b.dataset.style);
  });
  $('#posterOverlay').addEventListener('click', (e) => { if (e.target === $('#posterOverlay')) closePoster(); });
  // 分享至社交软件：走系统分享面板（微信等均在其中）；不支持的环境按钮不显示
  $('#posterShare').addEventListener('click', () => {
    posterToBlob((blob) => {
      if (!blob) { toast('海报生成失败 · 请缩短所选文字再试'); return; }
      const file = new File([blob], 'foyue-share.png', { type: 'image/png' });
      navigator.share({ files: [file] }).catch(() => { /* 用户取消 */ });
    });
  });
  $('#posterSave').addEventListener('click', () => {
    posterToBlob((blob) => {
      if (!blob) { toast('海报生成失败 · 请缩短所选文字再试'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'foyue-share.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    });
  });

  // 外观设置
  // 主题：行式条目 → 弹层选择，与语言同一套路。
  const openTheme = () => {
    $('#themeOverlay').querySelector('.sheet-title').textContent = '主题';
    $('#themeOverlay').setAttribute('aria-label', '主题');
    const cur = themePref();
    $('#themeList').innerHTML = THEMES.map((x) => `<button class="sheet-row${x.id === cur ? ' on' : ''}" data-theme="${x.id}"><span class="pr-main"><span>${x.name}</span><small class="pr-stat">${x.desc}</small></span>${
      x.id === cur ? '<span class="sheet-tick">✓</span>' : ''}</button>`).join('');
    $('#themeOverlay').hidden = false;
  };
  const closeTheme = () => { $('#themeOverlay').hidden = true; };
  $('#btnTheme').addEventListener('click', openTheme);
  // 字号与时间显示：也用主题弹层（同一个壳，换标题与选项）
  const openPick = (title, list, cur, attr) => {
    $('#themeOverlay').querySelector('.sheet-title').textContent = title;
    $('#themeOverlay').setAttribute('aria-label', title);   // 同一个壳换了标题，读屏名称也要跟着换
    $('#themeList').innerHTML = list.map((x) => `<button class="sheet-row${x.id === cur ? ' on' : ''}" data-${attr}="${x.id}"><span class="pr-main"><span>${x.name}</span>${x.desc ? `<small class="pr-stat">${x.desc}</small>` : ''}</span>${
      x.id === cur ? '<span class="sheet-tick">✓</span>' : ''}</button>`).join('');
    $('#themeOverlay').hidden = false;
  };
  $('#btnFontSize').addEventListener('click', () => openPick('字号', UI_FS.map((f) => ({ ...f, desc: `正文 ${f.reader} 像素` })), uiFs().id, 'fz'));
  $('#btnTimeShow').addEventListener('click', () => openPick('时间显示', TIME_SHOW, timeShow(), 'ts'));
  $('#btnThemeClose').addEventListener('click', closeTheme);
  $('#themeOverlay').addEventListener('click', (e) => {
    if (e.target === $('#themeOverlay')) closeTheme();   // 点遮罩关闭，点内容不关
  });
  $('#themeList').addEventListener('click', (e) => {
    const fz = e.target.closest('button[data-fz]');
    if (fz) {
      closeTheme();
      setLS('fy.uifs', fz.dataset.fz);
      setLS('fy.fs', String(uiFs().reader));   // 阅读正文跟着换一档
      applyUiFs();
      applyReaderPrefs();
      toast(`字号：${uiFs().name}`);
      return;
    }
    const ts = e.target.closest('button[data-ts]');
    if (ts) {
      closeTheme();
      setLS('fy.timeshow', ts.dataset.ts);
      $('#timeShowVal').textContent = TIME_SHOW.find((x) => x.id === timeShow()).name;
      greetKey = '';
      if (liveItem) { const { item, next } = station.liveAt(stationNow(), 3); renderLive(item, next); }
      return;
    }
    const b = e.target.closest('button[data-theme]');
    if (!b) return;
    closeTheme();
    setLS('fy.theme', b.dataset.theme);
    applyThemePref();
  });

  // 语言：行式条目 → 弹层选择。选项按 LANGS 现铺，日后加语种不必动这里。
  const openLang = () => {
    const cur = getLang();
    $('#langList').innerHTML = LANGS.map((x) => `<button class="sheet-row${x.id === cur ? ' on' : ''}" data-lang="${x.id}"><span>${x.name}</span>${
      x.id === cur ? '<span class="sheet-tick">✓</span>' : ''}</button>`).join('');
    $('#langOverlay').hidden = false;
  };
  const closeLang = () => { $('#langOverlay').hidden = true; };
  $('#btnLang').addEventListener('click', openLang);
  $('#btnLangClose').addEventListener('click', closeLang);
  $('#langOverlay').addEventListener('click', (e) => {
    if (e.target === $('#langOverlay')) closeLang();   // 点遮罩关闭，点内容不关
  });
  $('#langList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lang]');
    if (!b) return;
    closeLang();
    const cur = getLang();
    const next = b.dataset.lang;
    if (next === cur) return;
    setLS('fy.lang', next);
    setLS('fy.zh', next === 't' ? 't' : 's');   // 兼容旧键
    applyLangRow(next);
    // 从简体出发可就地转换；其余切换（如繁→英）重载后按偏好初始化最可靠
    if (cur === 's' && next === 't') { setZhTrad(true); return; }
    if (cur === 's' && (next === 'en' || next === 'ja')) { initI18n(next); return; }
    location.reload();
  });

  // 关于本站弹窗
  $('#btnAbout').addEventListener('click', () => { $('#aboutOverlay').hidden = false; });
  $('#btnAboutClose').addEventListener('click', () => { $('#aboutOverlay').hidden = true; });
  $('#aboutOverlay').addEventListener('click', (e) => {
    if (e.target === $('#aboutOverlay')) $('#aboutOverlay').hidden = true;   // 点遮罩关闭，点内容不关
  });

  // 问法：独占整屏的请益堂（流式中发送键＝停止）
  $('#askSend').addEventListener('click', () => {
    if (isAsking()) { abortAsk(); return; }
    askFromBox();
  });
  $('#askText').addEventListener('keydown', (e) => {
    // 拼音选字时的 Enter 是「就用这几个字」，不是发问。Safari 先报选字结束、再报这个键，
    // 那时 isComposing 已是 false，只剩 keyCode 229 认得出来。
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); askFromBox(); }
  });
  // 随字数长高。原先 rows=1 死守一行，问句稍长就只看得见最后一行，
  // 写到一半回看不了自己写了什么 —— 打字慢的人尤其难受。
  // 上限只写在 CSS（.ask-composer textarea 的 max-height），此处不复述那个数字。
  $('#askText').addEventListener('input', onAskInput);
  $('#askBack').addEventListener('click', () => { location.hash = askBackHash; });
  // 依据四选一：输入框上方写着全名，点开抽屉选（ask.js 的 basisSheetHtml）
  $('#askBasisBtn').addEventListener('click', () => {
    $('#cntSheetBody').innerHTML = basisSheetHtml();
    openCntSheet('basis', '依哪一家的原文作答');
  });
  syncBasisUI();
  initMic();
  initDraft();
  // 莲宝页在手机上留着底栏：量出底栏实际高度（含安全区），让莲宝页底边停在底栏上方
  const navEl = document.querySelector('.bottom-nav');
  const setNavH = () => document.documentElement.style.setProperty('--nav-h', `${navEl.offsetHeight}px`);
  if (navEl) { setNavH(); if ('ResizeObserver' in window) new ResizeObserver(setNavH).observe(navEl); }
  $('#askNew').addEventListener('click', newThread);
  $('#askHist').addEventListener('click', () => {
    $('#cntSheetBody').innerHTML = histSheetHtml();
    openCntSheet('asklog', '往问');
  });
  // 会话面内一切可点之物走一个委托：空态引导、出处、重试、操作行、桌面右栏
  $('#view-wenda').addEventListener('click', (e) => {
    const t = e.target;
    // 引用角标 / 出处卡 / 看原文 → 出处抽屉（不打断对话）
    const c = t.closest('[data-cites]');
    if (c) {
      const h = openCite(c);
      if (!h) return;
      $('#cntSheetBody').innerHTML = h;
      openCntSheet('cite', '出处');
      fillCite();
      return;
    }
    if (t.closest('[data-more-q]')) { moreStarters(); return; }
    const q = t.closest('[data-q]');
    if (q) { sendQuestion(q.dataset.q); return; }
    const ld = t.closest('[data-load-thread]');
    if (ld) { openThread(ld.dataset.loadThread); return; }
    if (t.closest('[data-hist]')) { $('#askHist').click(); return; }
    const more = t.closest('[data-more]');
    if (more) {
      more.closest('.srcs').classList.add('all');
      more.remove();
      return;
    }
    if (t.closest('[data-refocus]')) { $('#askText').focus(); return; }
    if (t.closest('[data-browse]')) { location.hash = '#wenku'; return; }
    const rt = t.closest('[data-retry]');
    if (rt?.dataset.rebasis) setAskBasis(rt.dataset.rebasis);   // 「换一家文库问」
    if (rt) { retryExchange(rt.closest('.ex'), rt.dataset.retry); return; }
    const act = t.closest('[data-ans-copy],[data-ans-share],[data-share-one],[data-ans-speak],[data-ans-fb]');
    if (!act) return;
    const mi = Number(act.closest('.ex')?.dataset.mi);
    const m = chatMsg(mi);
    if (!m) return;
    const qText = chatMsg(mi - 1)?.content || '';
    const clean = speakable(m.content);
    if (act.hasAttribute('data-ans-copy')) {
      copyText(`问：${qText}\n\n${clean}\n\n—— 佛乐 · 问莲宝 ${location.origin}/#wenda`)
        .then((ok) => toast(ok ? '已复制' : '复制失败'));
    } else if (act.hasAttribute('data-ans-speak')) {
      // 讲经与朗读不能同时响：起朗读先把正在播的停下，由这里协调（audio 归 app.js 管）
      if (!isSpeaking() && !audio.paused) audio.pause();
      speakAnswer(m.content, act);
    } else if (act.dataset.ansFb) {
      const vote = act.dataset.ansFb;
      const row = act.closest('.ans-fb');
      row.querySelectorAll('[data-ans-fb]').forEach((b) => b.classList.remove('on'));
      act.classList.add('on');
      // 反馈是顺手一点的事，不该等网络：先给回执，后台送
      toast(vote === 'up' ? '谢谢，已记下' : '已记下，我们据此改进检索');
      fetch('/api/askfb', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dev: devId(), vote, q: qText, a: m.content, verify: m.verify || null }),
      }).catch(() => { /* 送不到就算了，不回头打扰用户 */ });
    } else {
      showAskShare(act, m);
    }
  });

  // 迷你播放条：两态 / 关闭 / 标题回系列
  $('#btnMiniToggle').addEventListener('click', () =>
    setMiniExpanded($('#mini').classList.contains('collapsed')));
  $('#btnPlayerDown').addEventListener('click', () => setMiniExpanded(false));
  $('#miniTitles').addEventListener('click', () => setMiniExpanded(true));
  $('#miniArt').addEventListener('click', () => setMiniExpanded(true));
  $('#btnPrevEp').addEventListener('click', () => stepEpisode(-1));
  $('#btnNextEp').addEventListener('click', () => stepEpisode(1));

  // 播放模式：单键轮换 列表循环 → 单曲循环 → 随机播放
  function applyPlayMode() {
    const b = $('#btnPlayMode');
    if (!b) return;
    b.classList.remove('m-list', 'm-one', 'm-shuffle');
    b.classList.add(playMode === 'one' ? 'm-one' : playMode === 'shuffle' ? 'm-shuffle' : 'm-list');
    const name = playMode === 'one' ? '单曲循环' : playMode === 'shuffle' ? '随机播放' : '列表循环';
    b.setAttribute('aria-label', '播放模式：' + name);
  }
  applyPlayMode();
  $('#btnPlayMode').addEventListener('click', () => {
    playMode = playMode === 'list' ? 'one' : playMode === 'one' ? 'shuffle' : 'list';
    setLS('foyue_playmode_v1', playMode);
    applyPlayMode();
    toast(playMode === 'one' ? '单曲循环' : playMode === 'shuffle' ? '随机播放' : '列表循环');
  });

  // 随喜 / 按集闻法留言（D1 后台）
  $('#btnLike').addEventListener('click', toggleLike);
  $('#btnComment').addEventListener('click', openCmtSheet);
  $('#cmtSheetSend').addEventListener('click', sendEpCmt);
  $('#cmtSheetInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendEpCmt(); } });
  $('#cmtSheetName').addEventListener('click', renameDharma);
  $('#cmtSheetX').addEventListener('click', () => { $('#cmtSheet').hidden = true; });
  $('#cmtSheet').addEventListener('click', (e) => { if (e.target === $('#cmtSheet')) $('#cmtSheet').hidden = true; });

  // 下载本集 → App 内离线缓存（IndexedDB）；再点可删除。「我的 · 已下载」可离线恭听
  $('#btnDownload').addEventListener('click', () => {
    if (!(mode === 'od' && od && od.list[od.idx])) { toast('请先选择要下载的音频'); return; }
    const key = od.list[od.idx].key;
    if (offlineDownloading.has(key)) { toast('正在下载 …'); return; }
    if (offlineHas(key)) {
      if (window.confirm('本集已离线下载。删除离线文件？')) {
        removeOffline(key).then(() => { updateDownloadBtn(); refreshDownloadsUI(); toast('已删除离线文件'); });
      }
      return;
    }
    downloadOffline(od, od.idx);
  });
  $('#btnFav').addEventListener('click', toggleFav);
  const togglePlay = () => {
    if (audio.paused) audio.play().catch(() => {}); else audio.pause();
  };
  $('#btnMiniPlay').addEventListener('click', togglePlay);
  $('#btnMiniPlaySm').addEventListener('click', togglePlay);
  $('#mini .dock').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dk]');
    if (b && !b.disabled) { $('#' + b.dataset.dk).click(); syncDock(); }
  });
  $('#btnBack15').addEventListener('click', () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
  $('#btnFwd15').addEventListener('click', () => { audio.currentTime = audio.currentTime + 15; });
  $('#btnRate').addEventListener('click', () => {
    const next = RATES[(RATES.indexOf(currentRate()) + 1) % RATES.length];
    setLS('fy.rate', String(next));
    audio.playbackRate = next;
    $('#rateVal').textContent = rateLabel(next);
    syncDock();
    toast(`语速 ${rateLabel(next)}`);
  });
  const cycleSleep = () => setSleep(SLEEP_MINS[(SLEEP_MINS.indexOf(sleepT.min) + 1) % SLEEP_MINS.length]);
  $('#btnSleep').addEventListener('click', cycleSleep);
  $('#btnSleep2').addEventListener('click', cycleSleep);
  $('#btnPlaylist2').addEventListener('click', openPlList);
  $('#btnScript').addEventListener('click', () => {
    const spec = $('#btnScript').dataset.spec;
    if (!spec) return;
    setMiniExpanded(false);           // 收起播放器去读文稿，声音照常
    pendingReaderBack = null;
    location.hash = '#read/' + spec;
  });
  $('#btnLiveSleep').addEventListener('click', cycleSleep);

  // 随喜此刻节目（直播工具行）
  $('#btnLiveLike').addEventListener('click', toggleLiveLike);
  $('#miniSeek').addEventListener('input', () => {
    seekDragging = true;
    if (od) $('#miniCur').textContent = fmtMMSS(($('#miniSeek').value / 1000) * od.list[od.idx].dur);
  });
  $('#miniSeek').addEventListener('change', () => {
    if (od) audio.currentTime = ($('#miniSeek').value / 1000) * od.list[od.idx].dur;
    seekDragging = false;
  });
}

/* ================= 媒体会话（锁屏控制） ================= */

/* ── 安卓 APP：把播放态转给原生 ──
   声音仍是这个页面在放，原生只拿它去点亮锁屏与通知栏那块控制面板，
   并借前台服务把进程撑住，人切走了、锁屏了，法音还在。
   不在 APP 内时 window.__fyNative 不存在，这里整段是空转。 */
function pushNativeMedia() {
  const n = window.__fyNative;
  if (!n || !n.media) return;
  if (!everPlayed || !msMeta) { try { n.media('{"mode":""}'); } catch { /* 忽略 */ } return; }
  const seekable = mode === 'od' && !!od && !od.loop;
  try {
    n.media(JSON.stringify({
      mode,
      title: msMeta.title,
      // 副行给系列名：锁屏上只见一个「第十七讲」，人认不出是哪一部
      artist: msMeta.series + (msMeta.tag ? ' · ' + msMeta.tag : ''),
      playing: !audio.paused,
      position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
      canPrev: mode === 'od' && !!od && od.idx > 0,
      canNext: mode === 'od' && !!od && od.idx < od.list.length - 1,
      seekable,
    }));
  } catch { /* 桥断了不该连累播放 */ }
}

/* 通知栏按钮、耳机线控、蓝牙、车机的操作，经原生转成一句话落到这里。
   一律复用页面既有的那几个函数 —— 直播要对表、点播要记进度、佛号要循环，
   这些规矩只写在一处，原生那边不另起炉灶。 */
window.__fyMedia = {
  cmd(name, arg) {
    if (name === 'play') {
      // 直播不能直接 audio.play()：搁置久了本机进度早已落后大众，
      // 必须走 toggleLive 重新取流对表，否则接上的是几分钟前那一句
      if (mode === 'live') { if (audio.paused) toggleLive(); }
      else audio.play().catch(() => { /* 忽略 */ });
    } else if (name === 'pause') {
      if (mode === 'live') { if (!audio.paused) toggleLive(); }
      else audio.pause();
    } else if (name === 'next') {
      stepEpisode(1);
    } else if (name === 'prev') {
      stepEpisode(-1);
    } else if (name === 'seek') {
      if (Number.isFinite(arg) && mode === 'od') { try { audio.currentTime = arg; } catch { /* 忽略 */ } }
    } else if (name === 'stop') {
      // 划掉通知即离席：停播、收面板，但不动进度与计数
      audio.pause();
      if (mode === 'live') wantLive = false;
      everPlayed = false;
      try { window.__fyNative.mediaClear(); } catch { /* 忽略 */ }
      return;
    }
    pushNativeMedia();
  },
};

function setMS(action, fn) {
  try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* 旧浏览器不支持该操作 */ }
}

function updateMediaSession(ep, tag) {
  // 顺手记下这一集，原生那边的通知面板与锁屏也用同一份（见 pushNativeMedia）。
  // 记在这里是因为三种模式换曲都必经此处，别处再抄一遍迟早漏一条。
  msMeta = { title: ep.title || '', series: ep.seriesTitle || '', tag: tag || '' };
  pushNativeMedia();
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: ep.title,
    // 演出者写专辑名：不是每个专辑都是大安法师讲（印光大师故事、有声书、佛号等），与 APP 通知面板一致
    artist: ep.seriesTitle || '佛乐',
    album: `${ep.seriesTitle}${tag ? ' · ' + tag : ''} · 佛乐`,
    // 锁屏封面：品牌标志（宣纸底方图），多尺寸供系统挑选
    artwork: [
      { src: '/icon-192.png?v=lb1', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  });
  setMS('play', () => audio.play().catch(() => {}));
  setMS('pause', () => audio.pause());
  if (mode === 'od') {
    // 点播：锁屏可快退快进、拖进度、切上下集
    setMS('seekbackward', () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
    setMS('seekforward', () => { audio.currentTime = audio.currentTime + 15; });
    setMS('seekto', (e) => { if (e.seekTime != null) audio.currentTime = e.seekTime; });
    setMS('previoustrack', od && od.idx > 0 ? () => stepEpisode(-1) : null);
    setMS('nexttrack', od && od.idx < od.list.length - 1 ? () => stepEpisode(1) : null);
  } else {
    // 直播与大众同步、佛号循环定课：不开放拖动与切集
    setMS('seekbackward', null); setMS('seekforward', null); setMS('seekto', null);
    setMS('previoustrack', null); setMS('nexttrack', null);
  }
}

