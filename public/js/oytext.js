// 蕅益大师文库的版式：正文行首记号 → 段落。网页（app.js）与 Worker（worker/ssr.js）共用这一份，
// 两边排出来的段落必须一致 —— 阅读进度与划线都按「第几段 + 字符偏移」记。
//
// 记号由 scripts/build_ouyi.py 写出：
//   「## 」「### 」标题  「~ 」卷题与署名  「> 」所注的经论原文  「| 」偈颂  「- 」目次与音义
//   「! 」插图  其余为普通段落。夹注在（）里，排小一号。
// 正文是繁体原文，一字不改：外层带 data-raw，简繁转换（app.js 的 zhApply）遇到就绕开，
// 否则「經云」会被转成「經雲」。

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const OY = 'oy';
export const OY_NAME = '蕅益大师文库';
export const OY_SOURCE = '/ouyi-source.html';
/** 目录里的一部书是不是蕅益大师文库的 */
export const isOy = (s) => !!s && s.lib === OY;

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

/** 每章末尾、每部书目页都带的出处一行（CBETA 要求附版权说明与版本） */
export function oySource(s) {
  const c = s.src;
  return `底本：${esc(c.canon)}，CBETA 编号 ${esc(c.cb)}（${esc(c.ver)}）。`
    + '电子文本由中华电子佛典协会（CBETA）整理，依 CC BY-NC-SA 4.0 授权，仅供非营利使用。'
    + `<a href="${OY_SOURCE}#${esc(s.id)}">出处与版权</a>`;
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
