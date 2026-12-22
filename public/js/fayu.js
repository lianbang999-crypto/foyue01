// 今日法语（2026-12 起，首页「今日法语」与日历海报共用）。
//
// 句库在 fayu-data.js（由 scripts/build-fayu.py 依 scripts/fayu-365.json 生成）：
// 365 句取自《印光大师文钞》与《嘉言录》，由净土义理顾问逐字对照原文选出，简体照站内文钞的写法。
//
// 选句规则：按北京日期的「一年中第几天」取一句（第 1 天取第 1 句），同一天天下同句，一年一轮
//（闰年第 366 天回到第 1 句）。遇佛菩萨纪念日（FEAST_DAYS，农历）改用那天配好的句子。
//
// 字段：t 法语原文 · s 出处（显示用）· h 站内原文的链接（点出处即读原文）
import { FAYU, FAYU_SPARE, FEAST_DAYS } from './fayu-data.js';
export { FAYU };

// 北京日期（y, mo, d）是当年第几天（1 起）
export function dayOfYear(y, mo, d) {
  return Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(y, 0, 1)) / 86400000) + 1;
}

// 某个北京日期的法语：纪念日用配句，其余按日序
export function fayuOf(y, mo, d) {
  const f = feastOf(lunarOf(y, mo, d));
  if (f) {
    const q = typeof f.q === 'string' ? FAYU_SPARE[Number(f.q.slice(1)) - 1] : FAYU[f.q - 1];
    if (q) return q;
  }
  return FAYU[(dayOfYear(y, mo, d) - 1) % FAYU.length];
}

/* —— 收藏：localStorage「fy.fayu.fav」，新收的在前，同一句只收一次 —— */
const FAV_KEY = 'fy.fayu.fav';
export function fayuFavs() {
  try { const a = JSON.parse(localStorage.getItem(FAV_KEY)); return Array.isArray(a) ? a : []; } catch { return []; }
}
export function isFayuFav(t) { return fayuFavs().some((x) => x.t === t); }
// 收藏 / 取消收藏；返回切换后的状态（true = 已收藏）。写入走调用方给的 setter，好跟着备份同步
export function toggleFayuFav(item, dateKey, setter) {
  const list = fayuFavs();
  const i = list.findIndex((x) => x.t === item.t);
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ t: item.t, s: item.s, h: item.h, d: dateKey });
  setter(FAV_KEY, JSON.stringify(list));
  return i < 0;
}
export function removeFayuFav(t, setter) {
  setter(FAV_KEY, JSON.stringify(fayuFavs().filter((x) => x.t !== t)));
}

/* —— 日历：农历、星期、佛菩萨圣诞与斋日（首页法语卡与日历海报共用） ——
   农历用浏览器自带的中国历法（Intl），不另带一张万年历表。 */
const CN_D = '零一二三四五六七八九';
const cnNum = (n) => n <= 10 ? (n === 10 ? '十' : CN_D[n]) : n < 20 ? '十' + CN_D[n % 10] : CN_D[Math.floor(n / 10)] + '十' + (n % 10 ? CN_D[n % 10] : '');
const lunarDayName = (d) => d <= 10 ? '初' + cnNum(d) : d < 20 ? cnNum(d) : d === 20 ? '二十' : d < 30 ? '廿' + CN_D[d - 20] : '三十';
const LUNAR_MONTH = { 正月: 1, 二月: 2, 三月: 3, 四月: 4, 五月: 5, 六月: 6, 七月: 7, 八月: 8, 九月: 9, 十月: 10, 十一月: 11, 冬月: 11, 十二月: 12, 腊月: 12 };
const WEEK_CN = '日一二三四五六';

const lunarFmt = (() => {
  try { return new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' }); } catch { return null; }
})();
const lunarCache = new Map();
/** 北京日期的农历：{ yn 年名, mo 月名, m 月序（闰月为 0）, dd 日, last 是否本月最后一天 }；老内核不认农历时为 null */
// 浏览器的中国历法（ICU）在朔日落在北京时间午夜前后时会差一天。已知的差错在这里照官方历表改正：
// 2027 年春节是 2 月 6 日（香港天文台公历农历对照表），ICU 算成 2 月 7 日，于是丙午年腊月多出一个三十、
// 丁未年正月少一天。以后再发现，照样加一段：from/to 为公历起讫（含），这段日子都属 mo 月，from 那天是初一。
const LUNAR_FIX = [
  { from: [2027, 2, 6], to: [2027, 3, 7], yn: '丁未', mo: '正月' },
];
const utcDay = (y, mo, d) => Date.UTC(y, mo - 1, d) / 86400000;
function lunarRaw(y, mo, d) {
  const t = utcDay(y, mo, d);
  for (const f of LUNAR_FIX) {
    const a = utcDay(...f.from), b = utcDay(...f.to);
    if (t >= a && t <= b) return { yn: f.yn, mo: f.mo, m: LUNAR_MONTH[f.mo] || 0, dd: t - a + 1 };
  }
  if (!lunarFmt) return null;
  const parts = lunarFmt.formatToParts(new Date(Date.UTC(y, mo - 1, d, 4)));   // 北京正午，避开跨日
  const yn = parts.find((x) => x.type === 'yearName')?.value || '';
  const mn = parts.find((x) => x.type === 'month')?.value || '';
  const dd = Number(parts.find((x) => x.type === 'day')?.value);
  if (!mn || !dd) return null;
  const leap = mn.startsWith('闰');
  return { yn, mo: mn, m: leap ? 0 : (LUNAR_MONTH[mn] || 0), dd };
}
const addDay = (y, mo, d, n) => { const t = new Date(Date.UTC(y, mo - 1, d + n)); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()]; };
export function lunarOf(y, mo, d) {
  const k = `${y}-${mo}-${d}`;
  if (lunarCache.has(k)) return lunarCache.get(k);
  let r = null;
  try {
    r = lunarRaw(y, mo, d);
    if (r) {
      const nx = lunarRaw(...addDay(y, mo, d, 1));
      r.last = !!nx && nx.dd === 1;
      // 小月（只有廿九天）：月底几天要看这个月有没有三十
      r.short = false;
      if (r.dd >= 27) {
        const at29 = addDay(y, mo, d, 29 - r.dd);
        const after = lunarRaw(...addDay(...at29, 1));
        r.short = !!after && after.dd === 1;
      }
    }
  } catch { r = null; }
  if (lunarCache.size > 400) lunarCache.clear();
  lunarCache.set(k, r);
  return r;
}

/** 佛菩萨纪念日（闰月不算） */
function feastOf(l) {
  if (!l || !l.m) return null;
  return FEAST_DAYS[`${l.m}-${l.dd}`] || (l.last ? FEAST_DAYS[`${l.m}-last`] : null) || null;
}

/** 斋日（依印光大师《一函遍复》夹注）：六斋初八、十四、十五、廿三、廿九、三十；十斋再加初一、十八、廿四、廿八。
 *  遇小月「即尽前一日持之」：没有三十，月底几天各往前挪一日。 */
function zhaiOf(l) {
  if (!l) return '';
  const six = l.short ? [8, 14, 15, 23, 28, 29] : [8, 14, 15, 23, 29, 30];
  const ten = l.short ? [1, 18, 24, 27] : [1, 18, 24, 28];
  if (six.includes(l.dd)) return '斋日';
  if (ten.includes(l.dd)) return '十斋日';
  return '';
}

/** 某一刻（毫秒）的北京日期信息：公历、星期、农历、圣诞 */
export function calInfo(ms, bjParts) {
  const p = bjParts(ms);
  const info = {
    y: p.y, mo: p.mo, d: p.d,
    monthCn: cnNum(p.mo) + '月',                 // 十二月
    week: '星期' + WEEK_CN[p.day],               // 星期五
    lunarYear: '', lunarMonth: '', lunarDay: '', lunar: '', feast: '', zhai: '', tag: '',
  };
  const l = lunarOf(p.y, p.mo, p.d);
  if (l) {
    info.lunarYear = l.yn ? l.yn + '年' : '';
    info.lunarMonth = l.mo;
    info.lunarDay = lunarDayName(l.dd);
    info.lunar = l.mo + lunarDayName(l.dd);           // 十一月十七
    info.feast = feastOf(l)?.name || '';               // 佛菩萨纪念日
    info.zhai = zhaiOf(l);                             // 斋日 / 十斋日
    // 卡片与海报上的小签：纪念日优先，否则标斋日（十斋日只在纪念日、六斋日之外标出）
    info.tag = info.feast || info.zhai;
  }
  return info;
}

// 直排版放得下的字数（超过就把「直排」那一款置灰）
export const VERTICAL_MAX = 40;
