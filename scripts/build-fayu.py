#!/usr/bin/env python3
"""今日法语：由 scripts/fayu-365.json 生成 public/js/fayu-data.js。

句库（365 句 + 8 句节日备用句）与节日表由净土义理顾问从《印光大师文钞》《嘉言录》逐字对照选出，
原始资料、繁体原文、出处原注与和站内文钞的出入都留在 fayu-365.json；网站只带用得到的三栏：
t 法语（简体）· s 出处（显示用）· h 站内含这一句的文钞篇目。改句子请改 JSON 再跑本脚本：

    python3 -I scripts/build-fayu.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'scripts' / 'fayu-365.json'
OUT = ROOT / 'public' / 'js' / 'fayu-data.js'

d = json.loads(SRC.read_text(encoding='utf-8'))
quotes, spare, feasts = d['quotes'], d['spare'], d['feasts']
assert len(quotes) == 365, len(quotes)
assert [int(q['n']) for q in quotes] == list(range(1, 366))
assert len({q['t'] for q in quotes}) == 365, '有重复的句子'

def row(q):
    return '  ' + json.dumps({'t': q['t'], 's': q['s'], 'h': q['h']}, ensure_ascii=False, separators=(',', ':')) + ','

lines = [
    '// 由 scripts/build-fayu.py 依 scripts/fayu-365.json 生成，请勿手改。',
    '// 今日法语句库：365 句，一日一句（第 1 句配每年第 1 天）；FAYU_SPARE 是节日备用句；',
    '// FEAST_DAYS 的键是农历「月-日」，「月-last」指该月最后一天（小月廿九、大月三十）；',
    '// q 是当天配的句子：数字指 FAYU 的第几句（1 起），「b数字」指 FAYU_SPARE 的第几句。',
    'export const FAYU = [',
    *[row(q) for q in quotes],
    '];',
    '',
    'export const FAYU_SPARE = [',
    *[row(q) for q in spare],
    '];',
    '',
    'export const FEAST_DAYS = {',
    *[f"  '{f['key']}': {json.dumps({'name': f['name'], 'q': f['pair']}, ensure_ascii=False, separators=(',', ':'))}," for f in feasts],
    '};',
    '',
]
OUT.write_text('\n'.join(lines), encoding='utf-8')
print(f'{OUT.relative_to(ROOT)}: {len(quotes)} 句，备用 {len(spare)} 句，节日 {len(feasts)} 个，{OUT.stat().st_size // 1024} KB')
