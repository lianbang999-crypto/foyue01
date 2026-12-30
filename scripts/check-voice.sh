#!/usr/bin/env bash
# 线上语音自检：先让「朗读」念一句话，再把这句录音交给「语音转文字」，看转回来对不对。
# 不需要任何密钥，走的就是访客走的接口。Actions →「检查朗读与语音转文字」手动运行，或本机直接跑。
set -u
SITE="${SITE:-https://foyue.org}"
SAY='念佛的时候妄想很多，应该怎么办？'
T="$(mktemp -d)"; bad=0

echo "== 话筒有没有被网站自己的响应头禁掉"
curl -sS -m 30 -o /dev/null -D "$T/h" "$SITE/" && head -1 "$T/h"
if grep -i '^permissions-policy:' "$T/h" | grep -qi 'microphone=()'; then echo "坏：响应头禁用了话筒"; bad=1; else echo "好：没有禁用话筒"; fi

echo "== 朗读 /api/tts"
code=$(curl -sS -m 60 -o "$T/a.mp3" -w '%{http_code} %{content_type}' -H 'Content-Type: application/json' -d "{\"text\":\"$SAY\"}" "$SITE/api/tts")
echo "$code"
case "$code" in
  200\ audio/*) ffmpeg -v error -y -i "$T/a.mp3" -ar 16000 -ac 1 "$T/a.wav" ;;
  *) echo "坏：$(head -c 200 "$T/a.mp3")"; bad=1; espeak-ng -v cmn -s 130 -w "$T/e.wav" "$SAY" && ffmpeg -v error -y -i "$T/e.wav" -ar 16000 -ac 1 "$T/a.wav" ;;
esac

echo "== 语音转文字 /api/asr"
code=$(curl -sS -m 60 -o "$T/t.json" -w '%{http_code}' -H 'Content-Type: audio/wav' --data-binary "@$T/a.wav" "$SITE/api/asr")
echo "$code $(head -c 300 "$T/t.json")"
if [ "$code" = 200 ] && grep -q '念佛' "$T/t.json"; then echo "好：转回来了"; else echo "坏：没有转成"; bad=1; fi
exit $bad
