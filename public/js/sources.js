// 出处归属：一段引文是佛经、祖师还是法师的话。网页（ask.js）与 Worker（worker/）共用这一份，
// 免得两边各说各的。谁的话归谁，错一处就是张冠李戴。

/** 《净土五经》里真正的经文（其余是序、跋、仪轨）。re：提问里怎样叫它；后头跟着「要解」「疏钞」的是注疏，不算 */
const NOT_COMMENTARY = '(?!(?:要解|疏|义疏|述义|的?现代|讲|文句|会疏|略解|四帖疏|玄义))';
export const SUTRAS = [
  { path: 'jing/04.txt', name: '佛说阿弥陀经', re: new RegExp(`(?:阿弥陀经|弥陀经)》?${NOT_COMMENTARY}`) },
  { path: 'jing/06.txt', name: '佛说观无量寿佛经', re: new RegExp(`(?:观无量寿佛?经|十六观经|《观经|(?<![\\u4e00-\\u9fff])观经)》?${NOT_COMMENTARY}`) },
  { path: 'jing/07.txt', name: '佛说无量寿经卷上', re: new RegExp(`(?<!观)(?:无量寿经|大经)》?${NOT_COMMENTARY}`) },
  { path: 'jing/08.txt', name: '佛说无量寿经卷下', re: new RegExp(`(?<!观)(?:无量寿经|大经)》?${NOT_COMMENTARY}`) },
  { path: 'jing/09.txt', name: '大佛顶首楞严经大势至菩萨念佛圆通章', re: new RegExp(`(?:念佛圆通章|大势至菩萨?圆通章|势至圆通章|圆通章)》?${NOT_COMMENTARY}`) },
  { path: 'jing/10.txt', name: '大方广佛华严经普贤菩萨行愿品', re: new RegExp(`(?:普贤菩萨)?行愿品》?${NOT_COMMENTARY}`) },
  { path: 'jing/11.txt', name: '大方广佛华严经净行品', re: new RegExp(`净行品》?${NOT_COMMENTARY}`) },
  { path: 'jing/12.txt', name: '大佛顶首楞严经 四种决定清净明诲', re: new RegExp(`清净明诲》?${NOT_COMMENTARY}`) },
];
export const isSutra = (path) => SUTRAS.some((s) => s.path === path);

/** 这几部是「原文 + 讲解」合刊，一段里先后有几个人的话：不能单抽一句出来署某一个人的名 */
const MIXED = /^s(39|41|42|43)\//;
export const isMixed = (path) => MIXED.test(path || '');

/** 经论文库：佛经写经名，论疏写底本上的著者（library.json 的 src.author，随出处带来）。
 *  卷数以外的章是别人写的序跋，不署著者的名 */
const JL_JUANS = { jl01: 80, jl02: 2, jl03: 1, jl04: 12, jl05: 2, jl06: 4, jl07: 1, jl08: 6, jl09: 10, jl10: 10, jl11: 100 };
function whoJl(s, p) {
  const [id, file] = p.split('/'), n = parseInt(file, 10);
  if (!(n >= 1 && n <= JL_JUANS[id])) return { k: '', tag: '经论原文', who: '' };
  if (id === 'jl01' || id === 'jl02') return { k: 'jing', tag: '佛经原文', who: s.series };
  return { k: 'zu', tag: '祖师原文', who: String(s.by || '').split('\u3000')[0] };   // 「龍樹菩薩造　後秦 鳩摩羅什譯」只取著者
}

/** 一条出处是谁的话：k 类别（jing 佛经 / zu 祖师 / shi 法师），tag 标签，who 名字 */
export function whoSaid(s) {
  const p = s.path || '';
  if (isSutra(p)) return { k: 'jing', tag: '佛经原文', who: SUTRAS.find((x) => x.path === p).name };
  if (p === 'jing/02.txt' || p === 'jing/14.txt') return { k: 'zu', tag: '祖师原文', who: '印光大师' };   // 重刊序与跋
  if (p.startsWith('jing/')) return { k: '', tag: '净土五经', who: '' };
  if (/^jl\d+\//.test(p)) return whoJl(s, p);
  if (/^oy\d+\//.test(p)) return { k: 'zu', tag: '祖师原文', who: '蕅益大師' };
  if (s.kind === 'wc' || p.startsWith('wc/')) return { k: 'zu', tag: '祖师原文', who: '印光大师' };
  if (s.by) return { k: 'shi', tag: '法师著述', who: s.by };
  return { k: 'shi', tag: '法师开示', who: '大安法师' };
}
