# 佛乐 · 净土法音

基于 Cloudflare Workers + R2 的净土法音道场（foyue.org 新站）。
无服务器状态、无数据库、无构建步骤。

## 2026-12 改版（九色鹿主题）

设计稿在美术交付的 `brand/jiuselu/`（色彩 token、组件规范、页首裁切、交付清单），
插画在 2026-12-30 换成四张新原画（`brand/situ/`：丹霞行鹿、月下鹿眠、青川双岸、一池白莲），
由 `scripts/build-art.py` 裁成 `public/img/art/`（WebP），原来的九色鹿长卷素材已撤下。字体在 `public/fonts/`（霞鹜文楷切片，`scripts/build-font-subset.py` 生成）。

- **主题**：九色鹿（深浅随系统，另有固定浅色 / 深色）与纸墨、四时流转并列；新访客默认九色鹿。
  色值在 `css/jsl.css`，各主题共用的新版式在 `css/v2.css`（两者都在 worker/css.js 的 ORDER 末尾）
- **导航**：首页 / 听经 / 念佛 / 阅读 / 我的；平板（600–1023）左侧图示栏，电脑（≥1024）左侧栏
- **文库**：大安法师文库与印光大师文钞合一。文钞数据不进本仓库，由 Worker 在 `/wc/data/`
  同源转取 wenchao 站的 `books.json` 与 `articles/<id>.json`（`js/wenchao.js` 渲染）
- **蕅益大师文库**：陈列 13 部 88 章（另有一部只供引文链接打开，见 `build_ouyi.py` 的 `HIDDEN`），繁体原文，出自 CBETA（CC BY-NC-SA 4.0，见 `/ouyi-source.html`）。
  `library.json` 里带 `lib: "oy"` 的各部就是，`seriesCount` / `chapterCount` 只数大安法师文库，不含它。
  章节网址 `/read/oyNN/<章>`，`juan` 是原书卷次，id 与章次上线后不再改动。
  引文链接写 `/read/oyNN/<章>?q=<引文>`，打开后滚到含这段引文的段落。版式见 `js/oytext.js`（网页与 Worker 共用）
- **经论文库**：11 部 235 章（《华严》《璎珞》《大智度论》与天台、净土祖师论疏），供选佛谱的引文使用，繁体原文，出自 CBETA（见 `/jinglun-source.html`）。
  `library.json` 里 `lib: "jl"`，网址 `/read/jlNN/<卷>`：**章号就是卷号**，卷首的序是 0，上线后不再改动；`?q=<引文>` 直接停在那一句。
  每章旁边的 `<章>.lb.json` 记大正藏页、栏、行，阅读页标页栏，莲宝的资料带册页。两个文库的版式、书目、出处共用 `js/oytext.js` 的 `CB` 表
- **讲记 ⇄ 音频**：`js/pairs.js` 25 组对照（字数 ÷ 录音分钟 150–205 字/分逐集核对），
  讲记页「听本讲」、播放器「看文稿」
- **莲宝**（原「问法」「问道」）：依据五选一 —— 大安法师文库、蕅益大师文库、经论文库走本站 `/api/ask`（后两者带 `lib:'oy'`、`lib:'jl'`）；
  印光法师文钞走文钞站的 `https://wenchao.foyue.org/api/ai`（需文钞 Worker 的跨域白名单放行 `https://foyue.org`）
- **长辈友好**：全站字号三档（默认「大」）、可点处 ≥48px、播放器语速 0.8–1.5×、时间显示「北京 + 当地」

## 五个板块

| 板块 | 内容 |
|------|------|
| **听经台**（首页） | 讲经/讲座/问答/诗偈点播 + 「直播中」栏目条 → 二十四小时播经台（确定性排播，天下同闻，含节目单） |
| **有声书** | 安士全书三部 + 印光大师故事 + 东林圣贤往生 + 大安法师讲故事，进度自动记忆 |
| **念佛** | 数珠计数（108声/串，今日+累计，十念/撤销，无排行无打卡惩罚）+ 东林佛号 7 版与念诵循环、定课计时 |
| **文库** | 38 部讲记 241 篇文字实录，另有大安法师著述 7 种 140 章（s39–s45，校对定版），宣纸阅读器，字号可调，阅读位置记忆 |
| **问法** | 独占整屏的请益堂：RAG 检索 8999 块原文 → 流式作答带出处编号，点编号跳读原文；语录体例「问／答」、出处卡、往问（本机近 30 段）、今日一问；另有 969 条问答直接检索 |

## 问法（问道）RAG 架构

与同门 wenchao 的「问文钞」同一套路数（2026-09-01 对齐）。每一步都 best-effort：
任一步出事都退回更笨但可用的做法，不让问道整个哑掉。

```
追问改写(condense) → 改写检索式 + 抽关键名相
   → 【向量多查询召回 ∥ D1 全文关键词召回】 → RRF 融合 → 去重
   → bge-reranker-v2-m3 重排取 8 → 按 path 从 ASSETS 现取父段落
   → Qwen3.5-35B-A3B 流式作答(SSE) → 引用逐字自检 → 引用[n]跳原文
```

两处是这一版的要害：

- **关键词那一路**（D1 `foyue-wenku-fts`，中文重叠二元索引）。「戒杀」「十念记数」这类
  短名相在长句里语义占比太小，纯向量常常召不回；两路用 RRF 融合，不是谁压倒谁。
  两边共用同一套块 id —— **融合就是靠 id 对齐的**，故两份索引必须同一次切块产出。
- **小块检索、大块喂入**。命中的是 700 字小块，切块难免把一句话拦腰截断；喂给模型的是它
  在原文里所在的那一大段（`PARENT_CHARS`），查询时按 `path` 从 ASSETS 现取，不进索引。
  引用卡片仍用精确小块，便于逐字核对。

**两道护栏**（贴「宁可不答，不可妄说」）：检索服务自己坏了 → 据实说「检索暂时不可用」，
**绝不诬为「文库中未找到」**；相关度低于 `RERANK_MIN` → 直接拒答，不调用生成模型。
后者非有不可 —— 向量检索对再离谱的问题也会返回最近的八条，「零命中」那道护栏够不着。

**经文另走一路**（`worker/sutra.js`）：问到净土五经的经文，直接在 `text/` 的经文里定位那一段，排在来源第一。
只靠检索不行：讲记里「执持名号」有几百处，经文自己排在四十名外，喂不到模型面前。
引用自检也分开对：说是经文的，要与经文逐字对上；没带出处编号的长引文也查；中间用「……」省略的，先后次序不能颠倒。

**页面与海报**：`done` 事件带 `keys`（每篇出处里最切题的整句，逐字取自原文）和 `best`，页面用它做「原文」卡、出处标色和海报。
出处是佛经、祖师还是法师，由 `js/sources.js` 一处判定，网页与 Worker 共用。
输入框：300 字上限不靠 `maxlength`，多写的留着并说明超出几字，删短才能问；没问出去的字存本机 `fy.askDraft`；录音条（取消／说完了）在 `js/mic.js`。
海报在 `js/poster-ask.js`（朱砂一款）：一句原文、这一问答、回答全文；长回答不截断。

- 全链路硅基流动 API，Key 存 Worker Secret（`SILICONFLOW_API_KEY`），前端零接触
- 限流：每 IP 每分钟 8 问；首轮问答的结果经 `caches.default` 缓存 7 天
  （追问不缓存 —— 同一句话在不同上下文里该答得不一样）
- 自检：`GET /api/ask/health` 看各路开关与 `hybridReady`／`lexRows`，蕅益大师文库看 `ouyiReady`。
  关键词索引没建好时问道照常能用，只是悄悄退回纯向量，**不看这里发现不了**
- 改了检索逻辑或提示词，**务必把 `RETRIEVAL_VERSION` 加一**，否则旧缓存会遮住新逻辑
- 补新书进索引（平时用这个，不必全量重灌）：GitHub 的 Actions →「更新莲宝索引」→ Run workflow，
  先选 `check`（只看不写），再选 `write`。向量用同一个公开模型 bge-m3 在 Actions 里自己算，不需要硅基流动的密钥；
  写入前先拿 20 段老讲记核对模型。Cloudflare 令牌要有 Vectorize 编辑与 D1 编辑两项权限。可重复运行；撤下选 `remove`。
  `daan-missing` 是补漏：先列出大安法师文库里向量库缺了的旧块，只补这些，已有的一概不动。
  演练：`node --test scripts/test-push-index.mjs`（假的 Cloudflare，真的 SQLite 全文表，不连网）
- **蕅益大师文库另立一套索引**：向量库 `foyue-ouyi`、全文表 `chunks_ouyi`。`foyue-wenku` 不只本站在读
  （`agent/`、蓮寶 App 都把里头的每一段当作大安法师文库），混在一起就会把蕅益大师的话说成大安法师讲的。
  原文是繁体且多异体字，索引与查询两边都先过 [worker/zh.js](worker/zh.js) 的 `foldHan`
- **经论文库也另立一套**：向量库 `foyue-jinglun`（带 `sid` 筛选，可只查一部书）、全文表 `chunks_jinglun`，每块另存册页 `ref` 与所在章节 `sec`。
  章节名取自原书标题与 [worker/outline.js](worker/outline.js)（原书只用一句话起头的段落，补上它讲的是哪一教）
- 重建大安法师文库的索引（两份必须一起重灌）：
  ```bash
  SF_KEY=sk-xxx python3 scripts/build-index.py
  npx wrangler vectorize upsert foyue-wenku --file=scripts/vectors.ndjson --batch-size 500
  ADMIN_TOKEN=xxx python3 scripts/push-kb.py --reset
  ```
- 按书查（选佛谱用）：`lib:'jl'` 或 `lib:'oy'` 再带 `books:['jl03','jl09']`，`/api/ask` 与 `/api/ask/passages` 都认；书号写错回 400。
  经论文库每段多回 `ref`（大正藏册页栏行）与 `sec`（章节）
- 天台位次同名异教（别教初住断见惑，圆教初住断无明）：喂给模型的每段先标〔所在章节〕，中途换了一教标〔以下讲〕；
  问到《选佛谱》里的某一位，那一条原文直接取来排在最前，不由重排决定。名单与规则在 [worker/outline.js](worker/outline.js)
- 各文库的测试：`node --test scripts/test-ask-ouyi.mjs`、`node --test scripts/test-ask-jinglun.mjs`（真的正文与全文表，不连网）
- 评测（改检索参数后必跑，与上次对比升降）：`python3 scripts/eval-ask.py`，蕅益大师文库加 `--lib oy`
  统计召回率／引用率／误拒率／忠实率／直引逐字命中率，并给出在题与离题的分水岭
- 换生成模型：改 wrangler.jsonc 的 `SF_CHAT_MODEL`
- 页面（2026-09 重做，[public/js/ask.js](public/js/ask.js) / [public/css/ask.css](public/css/ask.css)）：
  `#view-wenda` 在 `data-view="wenda"` 下 fixed 满屏，底部导航让位，播放中的停靠条移到输入框上方；
  会话卷自己滚（贴底才跟、翻看不打断）；对话存 `fy.chats`（近 30 段、每段 40 条，本机不同步，
  旧键 `fy.chat` 首次读到时并入）；「今日一问」从 library.json 的问答里按北京日期确定性取一条；
  提示词 r3 起允许「## 小标题」与「1. 」要点，渲染层照小标题/列表排；桌面 ≥1120px 右栏列本答出处与往问

## 直播排播（北京时间，每日固定）

00:00 子夜讲堂（净土经论连播）→ 04:30 晨诵（劝修净土诗）→ 06:30 上午讲堂（无量寿经述义）
→ 11:30 午间故事 → 13:00 下午讲堂（观经四帖疏）→ 17:30 暮诵 → 19:00 晚间讲座（专题）
→ 21:30 夜听经论。

排播为纯客户端确定性推演（[public/js/station.js](public/js/station.js)）：
开播纪元 2026-07-01 00:00 北京时间起，任何客户端算出同一时刻同一集同一秒。
软边界+补白：长课不掐断，空当以诗偈/短篇故事补白，时段边界误差 ≤15 分钟。

## 架构

```
worker/
  index.js            /audio/<桶别名>/<key> 六桶 R2 流式音频（Range 分段）；/api/* 各接口；其余走静态资源
  ssr.js              讲记/问答/系列的真实路径页（带正文，可索引）+ sitemap 实时生成
  zh.js               检索用的繁→简、异体归并、二元切分（Worker 查询与 push-index.mjs 建库共用）
  css.js              把 public/css/ 下按板块分开的样式，在边缘拼成单份 /css/all.css
public/
  js/station.js       确定性排播算法（核心，EPOCH_UTC_MS 上线后不可改）
  js/app.js           五区界面 + 三种播放模式（直播/点播/念佛堂）+ 听经搜索/收藏/睡眠定时/数据备份
  js/poster.js        分享海报（canvas 绘制，与应用状态无涉）
  js/ask.js           问法 RAG 对话（往问各段与在途请求随模块，事件层走访问器）
  js/a11y.js          浮层模态语义、背景遮蔽、Tab 循环、读屏播报
  js/util.js          $ / esc / toast / copyText / vibrate
  js/const.js         跨模块共用常量（放这儿是为了断开依赖环）
  css/*.css           样式源码，12 个板块文件；顺序即层叠顺序，见 worker/css.js 的 ORDER
  _headers            静态资源缓存分档（正文 1 天 / 图标 7 天 / 目录 1 小时；壳代码不放宽）
  js/appinstall.js    安卓离线应用的下载引导（横幅 + 我的页安装区）与 APP 内版本比对
  sw.js               Service Worker：壳资源缓存提速与离线兜底（/audio、/api、/app 直连；改壳清单时 VER 加一）
  app/                安卓安装包与 release.json（发布信息，由打包脚本按 build.gradle 生成）
  catalog.json        音频目录（6 桶 / 24 系列 / 912 集 / 401 小时）
  library.json        文库目录（46 系列 / 395 篇）
  qa.json             问道索引（969 问，其中 820 条有文字稿）
  text/               文库正文（UTF-8 纯文本，构建产物）
scripts/
  r2-manifest*.json   R2 全量清单 + MP3 时长（Range 读文件头解析）
  build-catalog.mjs   清单 → catalog.json + qa.json
  build-library.py    大安法师（讲法集）TXT/（docx/doc/GBK-txt）→ public/text/ + library.json
  build_daan_books.py 大安法师著述（校对定版）/ 七种 txt → public/text/s39–s45 + library.json，逐字校验；
                      由 build-library.py 调用，也可在任何系统上单独运行
  build_ouyi.py       CBETA XML（固定 commit + sha256）→ public/text/oy*/ + library.json + ouyi-source.html，逐字校验
  build_jinglun.py    经论文库，同上 → public/text/jl*/（正文与 .lb.json）+ library.json + jinglun-source.html
  build-ouyi-font.py  蕅益大师文库的补字切片 → public/fonts/ouyi/；加参数 jinglun 切经论文库的
  build-index.py      public/text/ → 切块 → bge-m3 向量化 → vectors.ndjson（灌入 Vectorize）
  push-index.mjs      把一批新书补进两份索引：核对模型 → upsert → 核对数目（不动原有的块）
  build-app-assets.py public/ → 安卓 APP 的 assets（并按 worker/css.js 的 ORDER 预拼 all.css）
app-android/          安卓离线应用（自建 WebView，详见 app-android/README.md）
```

### 可索引的真实路径（SEO）

全站是 hash 路由，`#read/…` 之后的部分服务器与爬虫都看不见 —— 此前只有首页一条 URL 能进索引。
现由 `worker/ssr.js` 给内容各开一条真实路径，正文直接写进 HTML：

| 路径 | 内容 | canonical |
|------|------|-----------|
| `/read/<系列>/<篇号>` | 讲记正文全文 | 自指 |
| `/qa/<编号>` | 问答正文（QAPage 结构化数据） | 自指 |
| `/wkseries/<系列>` | 篇目目录（含指向各篇的真实链接） | 自指 |
| `/series/<系列>[/<集号>]` | 音频系列目录 | 一律收敛到系列页 |

`/sitemap.xml` 按目录实时生成（约 1139 条），收新内容不必手工维护。
用户访问时 SPA 把 URL 归一成 hash 形式继续跑；服务端已渲染的正文由 `renderReader` 直接沿用，
不重复取文。分享出去的链接也用真实路径 —— hash 链接转不成外链。

音频桶：daanfashi / yinguangdashi / jingtushengxian / youshengshu / fohao / jingdiandusong。
文库源文本在本仓库 `大安法师（讲法集）TXT/`（835 个问答 docx + 37 个讲记系列）。

## 安卓离线应用

自建 WebView 应用（**不是 TWA**）：壳与 1075 篇讲记正文随安装包出厂，装完断网即可读、
可念佛计数、可听此前下载的音频，并且锁屏后台一直恭听。包体约 8MB。

内容挂在 `WebViewAssetLoader` 的**自有域 `foyue.org`** 下，与线上同源 ——
`/api/*` 与 `/audio/*` 由取件台放行走真网络（音频的 Range 分段交给 WebView 自己谈），
Worker 的跨域白名单与前端的相对地址因此一处都不用改。

站点侧只多两处改动：APP 内跳过 Service Worker（原生已管离线，两套缓存会打架），
以及把播放态报给原生（`pushNativeMedia` / `window.__fyMedia`，锁屏控制靠它）。

**数据不与手机浏览器互通** —— APP 的 WebView 存储自成一份，念佛计数与收藏不会自动带过来，
跨端只有莲号云同步这一条路（`public/js/sync.js`）。

构建与发版见 [app-android/README.md](app-android/README.md)。

## 开发与部署

```bash
npm run dev            # 本地开发（wrangler dev --remote，连真实 R2）
npm run deploy         # 部署
npm run catalog        # 桶内容变更后重建音频目录
python3 scripts/build-library.py   # 本地讲记文本变更后重建文库
python3 scripts/build-app-assets.py  # 打安卓包前必跑：同步内容进 APP（漏了装出来是空壳）
```

## 注意

- `EPOCH_UTC_MS`（开播纪元）与排播算法一经上线不可轻改，否则全网节目单错位
- 排播是从纪元逐集推演到此刻的，成本随开播时长线性增长。低端手机（6× CPU 减速）实测
  首次建台：48 天 32ms / 1 年 71ms / 2 年 191ms / 3 年 309ms；稳态每秒 tick 只 0.1ms，
  开销全在首次那一下。**两三年后会变成首屏可察觉的一顿**。届时不必动排播算法（那会让
  全网节目单错位）：把推演状态（各池指针 `state.ptr` + 时刻 `state.t`）定期存一份到
  localStorage，下次从那里续推即可，结果完全一致
- 本机存储一律走 `util.js` 的 `setLS/delLS`，不要直接 `localStorage.setItem`：
  iOS 隐私浏览下配额为 0、配额满时 setItem 会抛，裸调一抛就把调用方后面的渲染也打断了
  （念佛计数曾因此静默失效：念珠点了数字不动，且一句提示都没有）。要紧的数据传第三参
  `true`，写失败会出声提示（按分钟节流）
- 直播 `loadLive(retry)` 断流重连必须传 `retry=true`：重连时 URL 与刚才失败的那次相同，
  只赋 `audio.src` 浏览器认作没变、不会重新取流，得显式 `load()`
- 文字稿是润饰稿、音频是原声，问答两库标题多不对应，故并列呈现不强行匹配
- 旧站（Cloudflare Pages 的 foyue.org）整体归档不迁移；域名切换到本 Worker 需用户确认后操作
- 域名切到本站后，首次访问会自动把旧站念佛计数（localStorage `foyue_store.counter`）累加并入 `fy.nj`（见 app.js `importOldStore`，凭 `fy.njOldImport` 标记只执行一次）
- 尚未收入文库：《佛说无量寿经》讲记42讲完整版.docx、淨土宗教程（2018.1.16校）.doc（整本书需按讲拆分，待做）
- 大安法师著述七种（s39–s45）在 `library.json` 里带 `by`（署名）与 `heads`（小标题段序，阅读器据此排版）。
  其中 s39、s41–s43 是「古德原文 + 法师讲解」合刊：莲宝喂资料时照 worker/index.js 的 `BOOK_NOTES` 注明哪些不是法师的话，新收这类书要记得加一条
- 蕅益大师文库在莲宝里是单独一项「依据」（`/api/ask` 带 `lib:'oy'`），索引也另立（见「问道」一节）；`lib:'daan'` 与不带 `lib`（蓮寶 App、旧版页面）
  都是大安法师文库，连同七部著述。
  《重治毗尼事义集要》（oy13）未公开陈列，也不进索引，莲宝不会引用它。
  正文外层带 `data-raw`，简繁转换遇到就绕开；新加的界面若显示它的正文或书名，也要带上
- CBETA 文本仅限非营利使用：站上若要接广告或付费功能，蕅益大师文库与经论文库须先另行评估
- 样式改动请动 `public/css/` 下的板块文件，不要另建 `style.css`；新增文件须同时加进 `worker/css.js` 的 `ORDER`，否则不会下发
- CSS 别改成并列多个 `<link>`：各自压缩会丢掉跨文件的重复模式，实测多传 9.4 KB，慢网下 FCP 多等 324ms
- 浮层新增时记得加进 app.js 的 `OVERLAYS` 清单，否则没有 Esc、焦点也不归还（主题与语言弹层就漏过一轮）
- 问答 969 条里 149 条只有音频没有文字稿，故不进 sitemap（无正文可索引，硬发页面反成薄内容）

## 管理后台（foyue.org/admin）

**全站只有这一个后台**，由 `foyue-admin` Worker 提供（源码 `foyue-admin/`，路由 `foyue.org/admin*`）。
播经台原先的 `public/admin.html` 已并入，现仅留一个跳转页。

页签：**运营**（待办／播经台／文钞／自知录／须弥山）· 总览 · 用户 · 订阅 · 健康 · 子站 · 留存 · 审计 · 崩溃

**取数方式**
- 播经台：`BOJING` 绑定 `bojingtai-cmt` 库，**D1 直连**（留言／封禁／报错）
- 文钞 / 须弥山 / 自知录：**Service Binding** 内部调用（`SVC_WENCHAO` / `SVC_GAME` / `SVC_ZHI`）
  —— 不走公网、不受边缘路由影响，也就不必逐站配 CORS；各子站仍各自校验 Bearer 口令

**口令**：一枚通行四站。后台用 `FOYUE_ADMIN_KEY`，各子站用 `ADMIN_TOKEN`，值相同。
> 注意：**先部署、后设 secret**。`wrangler deploy` 之后要重设一次，否则线上取不到。

**待办优先**：打开先看跨站聚合的待处理项（举报／报错／待更正），无事显示「今日无事」。

**新增站点接入**
1. 子站 Worker 加 `/api/admin/*`，校验 `Bearer ADMIN_TOKEN`；
2. `foyue-admin/wrangler.jsonc` 的 `services` 加一条 Service Binding；
3. `src/worker.js` 的 `SUB` 加一项，`opsFetch` 加分支；
4. `public/admin/index.html` 的 `views.ops` 里 `nav` 加一个按钮。

**红线**：接口不返回用户私人内容。唯一例外是**已公开到广场且被举报**的那一条正文——不看到它就无法判断该不该下架。
