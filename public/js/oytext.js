// 蕅益大师文库与经论文库（都出自 CBETA）的版式：正文行首记号 → 段落。网页（app.js）与 Worker（worker/ssr.js）共用这一份，
// 两边排出来的段落必须一致 —— 阅读进度与划线都按「第几段 + 字符偏移」记。
//
// 记号由 scripts/build_ouyi.py、build_jinglun.py 写出：
//   「## 」「### 」标题  「~ 」卷题与署名  「> 」所注的经论原文  「| 」偈颂  「- 」目次与音义
//   「! 」插图  其余为普通段落。夹注在（）里，排小一号。
// 正文是繁体原文，一字不改：外层带 data-raw，简繁转换（app.js 的 zhApply）遇到就绕开，
// 否则「經云」会被转成「經雲」。

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const OY = 'oy';
export const OY_NAME = '蕅益大师文库';
/** 目录里的一部书是不是蕅益大师文库的 */
export const isOy = (s) => !!s && s.lib === OY;

/** 繁体原文的几个文库，键即 library.json 里的 lib，也是系列 id 的前两个字母。
 *  hub：书目页 #wenku/<hub>；at：library.json 里记收录日期的字段 */
export const CB = {
  oy: { name: OY_NAME, hub: 'ouyi', at: 'ouyiAt', source: '/ouyi-source.html', fonts: ['/fonts/ouyi.css'],
    about: '蕅益智旭大师（1599–1655）著作' },
  jl: { name: '经论文库', hub: 'jinglun', at: 'jinglunAt', source: '/jinglun-source.html', fonts: ['/fonts/ouyi.css', '/fonts/jinglun.css'],
    about: '佛经、大乘论与天台、净土祖师论疏' },
};
/** 这部书属于哪个繁体原文文库；大安法师文库的书回 null */
export const cbOf = (s) => (s && CB[s.lib]) || null;
/** 正文路径或系列 id 是不是繁体原文文库的 */
export const isCbPath = (p) => /^(oy|jl)\d/.test(p || '');

/** 文字转义并把夹注排小。textContent 与原文逐字相同 */
export const oyInline = (t) => esc(t).replace(/（[^（）]*）/g, (m) => `<span class="jz">${m}</span>`);

const FIGS = {
  B24p0359_01: '靈峰第四重定選佛圖略式',
  T46p0937_01: '五時八教權實總圖',
  X44p0874_01: '八關齋戒圖',
};
const KIND = { '~': 'oy-by', '>': 'oy-jing', '|': 'oy-ji', '-': 'oy-li' };

export function oyLine(line) {
  const m = /^(#{2,3}|[~>|!-]) (.*)$/s.exec(line);
  if (!m) return `<p>${oyInline(line)}</p>`;
  const [, k, t] = m;
  if (k === '##') return `<h3>${oyInline(t)}</h3>`;
  if (k === '###') return `<h4>${oyInline(t)}</h4>`;
  if (k === '!') {
    const src = `/img/oy/${esc(t)}.webp`;
    return `<figure class="oy-fig"><a href="${src}" target="_blank" rel="noopener"><img src="${src}" loading="lazy" alt="${esc(FIGS[t] || '原書圖')}"></a></figure>`;
  }
  return `<p class="${KIND[k]}">${oyInline(t)}</p>`;
}

/** 引文定位：在各段里找到含这段引文的那一段（只比汉字，标点、夹注括号、空格都不计），找不到回 -1 */
const han = (t) => String(t).normalize('NFC').replace(/[^\p{Script=Han}]/gu, '');
export function oyFind(texts, quote) {
  return oyLocate(texts, quote)?.p ?? -1;
}
/** 同上，连引文在段内的起止字位一并给出：{ p, s, e }。论疏一段常有一两千字，只滚到段首还得自己找 */
export function oyLocate(texts, quote) {
  const q = han(quote);
  if (q.length < 4) return null;
  const all = texts.map(han);
  for (const k of [q, q.slice(0, 16), q.slice(0, 8)]) {
    const p = all.findIndex((t) => t.includes(k));
    if (p < 0) continue;
    const from = all[p].indexOf(k), to = from + k.length;
    let n = 0, s = 0, e = texts[p].length;
    for (let i = 0; i < texts[p].length; i++) {
      const cp = String.fromCodePoint(texts[p].codePointAt(i));
      if (/\p{Script=Han}/u.test(cp)) {
        if (n === from) s = i;
        n += cp.length;
        if (n >= to) { e = i + cp.length; break; }
      }
      i += cp.length - 1;
    }
    return { p, s, e };
  }
  return null;
}

/** 每章末尾、每部书目页都带的出处一行（CBETA 要求附版权说明与版本） */
export function oySource(s) {
  const c = s.src;
  const page = cbOf(s).source;
  return `${c.title ? `CBETA 题作<span lang="zh-Hant" data-raw>《${esc(c.title)}》</span>。` : ''}底本：${esc(c.canon)}，CBETA 编号 ${esc(c.cb)}（${esc(c.ver)}）。`
    + '电子文本由中华电子佛典协会（CBETA）整理，依 CC BY-NC-SA 4.0 授权，仅供非营利使用。'
    + (s.hidden   // 不在出处页列名的书，把标点与缺字说明一并写在这里
      ? `${oyPunct(s)}。${c.gaiji.length ? `缺字以通用字或组字式代替：${c.gaiji.map(([a, b]) => (a === b ? esc(a) : `${esc(a)} 作「${esc(b)}」`)).join('；')}。` : ''}<a href="${page}">授权说明</a>`
      : `<a href="${page}#${esc(s.id)}">出处与版权</a>`);
}

/** 整章：篇眉、章名、正文、出处 */
export function oyChapter(text, s, chap) {
  return `<p class="reader-sub">${esc(s.title)}</p><h2>${esc(chap.title)}</h2>`
    + text.split('\n').filter(Boolean).map(oyLine).join('')
    + `<p class="oy-src">${oySource(s)}</p>`;
}

/** 标点从哪儿来：AI 初稿与原书句读都要让读者知道 */
export function oyPunct(s) {
  return { AI: '标点为 AI 自动标点初稿，仅供参考', orig: '依原书句读，未加新式标点' }[s.src.punct] || '新式标点由 CBETA 与志愿者所加';
}
