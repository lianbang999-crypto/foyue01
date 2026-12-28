// 检索用的字形与切法：Worker（查询）与 scripts/push-index.mjs（建库）共用这一份。
// 只管检索，不碰给人看的字：正文、引文、答话都仍是原来的字形。

import { T2S_FROM, T2S_TO } from '../public/js/zh-t.js';

/* 检索一律用简体。文库正文全是简体（2026-12-13 抽查 200 篇，繁体专用字一个没有），
   D1 关键词索引按字切二元：繁体问「臨終」「帶業」「淨土」，在简体索引里一个也对不上，
   向量那一路坏了时关键词那一路就是空的。繁→简几乎都是多对一，逐字转不会转错意思
   （难的是简→繁那头：发→發/髮），所以用 zh-t.js 那张逐字表就够了，与网站的繁体显示同一张表。
   只转检索用的那句与关键词；喂给模型的问题、答给人的话，仍是用户的原话与原字形。 */
let T2S = null;
export function toSimplified(s) {
  if (!T2S) {
    T2S = new Map();
    const from = [...T2S_FROM], to = [...T2S_TO];
    from.forEach((c, i) => T2S.set(c, to[i]));
  }
  let out = '';
  for (const ch of String(s || '')) out += T2S.get(ch) || ch;
  return out;
}

/** 中文切重叠二元，英数整词保留，单字兜底。
 *  建库（/api/admin/kbindex 与 scripts/push-index.mjs）和查询用的都是这一个函数 ——
 *  两边切法错一点点就整路召不回，而且不报错、只是「搜不到」，是最难查的那种。 */
export function cjkBigrams(s) {
  const out = [];
  const tokens = String(s || '').replace(/[^\p{Script=Han}\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/);
  for (const tk of tokens) {
    if (!tk) continue;
    if (!/\p{Script=Han}/u.test(tk)) { out.push(tk.toLowerCase()); continue; }
    const chars = [...tk];
    if (chars.length === 1) { out.push(chars[0]); continue; }
    for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
  }
  return out;
}

/* 蕅益大师文库的正文是繁体原刻，除了繁简，还有大量异体字：「周徧」「婬戒」「楞嚴呪」。
   繁简表不收异体，照原样建索引，今人问「周遍」「淫戒」「楞严咒」就一条也对不上。
   这里只列在那批书里真正出现、又不会认错的几十个。查询那头也过一遍，两边同一张表。
   scripts/build-index.py 读的也是这两行（向量化用的文字同样先转简、归并异体），改动后两份索引要一起重灌。 */
export const VARIANT_FROM = '徧虗婬麤荅呪煖葢䟦秪秖炤鬬鬪疎勅氷埽甞棃遶尅煑輙悮燄讐倣傚覩䇿齅揑悋逈彚廼迺劒妬嬾勗隣冐壍湻鼈獘緥牀峯羣喆咊菴';
export const VARIANT_TO = '遍虚淫粗答咒暖盖跋只只照斗斗疏敕冰扫尝梨绕克煮辄误焰雠仿仿睹策嗅捏吝迥汇乃乃剑妒懒勖邻冒堑淳鳖弊褓床峰群哲和庵';
let VAR = null;

/** 繁→简，再把异体字归到今天通行的字。只用在蕅益大师文库的检索上。 */
export function foldHan(s) {
  if (!VAR) {
    const to = [...VARIANT_TO];
    VAR = new Map([...VARIANT_FROM].map((c, i) => [c, to[i]]));
  }
  let out = '';
  for (const ch of toSimplified(s)) out += VAR.get(ch) || ch;
  return out;
}
