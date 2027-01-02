// 佛乐 Worker：/audio/<桶别名>/<key> 从对应 R2 桶流式提供音频（支持 Range 分段），
// 其余请求交给静态资源（public/，含文库文本 /text/*）。与旧站基础设施完全独立。

import { sectionAt, marksIn, entryTerms, entryIn, stagesIn, stageName, STAGE_BOOK } from './outline.js';
import { SSR_PATH, serveSSR, serveSitemap, serveLlms } from './ssr.js';
import { serveCss } from './css.js';
import { serveLian, serveSync, serveGongxiu } from './lian.js';
import { toSimplified, foldHan, cjkBigrams } from './zh.js';
import { loadSutras, findSutra, validateCitations, keySentences, plainSimplifier } from './sutra.js';

const BUCKETS = {
  daan: 'AUDIO_DAAN',           // 大安法师讲经
  yinguang: 'AUDIO_YINGUANG',   // 印光大师故事
  shengxian: 'AUDIO_SHENGXIAN', // 东林圣贤往生
  ysshu: 'AUDIO_YSSHU',         // 有声书（安士全书系 + 净土百问）
  fohao: 'AUDIO_FOHAO',         // 东林佛号
  dusong: 'AUDIO_DUSONG',       // 经典念诵
};

// 与 foyue.org 同一份内容的别名主机：一律 301/308 到 https://foyue.org 同路径
const MIRROR_HOSTS = new Set(['www.foyue.org', 'fayin.uk', 'www.fayin.uk', 'bo.foyue.org']);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // www 与裸域原是同一份内容两个地址：爬虫从 www 进来时，robots 里的 sitemap 指向另一个主机，
    // 有的抓取器因此不认；搜索引擎也得自己猜哪个是正本。一律 301 收归裸域（与 canonical 一致）。
    // fayin.uk、www.fayin.uk、bo.foyue.org 同理：也指到本 Worker、内容一模一样，一并收归，保留路径与查询串。
    // 只认 MIRROR_HOSTS 里这几个确切主机名，k.fayin.uk 等别的子域不受影响。
    // GET/HEAD 用 301；其余方法用 308，免得 POST 跳转后被浏览器改成 GET。
    if (MIRROR_HOSTS.has(url.hostname)) {
      url.hostname = 'foyue.org';
      url.protocol = 'https:';
      url.port = '';
      const m = request.method;
      return Response.redirect(url.toString(), m === 'GET' || m === 'HEAD' ? 301 : 308);
    }
    if (url.pathname.startsWith('/audio/')) {
      return serveAudio(request, env, url);
    }
    // 印光大师文钞并入文库（2026-12 改版）：同源转取 wenchao 站的静态数据
    if (url.pathname.startsWith('/wc/data/')) {
      return serveWenchao(request, url, ctx);
    }
    if (url.pathname === '/api/ask') {
      return serveAsk(request, env, url, ctx);
    }
    // 只检索、不生成：给 lotus 的莲宝读原文后自己作答（问法页仍走 /api/ask）
    if (url.pathname === '/api/ask/passages') {
      return servePassages(request, env, url, ctx);
    }
    // 检索链路自检：部署后一眼看出各路是否真的接上了（尤其关键词索引建没建好）
    if (url.pathname === '/api/ask/health') {
      return serveAskHealth(env);
    }
    if (url.pathname === '/api/tts') {
      return serveTts(request, env, ctx);
    }
    if (url.pathname === '/api/asr') {
      return serveAsr(request, env, url, ctx);
    }
    if (url.pathname === '/api/cc') {
      // 讲经音频的实时字幕接口已关闭（语音提问转文字是另一条：/api/asr）
      return new Response('字幕功能已关闭', { status: 404 });
    }
    if (url.pathname === '/api/i18n') {
      return serveI18n(request, env, ctx);
    }
    if (url.pathname === '/api/translate') {
      return serveTranslate(request, env, ctx);
    }
    if (url.pathname === '/api/cmt') {
      // 跨域放行：game 等子站也能读写留言（预检开放 GET/POST，业务逻辑不动 serveCmt）
      if (request.method === 'OPTIONS') {
        const h = corsHeaders(request);
        if (h['Access-Control-Allow-Origin']) h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
        return new Response(null, { status: 204, headers: h });
      }
      return withCors(await serveCmt(request, env), request);
    }
    if (url.pathname === '/api/report') {
      return serveReport(request, env);
    }
    if (url.pathname === '/api/askfb') {
      return serveAskFeedback(request, env);
    }
    if (url.pathname === '/api/like') {
      return serveLike(request, env);
    }
    if (url.pathname.startsWith('/api/admin/')) {
      return serveAdmin(request, env, url);
    }
    /* 校时：直播排播全靠客户端自己算「此刻该播哪一集」，本机时钟一偏，
       听到的就不是大众正在听的那一句，而人不自知。前端启动后问一次这里。
       回纯数字，十来个字节；务必不缓存，缓存过的时间就不是时间了。 */
    if (url.pathname === '/api/time') {
      return new Response(String(Date.now()), {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store, must-revalidate',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }
    // 莲号与功课同步（详见 worker/lian.js）
    if (url.pathname === '/api/lian') {
      return serveLian(request, env);
    }
    if (url.pathname === '/api/sync') {
      return serveSync(request, env);
    }
    if (url.pathname === '/api/gongxiu') {
      return serveGongxiu(request, env);
    }
    // 样式：源码按板块分文件，在边缘拼成一份下发（详见 worker/css.js）
    if (url.pathname === '/css/all.css') {
      return serveCss(request, env, url.origin);
    }
    // 讲记/问答/系列的真实路径：发带正文的可索引页面（详见 worker/ssr.js）
    if (SSR_PATH.test(url.pathname)) {
      return serveSSR(request, env, url);
    }
    // sitemap 按目录实时生成，收新内容时不必手工维护
    if (url.pathname === '/sitemap.xml') {
      return serveSitemap(env, url.origin);
    }
    // 给 AI 助手的站点说明，同样按目录实时生成
    if (url.pathname === '/llms.txt') {
      return serveLlms(env, url.origin);
    }
    return env.ASSETS.fetch(request);
  },
};

/* ================= 文转音频（阅读器朗读） =================
   POST /api/tts {text} → 硅基流动 CosyVoice2 合成 mp3。
   Key 存 Worker Secret SF_TTS_KEY（前端零接触）；同一段文字经边缘缓存复用，不重复计费。 */

async function serveTts(request, env, ctx) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!env.SF_TTS_KEY) return new Response('朗读服务未配置', { status: 503 });
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    if (env.TTS_RL) {
      const { success } = await env.TTS_RL.limit({ key: ip });
      if (!success) return new Response('朗读请求太频繁，请稍候再试', { status: 429 });
    }
  } catch { /* 限流器故障不阻断 */ }

  let text;
  try {
    text = String((await request.json()).text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  } catch { return new Response('Bad Request', { status: 400 }); }
  if (text.length < 2) return new Response('Bad Request', { status: 400 });

  // 边缘缓存：按文本哈希取回已合成的音频
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tts-v1:' + text));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const cacheKey = new Request(`https://tts-cache.bojingtai.internal/${hex}`);
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached;

  const sf = await fetch('https://api.siliconflow.cn/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SF_TTS_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'FunAudioLLM/CosyVoice2-0.5B',
      voice: 'FunAudioLLM/CosyVoice2-0.5B:benjamin',   // 沉稳男声，宜读讲记
      input: text,
      response_format: 'mp3',
      speed: 1,
    }),
  });
  if (!sf.ok) return new Response('朗读服务暂不可用', { status: 502 });
  const buf = await sf.arrayBuffer();
  const headers = { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=604800' };
  if (ctx) ctx.waitUntil(caches.default.put(cacheKey, new Response(buf.slice(0), { headers })));
  return new Response(buf, { headers });
}

/* ================= 语音提问转文字 =================
   POST /api/asr，正文就是一段录音（前端已统一成 16k 单声道 WAV，见 public/js/mic.js）→ { text }。
   先用硅基流动 SenseVoice（免费档，与问道同一把 SILICONFLOW_API_KEY），不成再用 Workers AI 的 Whisper。
   录音只在内存里过一遍，不存、不缓存，日志只记哪家、耗时与状态码，不记说了什么。 */

const ASR_MAX = 2_200_000;     // 一分钟 16k 单声道 WAV 约 1.92 MB，略留余地
const ASR_TYPES = { 'audio/wav': 'wav', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' };
const ASR_ATTEMPT_MS = 15000;  // 每家最多等这么久；两家合计 30 秒，前端等 40 秒

/** SenseVoice 会夹带语种情绪标记（<|zh|>）与表情符号；Whisper 时常给繁体。一律收拾成干净的简体。 */
function tidySpeech(t) {
  return toSimplified(String(t || '').replace(/<\|[^|]*\|>/g, '').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, ''))
    .replace(/\s+/g, ' ').trim().slice(0, 300);
}

function base64Of(buf) {
  const u8 = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

const ASR = {
  sf: {
    ready: (env) => !!env.SILICONFLOW_API_KEY,
    call: async (env, buf, type) => {
      const form = new FormData();
      form.append('model', env.SF_ASR_MODEL || 'FunAudioLLM/SenseVoiceSmall');
      form.append('file', new Blob([buf], { type }), `q.${ASR_TYPES[type]}`);
      // 不设 Content-Type：分隔串由 fetch 自己填
      const r = await fetch(`${SF_BASE}/audio/transcriptions`, {
        method: 'POST', headers: { Authorization: `Bearer ${env.SILICONFLOW_API_KEY}` }, body: form,
        signal: AbortSignal.timeout(ASR_ATTEMPT_MS),
      });
      if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 160)}`);
      return (await r.json()).text;
    },
  },
  workersai: {
    ready: (env) => !!env.AI,
    call: async (env, buf) => (await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
      audio: base64Of(buf), language: 'zh', vad_filter: true, condition_on_previous_text: false,
      initial_prompt: '念佛往生，信愿行，阿弥陀佛，净土法门。',
    })).text,
  },
};

/** 自检：GET /api/asr 送一秒轻音给每一家，看通不通。只回状态，不回密钥与上游原话；结果缓存五分钟，刷不出用量。 */
async function serveAsrCheck(env, ctx) {
  const key = new Request('https://asr-check.bojingtai.internal/v1');
  const hit = await caches.default.match(key);
  if (hit) return hit;
  const n = 16000;
  const v = new DataView(new ArrayBuffer(44 + n * 2));
  [0x52494646, 0, 0x57415645, 0x666d7420].forEach((w, i) => v.setUint32(i * 4, w));   // RIFF·WAVEfmt
  v.setUint32(4, 36 + n * 2, true); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, n, true); v.setUint32(28, n * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  v.setUint32(36, 0x64617461); v.setUint32(40, n * 2, true);                          // data
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 6) * 3000, true);
  const out = {};
  await Promise.all(Object.keys(ASR).map(async (p) => {
    if (!ASR[p].ready(env)) { out[p] = 'not configured'; return; }
    const t0 = Date.now();
    try { await within(ASR[p].call(env, v.buffer, 'audio/wav'), ASR_ATTEMPT_MS, 'asr'); out[p] = `ok ${Date.now() - t0}ms`; }
    catch (e) { out[p] = /^\d{3}\b/.exec(e?.message || '')?.[0] || failLabel(e); }
  }));
  const res = json(out);
  res.headers.set('Cache-Control', 'public, max-age=300');
  ctx.waitUntil(caches.default.put(key, res.clone()));
  return res;
}

async function serveAsr(request, env, url, ctx) {
  if (request.method === 'GET') return serveAsrCheck(env, ctx);
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  // 只给本站页面用：别站的网页借访客的浏览器来转，不收
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return new Response('Forbidden', { status: 403 });
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (!ASR_TYPES[type]) return new Response('Unsupported Media Type', { status: 415 });
  if (Number(request.headers.get('Content-Length')) > ASR_MAX) return new Response('录音太长', { status: 413 });
  try {
    if (env.ASR_RL) {
      const { success } = await env.ASR_RL.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
      if (!success) return new Response('语音转文字用得太频繁，请稍候再试', { status: 429 });
    }
  } catch { /* 限流器故障不阻断 */ }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > ASR_MAX) return new Response('录音太长', { status: 413 });
  if (buf.byteLength < 1000) return new Response('Bad Request', { status: 400 });

  const ways = ['sf', 'workersai'].filter((p) => ASR[p].ready(env));
  for (const p of ways) {
    const t0 = Date.now();
    try {
      const text = tidySpeech(await within(ASR[p].call(env, buf, type), ASR_ATTEMPT_MS, 'asr'));
      console.log(`[asr] ${p} ${Date.now() - t0}ms ok`);
      return new Response(JSON.stringify({ text }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    } catch (e) {
      console.warn(`[asr] ${p} ${Date.now() - t0}ms ${failLabel(e)} ${String(e?.message || '').slice(0, 200)}`);
    }
  }
  return new Response(ways.length ? '语音转文字服务暂不可用' : '语音转文字服务未配置', { status: ways.length ? 502 : 503 });
}

/* ================= 界面多语言（AI 翻译） =================
   POST /api/i18n {lang, texts[]} → { map: {原文: 译文} }
   免费小模型批量翻译界面字符串；逐条边缘缓存，同一字符串全网只翻一次。 */

const I18N_LANGS = { en: 'English', ja: 'Japanese' };

async function i18nCacheKey(lang, text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`i18n-v1:${lang}${text}`));
  const hex = [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
  return new Request(`https://i18n-cache.bojingtai.internal/${lang}/${hex}`);
}

async function serveI18n(request, env, ctx) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!env.SF_TTS_KEY) return new Response('翻译服务未配置', { status: 503 });

  let lang, texts;
  try {
    const body = await request.json();
    lang = String(body.lang || '');
    texts = (Array.isArray(body.texts) ? body.texts : [])
      .map((t) => String(t).trim()).filter((t) => t && t.length <= 300);
  } catch { return new Response('Bad Request', { status: 400 }); }
  if (!I18N_LANGS[lang] || !texts.length) return new Response('Bad Request', { status: 400 });
  texts = [...new Set(texts)].slice(0, 60);

  // 先取边缘缓存，只把没见过的送模型
  const map = {};
  const misses = [];
  for (const t of texts) {
    const hit = await caches.default.match(await i18nCacheKey(lang, t));
    if (hit) map[t] = await hit.text();
    else misses.push(t);
  }

  if (misses.length) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    try {
      if (env.I18N_RL) {
        const { success } = await env.I18N_RL.limit({ key: ip });
        if (!success) return new Response('翻译请求太频繁，请稍候再试', { status: 429 });
      }
    } catch { /* 限流器故障不阻断 */ }

    const sf = await fetch(SF_BASE + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SF_TTS_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env.SF_I18N_MODEL || 'Qwen/Qwen3.5-9B',
        messages: [
          { role: 'system', content:
            `You translate UI strings of a Pure Land Buddhist audio app from Chinese to ${I18N_LANGS[lang]}.\n`
            + 'Rules: use standard Buddhist terminology (e.g. 南无阿弥陀佛 → Namo Amitabha); keep strings short like UI labels; '
            + 'preserve any numbers, punctuation style and placeholders; '
            + 'reply with ONLY a JSON array of translated strings, same length and order as the input array.' },
          { role: 'user', content: JSON.stringify(misses) },
        ],
        max_tokens: 2000, temperature: 0.2, enable_thinking: false,
      }),
    });
    if (!sf.ok) return new Response('翻译服务暂不可用', { status: 502 });
    let out = [];
    try {
      const raw = (await sf.json()).choices?.[0]?.message?.content || '';
      const m = raw.match(/\[[\s\S]*\]/);
      out = JSON.parse(m ? m[0] : raw);
    } catch { out = []; }
    if (Array.isArray(out) && out.length === misses.length) {
      for (let i = 0; i < misses.length; i++) {
        const v = String(out[i] ?? '').trim();
        if (!v) continue;
        map[misses[i]] = v;
        const key = await i18nCacheKey(lang, misses[i]);
        const res = new Response(v, { headers: { 'Cache-Control': 'public, max-age=2592000' } });
        if (ctx) ctx.waitUntil(caches.default.put(key, res));
      }
    }
  }

  return json({ map });
}

/* ================= 正文 / 经典 多语言（整站翻译） =================
   POST /api/translate {lang, texts[]} → { map:{原文:译文}, model, note }
   与 /api/i18n 分工：i18n 走免费小模型只翻界面标签；本接口走 OpenRouter 高质量模型，
   翻讲记正文 / 经典 / 长段落，供 game·wenchao·foyue 三站「AI 翻译」按钮整站调用。
   铁律：机器翻译只作参考，中文原文为准；前端并列展示、可随时切回原文，绝不销毁原文。
   逐条 SHA-256 边缘缓存（正文稳定、命中率高，缓存 90 天）；跨站 CORS 放行 *.foyue.org。 */

const TRANS_LANGS = {
  en: 'English', ja: 'Japanese', ko: 'Korean', 'zh-Hant': 'Traditional Chinese',
  fr: 'French', de: 'German', es: 'Spanish', pt: 'Portuguese', it: 'Italian',
  ru: 'Russian', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian', hi: 'Hindi', ar: 'Arabic',
};
const TRANS_NOTE = 'AI机器翻译，仅供参考，以中文原文为准';

// 只放行 foyue.org 及其子域（game / wenchao 等），外加本地开发
const ALLOW_ORIGIN = /^https?:\/\/([a-z0-9-]+\.)?foyue\.org$|^http:\/\/localhost(:\d+)?$/i;
function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const h = { Vary: 'Origin' };
  if (ALLOW_ORIGIN.test(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}
const corsJson = (request, data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(request) },
  });

// 给既有响应补跨域头：Origin 命中白名单时回显 + Vary（路由层套用，不动原处理函数逻辑）
function withCors(resp, request) {
  const origin = request.headers.get('Origin') || '';
  if (!ALLOW_ORIGIN.test(origin)) return resp;
  const out = new Response(resp.body, resp);   // 复制响应后改头（原响应头可能不可变）
  out.headers.set('Access-Control-Allow-Origin', origin);
  out.headers.append('Vary', 'Origin');
  return out;
}

async function transCacheKey(model, lang, text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`trans-v1:${model}:${lang}${text}`));
  const hex = [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
  return new Request(`https://trans-cache.bojingtai.internal/${lang}/${hex}`);
}

async function serveTranslate(request, env, ctx) {
  // CORS 预检
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
  if (request.method !== 'POST') return corsJson(request, { error: 'Method Not Allowed' }, 405);
  if (!env.OPENROUTER_KEY) return corsJson(request, { error: '翻译服务未配置' }, 503);

  const model = env.OR_TRANSLATE_MODEL || 'deepseek/deepseek-chat';

  let lang, texts;
  try {
    const body = await request.json();
    lang = String(body.lang || '');
    texts = (Array.isArray(body.texts) ? body.texts : [])
      .map((t) => String(t).replace(/\s+/g, ' ').trim()).filter((t) => t && t.length <= 2000);
  } catch { return corsJson(request, { error: 'Bad Request' }, 400); }
  if (!TRANS_LANGS[lang] || !texts.length) return corsJson(request, { error: 'Bad Request' }, 400);
  texts = [...new Set(texts)].slice(0, 40);   // 每批最多 40 段，前端自行分批

  // 先取边缘缓存，只把没见过的送模型
  const map = {};
  const misses = [];
  for (const t of texts) {
    const hit = await caches.default.match(await transCacheKey(model, lang, t));
    if (hit) map[t] = await hit.text();
    else misses.push(t);
  }

  if (misses.length) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    try {
      if (env.TRANS_RL) {
        const { success } = await env.TRANS_RL.limit({ key: ip });
        if (!success) return corsJson(request, { error: '翻译请求太频繁，请稍候再试' }, 429);
      }
    } catch { /* 限流器故障不阻断 */ }

    const or = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://foyue.org',
        'X-Title': 'Foyue Buddhist Translator',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content:
            'You are a professional translator of Chinese Pure Land Buddhist teachings and scriptures. '
            + `Translate each Chinese passage into ${TRANS_LANGS[lang]}.\n`
            + 'Rules:\n'
            + '- Use established Buddhist terminology (南无阿弥陀佛 → Namo Amitābha; 净土 → Pure Land; 往生 → rebirth in the Pure Land; 娑婆 → Sahā world).\n'
            + '- Be faithful and accurate. Do NOT add, omit, summarize, or reinterpret. This is a reference rendering of sacred/teaching material — fidelity over embellishment.\n'
            + '- Preserve paragraph meaning, numbers, proper names of masters and sutras (add romanization where helpful), and target-language punctuation.\n'
            + '- Reply with ONLY a JSON array of translated strings, same length and order as the input array. No commentary, no markdown.' },
          { role: 'user', content: JSON.stringify(misses) },
        ],
        temperature: 0.2, max_tokens: 4000,
      }),
    });
    if (!or.ok) return corsJson(request, { error: '翻译服务暂不可用' }, 502);
    let out = [];
    try {
      const raw = (await or.json()).choices?.[0]?.message?.content || '';
      const m = raw.match(/\[[\s\S]*\]/);
      out = JSON.parse(m ? m[0] : raw);
    } catch { out = []; }
    if (Array.isArray(out) && out.length === misses.length) {
      for (let i = 0; i < misses.length; i++) {
        const v = String(out[i] ?? '').trim();
        if (!v) continue;
        map[misses[i]] = v;
        const key = await transCacheKey(model, lang, misses[i]);
        const res = new Response(v, { headers: { 'Cache-Control': 'public, max-age=7776000' } }); // 90 天
        if (ctx) ctx.waitUntil(caches.default.put(key, res));
      }
    }
  }

  return corsJson(request, { map, model, note: TRANS_NOTE });
}

/* ================= 直播留言（同修在此） =================
   GET  /api/cmt?after=<id>  → { notice, items:[{id,name,text,ts}] } 增量轮询
   POST /api/cmt {dev,name,text,ep} → 频控 + 封禁 + 屏蔽词校验后入库（不预审，后台可删可封） */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

async function metaGet(env, k) {
  const row = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first();
  return row ? row.v : '';
}
async function metaSet(env, k, v) {
  await env.DB.prepare('INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)').bind(k, String(v)).run();
}

/* 同时在线人数：设备心跳 upsert + 时间窗内计数（真实统计，不虚增） */
const ONLINE_WINDOW = 75000;   // 在线判定窗（毫秒），略大于前端 30 秒轮询间隔
let onlineReady = false;
async function ensureOnline(env) {
  if (onlineReady) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS online (dev TEXT PRIMARY KEY, ts INTEGER NOT NULL)').run();
  onlineReady = true;
}
async function liveOnline(env, dev) {
  await ensureOnline(env);
  const now = Date.now();
  if (dev && /^[a-zA-Z0-9-]{8,40}$/.test(dev)) {
    await env.DB.prepare('INSERT INTO online (dev, ts) VALUES (?, ?) ON CONFLICT(dev) DO UPDATE SET ts = excluded.ts')
      .bind(dev, now).run();
  }
  if (Math.random() < 0.05) {   // 概率性清理过期心跳，防表无限增长
    await env.DB.prepare('DELETE FROM online WHERE ts < ?').bind(now - 600000).run();
  }
  const row = await env.DB.prepare('SELECT COUNT(*) n FROM online WHERE ts > ?').bind(now - ONLINE_WINDOW).first();
  return row ? row.n : 0;
}

async function serveCmt(request, env) {
  if (request.method === 'GET') {
    const params = new URL(request.url).searchParams;
    const ep = String(params.get('ep') || '').slice(0, 60);
    const me = String(params.get('dev') || '').trim();
    // mine：是否本设备的发言（聊天气泡靠右用）；只回布尔，不外泄任何设备标识
    const pack = (rows) => rows.map((r) => ({ id: r.id, name: r.name, text: r.text, ts: r.ts, mine: r.dev === me ? 1 : 0 }));
    if (ep) {   // 按集拉留言（播放器「闻法留言」抽屉用），最新在前
      const { results } = await env.DB.prepare(
        'SELECT id,dev,name,text,ts FROM comments WHERE ep = ? ORDER BY id DESC LIMIT 60').bind(ep).all();
      return json({ items: pack(results) });
    }
    const after = Number(params.get('after')) || 0;
    const online = await liveOnline(env, me);   // 顺带上报/统计在线心跳
    const { results } = after
      ? await env.DB.prepare('SELECT id,dev,name,text,ts FROM comments WHERE id > ? ORDER BY id ASC LIMIT 50').bind(after).all()
      : await env.DB.prepare('SELECT id,dev,name,text,ts FROM comments ORDER BY id DESC LIMIT 50').all();
    const items = pack(after ? results : results.reverse());
    return json({ notice: await metaGet(env, 'notice'), items, online });
  }
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  let dev, name, text, ep;
  try {
    const body = await request.json();
    dev = String(body.dev || '').trim();
    name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 14);
    text = String(body.text || '').replace(/\s+/g, ' ').trim();
    ep = String(body.ep || '').trim().slice(0, 60);
  } catch { return new Response('Bad Request', { status: 400 }); }
  if (!/^[a-zA-Z0-9-]{8,40}$/.test(dev) || name.length < 2) return new Response('Bad Request', { status: 400 });
  if (!text) return new Response('留言不能为空', { status: 400 });
  if (text.length > 150) return new Response('留言最长 150 字', { status: 400 });

  // 频控（本机设备 + IP 双键）
  try {
    if (env.CMT_RL) {
      const { success } = await env.CMT_RL.limit({ key: `${dev}:${ip}` });
      if (!success) return new Response('发言太频繁，请稍候再试', { status: 429 });
    }
  } catch { /* 限流器故障不阻断 */ }

  // 封禁校验
  const ban = await env.DB.prepare('SELECT dev FROM banned WHERE dev = ?').bind(dev).first();
  if (ban) return new Response('留言功能暂不可用', { status: 403 });

  // 屏蔽词（后台可维护，JSON 数组，子串匹配）
  try {
    const words = JSON.parse(await metaGet(env, 'badwords') || '[]');
    const hit = words.find((w) => w && text.includes(w));
    if (hit) return new Response('留言包含不合适的内容，请修改后再发', { status: 422 });
  } catch { /* 词表损坏时不拦截 */ }

  const r = await env.DB.prepare('INSERT INTO comments (dev,name,text,ep,ts) VALUES (?,?,?,?,?)')
    .bind(dev, name, text, ep, Date.now()).run();
  return json({ ok: true, id: r.meta.last_row_id });
}

/* ================= 报错 / 纠错上报 =================
   POST /api/report {dev,site,kind,target,text,contact} → { ok, id }
   主站与游戏站共用（CORS 放行 *.foyue.org），后台 admin 统一处理。 */

async function serveReport(request, env) {
  // CORS 预检
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
  if (request.method !== 'POST') return corsJson(request, { error: 'Method Not Allowed' }, 405);

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  let dev, site, kind, target, text, contact;
  try {
    const body = await request.json();
    dev = String(body.dev || '').trim();
    site = String(body.site || '').trim().slice(0, 20);
    kind = String(body.kind || '').replace(/\s+/g, ' ').trim().slice(0, 20);
    target = String(body.target || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    text = String(body.text || '').replace(/\s+/g, ' ').trim();
    contact = String(body.contact || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  } catch { return corsJson(request, { error: 'Bad Request' }, 400); }
  if (!/^[a-zA-Z0-9-]{8,40}$/.test(dev)) return corsJson(request, { error: 'Bad Request' }, 400);
  if (site !== 'game' && site !== 'foyue') site = '';   // 来源只认两站，其余归空
  if (!text) return corsJson(request, { error: '请填写问题描述' }, 400);
  if (text.length > 300) return corsJson(request, { error: '描述最长 300 字' }, 400);
  const ua = (request.headers.get('User-Agent') || '').slice(0, 200);

  // 频控：REPORT_RL 优先，缺省退用留言限流 CMT_RL；限流器故障不阻断
  try {
    const rl = env.REPORT_RL || env.CMT_RL;
    if (rl) {
      const { success } = await rl.limit({ key: `${dev}:${ip}` });
      if (!success) return corsJson(request, { error: '提交太频繁，请稍候再试' }, 429);
    }
  } catch { /* 限流器故障不阻断 */ }

  // 封禁校验（与留言共用 banned 表）
  const ban = await env.DB.prepare('SELECT dev FROM banned WHERE dev = ?').bind(dev).first();
  if (ban) return corsJson(request, { error: '上报功能暂不可用' }, 403);

  const r = await env.DB.prepare(
    'INSERT INTO reports (dev,site,kind,target,text,contact,ua,status,ts) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(dev, site, kind, target, text, contact, ua, 'open', Date.now()).run();
  return corsJson(request, { ok: true, id: r.meta.last_row_id });
}

/* ================= 随喜（功德点赞，按集计数） =================
   GET  /api/like?ep=<集>&dev=<设备>  → { count, liked }
   POST /api/like {ep,dev}            → 切换随喜（同设备同集只算一次），返回最新 { count, liked } */

let likesReady = false;
async function ensureLikes(env) {
  if (likesReady) return;
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS likes (ep TEXT NOT NULL, dev TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (ep, dev))'
  ).run();
  likesReady = true;
}
async function likeCount(env, ep) {
  const c = await env.DB.prepare('SELECT COUNT(*) n FROM likes WHERE ep = ?').bind(ep).first();
  return c ? c.n : 0;
}
async function serveLike(request, env) {
  await ensureLikes(env);
  if (request.method === 'GET') {
    const params = new URL(request.url).searchParams;
    const ep = String(params.get('ep') || '').slice(0, 60);
    const dev = String(params.get('dev') || '').trim();
    if (!ep) return json({ count: 0, liked: false });
    let liked = false;
    if (/^[a-zA-Z0-9-]{8,40}$/.test(dev)) {
      liked = !!(await env.DB.prepare('SELECT 1 FROM likes WHERE ep = ? AND dev = ?').bind(ep, dev).first());
    }
    return json({ count: await likeCount(env, ep), liked });
  }
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

  let ep, dev;
  try {
    const body = await request.json();
    ep = String(body.ep || '').trim().slice(0, 60);
    dev = String(body.dev || '').trim();
  } catch { return new Response('Bad Request', { status: 400 }); }
  if (!ep || !/^[a-zA-Z0-9-]{8,40}$/.test(dev)) return new Response('Bad Request', { status: 400 });

  const mine = await env.DB.prepare('SELECT 1 FROM likes WHERE ep = ? AND dev = ?').bind(ep, dev).first();
  if (mine) await env.DB.prepare('DELETE FROM likes WHERE ep = ? AND dev = ?').bind(ep, dev).run();
  else await env.DB.prepare('INSERT INTO likes (ep, dev, ts) VALUES (?,?,?)').bind(ep, dev, Date.now()).run();
  return json({ count: await likeCount(env, ep), liked: !mine });
}

/* ================= 管理后台接口 =================
   鉴权：Authorization: Bearer <ADMIN_TOKEN>（Worker Secret）。
   /admin.html 静态管理页调用；覆盖留言删除、设备封禁、公告、屏蔽词。 */

async function serveAdmin(request, env, url) {
  if (!env.ADMIN_TOKEN) return new Response('后台未配置', { status: 503 });

  /* 口令暴力破解防护：按来源 IP 记失败次数，5 次锁 10 分钟。
     注意先验口令再判锁：口令正确一律放行，免得管理员输错几次把自己关在门外；
     攻击者没有正确口令，照样被锁，防护不因此打折。 */
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const failKey = 'admfail:' + ip;
  const lockKey = 'admlock:' + ip;
  if (request.headers.get('Authorization') === `Bearer ${env.ADMIN_TOKEN}`) {
    if (await metaGet(env, failKey)) await metaSet(env, failKey, '0');
    if (await metaGet(env, lockKey)) await metaSet(env, lockKey, '0');
  } else {
    const lock = Number(await metaGet(env, lockKey) || 0);
    if (lock > Date.now()) {
      return new Response(`尝试过多，请 ${Math.ceil((lock - Date.now()) / 60000)} 分钟后再试`, { status: 429 });
    }
    const fails = Number(await metaGet(env, failKey) || 0) + 1;
    if (fails >= 5) {
      await metaSet(env, lockKey, String(Date.now() + 10 * 60 * 1000));
      await metaSet(env, failKey, '0');
    } else {
      await metaSet(env, failKey, String(fails));
    }
    return new Response('Unauthorized', { status: 401 });
  }
  const path = url.pathname.slice('/api/admin/'.length);

  // 操作日志：谁在何时改了什么（读接口不记）
  const audit = async (action, detail) => {
    try {
      await env.DB.prepare('INSERT INTO admin_log (ts, ip, action, detail) VALUES (?,?,?,?)')
        .bind(Date.now(), ip, action, String(detail || '').slice(0, 200)).run();
    } catch { /* 日志失败不影响主流程 */ }
  };

  /* 灌全文索引。scripts/push-kb.py 分批 POST 过来，服务端现算 bigram 再写 D1。
     为什么不在本地生成 SQL 再 wrangler d1 execute：实测每次调用光启动就 40 秒，
     且 390KB 的文件就开始超时 —— 5 万行要跑五个多小时，且一路在断。
     经这个接口走一条连接批量推，几分钟的事。
     bigram 在服务端算还有一层好处：与查询时用的是同一个 cjkBigrams，
     两边永远不可能切法不一致 —— 那种不一致不报错、只是「搜不到」，最难查。 */
  if (request.method === 'POST' && path === 'kbindex') {
    if (!env.KB) return json({ error: 'KB 未绑定' }, 503);
    const reset = url.searchParams.get('reset') === '1';
    try {
      if (reset) {
        await env.KB.exec('DROP TABLE IF EXISTS chunks_fts');
        await env.KB.exec('CREATE VIRTUAL TABLE chunks_fts USING fts5('
          + 'bigrams, cid UNINDEXED, text UNINDEXED, title UNINDEXED, '
          + 'series UNINDEXED, path UNINDEXED, kind UNINDEXED)');
        await audit('kbindex-reset', '');
        return json({ ok: true, reset: true });
      }
      const rows = (await request.json()).rows;
      if (!Array.isArray(rows) || !rows.length) return json({ error: 'Bad Request' }, 400);
      const stmt = env.KB.prepare(
        'INSERT INTO chunks_fts(bigrams,cid,text,title,series,path,kind) VALUES (?,?,?,?,?,?,?)');
      await env.KB.batch(rows.map((r) => stmt.bind(
        cjkBigrams(r.text || '').join(' '),
        String(r.cid || ''), String(r.text || ''), String(r.title || ''),
        String(r.series || ''), String(r.path || ''), String(r.kind || ''))));
      return json({ ok: true, n: rows.length });
    } catch (e) {
      return json({ error: String(e && e.message || e).slice(0, 200) }, 500);
    }
  }

  /* 问道反馈的查看与处理不在这里 —— 控制台（foyue-admin）与本站同 zone，
     直接绑了 bojingtai-cmt 读 ask_feedback，不必绕一道跨站接口。
     写入仍在本站：见 serveAskFeedback（页面上的赞踩）。 */

  if (request.method === 'GET' && path === 'audit') {
    try {
      const { results } = await env.DB.prepare(
        'SELECT ts, ip, action, detail FROM admin_log ORDER BY id DESC LIMIT 100').all();
      return json({ items: results });
    } catch { return json({ items: [] }); }
  }

  if (request.method === 'GET' && path === 'overview') {
    // 「今日」按北京时间起算（Worker 运行在 UTC）
    const now = Date.now();
    const dayStart = now - ((now + 8 * 3600000) % 86400000);
    const total = (await env.DB.prepare('SELECT COUNT(*) n FROM comments').first()).n;
    const today = (await env.DB.prepare('SELECT COUNT(*) n FROM comments WHERE ts >= ?').bind(dayStart).first()).n;
    const banned = (await env.DB.prepare('SELECT dev,ts FROM banned ORDER BY ts DESC').all()).results;
    let badwords = [];
    try { badwords = JSON.parse(await metaGet(env, 'badwords') || '[]'); } catch { /* 忽略 */ }
    return json({ total, today, banned, notice: await metaGet(env, 'notice'), badwords });
  }
  if (request.method === 'GET' && path === 'comments') {
    const { results } = await env.DB.prepare(
      'SELECT c.id,c.dev,c.name,c.text,c.ep,c.ts,(b.dev IS NOT NULL) banned FROM comments c LEFT JOIN banned b ON b.dev = c.dev ORDER BY c.id DESC LIMIT 200').all();
    return json({ items: results });
  }
  if (request.method === 'GET' && path === 'reports') {
    // 报错/纠错列表：?status=open|done|ignored 过滤，缺省全部；openCount 供概览与标题计数
    const st = String(url.searchParams.get('status') || '');
    const { results } = ['open', 'done', 'ignored'].includes(st)
      ? await env.DB.prepare('SELECT id,dev,site,kind,target,text,contact,ua,status,ts FROM reports WHERE status = ? ORDER BY id DESC LIMIT 200').bind(st).all()
      : await env.DB.prepare('SELECT id,dev,site,kind,target,text,contact,ua,status,ts FROM reports ORDER BY id DESC LIMIT 200').all();
    const openCount = (await env.DB.prepare("SELECT COUNT(*) n FROM reports WHERE status = 'open'").first()).n;
    return json({ items: results, openCount });
  }
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

  let body;
  try { body = await request.json(); } catch { return new Response('Bad Request', { status: 400 }); }

  if (path === 'del') {
    const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map(Number).filter(Boolean);
    if (!ids.length) return new Response('Bad Request', { status: 400 });
    await env.DB.prepare(`DELETE FROM comments WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).run();
    await audit('删除留言', 'id=' + ids.join(','));
    return json({ ok: true, n: ids.length });
  }
  if (path === 'ban' || path === 'unban') {
    const dev = String(body.dev || '').trim();
    if (!dev) return new Response('Bad Request', { status: 400 });
    if (path === 'ban') await env.DB.prepare('INSERT OR REPLACE INTO banned (dev,ts) VALUES (?,?)').bind(dev, Date.now()).run();
    else await env.DB.prepare('DELETE FROM banned WHERE dev = ?').bind(dev).run();
    await audit(path === 'ban' ? '封禁设备' : '解封设备', dev);
    return json({ ok: true });
  }
  if (path === 'notice') {
    await env.DB.prepare('INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)')
      .bind('notice', String(body.text || '').trim().slice(0, 200)).run();
    await audit('改公告', String(body.text || '').slice(0, 60) || '（撤下）');
    return json({ ok: true });
  }
  if (path === 'reports/mark') {
    // 报错处理状态流转：open（待处理）/ done（已办）/ ignored（忽略）
    const id = Number(body.id);
    const status = String(body.status || '');
    if (!id || !['open', 'done', 'ignored'].includes(status)) return new Response('Bad Request', { status: 400 });
    await env.DB.prepare('UPDATE reports SET status = ? WHERE id = ?').bind(status, id).run();
    return json({ ok: true });
  }
  if (path === 'badwords') {
    const words = (Array.isArray(body.words) ? body.words : []).map((w) => String(w).trim()).filter(Boolean).slice(0, 200);
    await env.DB.prepare('INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)').bind('badwords', JSON.stringify(words)).run();
    return json({ ok: true, n: words.length });
  }
  return new Response('Not Found', { status: 404 });
}

/* ================= 问道 RAG 接口 =================

   流程（每一步都 best-effort：任一步出事都退回更笨但可用的做法，不让问道整个哑掉）：

     追问改写 → 改写检索式+关键名相 → 【向量召回 ∥ 关键词召回】→ RRF 融合
     → 去重 → 重排取 8 → 取回父段落 → 依资料流式作答(SSE) → 引用逐字自检

   两处与「只用向量」的老做法相比要紧的：

   · **关键词召回**。「戒杀」「十念记数」这类短名相在长句里语义占比太小，
     纯向量常常召不回；D1 那份重叠二元索引专治这个。两路各有所长，故用 RRF 融合，
     而不是谁压倒谁。

   · **小块检索、大块喂入**。命中的是 700 字的小块，但喂给模型的是它在原文里
     所在的那一大段（PARENT_CHARS）—— 切块难免把一句话拦腰截断，只喂小块，
     模型看到的就是半句话。父段落不进索引，查询时按 path 从 ASSETS 现取。
     引用卡片仍用精确小块，便于逐字核对。

   Key 存于 Worker Secret，前端不接触硅基流动。 */

const SF_BASE = 'https://api.siliconflow.cn/v1';

const TOP_K = 8;                 // 最终喂给模型的段数
const VEC_TOPK = 24;             // 单路向量召回上限（放宽些，留给去重与重排挑）
const LEX_TOPK = 30;             // 关键词召回上限
const RERANK_POOL = 16;          // 送进重排的候选上限
const RRF_K = 60;                // RRF 融合常数：越大越平滑，弱化各路头部的绝对名次
const PARENT_CHARS = 1100;       // 父段落喂入的字数上限
const USE_CONDENSE = true;       // 多轮追问改写
const USE_QUERY_REWRITE = true;  // 改写检索式 + 抽关键名相
const USE_HYBRID = true;         // 关键词召回（缺 KB 绑定时自动退回纯向量）
const USE_RERANK = true;         // 交叉编码器重排
/* 相关度下限（重排分 0~1）：低于此数视同「文库里确实没有」，交给护栏拒答。
   非有不可 —— 向量检索对再离谱的问题也会返回最近的八条（最近邻不管多远都是邻居），
   「零命中」那道护栏因此永远够不着，问「今天天气」也会拿八段经论硬凑一篇。

   0.1 这个数是量出来的，不是拍的（2026-09-01 实测 top1 分）：
     在题   十念记数 0.998 · 信愿行 0.998 · 临终助念 0.996
     边缘   劝父母信佛 0.979 · 梦见亡亲 0.993
     离题   写冒泡排序 0.012 · 荐股 0.005 · 订机票 0.0015 · 手机选型 0.0003
   两头差两个数量级，0.1 落在正中，离题最高值的 8.5 倍、在题最低值的十分之一。
   往上调要当心：错拒一个真心求法的问题，比多答一句更糟。 */
const RERANK_MIN = 0.1;
const ANSWER_CHARS = 700;        // 回复字数上限（软引导）
const ASK_CACHE_TTL = 7 * 86400; // 答案缓存 7 天
const PASSAGES_CACHE_TTL = 86400; // 只检索那道门的结果缓存 1 天
const PASSAGES_MS = 20000;        // 只检索那道门：整问过了这么久就回 503，不让调用方干等
// 检索/生成版本号，并入答案缓存键。**改了下面任何一处检索或提示词逻辑，都要把它加一** ——
// 否则旧缓存会把新逻辑遮住，改了半天线上没动静，最难查。
const RETRIEVAL_VERSION = 'r6';   // r6：问经文的直接到《净土五经》里取那一段；引文核对连经文本身一起对；答毕带出各篇的原句。此前： r2：加相关度下限 RERANK_MIN，离题问题改为直接拒答；r3：提示词允许小标题与要点列表（配合问法页语录式呈现）；r4：检索前转简体（繁体问题从前关键词一路几乎全空）；r5：收入大安法师七部著述，资料标出著者，加蕅益大师文库

/* ================= 三个文库，各查各的 =================
   大安法师文库（daan，默认）、蕅益大师文库（oy）、经论文库（jl）各有自己的向量库与全文表，一问只查其中一个。
   **不能合成一个库**：资料一混，模型就会把蕅益大师的话说成大安法师讲的 —— 张冠李戴，比答不出更糟。
   不带 lib 的请求就是 daan：蓮寶 App（/api/ask 与 /api/ask/passages）和旧版页面都是这样来的，
   七部新著述一进库，它们也一并查得到（站主 12-28 定「更新了就全部更新」）；蕅益大师文库只有带 lib:'oy' 才查，经论文库只有带 lib:'jl' 才查。
   oy 与 jl 还可以带 books:['jl03','jl09'] 只查其中几部（选佛谱用）。
   old = 繁体原刻、带行首记号的文库；ver 并入缓存键，改了这一库的检索或提示词就换一个字母，不动大安法师文库的缓存。 */
const LIBS = {
  daan: { index: 'WENKU', table: 'chunks_fts', fold: toSimplified },
  // 蕅益大师文库是繁体原刻、又多异体字：索引与查询两边都先过 foldHan（见 worker/zh.js）
  oy: { index: 'OUYI', table: 'chunks_ouyi', fold: foldHan, old: true, ver: 'b' },
  // 经论文库：每段另有大正藏页栏行（ref）与所在章节（sec），向量库按书（sid）建了过滤索引
  jl: { index: 'JINGLUN', table: 'chunks_jinglun', fold: foldHan, old: true, ver: 'c', cols: ',ref,sec', sid: true },
};

/* 大安法师的著述里有几部是「原文 + 讲解」合刊，段落里先后出现几个人的话，得告诉模型哪些不是法师说的。
   键是 library.json 的系列 id；著者（by）从 library.json 现取。 */
const BOOK_NOTES = {
  s39: '辑录佛经与历代祖师原文，【注释】【译文】【按】才是大安法师所写，原文出处见各条之后的「——」',
  s41: '「请看疏文」之后是善导大师《玄义分》原文，其余才是大安法师讲解',
  s42: '「请看经文」之后是佛经，【疏文】之后是善导大师《观经四帖疏》原文，讲解的部分才是大安法师的话',
  s43: '「请看文句」「请看疏文」之后是莲池大师《弥陀疏钞》原文，其余才是大安法师讲解',
};

/** 系列 id → 著者。同一 isolate 内只取一次；取不到就不标，不耽误作答。 */
let bylines = null;
async function loadBylines(env, origin) {
  if (bylines) return bylines;
  try {
    const r = await env.ASSETS.fetch(new Request(`${origin}/library.json`));
    if (!r.ok) return {};
    const lib = await r.json();
    bylines = Object.fromEntries(lib.series.map((x) => [x.id, x.by || (x.lib === 'jl' ? x.src?.author : '')]).filter((x) => x[1]));
    return bylines;
  } catch { return {}; }
}

/* 蕅益大师文库与经论文库的行首记号（见 public/js/oytext.js）→ 模型看得懂的话。
   「> 」最要紧：那是所注的经论原文，不是作者的话（《大智度论》里就是【經】）。 */
const OY_MARK = { '##': '〔标题〕', '###': '〔标题〕', '~': '〔卷题署名〕', '>': '〔所注经论原文〕', '|': '〔偈颂〕', '-': '' };
const oyMarkOf = (line) => /^(#{2,3}|[~>|!-]) /.exec(line)?.[1] || '';
/** 出处卡上的摘录：去掉记号 */
const oyPlain = (t) => String(t || '').replace(/^(?:#{2,3}|[~>|-]) /gm, '').replace(/^! .*$/gm, '');

/* 每一步的时限。lotus App 等第一个字节最多 60 秒，问法页上的人也不该对着空屏干等一分钟。
   2026-12-13 实测同一问卡过 128 秒（200、一个字没有）和 93 秒（502）：那时生成这一步没有时限，
   上游排着队不回话，这边就一直陪着等。
   最坏的一路：追问改写 4.5 + 检索式改写 4.5 + 嵌入 10 + 重排 10 + 生成首字 25 = 54 秒；
   向量库、D1、取父段落不在里头，故生成首字的等待再按 FIRST_BYTE_MS 收窄，前面耗得久，这里就少等些。 */
const EMBED_MS = 10000;            // 嵌入：两条短检索式平时不到一秒；超时就只用关键词那一路
const RERANK_MS = 10000;           // 重排：十几段平时一两秒；超时保持融合序
const GEN_FIRST_TOKEN_MS = 25000;  // 生成：这么久等不到第一个字就放弃，回 502（lotus 见 5xx 会再问）
const GEN_STALL_MS = 20000;        // 生成：字出来以后，这么久没有下一个字就算断了，已发出的留着
const FIRST_BYTE_MS = 55000;       // 一问从进门到第一个字的总时限
const SLOW_MS = 30000;             // 一问过了这么久，耗时那行改用 warn

/** 硅基流动 POST。timeout 到点即断——问道是流式的，某一步慢住会让人对着空屏干等。
 *  给了 signal 就用它（生成那一步自己掌握什么时候断），不再另设时限。 */
function sfPost(env, path, body, timeoutMs, signal) {
  const opts = {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SILICONFLOW_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  if (signal) opts.signal = signal;
  else if (timeoutMs && typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    opts.signal = AbortSignal.timeout(timeoutMs);
  }
  return fetch(SF_BASE + path, opts);
}

/** 等 p 最多 ms 毫秒，到点抛 TimeoutError。p 本身不会因此停下：调用的人自己 abort。
 *  不靠 abort 去打断一个挂着的 read() —— 各家运行时打不打断不一样，这样到点一定回得来。 */
function within(p, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException(what, 'TimeoutError')), Math.max(0, ms));
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** 一问走过的每一步记成「步骤 耗时 结果」，答完合成一行日志（logAsk）。trace 为空就不记。 */
function step(trace, name, t0, result) {
  if (trace) trace.push(`${name} ${Date.now() - t0}ms ${result}`);
}

/** 一步失败了记成什么：超时单说 timeout，别的用错误名。 */
function failLabel(e) {
  return e && e.name === 'TimeoutError' ? 'timeout' : ((e && e.name) || 'error');
}

/** 一问一行：结局、从进门起的总耗时、每一步的耗时与结果。只记步骤，不记问了什么。
 *  出了岔或过了 SLOW_MS 用 warn，平常用 log；wrangler tail 两样都看得到。 */
function logAsk(trace, t0, outcome, bad) {
  const total = Date.now() - t0;
  const line = `[ask] ${outcome} ${total}ms | ${trace.join(' · ')}`;
  if (bad || total > SLOW_MS) console.warn(line); else console.log(line);
}

/* ================= 对话类上游：按地区挑，一家不行换下一家 =================
   用户 12-13 定的分法：大陆用硅基流动与 DeepSeek，海外用 Cloudflare，OpenRouter 备用（只给海外：大陆走不通）。
     大陆（cf.country = CN）：硅基流动 → DeepSeek
     海外：Workers AI → OpenRouter → 硅基流动（今天人人都走它，留作最后一道，不比今天差）
   只管对话类的三步：追问改写、检索式改写、生成。嵌入与重排只有硅基流动有 ——
   索引就是它的 bge-m3 建的（Workers AI 的 bge-m3 试过不行，DeepSeek 没有嵌入）；
   嵌入坏了退到关键词那一路，重排坏了保持融合序，见 vectorSearch 与 rerankMatches。
   没配 Key 或绑定的一家自动跳过，所以只配了硅基流动时一切照旧。 */
const CHAINS = {
  cn: ['sf', 'deepseek'],
  intl: ['workersai', 'openrouter', 'sf'],
};
const SMALL_MS = 4500;             // 追问改写、检索式改写：几家合起来一共这么久，过了就用启发式
const GEN_ATTEMPT_MS = 15000;      // 生成：不是最后一家时，等它第一个字最多这么久，留时间给下一家
const GEN_MIN_ATTEMPT_MS = 5000;   // 生成：剩下的时间不到这么多，就不再换下一家了

/** 大陆还是海外。看不出时（本地调试、没有 cf 的内部请求）按大陆算：那是今天的走法。 */
function regionOf(request) {
  const c = request && request.cf && request.cf.country;
  return c && c !== 'CN' ? 'intl' : 'cn';
}

/** OpenAI 形的对话接口 POST。 */
function chatPost(url, key, body, signal) {
  return fetch(url, {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/* 每一家：ready 看配了没有；call 发一次对话，回 OpenAI 形的 Response（流式时正文是 SSE）。
   o = { role: 'small' | 'chat', messages, stream, max_tokens, temperature }。
   各家都把「思考」关掉：要的是直接作答，思考只会拖慢第一个字。 */
const CHAT = {
  sf: {
    ready: (env) => !!env.SILICONFLOW_API_KEY,
    call: (env, o, signal) => sfPost(env, '/chat/completions', {
      model: o.role === 'small' ? (env.SF_I18N_MODEL || env.SF_CHAT_MODEL) : env.SF_CHAT_MODEL,
      messages: o.messages, stream: o.stream, max_tokens: o.max_tokens, temperature: o.temperature,
      enable_thinking: false,
    }, 0, signal),
  },
  deepseek: {
    // deepseek-chat 这名字 2026-07 已退役；现名 deepseek-flash，默认开思考，故要明说 disabled
    ready: (env) => !!env.DEEPSEEK_API_KEY,
    call: (env, o, signal) => chatPost('https://api.deepseek.com/chat/completions', env.DEEPSEEK_API_KEY, {
      model: env.DS_CHAT_MODEL || 'deepseek-flash',
      messages: o.messages, stream: o.stream, max_tokens: o.max_tokens, temperature: o.temperature,
      thinking: { type: 'disabled' },
    }, signal),
  },
  openrouter: {
    // 没单配 OR_CHAT_MODEL 就用翻译那个模型：它在线上用着，名字一定是对的
    ready: (env) => !!env.OPENROUTER_KEY && !!(env.OR_CHAT_MODEL || env.OR_TRANSLATE_MODEL),
    call: (env, o, signal) => chatPost('https://openrouter.ai/api/v1/chat/completions', env.OPENROUTER_KEY, {
      model: env.OR_CHAT_MODEL || env.OR_TRANSLATE_MODEL,
      messages: o.messages, stream: o.stream, max_tokens: o.max_tokens, temperature: o.temperature,
    }, signal),
  },
  workersai: {
    // Workers AI 走绑定，不走 HTTP：拿不到 abort，靠 within 限时、靠 sseText 收到 abort 时取消读流。
    // 文档没写怎么关思考：chat_template_kwargs.enable_thinking 是 Qwen 模板的开关，
    // 不认也无妨 —— sseText 会滤掉开头的 <think> 段，第一个字的时限照样管着。
    ready: (env) => !!(env.AI && env.CF_CHAT_MODEL),
    call: async (env, o) => {
      const out = await env.AI.run(env.CF_CHAT_MODEL, {
        messages: o.messages, stream: o.stream, max_completion_tokens: o.max_tokens, temperature: o.temperature,
        chat_template_kwargs: { enable_thinking: false },
      });
      if (o.stream) return new Response(out, { headers: { 'Content-Type': 'text/event-stream' } });
      const text = out?.choices?.[0]?.message?.content ?? out?.response ?? '';
      return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }),
        { headers: { 'Content-Type': 'application/json' } });
    },
  },
};

/** 这一问可用的几家，按地区排好。 */
function chatChain(env, region) {
  return (CHAINS[region] || CHAINS.cn).filter((p) => CHAT[p].ready(env));
}

/** 一次不流式的小调用（追问改写、检索式改写）：几家合起来最多 budgetMs，一家失败就换下一家。
 *  回模型的话（已剥掉开头可能有的 <think> 段），都不成回 null —— 调用的人退回启发式。 */
async function chatOnce(env, region, name, o, budgetMs, trace) {
  const deadline = Date.now() + budgetMs;
  for (const p of chatChain(env, region)) {
    const left = deadline - Date.now();
    if (left < 300) break;
    const t = Date.now();
    const ctl = new AbortController();
    try {
      const r = await within(CHAT[p].call(env, { ...o, stream: false }, ctl.signal), left, `${name} over ${budgetMs}ms`);
      if (!r.ok) { step(trace, `${name}[${p}]`, t, r.status); await warnUpstream(`${name}[${p}]`, r); continue; }
      const j = await within(r.json(), deadline - Date.now(), `${name} over ${budgetMs}ms`);
      step(trace, `${name}[${p}]`, t, r.status);
      return String(j.choices?.[0]?.message?.content || '').replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '');
    } catch (e) {
      ctl.abort();
      step(trace, `${name}[${p}]`, t, failLabel(e));
      await warnUpstream(`${name}[${p}]`, null, e);
    }
  }
  return null;
}

/** 生成：按地区一家家试，等到**第一个字**才算成。不是最后一家时最多等 GEN_ATTEMPT_MS，
 *  好给下一家留时间（12-13 那种一卡九十秒的，前一家卡住，后一家还来得及）。
 *  成了回 { gen, ctl, firstText, provider }，都不成回 null（调用的人回 502）。 */
async function startGeneration(env, region, messages, firstMs, trace) {
  const deadline = Date.now() + firstMs;
  const ps = chatChain(env, region);
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    const left = deadline - Date.now();
    if (i > 0 && left < GEN_MIN_ATTEMPT_MS) break;
    const ms = i === ps.length - 1 ? left : Math.min(left, GEN_ATTEMPT_MS);
    const t = Date.now();
    const ctl = new AbortController();
    const stat = { frames: 0, reasoning: 0 };
    try {
      const r = await within(CHAT[p].call(env, {
        role: 'chat', messages, stream: true, max_tokens: 2200, temperature: 0.3,
      }, ctl.signal), ms, `no response in ${ms}ms`);
      if (!r.ok || !r.body) {
        step(trace, `generate[${p}]`, t, r.status);
        await warnUpstream(`generate[${p}]`, r);
        ctl.abort();
        continue;
      }
      const gen = sseText(r.body, stat, ctl.signal);
      const first = await within(gen.next(), t + ms - Date.now(), `no text in ${ms}ms`);
      if (first.done) throw new Error(`stream ended with no text (frames=${stat.frames}, reasoning=${stat.reasoning})`);
      step(trace, `first-token[${p}]`, t, r.status);
      return { gen, ctl, firstText: first.value, provider: p };
    } catch (e) {
      ctl.abort();
      step(trace, `generate[${p}]`, t, failLabel(e));
      await warnUpstream(`generate[${p}]`, null, e);
    }
  }
  return null;
}

/** 上游出了岔就记一笔（wrangler tail 与 Workers Logs 都看得到）：哪一步、状态码、上游回的前 200 字。
 *  硅基流动忙起来是一阵一阵的，不记下来事后就分不清是限流（429）、额度或 Key（401/402/403），
 *  还是超时（TimeoutError）—— 三样的对策各不相同。只记上游说了什么，不记用户问了什么。
 *  res 与 err 给一个即可；读 res 的正文会把它读完，只在不再用它时调。 */
async function warnUpstream(step, res, err) {
  try {
    if (res) {
      let body = '';
      try { body = (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 200); } catch { /* 正文读不出就不读 */ }
      console.warn(`[ask] ${step} failed: HTTP ${res.status} ${body}`);
    } else {
      const name = (err && err.name) || 'Error';
      console.warn(`[ask] ${step} failed: ${name} ${String((err && err.message) || err || '').slice(0, 200)}`);
    }
  } catch { /* 记日志本身不能把问答弄坏 */ }
}

/* 不靠大模型的关键词兜底：去掉疑问词与虚词，留下 2 字以上的片段。
   抽词失败时仍能给关键词召回喂上名相。 */
const STOP_RE = /如何|怎[么样办]|为什么|什么|哪[些个]|是否|可以|应该|需要|这样|那样|时候|意思|请问|我们|关于|以及|还有|或者|的话|一下|呢|吗|了|啊|呀|吧|和|与|及|在|对|把|被|给|让|向|往|从/g;
function naiveTerms(q) {
  const segs = String(q || '')
    .replace(/[^\p{Script=Han}\p{L}\p{N}]+/gu, ' ')
    .replace(STOP_RE, ' ')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => [...s].length >= 2);
  return [...new Set(segs)].slice(0, 6);
}

/** 一次调用同时产出「贴近讲记语体的改写检索式」与「2~5 个关键名相」。
 *  失败退回原问 + 启发式关键词，绝不阻塞问答。 */
async function buildRetrieval(env, q, trace, region, lib = 'daan') {
  const result = { queries: [q], terms: naiveTerms(q) };
  if (!USE_QUERY_REWRITE || !chatChain(env, region).length) return result;
  const raw = await chatOnce(env, region, 'rewrite', {
    role: 'small',
    messages: [
      { role: 'system', content: lib === 'oy'
        ? '你是蕅益智旭大师著述的检索助手，文库是明代文言（《弥陀要解》《灵峰宗论》《教观纲宗》《楞严经文句》《梵网经合注》等）。读用户问题后只输出一行 JSON：{"q":"改写后的检索式","kw":["名相1","名相2"]}。其中 q 是把口语问题改写成贴近文言注疏、突出关键名相的检索式（30字内）；kw 是 2~5 个最关键的名相/术语（如「信愿」「事持」「理持」「四教」「一心三观」「十重戒」）。用简体。不要解释，不要代码块，只输出该 JSON。'
        : lib === 'jl'
        ? '你是佛经与祖师论疏的检索助手，文库是文言的《华严经》《菩萨璎珞本业经》《大智度论》《天台四教仪》《四教义》《法华玄义》《摩诃止观》《往生论注》《观经四帖疏》《妙宗钞》《净土十疑论》。读用户问题后只输出一行 JSON：{"q":"改写后的检索式","kw":["名相1","名相2"]}。其中 q 是把口语问题改写成贴近经论原文、突出关键名相的检索式（30字内），问题里说了是藏、通、别、圆哪一教就要保留；kw 是 2~5 个最关键的名相/术语（如「初发心住」「三十心」「无明」「别教」「五念门」）。用简体。不要解释，不要代码块，只输出该 JSON。'
        : '你是净土讲经文库的检索助手。读用户问题后只输出一行 JSON：{"q":"改写后的检索式","kw":["名相1","名相2"]}。其中 q 是把口语问题改写成更贴近讲经语体、突出关键名相的检索式（30字内）；kw 是 2~5 个最关键的名相/术语（如「信愿行」「十念记数」「带业往生」「都摄六根」）。不要解释，不要代码块，只输出该 JSON。' },
      { role: 'user', content: q },
    ],
    temperature: 0, max_tokens: 120,
  }, SMALL_MS, trace);
  if (!raw) return result;   // 改写失败：原问 + 启发式关键词
  try {
    const mt = raw.trim().match(/\{[\s\S]*\}/);   // 容错：剥掉可能的代码块前后缀，取第一段 JSON
    if (mt) {
      const o = JSON.parse(mt[0]);
      const rw = LIBS[lib].fold(String(o.q || '').replace(/^["“”\s]+|["“”\s]+$/g, '').trim());
      if (rw && rw !== q && rw.length <= 60) result.queries.push(rw);
      if (Array.isArray(o.kw)) {
        const kws = o.kw.map((s) => LIBS[lib].fold(String(s || '').trim())).filter((s) => [...s].length >= 2);
        if (kws.length) result.terms = [...new Set(kws)].slice(0, 6);
      }
    }
  } catch (e) { await warnUpstream('rewrite-parse', null, e); /* 模型没照格式回：原问 + 启发式关键词 */ }
  return result;
}

/** 多轮追问改写：把末句里的「它」「那这个」补成可独立检索的完整问题。
 *  没有历史或失败时退回启发式（短问或明显承上时并入上一问）。 */
const FOLLOWUP_RE = /它|他|她|这|那|上(面|述|文)|继续|再|还有|为什么|怎[么样]|出处|展开|具体|详细|例子|呢[？?]?$/;
async function condenseQuestion(env, history, lastU, trace, region) {
  const prevU = [...history].reverse().find((h) => h.role === 'user')?.content || '';
  const heuristic = (prevU && (lastU.length < 12 || FOLLOWUP_RE.test(lastU)))
    ? `${prevU}。${lastU}` : lastU;
  if (!USE_CONDENSE || !chatChain(env, region).length || !prevU) return heuristic;
  const hist = history.slice(-5)
    .map((m) => (m.role === 'user' ? '用户：' : '助手：') + String(m.content).slice(0, 200)).join('\n')
    + `\n用户：${lastU}`;
  const raw = await chatOnce(env, region, 'condense', {
    role: 'small',
    messages: [
      { role: 'system', content: '你是检索助手。根据对话历史，把用户最后一句可能含指代或省略的追问，改写成一句可独立用于检索的完整问题（补全主语与话题、保留原意）；若末句本身已完整，原样输出。只输出这句问题，不解释、不加引号，40字以内。' },
      { role: 'user', content: hist },
    ],
    temperature: 0, max_tokens: 80,
  }, SMALL_MS, trace);
  const rw = String(raw || '').replace(/^["“”\s]+|["“”\s]+$/g, '').trim();
  return (rw && rw.length >= 4 && rw.length <= 80) ? rw : heuristic;   // 失败或不像样：退回启发式
}

/** D1 关键词召回。关键词逐个切成 bigram 短语，OR 组合后 MATCH。
 *  返回与向量候选同构的 match（metadata.t 对齐向量库的字段名），供 RRF 融合。 */
async function lexicalSearch(env, terms, trace, lib = 'daan', books = null) {
  if (!USE_HYBRID || !env.KB || !terms?.length) return [];
  const L = LIBS[lib];
  const exprs = [];
  for (const t of terms) {
    const bg = cjkBigrams(t);
    if (bg.length) exprs.push('("' + bg.join(' ') + '")');   // bigram 里已无引号等特殊字符，可安全包成短语
  }
  if (!exprs.length) return [];
  const t = Date.now();
  try {
    const rs = await env.KB.prepare(
      `SELECT cid,text,title,series,path,kind${L.cols || ''} FROM ${L.table} WHERE ${L.table} MATCH ?${books ? ' AND substr(cid,1,4) IN (SELECT value FROM json_each(?))' : ''} ORDER BY rank LIMIT ?`
    ).bind(exprs.join(' OR '), ...(books ? [JSON.stringify(books)] : []), LEX_TOPK).all();
    const rows = rs?.results || [];
    step(trace, 'lexical', t, `n=${rows.length}`);
    return rows.map((row) => ({
      id: row.cid,
      metadata: {
        t: row.text || '', title: row.title || '', series: row.series || '',
        path: row.path || '', kind: row.kind || '',
        ...(L.cols ? { ref: row.ref || '', sec: row.sec || '' } : {}),
      },
    }));
  } catch (e) {            // FTS 语法或连接异常：退回纯向量
    step(trace, 'lexical', t, failLabel(e));
    await warnUpstream('lexical', null, e);
    return [];
  }
}

/** 向量召回：嵌入 → 每条检索式各查一次向量库 → 并集排好序。
 *  **这一路坏了返回 null，不返回 []**：[] 是「查了、确实没有」，null 是「没查成」。
 *  两者混为一谈，下面的护栏就会把检索故障说成「文库里没有」。
 *  单条检索式查不到不要紧（别的还在），全都查不到才算这一路坏了。 */
async function vectorSearch(env, queries, trace, lib = 'daan', books = null) {
  const L = LIBS[lib];
  // 只查几部书：经论文库在向量库里直接按书过滤；蕅益大师文库没有这个过滤索引，多取一些回来再挑
  const opt = { topK: books && !L.sid ? 50 : VEC_TOPK, returnValues: false, returnMetadata: 'all',
    ...(books && L.sid ? { filter: { sid: { $in: books } } } : {}) };
  const inBooks = (m) => !books || books.includes(String(m.metadata.path || '').slice(0, 4));
  let vecs;
  const t = Date.now();
  try {
    const r = await sfPost(env, '/embeddings', { model: 'BAAI/bge-m3', input: queries }, EMBED_MS);
    if (!r.ok) { step(trace, 'embed', t, r.status); await warnUpstream('embed', r); return null; }
    vecs = (await r.json()).data
      .sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (!vecs.length) throw new Error('embeddings 返回为空');
    step(trace, 'embed', t, r.status);
  } catch (e) {
    step(trace, 'embed', t, failLabel(e));
    await warnUpstream('embed', null, e);   // 超时是 TimeoutError；正文不是 JSON 也落在这里
    return null;
  }
  let vecFailed = 0;
  const tv = Date.now();
  const pools = await Promise.all(vecs.map((v) =>
    env[L.index].query(v, opt)
      .then((r) => (r.matches || []).filter((m) => m.metadata?.t && inBooks(m)))
      .catch(async (e) => { vecFailed++; await warnUpstream('vectorize', null, e); return []; })));
  step(trace, 'vectorize', tv, `${vecs.length - vecFailed}/${vecs.length}`);
  if (vecFailed === vecs.length) return null;
  return mergeMatchPools(pools);
}

/** 多路向量召回并集，同 id 保留最高分，**并按分数排好序**。
 *  排序不是可选的：RRF 拿数组下标当名次，两路合过来若还是各自的插入顺序，
 *  算出来的名次就是错的，而且看不出错 —— 融合照跑，只是结果没道理。 */
function mergeMatchPools(pools) {
  const byId = new Map();
  for (const pool of pools) {
    for (const m of pool || []) {
      const prev = byId.get(m.id);
      if (!prev || (m.score || 0) > (prev.score || 0)) byId.set(m.id, m);
    }
  }
  return [...byId.values()].sort((a, b) => (b.score || 0) - (a.score || 0));
}

/** 倒数排名融合：两路各按自己的名次给分，谁在两路都靠前，谁就真靠前。 */
function fuseRRF(pools) {
  const acc = new Map();
  for (const pool of pools) {
    (pool || []).forEach((m, i) => {
      const prev = acc.get(m.id);
      const s = 1 / (RRF_K + i + 1);
      if (!prev) acc.set(m.id, { m, s });
      else {
        prev.s += s;
        // 关键词那一路的 metadata 更全（向量路某些字段可能缺），谁有正文用谁
        if (!prev.m.metadata?.t && m.metadata?.t) prev.m = m;
      }
    });
  }
  return [...acc.values()].map((e) => ({ ...e.m, score: e.s })).sort((a, b) => b.score - a.score);
}

/** 去重：讲记与问答常有同一段开示重出，只留一条。 */
function dedupeMatches(matches) {
  const seen = new Map();
  for (const m of matches) {
    const t = String(m.metadata?.t || '');
    if (!t) continue;
    const key = t.replace(/[\s，。、；：！？「」『』“”"'‘’（）()【】·—\-…]/g, '').slice(0, 60);
    if (!key) continue;
    const prev = seen.get(key);
    if (!prev || (m.score || 0) > (prev.score || 0)) seen.set(key, m);
  }
  return [...seen.values()].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, RERANK_POOL);
}

/** 交叉编码器重排：只改顺序，不丢段。失败保持原序。 */
async function rerankMatches(env, query, matches, trace, lib = 'daan') {
  if (!USE_RERANK || !env.SILICONFLOW_API_KEY || matches.length <= 1) return matches;
  const pool = matches.slice(0, RERANK_POOL);
  const t = Date.now();
  let res = 'error';
  try {
    const r = await sfPost(env, '/rerank', {
      model: 'BAAI/bge-reranker-v2-m3', query,
      // 古书的段落先报上书名与章节：「圆教初住」与「别教初住」正文常常都只写「初住」
      documents: pool.map((m) => (LIBS[lib].old
        ? foldHan(`${m.metadata?.series || ''} ${m.metadata?.sec || m.metadata?.title || ''}\n${oyPlain(m.metadata?.t)}`)
        : m.metadata?.t || '')),
      top_n: pool.length, return_documents: false,
    }, RERANK_MS);
    res = r.status;
    if (!r.ok) await warnUpstream('rerank', r);
    const ranked = r.ok ? (await r.json()).results : null;
    if (Array.isArray(ranked) && ranked.length) {
      const ordered = [], used = new Set();
      for (const it of ranked) {
        const i = typeof it.index === 'number' ? it.index : -1;
        if (i >= 0 && i < pool.length && !used.has(i)) {
          used.add(i);
          // 留下相关度分数：向量检索对再离谱的问题也会返回最近的八条，
          // 「零命中」那道护栏因此永远够不着。真正判得出「文库里确实没有」的，
          // 只有交叉编码器给的这个分。
          if (typeof it.relevance_score === 'number') pool[i].rerankScore = it.relevance_score;
          ordered.push(pool[i]);
        }
      }
      pool.forEach((m, i) => { if (!used.has(i)) ordered.push(m); });   // 补回未覆盖的，保证不丢段
      if (ordered.length) { step(trace, 'rerank', t, res); return ordered; }
    }
  } catch (e) {
    res = failLabel(e);
    await warnUpstream('rerank', null, e);   // 重排失败：保持融合序
  }
  step(trace, 'rerank', t, res);
  return pool;
}

/** 问到天台某一教的某一位：把《天台四教仪》里讲这一位的那一段直接取来（见 worker/outline.js 的 STAGES）。取不到就算了。 */
async function stagePassages(env, origin, q, books) {
  const want = stagesIn(q);
  if (!want.length || (books && !books.includes(STAGE_BOOK.slice(0, 4)))) return [];
  try {
    const get = (f) => env.ASSETS.fetch(new Request(`${origin}/text/${f}`)).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; });
    const [text, lb] = await Promise.all([get(STAGE_BOOK).then((r) => r.text()), get(STAGE_BOOK.replace('.txt', '.lb.json')).then((r) => r.json())]);
    const lines = text.split('\n');
    return want.map(([jiao, wei, head]) => {
      const i = lines.findIndex((l) => l.includes(head));
      if (i < 0) return null;
      const from = lines[i].indexOf(head), line = lines[i].slice(from, from + 700);
      const at = (off) => lb.lb.filter(([l, o]) => l < i || (l === i && o <= off)).at(-1)?.[2] || '';   // 大正藏页栏行
      const a = at(from), b = at(from + line.length - 1);
      return { id: `stage-${jiao}${wei}`, stage: stageName(jiao, wei), metadata: {
        t: line, title: '全一卷', series: '天台四教儀', path: STAGE_BOOK, kind: '经论',
        sec: sectionAt(STAGE_BOOK, text, text.indexOf(head)), ref: `${lb.vol}n${lb.no}, p. ${a}${a === b ? '' : `-${b}`}` } };
    }).filter(Boolean);
  } catch (e) { await warnUpstream('stages', null, e); return []; }
}

/** 取回每一段所在的父段落。同一篇只取一次；取不到就退回小块本身。 */
async function expandParents(env, origin, matches, lib = 'daan') {
  const byPath = new Map();
  const paths = [...new Set(matches.map((m) => m.metadata?.path).filter(Boolean))];
  await Promise.all(paths.map(async (p) => {
    try {
      const enc = p.split('/').map(encodeURIComponent).join('/');
      const r = await env.ASSETS.fetch(new Request(`${origin}/text/${enc}`));
      // 与 build-index.py 切块前同一套规范化，否则下面 indexOf 找不着
      if (r.ok) byPath.set(p, (await r.text()).replace(/\n+/g, '\n').trim());
    } catch { /* 取不到：这一段退回小块 */ }
  }));
  return matches.map((m) => {
    const chunk = m.metadata?.t || '';
    // 问到的那一位只给它自己那一段：连着后面几位一起给，模型会把初地的话算到初住头上
    if (m.stage) return `〔四教仪本位：${m.stage}〕\n${chunk}`;
    const full = byPath.get(m.metadata?.path);
    if (!full || !chunk) return chunk;
    const i = full.indexOf(chunk);
    if (i < 0) return chunk;    // 文库重建过、块与正文对不上：老实用小块，不硬凑
    const old = LIBS[lib].old;
    const pad = Math.max(0, PARENT_CHARS - chunk.length) >> 1;
    let s = Math.max(0, i - pad);
    let e = Math.min(full.length, i + chunk.length + pad);
    // 往段落边界靠：从半句话开始读，不如从整段开始读
    const ns = full.lastIndexOf('\n', s);
    if (ns >= 0 && s - ns < 200) s = ns + 1;
    const ne = full.indexOf('\n', e);
    if (ne >= 0 && ne - e < 200) e = ne;
    if (!old) return full.slice(s, e);
    // 《选佛谱》问到的那一位：从它自己那一条的头一行读起
    if (m.entry) {
      const at = full.indexOf(m.entry, i);
      if (at >= 0) { s = at; e = full.indexOf('\n', at + PARENT_CHARS); if (e < 0) e = full.length; }
    }
    const sec = sectionAt(m.metadata.path, full, s) || m.metadata.sec || '';
    // 从一行中间截起的，把这一行的记号补回来：否则半截经文就没了「所注经论原文」的标记
    const head = full.lastIndexOf('\n', s - 1) + 1;
    const k = s > head ? oyMarkOf(full.slice(head, head + 8)) : '';
    const body = marksIn(m.metadata.path, full.slice(s, e));
    return (m.entry ? '〔《选佛谱》本条〕' : '') + (sec ? `〔所在章节：${sec}〕\n` : '') + body.split('\n').map((ln, i) => {
      const m = i || !k ? oyMarkOf(ln) : k;
      if (m === '!') return '';
      return (OY_MARK[m] || '') + (i || !k ? oyPlain(ln) : ln);
    }).filter(Boolean).join('\n');
  });
}

/** 把生成服务的 SSE 拆成一段段正文。stat 记下帧数与「思考」帧数：200 却一个字没有时，
 *  看得出是上游什么都没发，还是只发了思考（关思考的开关没起作用）。
 *  认两种帧：OpenAI 形 choices[0].delta.content，与 Workers AI 老式的 response。
 *  开头若是 <think>…</think>（模型不认关思考的开关时），整段算思考，不当正文发出去。
 *  signal 一 abort 就取消读流：Workers AI 走绑定，没法从请求那头断。 */
async function* sseText(body, stat, signal) {
  const reader = body.getReader();
  if (signal) signal.addEventListener('abort', () => { reader.cancel().catch(() => {}); }, { once: true });
  const decoder = new TextDecoder();
  let buf = '';
  let lead = '', inThink = false, started = false;   // 开头几个字先攒着，看是不是 <think> 段
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      if (!started && lead && !inThink) yield lead;
      return;
    }
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      stat.frames++;
      let d = null;
      try { d = JSON.parse(payload); } catch { /* 跳过不完整帧 */ }
      const delta = d?.choices?.[0]?.delta;
      if (delta?.reasoning_content || delta?.reasoning) stat.reasoning++;
      const text = delta?.content ?? (typeof d?.response === 'string' ? d.response : '');
      if (!text) continue;
      if (started) { yield text; continue; }
      lead += text;
      const head = lead.trimStart();
      if (!inThink && head.length < 7 && '<think>'.startsWith(head)) continue;   // 还看不出
      if (!inThink && head.startsWith('<think>')) inThink = true;
      if (inThink) {
        const end = lead.indexOf('</think>');
        if (end < 0) { stat.reasoning++; continue; }
        lead = lead.slice(end + 8).replace(/^\s+/, '');
        inThink = false;
        if (!lead) continue;
      }
      started = true;
      yield lead;
      lead = '';
    }
  }
}

/** 缓存按文库、按所选的书分开；大安法师文库的键与从前一样。 */
const libKey = (kind, lib, books) => kind + (lib === 'daan' ? '' : `-${lib}${LIBS[lib].ver}`) + (books ? `-${books.join(',')}` : '');

/** 答案缓存键。照 serveTts 那套 caches.default + 合成 key，不另开 KV。 */
async function askCacheKey(q, kind = 'ask') {
  // kind 把两道门的缓存分开：同一问，/api/ask 存的是答案，/api/ask/passages 存的是段落
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`${kind}-${RETRIEVAL_VERSION}:${q}`));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return new Request(`https://ask-cache.bojingtai.internal/${hex}`);
}

// 兜底限流：隔离实例内按 IP 每分钟计数（与平台限流绑定双保险）
const rlCounts = new Map();
function localLimitOk(ip) {
  const win = Math.floor(Date.now() / 60000);
  const key = `${ip}:${win}`;
  const n = (rlCounts.get(key) || 0) + 1;
  rlCounts.set(key, n);
  if (rlCounts.size > 5000) rlCounts.clear(); // 防内存膨胀
  return n <= 8;
}

/** 问道两道门共用的限流：本实例按 IP 每分钟计数，再加平台限流 ASK_RL。超了回 429 的 Response，没超回 null。 */
async function askRateLimited(request, env, asJson) {
  // 跨站浏览器请求由 CORS 预检自然拦截（本接口不发 CORS 头）；滥用防护靠限流
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const refuse = () => (asJson
    ? json({ status: 'limited', error: '提问太频繁，请稍候再试' }, 429)
    : new Response('提问太频繁，请稍候再试', { status: 429 }));
  if (!localLimitOk(ip)) return refuse();
  try {
    if (env.ASK_RL) {
      const { success } = await env.ASK_RL.limit({ key: ip });
      if (!success) return refuse();
    }
  } catch { /* 忽略限流器故障，不阻断服务 */ }
  return null;
}

/** 读问题与对话史：q 2–300 字，history 只留末六条的 user/assistant。读不出回 { bad: '…' }。 */
async function readAskBody(request) {
  let q, history, lib, books = null;
  try {
    const body = await request.json();
    q = String(body.q || '').trim().slice(0, 300);
    lib = String(body.lib || 'daan');
    if (body.books != null) books = [...new Set([].concat(body.books).map(String))].sort();
    history = Array.isArray(body.history) ? body.history.slice(-6) : [];
  } catch { return { bad: 'Bad Request' }; }
  if (q.length < 2) return { bad: '问题太短' };
  if (!Object.hasOwn(LIBS, lib)) return { bad: '没有这个文库' };
  // 只查哪几部：系列 id，如 jl03；写错了要说出来，不能当作没写而去查整个文库
  if (books && !books.length) books = null;
  if (books && (!LIBS[lib].old || books.length > 20 || books.some((b) => !new RegExp(`^${lib}\\d\\d$`).test(b)))) return { bad: '没有这部书' };
  const hist = history.filter((h) => h && (h.role === 'user' || h.role === 'assistant'))
    .map((h) => ({ role: h.role, content: String(h.content).slice(0, 800) }));
  return { q, hist, lib, books };
}

/** 定位用的一句：小块里头一行够长的。点「恭读全文」就靠它滚到那一段（见 oytext.js 的 oyFind）。
 *  不直接用摘录 x —— 切块常从上一段的末尾几个字开始，跨着两段，逐段找就找不着。 */
function anchorOf(t) {
  const han = (l) => l.replace(/[^\p{Script=Han}]/gu, '');
  const lines = oyPlain(t).split('\n').map(han);
  return (lines.find((l) => l.length >= 16) || lines.reduce((a, b) => (b.length > a.length ? b : a), '')).slice(0, 24);
}

/** 一段出处的卡片字段：两道门一样（sources 事件与 passages 共用），x 是 160 字的小块摘录。 */
function sourceOf(m, i) {
  const by = bylines?.[String(m.metadata.path || '').split('/')[0]];
  return {
    n: i + 1, title: m.metadata.title, series: m.metadata.series,
    path: m.metadata.path, kind: m.metadata.kind,
    ...(by ? { by } : {}),   // 只有大安法师的著述有：一书几人执笔的，出处上要写明
    x: (m.metadata.kind === '蕅益' || m.metadata.kind === '经论' ? oyPlain(m.metadata.t) : String(m.metadata.t || '')).replace(/\s+/g, ' ').trim().slice(0, 160),   // 段落摘录（前端出处预览用）
    a: anchorOf(m.metadata.t),
    ...(m.metadata.ref ? { ref: m.metadata.ref } : {}),   // 经论文库：大正藏册页栏行，如 T46n1931, p. 778b07-778c05
    ...(m.metadata.sec ? { sec: m.metadata.sec } : {}),
  };
}

/** 问道的检索：改写检索式 → 向量 ∥ 关键词 → 融合 → 去重 → 重排 → 相关度下限 → 取回父段落。
 *  /api/ask 与 /api/ask/passages 共用这一段，免得两道门以后走样。不调用生成模型。
 *  返回 { matches, ctxTexts, topScore, lexicalOnly, retrievalErrored }：
 *    retrievalErrored —— 检索坏了，只能说「暂时不可用」；
 *    否则 matches 为空就是「文库里确实没有」，不空时 ctxTexts[i] 是第 i 段的父段落（喂给模型的那一段）。 */
async function retrievePassages(env, origin, retrievalQ, trace, region, lib = 'daan', books = null) {
  retrievalQ = LIBS[lib].fold(retrievalQ);   // 索引都是简体：检索式、关键词、重排都用简体（见 toSimplified）
  /* ── 两路召回 → 融合 → 去重 → 重排 ──
     向量那一路靠硅基流动的嵌入，上游一忙就整路失败；关键词那一路只靠本站 D1，那一刻往往好好的。
     所以向量路坏了、关键词路有结果时，照样用关键词的结果重排作答（lexicalOnly）；
     两路都没结果才算检索坏了。

     **向量路坏了时，关键词路「没结果」不等于文库里没有** —— 向量路本可能找到。
     这时只能说「暂时不可用」，绝不能落到「文库中未找到」：那等于替法师否认他讲过某事，
     是这一整套里最不能出的错。 */
  let matches = [];
  let retrievalErrored = false;
  const pinned = [];
  let lexicalOnly = false;   // 这一问只用上了关键词召回：护栏、提示词、缓存都要另眼看待
  try {
    const { queries, terms } = await buildRetrieval(env, retrievalQ, trace, region, lib);
    if (lib === 'oy') terms.unshift(...entryTerms(retrievalQ));
    const [vecMerged, lex] = await Promise.all([
      vectorSearch(env, queries, trace, lib, books),
      lexicalSearch(env, terms, trace, lib, books),              // 关键词那一路与向量化并行，不叠加延迟
    ]);
    // 问到《选佛谱》里的某一位：那一条原文一定要在资料里。重排只看字面，常把它排到八条之外
    if (lib === 'oy') {
      for (const m of [...lex, ...(vecMerged || [])]) {
        const entry = pinned.length < 3 && !pinned.some((p) => p.id === m.id) && entryIn(m.metadata.path, m.metadata.t, retrievalQ);
        if (entry) pinned.push({ ...m, entry });
      }
    }
    if (vecMerged) {
      matches = (USE_HYBRID && lex.length) ? fuseRRF([vecMerged, lex]) : vecMerged;
    } else if (lex.length) {
      lexicalOnly = true;
      matches = fuseRRF([lex]);                      // 单路也走一遍 RRF：名次换成分数，后面去重按分排序
      console.warn(`[ask] vector path down, answering from ${lex.length} lexical hits`);
    } else {
      retrievalErrored = true;
      console.warn('[ask] retrieval down: vector path failed and lexical path has nothing');
    }
  } catch (e) {
    retrievalErrored = true;   // 上面各步都自己兜了错，落到这里是意料之外的异常
    await warnUpstream('retrieval', null, e);
  }
  // 问的是经文：直接到那一部经里取原文，不靠排名（见 sutra.js）。两路检索都坏了，这一条仍然可靠
  const sutras = lib === 'daan' ? await loadSutras(env, origin) : new Map();
  const sutra = sutras.size ? findSutra(retrievalQ, sutras) : null;
  if (sutra) sutra.pinned = true;
  if (retrievalErrored && !sutra) return { matches: [], ctxTexts: [], topScore: null, lexicalOnly, retrievalErrored, sutras };
  if (retrievalErrored) { retrievalErrored = false; lexicalOnly = true; }
  if (lib === 'jl') pinned.push(...await stagePassages(env, origin, retrievalQ, books));
  matches = dedupeMatches(matches);
  matches = (await rerankMatches(env, retrievalQ, matches, trace, lib)).slice(0, TOP_K);
  const topScore = matches.length && typeof matches[0].rerankScore === 'number'
    ? matches[0].rerankScore : null;
  // 相关度下限：低于此数视同「文库里没有」，交给护栏拒答。
  // RERANK_MIN=0 时不筛（调阈值前先量分布，别拍脑袋定数）。
  if (RERANK_MIN > 0 && topScore !== null && topScore < RERANK_MIN) matches = [];
  if (sutra) matches = [sutra, ...matches.filter((m) => m.metadata?.path !== sutra.metadata.path)].slice(0, TOP_K);
  // 《选佛谱》问到的那几条（oy）与上面的经文（daan）同理：先摆进去
  if (pinned.length) matches = [...pinned, ...matches.filter((m) => !pinned.some((p) => p.id === m.id || (lib === 'jl' && p.metadata.t.slice(0, 200) === m.metadata.t.slice(0, 200))))].slice(0, TOP_K);
  // 只有关键词结果、又全被相关度下限筛掉（或去重后一条不剩）：没查全，不能说「没有」。
  if (lexicalOnly && !matches.length) retrievalErrored = true;

  /* ── 取回父段落 ──
     命中的是 700 字小块，切块难免把一句话拦腰截断；喂给模型的是它在原文里所在的那一大段。
     引用卡片仍用精确小块（sources.x），便于逐字核对。 */
  const tp = Date.now();
  const ctxTexts = matches.length ? await expandParents(env, origin, matches, lib) : [];
  if (matches.length && lib !== 'oy') await loadBylines(env, origin);
  if (matches.length) step(trace, 'parents', tp, matches.length);
  return { matches, ctxTexts, topScore, lexicalOnly, retrievalErrored, sutras };
}

/* 藏、通、别、圆四教的位次常常同名而义不同（「初住」在别教断见惑，在圆教断无明），最容易混说。 */
const STAGE_RULE = '\n十、藏、通、别、圆四教的位次名目多有相同（如初住、初地），所断之惑、所修之观各不相同：依〔所在章节〕〔以下讲〕和原文分清每一段讲的是哪一教。问题没说是哪一教而资料里不止一教的，分教各说；资料没写明是哪一教的，照实说没写明，不可拿这一教的话去答那一教';

/** 著者与「哪些话不是法师说的」，标在书名后头。只有七部著述有，讲记与问答照旧。 */
function bookNote(m) {
  if (m.pinned) return '〔佛经原文，依净土五经印光大师校订本〕';
  const id = String(m.metadata.path || '').split('/')[0];
  const by = bylines?.[id];
  if (!by) return '';
  return `〔${by}${BOOK_NOTES[id] ? `；${BOOK_NOTES[id]}` : ''}〕`;
}

async function serveAsk(request, env, url, ctx) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const limited = await askRateLimited(request, env, false);
  if (limited) return limited;
  const read = await readAskBody(request);
  if (read.bad) return new Response(read.bad, { status: 400 });
  const { q, hist, lib, books } = read;

  // 每一步的耗时与结果，答完记成一行（logAsk）：卡在哪一步、上游回了什么，wrangler tail 一眼看得到
  const t0 = Date.now();
  const trace = [];
  const region = regionOf(request);   // 对话类上游按地区挑（见 CHAINS）
  trace.push(region);

  /* ── 1) 追问改写：先把「那它和…有什么区别」补成一句能独立检索的问题 ──
     检索用改写后的，喂给模型的仍是用户原话 —— 人问的是什么，答的就该是什么。 */
  const retrievalQ = hist.length ? await condenseQuestion(env, hist, q, trace, region) : q;

  /* ── 2) 缓存：只缓存首轮 ──
     追问的答案依赖上下文，同一句话在不同对话里该答得不一样，缓存了就串味。
     首轮才是热门重复问题的所在，收益也都在这儿。 */
  const cacheable = !hist.length;
  const ckey = cacheable ? await askCacheKey(retrievalQ, libKey('ask', lib, books)) : null;
  if (ckey) {
    const hit = await caches.default.match(ckey);
    if (hit) return hit;
  }

  /* ── 3) 检索、4) 取回父段落：见 retrievePassages，与 /api/ask/passages 同一段 ── */
  const { matches, ctxTexts, topScore, lexicalOnly, retrievalErrored, sutras } =
    await retrievePassages(env, url.origin, retrievalQ, trace, region, lib, books);

  const sources = matches.map(sourceOf);
  const context = matches.map((m, i) =>
    `【${i + 1}】《${m.metadata.series}》${m.metadata.title}${bookNote(m)}\n${ctxTexts[i]}`).join('\n\n');

  /* ── 5) 护栏：宁可不答，不可妄说 ──
     这两种情形从前都落到同一句「文库中未找到」，可它们性质全然不同：
     一个是我们自己的检索坏了，一个是文库里确实没有。把前者说成后者，
     等于替大安法师否认他讲过某事 —— 这是妄语，不能因为省事就含糊过去。 */
  let earlyReply = '';
  if (retrievalErrored) earlyReply = '抱歉，文库检索暂时不可用（上游繁忙或额度受限），请稍后再试。南无阿弥陀佛。';
  else if (!matches.length && lib === 'oy') earlyReply = '文库中未找到蕅益大师直接相关的文字。可以换个说法，或就净土、教观、戒律、《楞严》《梵网》等再问。';
  else if (!matches.length && lib === 'jl') earlyReply = `${books ? '所选的几部书' : '经论文库'}中未找到直接相关的文字。可以换个说法，或写出经论里的名相再问。`;
  else if (!matches.length) earlyReply = '文库中未找到直接相关的开示。可以换个说法，或就具体的净土法门、修持问题再问。';

  const messages = [
    { role: 'system', content:
      (lib === 'oy'
        ? '你是净土修学网站「佛乐」的问道助手。下面【资料】是依用户问题从明代蕅益智旭大师的著述中检索到的段落，都是文言，各以【n】编号；你只是这些资料的转述与归纳者，把「可核验」放在第一位。\n'
        : lib === 'jl'
        ? '你是净土修学网站「佛乐」的问道助手。下面【资料】是依用户问题从佛经与历代祖师论疏中检索到的段落，都是文言，各以【n】编号，书名后〔〕里是译者或作者；你只是这些资料的转述与归纳者，把「可核验」放在第一位。\n'
        : '你是净土修学网站「佛乐」的问道助手。下面【资料】是依用户问题从大安法师讲经文库中检索到的段落，各以【n】编号；你只是这些资料的转述与归纳者，把「可核验」放在第一位。\n') +
      '规则：\n' +
      '一、严格接地：只依据【资料】作答，忠于原文义理，绝不掺入资料之外的常识或自己的发挥；\n' +
      `二、逐点引用：每一处论断之后用方括号标出所依据的编号，如 [1] 或 [2][5]，做到句句可点开核对；优先直接引用原文并加引号，引文须与所标编号的资料严格一致、能逐字对上，不可张冠李戴。【资料】共 ${matches.length} 条，编号 1–${matches.length}，不得引用此范围外的编号；\n` +
      '三、综合而非罗列：把多段资料融会成连贯回答，不要逐段复述；资料之间说法有出入时如实并列，不强行调和；\n' +
      // 只用上关键词召回时，资料可能不全：「文库中未找到」是没查全也敢说的话，换成只说这次查到的。
      // 正常两路的提示词一字未改，已缓存的回答仍与新代码所答相同，故 RETRIEVAL_VERSION 不必加一。
      (lexicalOnly
        ? '四、这次只用上了关键词检索（语义检索暂时不可用），资料可能不全：资料不足以回答时，只说「这次检索到的资料里没有直接开示，可稍后再问一次」，不可说文库中没有，不得强答；\n'
        : '四、资料不足以回答时，如实说明「文库中未找到直接开示」，可建议阅读相关篇目，不得强答；\n') +
      '五、你是检索助手，不是法师：不以说法者口吻自居，涉及重大修行抉择时提醒读者阅读原文、亲近善知识；\n' +
      `六、用平实庄重的白话回答，不堆砌辞藻，不写「根据资料」「综上所述」之类套话，控制在约 ${ANSWER_CHARS} 字以内；\n` +
      // 前端按语录式呈现，小标题渲染成节名、「1. 」渲染成要点 —— 上了年纪的读者靠这些扫读。
      // 「短答不必分节」这一句不能省：没有它，模型会给三句话的答案也硬套两个标题。
      '七、便于扫读：开头一两句总说要旨；篇幅较长时按义理分节，每节冠以「## 」起头的小标题（四到八字，两到四节），节内要点可用「1. 」「2. 」列出；三两句能答完的短答不必分节' +
      // 谁说的话归谁。这一条错了，等于替大德立言
      (lib === 'oy'
        ? '；\n八、分清是谁的话：标〔所注经论原文〕的是佛经或古德论典，不是蕅益大师的话，引用时说「经云」或「论云」；其余是蕅益大师所写，序跋、附记里另有署名的归署名者。这里没有大安法师、印光大师的开示，绝不可说成他们讲的；\n九、引原文照资料的字形抄录，随后用白话说明；你自己的话用与提问相同的字形，提问是简体就写简体；涉及戒律开遮，提醒读者请教善知识；' + STAGE_RULE + (matches.some((m) => m.entry) ? '；\n十一、标〔《选佛谱》本条〕的是《选佛谱》讲所问这一位的本条原文，作答必先引它，再用别的资料补充。' : '。')
        : lib === 'jl'
        ? '；\n八、分清是谁的话：每说一义都点明出自哪部书；标〔所注经论原文〕的是所注的经论（《大智度论》里是《大品般若经》的经文），不是作者的话，引用时说「经云」或「论云」。这里没有大安法师、印光大师、蕅益大师的开示，绝不可说成他们讲的；\n九、引原文照资料的字形抄录，随后用白话说明；你自己的话用与提问相同的字形，提问是简体就写简体；涉及戒律开遮，提醒读者请教善知识；' + STAGE_RULE + (matches.some((m) => m.stage) ? '；\n十一、标〔四教仪本位〕的是《天台四教仪》讲所问这一位的原文，答案以它为准：所问那一位断什么惑、修什么观，先逐教照它抄出原句再说明，别的资料只作补充。住、行、向、地是前后不同的位：初住是发心住，初行是欢喜行，初地是欢喜地，不可拿讲初地、登地的话来答初住' : '') + '。'
        // 资料里有带著者标注的书才加这一条；没有就与从前一字不差
        : matches.some(bookNote)
          ? '；\n八、分清是谁的话：书名后〔〕里注明了著者与原文出处的，以所注为准；其中佛经与善导大师、莲池大师等祖师的原文，要说明是经文或某大师的话，不可说成大安法师讲的。'
            + (matches.some((m) => m.pinned) ? '\n九、标〔佛经原文〕的那一条就是经文本身：引经文一律照它逐字抄录，次序不可调换，中间略去的用「……」标明；讲记里为讲解方便缩成的短句不可当作经文原样。问的是经文，就先引出那一段经文，再作说明。' : '')
          : '。') },
    ...hist,
    { role: 'user', content: `【资料】\n${context}\n\n【问题】${q}` },
  ];

  /* 护栏命中：直接回定句，不调用生成模型 —— 既省算力，也从机制上杜绝无据发挥。
     否则先等到**第一个字**再回话：上游排队不回、或回了 200 却一个字不出，都还来得及回 502
     「生成服务暂不可用」—— lotus 见 5xx 会隔几秒再问，问法页会给「重试」。
     要是先把 200 发出去再干等，人就对着「正在作答」等一两分钟，最后什么也没有。 */
  let gen = null, genCtl = null, firstText = '';
  const tg = Date.now();
  if (!earlyReply) {
    // 前面各步耗得久，这里就少等些：从进门到第一个字不过 FIRST_BYTE_MS（至少给生成留 8 秒）
    const firstMs = Math.max(8000, Math.min(GEN_FIRST_TOKEN_MS, FIRST_BYTE_MS - (tg - t0)));
    const started = await startGeneration(env, region, messages, firstMs, trace);
    if (!started) {
      logAsk(trace, t0, 'generate-failed', true);
      return new Response('生成服务暂不可用', { status: 502 });
    }
    ({ gen, ctl: genCtl, firstText } = started);
  }

  /* ── 6) 流式输出（SSE）：先发出处，再逐段发正文，末了发自检结果 ── */
  const encoder = new TextEncoder();
  // 蕅益大师文库、经论文库的资料是繁体；提问用简体的，答话里引号以外的字也用简体
  const shape = LIBS[lib].old && toSimplified(q) === q ? plainSimplifier(toSimplified) : (t) => t;
  let full = '';
  let tail = null;    // 答毕随 done 带出的：引文核对、各篇的原句
  const wrapUp = () => (tail ||= {
    verify: full ? validateCitations(full, ctxTexts, { q: retrievalQ, sutras }) : null,
    ...(matches.length && !earlyReply ? keySentences(matches, retrievalQ, full) : {}),
  });
  let cut = false;    // 字出到一半上游停住了：已发的留着，但这种半截回答不缓存
  let gone = false;   // 读的人走了：不再往下写，也叫上游别再生成
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event, data) => {
        if (gone) return;
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); }
        catch { gone = true; }
      };
      send('sources', sources);
      if (earlyReply) {
        full = earlyReply;
        send('delta', { text: earlyReply });
      } else {
        full = shape(firstText);
        send('delta', { text: full });
        try {
          while (!gone) {
            const next = await within(gen.next(), GEN_STALL_MS, `no text for ${GEN_STALL_MS}ms`);
            if (next.done) break;
            const t = shape(next.value);
            full += t;
            send('delta', { text: t });
          }
        } catch (e) {          // 上游中断，或停住太久
          cut = true;
          await warnUpstream('generate-stream', null, e);
        }
        if (cut || gone) genCtl.abort();
        step(trace, 'stream', tg, cut ? 'cut' : gone ? 'client-gone' : `${full.length}chars`);
      }
      // 引用自检只作信号：已经发出去的字一个都不改，前端据此显示核验徽标。
      // topScore 一并带出：调相关度下限时要看它，评测脚本也据此统计。
      // lexicalOnly 只在这一问只用上关键词召回时带出，评测与排查看得出是哪一种答的。
      send('done', {
        ...wrapUp(), topScore,
        ...(lexicalOnly ? { lexicalOnly: true } : {}),
      });
      if (!gone) { try { controller.close(); } catch { /* 读的人已走 */ } }
      const outcome = retrievalErrored ? 'unavailable'
        : earlyReply ? 'not-found'
        : cut ? 'answered-cut'
        : lexicalOnly ? 'answered-lexical-only' : 'answered';
      logAsk(trace, t0, outcome, retrievalErrored || cut || lexicalOnly);
    },
    cancel() { gone = true; },
  });

  const headers = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' };
  const resp = new Response(stream, { headers });
  // 只缓存「答出了东西」的首轮：护栏定句与空回答缓存下来，等于把一次故障钉住七天。
  // 只用上关键词召回的回答也不缓存：它是上游故障时的将就，上游好了同一问该答得更全。
  if (ckey && ctx && !earlyReply && !lexicalOnly) {
    const [toClient, toCache] = resp.body.tee();
    ctx.waitUntil((async () => {
      // 等流走完再落盘，此时 full 才是完整回答
      await new Response(toCache).text();
      if (!full || cut) return;   // 半截回答不缓存
      const body = [`event: sources\ndata: ${JSON.stringify(sources)}\n\n`,
        `event: delta\ndata: ${JSON.stringify({ text: full })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ ...wrapUp(), cached: true })}\n\n`].join('');
      await caches.default.put(ckey, new Response(body, {
        headers: { ...headers, 'Cache-Control': `public, max-age=${ASK_CACHE_TTL}` },
      }));
    })());
    return new Response(toClient, { headers });
  }
  return resp;
}

/* 只检索、不生成。POST /api/ask/passages {q, history?}
   给 lotus 的莲宝用：它读大安法师的原文，自己作答，不必等这边写一篇再被它改写一遍
   （实测一问 17–24 秒，其中 10–18 秒花在这边写答案上）。问法页仍走 /api/ask，不受影响。
   body 可带 lib:'oy' 改查蕅益大师文库、lib:'jl' 改查经论文库，两者都可再带 books:['jl03'] 只查其中几部；
   不带 lib 就是大安法师文库，连同七部著述（见 LIBS）。经论文库的段落多给 ref（大正藏册页栏行）与 sec（章节）。
   检索与 /api/ask 同一段（retrievePassages），两道门的护栏一样：

     200 {status:'ok',   lexicalOnly, topScore, passages:[{n,title,series,path,kind,x,text}]}
     200 {status:'none', lexicalOnly, topScore, passages:[]}  检索正常、文库里确实没有（低于 RERANK_MIN）
     503 {status:'unavailable'}                               检索坏了，或整问过了 PASSAGES_MS
     429 {status:'limited', error}                            与 /api/ask 同一套限流
     400 {status:'bad', error}

   x 是 sources 事件里那 160 字的小块摘录；text 是父段落（喂给模型的那一段，至多 PARENT_CHARS 前后）。
   topScore 是重排的最高分，重排失败时为 null（那时段落没经过相关度把关）。
   **检索坏了绝不回 none**：none 是「文库中未找到」，说错了等于替法师否认他讲过某事。 */
async function servePassages(request, env, url, ctx) {
  if (request.method !== 'POST') return json({ status: 'bad', error: 'Method Not Allowed' }, 405);
  const limited = await askRateLimited(request, env, true);
  if (limited) return limited;
  const read = await readAskBody(request);
  if (read.bad) return json({ status: 'bad', error: read.bad }, 400);
  const { q, hist, lib, books } = read;
  const t0 = Date.now();
  const trace = [];
  const region = regionOf(request);
  const unavailable = (why) => {
    logAsk(trace, t0, 'passages-unavailable', true);
    if (why) console.warn(`[ask] passages: ${why}`);
    return json({ status: 'unavailable' }, 503);
  };

  // 只缓存首轮：追问的检索式依赖上下文。键与答案缓存分开（kind）。
  // 段落与字形无关（都是简体原文），故按简体问题作键：同一问繁简两种写法共用一份
  const ckey = hist.length ? null : await askCacheKey(LIBS[lib].fold(q), libKey('passages', lib, books));
  if (ckey) {
    const hit = await caches.default.match(ckey);
    if (hit) {
      let st = 'ok';
      try { st = (await hit.clone().json()).status; } catch { /* 读不出就按 ok 记 */ }
      trace.push('cache hit');
      logAsk(trace, t0, `passages-${st}`, false);
      return hit;
    }
  }

  // 整问（追问改写 + 检索 + 父段落）不过 PASSAGES_MS。到点就回 503，背后那几步自己跑完了事
  trace.push(region);
  let r;
  try {
    r = await within((async () => {
      const retrievalQ = hist.length ? await condenseQuestion(env, hist, q, trace, region) : q;
      return retrievePassages(env, url.origin, retrievalQ, trace, region, lib, books);
    })(), PASSAGES_MS - (Date.now() - t0), `no passages in ${PASSAGES_MS}ms`);
  } catch (e) {
    return unavailable(`${failLabel(e)} ${String(e && e.message || e).slice(0, 200)}`);
  }
  if (r.retrievalErrored) return unavailable('');

  const status = r.matches.length ? 'ok' : 'none';
  const out = {
    status, lexicalOnly: r.lexicalOnly, topScore: r.topScore,
    // 著者的标注也写进 text：蓮寶 App 只读 text，不看别的字段，照样分得清谁的话
    passages: r.matches.map((m, i) => ({ ...sourceOf(m, i), text: (bookNote(m) && `${bookNote(m)}\n`) + (r.ctxTexts[i] || '') })),
  };
  logAsk(trace, t0, `passages-${status}`, r.lexicalOnly);
  const body = JSON.stringify(out);
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  // 只用上关键词的、重排没成的（段落没经过相关度把关）都不缓存：上游好了同一问该查得更准
  if (ckey && ctx && !r.lexicalOnly && r.topScore !== null) {
    ctx.waitUntil(caches.default.put(ckey, new Response(body, {
      headers: { ...headers, 'Cache-Control': `public, max-age=${PASSAGES_CACHE_TTL}` },
    })));
  }
  return new Response(body, { headers: { ...headers, 'Cache-Control': 'no-store' } });
}

/* 问道回答的赞踩。POST /api/askfb {dev,vote,q,a,verify} → {ok}
   踩比赞有用得多：它指出的是检索没召回、或模型答偏了的那些问题，
   是下一轮调检索参数的题源。故问题与回答一并存下，事后才查得出是哪一步出的岔。 */
async function serveAskFeedback(request, env) {
  if (request.method !== 'POST') return json({ error: 'Method Not Allowed' }, 405);
  let dev, vote, q, a, verify;
  try {
    const body = await request.json();
    dev = String(body.dev || '').trim().slice(0, 40);
    vote = String(body.vote || '').trim();
    q = String(body.q || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    a = String(body.a || '').trim().slice(0, 4000);
    verify = body.verify ? JSON.stringify(body.verify).slice(0, 300) : '';
  } catch { return json({ error: 'Bad Request' }, 400); }
  if (vote !== 'up' && vote !== 'down') return json({ error: 'Bad Request' }, 400);
  if (!q) return json({ error: 'Bad Request' }, 400);

  try {
    const rl = env.REPORT_RL || env.CMT_RL;
    if (rl) {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await rl.limit({ key: `fb:${dev}:${ip}` });
      if (!success) return json({ error: '太频繁，请稍候再试' }, 429);
    }
  } catch { /* 限流器故障不阻断 —— 反馈这类小事不值得为它挡住用户 */ }

  try {
    await env.DB.prepare(
      'INSERT INTO ask_feedback (ts,dev,vote,q,a,verify) VALUES (?,?,?,?,?,?)')
      .bind(Date.now(), dev, vote, q, a, verify).run();
  } catch { return json({ error: '暂时存不下，稍后再试' }, 503); }
  return json({ ok: true });
}

/** 检索链路自检。部署后 GET 一下，就知道各路是不是真的接上了 ——
 *  尤其 hybridReady：关键词索引没建好时，问道照常能用，只是悄悄退回了纯向量，
 *  不看这里根本发现不了。 */
async function serveAskHealth(env) {
  let lexRows = null, hybridReady = false;
  try {
    const r = await env.KB.prepare('SELECT count(*) AS n FROM chunks_fts').first();
    lexRows = r?.n ?? null;
    hybridReady = !!lexRows;
  } catch { /* 未绑定或表不存在 */ }
  let ouyiRows = null;
  try { ouyiRows = (await env.KB.prepare('SELECT count(*) AS n FROM chunks_ouyi').first())?.n ?? null; } catch { /* 还没建 */ }
  let jinglunRows = null;
  try { jinglunRows = (await env.KB.prepare('SELECT count(*) AS n FROM chunks_jinglun').first())?.n ?? null; } catch { /* 还没建 */ }
  return json({
    ouyiReady: !!env.OUYI && !!ouyiRows, ouyiRows,
    jinglunReady: !!env.JINGLUN && !!jinglunRows, jinglunRows,
    retrievalVersion: RETRIEVAL_VERSION,
    condense: USE_CONDENSE, queryRewrite: USE_QUERY_REWRITE,
    hybrid: USE_HYBRID, hybridReady, lexRows,
    rerank: USE_RERANK, topK: TOP_K, rerankPool: RERANK_POOL, parentChars: PARENT_CHARS,
    chatModel: env.SF_CHAT_MODEL || null,
    hasKey: !!env.SILICONFLOW_API_KEY,
  });
}

async function serveAudio(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  let rest;
  try {
    rest = decodeURIComponent(url.pathname.slice('/audio/'.length));
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
  const slash = rest.indexOf('/');
  if (slash < 1) return new Response('Bad Request', { status: 400 });
  const alias = rest.slice(0, slash);
  const key = rest.slice(slash + 1);
  const binding = BUCKETS[alias];
  if (!binding || !key || key.includes('..')) return new Response('Bad Request', { status: 400 });

  // 解析 Range 头（只支持单一区间，播放器均如此）
  const rangeHeader = request.headers.get('Range');
  let range; // 传给 R2 的 { offset, length } 或 { suffix }
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!m || (!m[1] && !m[2])) return new Response('Bad Range', { status: 416 });
    if (m[1]) {
      const start = Number(m[1]);
      range = m[2] ? { offset: start, length: Number(m[2]) - start + 1 } : { offset: start };
    } else {
      range = { suffix: Number(m[2]) };
    }
  }

  const object = await env[binding].get(key, range ? { range } : undefined);
  if (!object) return new Response('Not Found', { status: 404 });

  const headers = new Headers();
  headers.set('Content-Type', /\.m4a$/i.test(key) ? 'audio/mp4' : 'audio/mpeg');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('ETag', object.httpEtag);
  // 音频文件不会变更，允许浏览器与 CDN 长缓存
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');

  let status = 200;
  if (range && object.range) {
    const offset = object.range.offset ?? 0;
    const length = object.range.length ?? object.size - offset;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set('Content-Length', String(length));
    status = 206;
  } else {
    headers.set('Content-Length', String(object.size));
  }

  return new Response(request.method === 'HEAD' ? null : object.body, { status, headers });
}

/* ── 印光大师文钞：同源转取 ──
   文钞站（Cloudflare Pages，wenchao.foyue.org）的 /data/books.json 与 /data/articles/<id>.json
   原样转给本站前端，浏览器不跨域，进度、收藏、字号与讲记共用一套键。
   只放行这两种路径（白名单式正则），其余一律 404，免得成了任人取用的通用代理。
   边缘缓存：目录 1 小时、正文 1 天（文钞定稿内容，勘误时稍迟一点无妨）。 */
const WC_ORIGIN = 'https://wenchao.foyue.org';
const WC_PATH = /^\/wc\/data\/(books\.json|articles\/[a-z0-9]{1,8}-\d{1,4}\.json)$/;

async function serveWenchao(request, url, ctx) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });
  const m = url.pathname.match(WC_PATH);
  if (!m) return new Response('Not Found', { status: 404 });
  const cache = caches.default;
  const key = new Request(`${url.origin}/wc/data/${m[1]}`);
  let res = await cache.match(key);
  if (res) return res;
  let up;
  try {
    up = await fetch(`${WC_ORIGIN}/data/${m[1]}`, { cf: { cacheTtl: 3600, cacheEverything: true } });
  } catch {
    return new Response('{"error":"文钞站暂时连不上"}', { status: 502, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  }
  if (!up.ok) return new Response('{"error":"未找到"}', { status: up.status === 404 ? 404 : 502, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const maxAge = m[1] === 'books.json' ? 3600 : 86400;
  res = new Response(up.body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${maxAge}, s-maxage=${maxAge * 7}`,
    },
  });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
