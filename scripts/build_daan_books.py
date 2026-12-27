#!/usr/bin/env python3
"""大安法师著述七种（校对定版 txt）→ 章节纯文本，系列 s39–s45。

源文是逐字校过的定版，这里**一字不改**，只做三件事：
  1. 按各书目录切章（BOOKS 表：章名 + 起始行）；
  2. 略去印刷品才用得着的行：封面书名以外的目录页码、无文字的插图占位、
     二维码图注与发行联系方式、曲谱的数字谱（五本书的转录互有出入，
     纯文本也排不出谱面，只留「曲谱见原书」与备注文字）；
  3. 校对者的标记统一写作〔〕；被整页插图拦腰隔开的段落接回一段，
     书法页文字移到该段之后；个别断错的行接好或分开（见 merge / split），不动字。
略去的每一行都要落在下面写明的类别里，切完再与源文逐字比对，
多一字少一字都会中止构建（见 _verify）。

由 build-library.py 在主管线中调用 build()；它依赖 macOS 的 textutil，
在别的系统上可单独运行本脚本，只重写 s39–s45 并更新 library.json：
    python3 scripts/build_daan_books.py
"""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / '大安法师著述（校对定版）'

# 科判图靠缩进表层级，而阅读器会 trim 每行首尾空白；行首放一个零宽字符
# （U+2060）把全角缩进护住，屏上不可见。只用于科判图与科表。
GUARD = '\u2060'

# 每章：(章名, 起始行文本)。起始行按先后次序逐个往下找，须与源文整行相同。
# front：正文之前保留的行（署名、题诗），并入第一章；toc：目录起止，整段略去。
BOOKS = [
    {
        'id': 's39', 'num': 39, 'title': '净宗法语大观', 'file': '01-净宗法语大观.txt', 'by': '释大安 辑译',
        'toc': ('目录', '宜各勤精进 努力自求之 必得超绝去 往生安乐国'),
        'chapters': [
            ('卷首 题取经诗', '东林文库'),
            ('序一', '序一'), ('序二', '序二'),
            ('第一编 净宗缘起 · 一、教起所因', '第一编 净宗缘起'),
            ('第一编 净宗缘起 · 二、阿弥陀佛因地', '二、阿弥陀佛因地'),
            ('第二编 西方极乐世界依正庄严 · 一、依报庄严', '第二编 西方极乐世界依正庄严'),
            ('第二编 西方极乐世界依正庄严 · 二、正报庄严', '二、正报庄严'),
            ('第三编 净土资粮——信门 · 一、就事相立信', '第三编 净土资粮——信门'),
            ('第三编 净土资粮——信门 · 二、就理观立信', '二、就理观立信'),
            ('第四编 净土资粮——愿门 · 一、厌离娑婆', '第四编 净土资粮——愿门'),
            ('第四编 净土资粮——愿门 · 二、欣求极乐', '二、欣求极乐'),
            ('第四编 净土资粮——愿门 · 三、发菩提心', '三、发菩提心'),
            ('第五编 净土资粮——行门 · 一、名号功德', '第五编 净土资粮——行门'),
            ('第五编 净土资粮——行门 · 二、念佛方法', '二、念佛方法'),
            ('第五编 净土资粮——行门 · 三、持戒修福', '三、持戒修福'),
            ('第六编 往生品位', '第六编 往生品位'),
            ('第七编 禅宗与净土', '第七编 禅宗与净土'),
            ('附一：临终三大要', '附一：临终三大要'),
            ('附二：念佛的心态与音声', '附二：念佛的心态与音声'),
            ('后记', '后记'),
            ('印造佛经佛像之十大利益 · 回向', '印造佛经佛像之十大利益'),
        ],
        'tail': '〔二维码图六幅，图注如下〕',
    },
    {
        'id': 's40', 'num': 40, 'title': '净土资粮信愿行续编', 'file': '02-净土资粮信愿行续编.txt', 'by': '释大安 讲述',
        'toc': ('目录', None),
        'chapters': [
            ('引言 净土法门的特质', '引言 净土法门的特质'),
            ('第一讲 信心是安乐的源泉', '第一讲 信心是安乐的源泉'),
            ('第二讲 于难信法生决定信', '第二讲 于难信法生决定信'),
            ('第三讲 如何炼成厌欣之愿力', '第三讲 如何炼成厌欣之愿力'),
            ('第四讲 净业正行，执持名号', '第四讲 净业正行，执持名号'),
            ('第五讲 净业助行，圆修回向', '第五讲 净业助行，圆修回向'),
            ('结语 末法端赖念佛出火宅', '结语 末法端赖念佛出火宅'),
            ('附录 东林佛号曲谱 · 念佛的心态与音声', '附录一 东林佛号曲谱'),
            ('印造佛经佛像之十大利益 · 回向', '印造佛经佛像之十大利益'),
        ],
        'tail': '〔其下为藏文咒轮图，未转录；图下题：〕',
        # 三条愿文照印刷行宽断行，断在词中（「诽谤／正法」），各接成一段
        'merge': ['设我得佛，十方众生，至心信乐，欲生我国，', '设我得佛，十方众生，发菩提心，修诸功德，',
                  '设我得佛，十方众生，闻我名号，系念我国，'],
    },
    {
        'id': 's41', 'num': 41, 'title': '《观经四帖疏·玄义分》指掌', 'file': '03-观经四帖疏玄义分指掌.txt',
        'by': '善导大师 集记 · 释大安 讲述',
        'toc': ('目录', '《观经四帖疏》科判'), 'chart': [('一、文前玄义——玄义分', '四卷')],
        'chapters': [
            ('《观经四帖疏》科判', '《观经四帖疏》科判'),
            ('绪言', '绪言'),
            ('第一章 说偈归劝——先劝大众发愿归三宝', '第一章 说偈归劝——先劝大众发愿归三宝'),
            ('第二章 第一节 先标序题', '第二章 正述玄义（七门料简）'),
            ('第二章 第二节 次释其名', '第二节 次释其名'),
            ('第二章 第三节 辩释宗旨不同，教之大小', '第三节 辩释宗旨不同，教之大小'),
            ('第二章 第四节 正显说人差别', '第四节 正显说人差别'),
            ('第二章 第五节 料简定散二善通别有异', '第五节 料简定散二善通别有异'),
            ('第二章 第六节 · 一、先就诸法师解九品之义', '第六节 和会经论相违，广施问答，释去疑情'),
            ('第二章 第六节 · 二、即以道理来破之', '二、即以道理来破之'),
            ('第二章 第六节 · 三、重举九品返对破之', '三、重举九品返对破之'),
            ('第二章 第六节 · 四、出文来证，定为凡夫不为圣人', '四、出文来证，定为凡夫不为圣人'),
            ('第二章 第六节 · 五、会通别时之意', '五、会通别时之意'),
            ('第二章 第六节 · 六、会通“二乘种不生”之义', '六、会通“二乘种不生”之义'),
            ('第二章 第七节 料简韦提闻佛正说，得益分齐', '第七节 料简韦提闻佛正说，得益分齐'),
            ('附录 东林佛号曲谱 · 念佛的心态与音声', '附录一 东林佛号曲谱'),
            ('印造佛经佛像之十大利益 · 回向', '印造佛经佛像之十大利益'),
        ],
        'tail': '此咒置经书中，可灭误跨之罪',
    },
    {
        'id': 's42', 'num': 42, 'title': '观经四帖疏文句讲记', 'file': '04-观经四帖疏文句讲记.txt',
        'by': '善导大师 集记 · 大安法师 讲述',
        'toc': ('目录', '观经四帖疏科判图表 一'),
        'chart': [('科表一、大文结构（分三）', '　〔玄义分、序分义、定善义、散善义，合为四卷〕'),
                  ('科表三、文句结构（分二）', '　后跋')],
        'chapters': [
            ('观经四帖疏科判图表', '观经四帖疏科判图表 一'),
            ('卷二 序分义 · 第一、证信序', '卷二 序分义'),
            ('卷二 序分义 · 第二、化前序', '第二、化前序'),
            ('卷二 序分义 · 第三、禁父缘', '第三、禁父缘'),
            ('卷二 序分义 · 第四、禁母缘', '第四、禁母缘'),
            ('卷二 序分义 · 第五、厌苦缘', '第五、厌苦缘'),
            ('卷二 序分义 · 第六、欣净缘', '第六、欣净缘'),
            ('卷二 序分义 · 第七、散善显行缘', '第七、散善显行缘'),
            ('卷二 序分义 · 第八、定善示观缘', '第八、定善示观缘'),
            ('卷三 定善义 · 第一、日想观', '卷三 定善义'),
            ('卷三 定善义 · 第二、水想观', '第二、水想观'),
            ('卷三 定善义 · 第三、地想观', '第三、地想观'),
            ('卷三 定善义 · 第四、宝树观', '第四、宝树观'),
            ('卷三 定善义 · 第五、宝池观', '第五、宝池观'),
            ('卷三 定善义 · 第六、宝楼观', '第六、宝楼观'),
            ('卷三 定善义 · 第七、华座观', '第七、华座观'),
            ('卷三 定善义 · 第八、像观', '第八、像　观'),
            ('卷三 定善义 · 第九、真身观', '第九、真身观'),
            ('卷三 定善义 · 第十、观音观', '第十、观音观'),
            ('卷三 定善义 · 第十一、势至观', '第十一、势至观'),
            ('卷三 定善义 · 第十二、普观', '第十二、普　观'),
            ('卷三 定善义 · 第十三、杂想观', '第十三、杂想观'),
            ('卷四 散善义 · 上品上生', '卷四 散善义'),
            ('卷四 散善义 · 上品中生', '上品中生'),
            ('卷四 散善义 · 上品下生', '上品下生'),
            ('卷四 散善义 · 中品上生', '第二、中辈观'),
            ('卷四 散善义 · 中品中生', '中品中生'),
            ('卷四 散善义 · 中品下生', '中品下生'),
            ('卷四 散善义 · 下品上生', '第三、下辈观'),
            ('卷四 散善义 · 下品中生', '下品中生'),
            ('卷四 散善义 · 下品下生', '下品下生'),
            ('卷四 散善义 · 得益分', '得益分'),
            ('卷四 散善义 · 流通分', '流通分'),
            ('卷四 散善义 · 耆阇分', '耆阇分'),
            ('卷四 散善义 · 后跋', '后跋'),
            ('附 莲宗二祖善导大师传略', '附　莲宗二祖善导大师传略'),
        ],
        'tail': None,
    },
    {
        'id': 's43', 'num': 43, 'title': '捷登乐邦速成佛', 'file': '05-捷登乐邦速成佛.txt',
        'by': '莲池大师 撰述 · 释大安 讲述',
        'toc': ('目录', None), 'chart': [('一、教起所因', '十、别解文义')],
        'chapters': [
            ('序引', '序引'),
            ('第一章 大悲悯念末法为作津梁', '第一章 大悲悯念末法为作津梁'),
            ('第二章 特于无量法门出胜方便', '第二章 特于无量法门出胜方便'),
            ('第三章 激扬生死凡夫令起欣厌', '第三章 激扬生死凡夫令起欣厌'),
            ('第四章 化导二乘执空不修净土', '第四章 化导二乘执空不修净土'),
            ('第五章 勉进初心菩萨亲近如来', '第五章 勉进初心菩萨亲近如来'),
            ('第六章 尽摄利钝诸根悉皆度脱', '第六章 尽摄利钝诸根悉皆度脱'),
            ('第七章 护持多障行人不遭堕落', '第七章 护持多障行人不遭堕落'),
            ('第八章 的指即有念心得入无念', '第八章 的指即有念心得入无念'),
            ('第九章 巧示因于往生实悟无生', '第九章 巧示因于往生实悟无生'),
            ('第十章 复明径路修行径中之径', '第十章 复明径路修行径中之径'),
            ('结语 总别融通成大业', '结语 总别融通成大业'),
            ('附录 东林佛号曲谱 · 念佛的心态与音声', '附录一'),
            ('印造佛经佛像之十大利益 · 回向', '印造佛经佛像之十大利益'),
        ],
        'tail': '〔咒轮图，图下小字：此咒置经书中，可灭误跨之罪〕',
    },
    {
        'id': 's44', 'num': 44, 'title': '莲宗十三祖师传', 'file': '06-莲宗十三祖师传.txt', 'by': '释大安 集述',
        'toc': ('目录', None),
        'chapters': [
            ('卷首 题取经诗', '东林文库'),
            ('序', '序'),
            ('第一章 莲宗之教起所因', '第一篇 净土教'),
            ('第二章 阿弥陀佛四十八愿', '第二章 阿弥陀佛四十八愿'),
            ('第三章 核心七愿之阐释', '第三章 核心七愿之阐释'),
            ('第四章 莲宗在中国的弘传', '第二篇 净土宗与中国'),
            ('第五章 中国莲宗十三祖的成立', '第五章 中国莲宗十三祖的成立'),
            ('第六章 · 一、晋初祖庐山东林慧远大师', '第六章 莲宗十三祖的生平与思想'),
            ('第六章 · 二、唐二祖长安光明善导大师', '二、唐二祖长安光明善导大师'),
            ('第六章 · 三、唐三祖南岳般舟承远大师', '三、唐三祖南岳般舟承远大师'),
            ('第六章 · 四、唐四祖五台竹林法照大师', '四、唐四祖五台竹林法照大师'),
            ('第六章 · 五、唐五祖新定乌龙少康大师', '五、唐五祖新定乌龙少康大师'),
            ('第六章 · 六、宋六祖杭州永明延寿大师', '六、宋六祖杭州永明延寿大师'),
            ('第六章 · 七、宋七祖杭州昭庆省常大师', '七、宋七祖杭州昭庆省常大师'),
            ('第六章 · 八、明八祖杭州云栖莲池大师', '八、明八祖杭州云栖莲池大师'),
            ('第六章 · 九、清九祖北天目灵峰蕅益大师', '九、清九祖北天目灵峰蕅益大师'),
            ('第六章 · 十、清十祖虞山普仁截流大师', '十、清十祖虞山普仁截流大师'),
            ('第六章 · 十一、清十一祖杭州梵天省庵大师', '十一、清十一祖杭州梵天省庵大师'),
            ('第六章 · 十二、清十二祖红螺资福彻悟大师', '十二、清十二祖红螺资福彻悟大师'),
            ('第六章 · 十三、民十三祖苏州灵岩印光大师', '十三、民十三祖苏州灵岩印光大师'),
            ('附 东林佛号曲谱及相关要点', '附 东林佛号曲谱及相关要点'),
        ],
        'tail': '江西庐山东林寺　东林祖庭 APP　大安法师新浪微博',
        # 列十三祖之名，此处两行粘成一行
        'split': {'八祖杭州云栖莲池大师九祖北天目灵峰蕅益大师': '九祖'},
        # 篇扉页只列篇名与本篇各章名，等同目录：留篇名，略章名（且作「净宗」，与正文章题「莲宗」不一）
        'divider': ['第一章 净宗之教起所因', '第二章 阿弥陀佛四十八愿', '第三章 核心七愿之阐释',
                    '第四章 净土宗在中国的弘传', '第五章 中国净宗十三祖的成立', '第六章 净宗十三祖的生平与思想'],
    },
    {
        'id': 's45', 'num': 45, 'title': '彼岸行——大安法师博语集', 'file': '07-彼岸行.txt', 'by': '大安法师',
        'toc': ('目录', None),
        'chapters': [
            *[(f'第一编 净业三福 · {t}', '第一编 净业三福' if i == 0 else t) for i, t in enumerate([
                '一、孝亲尊师', '二、慈心修善', '三、受持三皈', '四、具足众戒', '五、发菩提心', '六、深信因果', '七、诵经劝进'])],
            *[(f'第二编 净土超胜 · {t}', '第二编 净土超胜' if i == 0 else t) for i, t in enumerate([
                '一、大事因缘', '二、弥陀愿海', '三、依正庄严', '四、圆顿妙法', '五、三根普被'])],
            *[(f'第三编 净土资粮 · {t}', '第三编 净土资粮' if i == 0 else t) for i, t in enumerate([
                '一、厌欣二行', '二、深信切愿', '三、名号功德', '四、念佛方法', '五、净业精进', '六、感应道交'])],
            *[(f'第四编 往生品位 · {t}', '第四编 往生品位' if i == 0 else t) for i, t in enumerate([
                '一、临终关怀', '二、三辈九品'])],
            ('附录 东林佛号曲谱 · 念佛的心态与音声', '附录'),
            ('印造佛经佛像之十大利益 · 回向', '印造佛经佛像之十大利益'),
        ],
        'tail': '[咒轮图]',
    },
]

SCORE_NOTE = '〔曲谱见原书〕'
END = '。！？”』」）…：；!?'

# 无文字的插图占位与校对说明：整行略去
PIC = re.compile(r'^[〔\[](图版：|插图|封面图|编首插图|照片：|科判图|以上为原书封面|曲谱|原书第\d+页东林佛号曲谱|原书封底)')
# 图上有字的：书法、对联，留字，标记统一
CALLI = re.compile(r'^[〔\[](?:图版书法|图版对联|书法插页|书法)：(.+)[〕\]]$')
CALLI_BLOCK = re.compile(r'^〔书法页：原书第\d+页，文字转录如下。〕$')
SCORE_START = re.compile(r'^1=♭A-♭B')
SCORE_LINE = re.compile(r'^(1=♭A|♩=60|\||南\s+无\s+阿|○|\[引磬|0：四分休止符)')

# 小标题：原书目录里的条目，外加正文中同式样而目录未列的短行（四十八愿题、（一）生平 等）
HEAD = re.compile(r'^(第[一二三四五六七八九十]+[编章节讲篇、]|第[一二三四五六七八九十]+ .{2,14}愿$|[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|（\d+）|附[一二三]?[：: 　]|附录|\d+ ?．)')
HEAD_MAX = 34
HEAD_ALSO = {'回向偈', '题取经诗', '东林佛号曲谱', '念佛的心态与音声', '印造佛经佛像之十大利益',
             '念佛的心态与音声及东林佛号的唱念要领', '普为助印及读诵受持辗转流通者回向',
             '观经四帖疏科判图表一', '观经四帖疏科判图表二', '《弥陀疏钞》总启十门科表', '《观经四帖疏》科判'}

nows = lambda s: re.sub(r'[\s\u2060]+', '', s)


def _find(lines, text, start, skip=()):
    for i in range(start, len(lines)):
        if i in skip:
            continue
        if lines[i].rstrip() == text or lines[i].strip() == text:
            return i
    raise SystemExit(f'找不到起始行：{text}')


def _parse(book):
    """→ (章节列表 [(章名, [段落])], 略去的行 [(类别, 文本)], 源文全部非空行)"""
    raw = (SRC_DIR / book['file']).read_text('utf-8').split('\n')
    src = [x for x in raw if x.strip()]
    for x in book.get('merge', []):
        i = j = _find(raw, x, 0)
        while not raw[i].endswith('。'):
            j += 1
            raw[i] += raw[j].strip()
            raw[j] = ''
    for x, at in book.get('split', {}).items():
        i = _find(raw, x, 0)
        k = x.index(at)
        raw[i:i + 1] = [x[:k], x[k:]]
    n = len(raw)
    drop = {}            # 行号 → 略去类别

    # 目录：自「目录」行起，到指定行（或第一章正文标题的最后一次出现处）为止
    t0 = _find(raw, book['toc'][0], 0)
    front_end = t0
    # 目录（与照录目录的科判）里各章名都已出现过一遍，正文从最后一次出现处开始
    first = book['toc'][1]
    if not first:
        first = book['chapters'][0][1] if book['chapters'][0][1] != '东林文库' else book['chapters'][2][1]
    t1 = max(i for i in range(n) if raw[i].rstrip() == first)
    for i in range(t0, t1):
        if raw[i].strip():
            drop[i] = '目录'
    if book['tail']:
        for i in range(_find(raw, book['tail'], t1), n):
            if raw[i].strip():
                drop[i] = '封底'

    # 篇扉上的章名在后面还会作为正题出现，只略扉页这一次
    for x in book.get('divider', []):
        drop[_find(raw, x, t1)] = '篇扉章名'

    moved = set()        # 书法页的字：移到整段之后，次序单独核对
    guard = set()
    for a, b in book.get('chart', []):
        i = _find(raw, a, t1)
        guard.update(range(i, _find(raw, b, i) + 1))

    # 各章起始行
    starts, pos = [], t1
    for k, (title, anchor) in enumerate(book['chapters']):
        if k == 0 and anchor == '东林文库':
            starts.append(0)
            continue
        if anchor in ('序一', '序') and raw[_find(raw, anchor, 0)] and _find(raw, anchor, 0) < t0:
            starts.append(_find(raw, anchor, 0))
            continue
        i = _find(raw, anchor, pos, drop)
        starts.append(i)
        pos = i + 1
    has_front_chap = book['chapters'][0][1] == '东林文库'

    chapters = []
    for k, (title, anchor) in enumerate(book['chapters']):
        s = starts[k]
        e = starts[k + 1] if k + 1 < len(starts) else n
        idx = list(range(s, e))
        if k == 0 and not has_front_chap:      # 署名等封面文字放在第一章之首
            idx = list(range(0, front_end)) + idx
        paras, i, in_score = [], 0, False
        while i < len(idx):
            ln = idx[i]
            t = raw[ln].strip()
            i += 1
            if not t or ln in drop:
                continue
            if ln in guard:
                paras.append((GUARD + raw[ln].rstrip() if raw[ln].startswith('　') else t, 'chart'))
                continue
            if SCORE_START.match(t):
                in_score = True
                paras.append((SCORE_NOTE, 'site'))
            if in_score and SCORE_LINE.match(t):
                drop[ln] = '曲谱数字谱'
                continue
            in_score = False
            block = None
            if CALLI_BLOCK.match(t):
                drop[ln] = '图版说明'
                block = []
                while i < len(idx):
                    u = raw[idx[i]]
                    if u.strip() and not u.startswith('　　'):
                        break
                    if u.strip():
                        block.append(u.strip())
                        moved.add(idx[i])
                    i += 1
                text = '〔书法：' + '　'.join(block) + '〕'
            elif CALLI.match(t):
                text = '〔书法：' + CALLI.match(t).group(1) + '〕'
                moved.add(ln)
            elif PIC.match(t):
                drop[ln] = '图版说明'
                text = None
            else:
                paras.append((t, None))
                continue
            # 图版把一段话拦腰隔开：把后半截接回，图上文字放到整段之后
            if ln >= t1 and paras and paras[-1][1] is None and paras[-1][0][-1] not in END \
                    and len(paras[-1][0]) > 15 and not HEAD.match(paras[-1][0]) and nows(paras[-1][0]) not in HEAD_ALSO:
                while i < len(idx) and not raw[idx[i]].strip():
                    i += 1
                paras[-1] = (paras[-1][0] + raw[idx[i]].strip(), None)
                i += 1
            if text:
                paras.append((text, 'calli'))
        chapters.append((title, [p for p, _ in paras], {i for i, (_, k) in enumerate(paras) if k == 'chart'}))
    kept = ''.join(raw[i] for i in range(n) if i not in drop and i not in moved)
    return chapters, [(c, raw[i].strip()) for i, c in sorted(drop.items())], src, kept


def _heads(paras, toc):
    """→ 小标题在正文里的段序（章名那一行不算），阅读器据此排成标题样"""
    out = []
    for i, p in enumerate(paras):
        if p.startswith(GUARD) or p.startswith('〔') or len(p) > HEAD_MAX:
            continue
        if nows(p) in toc or nows(p) in HEAD_ALSO or (HEAD.match(p) and p[-1] not in END and not p.endswith(('，', '、'))):
            out.append(i)
    return out


def _verify(book, chapters, dropped, src, kept):
    """保真校验：① 源文每个字 = 写出 + 明列略去的行；② 除移到段后的书法字，写出的次序与源文逐字相同"""
    from collections import Counter
    mark = re.compile(r'^〔书法：(.*)〕$')
    out_all = [p for _, ps, _ in chapters for p in ps if p != SCORE_NOTE]
    out = Counter(nows(''.join(mark.sub(r'\1', p) for p in out_all)))
    s = Counter()
    for x in src:
        m = CALLI.match(x.strip())
        s.update(nows(m.group(1) if m else x))
    for _, x in dropped:
        s.subtract(nows(x))
    diff = {c: s[c] - out[c] for c in set(s) | set(out) if s[c] != out[c]}
    if diff:
        raise SystemExit(f'{book["title"]} 逐字校验不符：{diff}')
    a, b = nows(kept), nows(''.join(p for p in out_all if not mark.match(p)))
    if a != b:
        i = next((k for k in range(min(len(a), len(b))) if a[k] != b[k]), min(len(a), len(b)))
        raise SystemExit(f'{book["title"]} 次序不符：\n  源  …{a[max(0, i - 20):i + 20]}…\n  写出…{b[max(0, i - 20):i + 20]}…')


def build(out_text_dir: Path, verbose: bool = True):
    """→ library.json 用的 series 列表；源目录缺失则返回 []"""
    if not SRC_DIR.exists():
        return []
    result = []
    for book in BOOKS:
        chapters, dropped, src, kept = _parse(book)
        _verify(book, chapters, dropped, src, kept)
        dest = out_text_dir / book['id']
        dest.mkdir(parents=True, exist_ok=True)
        for f in dest.glob('*.txt'):
            f.unlink()
        toc = {nows(re.sub(r'\s*\d+$', '', x)) for c, x in dropped if c == '目录'} - {'目录'}
        index = []
        for n, (title, paras, chart) in enumerate(chapters, 1):
            # 首行写章名（阅读器会略去与章名相同的首行）；正文首行本就是章名时不重复
            cut = nows(paras[0]) == nows(title)
            body = paras[1:] if cut else paras
            text = '\n'.join([title] + body)
            (dest / f'{n:02d}.txt').write_text(text, 'utf-8')
            entry = {'n': n, 'title': title, 'path': f'{book["id"]}/{n:02d}.txt', 'chars': len(text)}
            heads = [i for i in _heads(body, toc) if i + cut not in chart]
            if heads:
                entry['heads'] = heads
            index.append(entry)
        # noAsk：莲宝的检索索引还没收这几部，页面上报「依据多少篇」时先不算进去；
        # 重灌索引（build-index.py）之后把这个标记拿掉
        result.append({'id': book['id'], 'num': book['num'], 'title': book['title'], 'by': book['by'], 'noAsk': True,
                       'count': len(index), 'chapters': index})
        if verbose:
            from collections import Counter
            c = Counter(k for k, _ in dropped)
            print(f'  {book["id"]} {book["title"]}：{len(index)} 章 {sum(x["chars"] for x in index)} 字，'
                  f'最长 {max(x["chars"] for x in index)}；逐字相符 ✅；略去 {dict(c)}')
    return result


def main():
    pub = ROOT / 'public'
    lib_path = pub / 'library.json'
    lib = json.loads(lib_path.read_text('utf-8'))
    new = build(pub / 'text')
    ids = {s['id'] for s in new}
    rest = [s for s in lib['series'] if s['id'] not in ids]
    at = next((i for i, s in enumerate(rest) if s['id'] == 'loose'), len(rest))
    lib['series'] = rest[:at] + new + rest[at:]
    lib['generatedAt'] = __import__('datetime').date.today().isoformat()
    # 两个数目只算大安法师文库；带 lib 标记的是另立的文库，各自另计
    own = [s for s in lib['series'] if not s.get('lib')]
    lib['seriesCount'] = len(own)
    lib['chapterCount'] = sum(s['count'] for s in own)
    lib_path.write_text(json.dumps(lib, ensure_ascii=False, indent=1), 'utf-8')
    print(f'✓ library.json：{lib["seriesCount"]} 部 / {lib["chapterCount"]} 篇')


if __name__ == '__main__':
    main()
