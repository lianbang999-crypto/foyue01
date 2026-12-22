// 今日法语句库（2026-12 起，首页「今日法语」与日后的日历海报共用）。
//
// 选句规则：按北京日期的「一年中第几天」取一句（第 1 天取第 0 句，依次往后），
// 同一天天下同句；句库满 365 句时一年恰好一轮，句数不足时按句数循环。
//
// ⚠ 现在只有 8 句种子（原「今日一句」的句子，均在站内讲记或文钞原文里逐字核对过），
//   约 8 天一轮。正式的 365 句（取自《印光法师文钞》）由净土义理顾问挑选、核对后补进来，
//   届时整段替换 FAYU 即可，其余代码不用动。
//
// 字段：t 法语原文 · s 出处（显示用）· h 站内原文的链接（点出处即读原文）
export const FAYU = [
  { t: '语虽拙朴，义本佛经，若肯依行，其利无穷。', s: '印光大师《一函遍复》', h: '#read/s16/1' },
  { t: '净土法门，三根普被，利钝全收。', s: '印光大师《一函遍复》', h: '#read/s16/1' },
  { t: '至诚恳切，常念南无阿弥陀佛，时时刻刻，无令暂忘。', s: '印光大师《一函遍复》', h: '#read/s16/1' },
  { t: '心不外驰，妄想渐息，佛念渐纯，功德最大。', s: '印光大师《一函遍复》', h: '#read/s16/1' },
  { t: '敦伦尽分，闲邪存诚，诸恶莫作，众善奉行。', s: '印光大师《复蔡契诚居士书三》', h: '#wc/jx-002' },
  { t: '真为生死，发菩提心，以深信愿，持佛名号。', s: '彻悟禅师', h: '#read/s15/1' },
  { t: '都摄六根，净念相继。', s: '《大势至菩萨念佛圆通章》', h: '#read/s03/1' },
  { t: '但得见弥陀，何愁不开悟。', s: '永明延寿大师', h: '#read/s33/1' },
];

// 句库是否还只是种子（日后补满 365 句时改成 false）
export const FAYU_SEED_ONLY = true;

// 北京日期（y, mo, d）是当年第几天（1 起）
export function dayOfYear(y, mo, d) {
  return Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(y, 0, 1)) / 86400000) + 1;
}

// 某个北京日期的法语
export function fayuOf(y, mo, d) {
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

// ⚠ 占位：只列几个常见的圣诞日，正式的圣诞与斋日表由净土义理顾问核对后替换（键为「农历月-日」）
export const FEASTS = {
  '1-1': '弥勒菩萨圣诞',
  '2-19': '观世音菩萨圣诞',
  '4-8': '释迦牟尼佛圣诞',
  '6-19': '观世音菩萨成道日',
  '7-30': '地藏菩萨圣诞',
  '9-19': '观世音菩萨出家日',
  '11-17': '阿弥陀佛圣诞',
  '12-8': '释迦牟尼佛成道日',
};

/** 某一刻（毫秒）的北京日期信息：公历、星期、农历、圣诞 */
export function calInfo(ms, bjParts) {
  const p = bjParts(ms);
  const info = {
    y: p.y, mo: p.mo, d: p.d,
    monthCn: cnNum(p.mo) + '月',                 // 十二月
    week: '星期' + WEEK_CN[p.day],               // 星期五
    lunarYear: '', lunarMonth: '', lunarDay: '', lunar: '', feast: '',
  };
  try {
    const at = new Date(Date.UTC(p.y, p.mo - 1, p.d, 4));   // 北京正午，避开跨日
    const yp = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' }).formatToParts(at);
    const yn = yp.find((x) => x.type === 'yearName')?.value || '';
    const mo = yp.find((x) => x.type === 'month')?.value || '';
    const dd = Number(yp.find((x) => x.type === 'day')?.value);
    if (mo && dd) {
      info.lunarYear = yn ? yn + '年' : '';
      info.lunarMonth = mo;
      info.lunarDay = lunarDayName(dd);
      info.lunar = mo + lunarDayName(dd);         // 十一月十七
      const leap = mo.startsWith('闰');
      const m = LUNAR_MONTH[mo.replace(/^闰/, '')];
      if (m && !leap) info.feast = FEASTS[`${m}-${dd}`] || '';
    }
  } catch { /* 老内核不认农历：只留公历与星期 */ }
  return info;
}

// 直排版放得下的字数（超过就把「直排」那一款置灰）
export const VERTICAL_MAX = 40;
