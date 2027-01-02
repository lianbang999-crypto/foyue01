// 语音提问的回归测试：真的 worker 入口跑 /api/asr，真的 js/mic.js 接一个假话筒；上游与浏览器接口全是假的。
// 不连网、不花额度：node --test scripts/test-asr.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

/* ---------- 服务器 ---------- */
const mute = (t) => { t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'log', () => {}); };
const wav = (n = 32000) => new Uint8Array(44 + n);
const post = (env, { body = wav(), type = 'audio/wav', headers = {}, method = 'POST' } = {}) =>
  worker.fetch(new Request('https://foyue.org/api/asr', {
    method, headers: { 'Content-Type': type, ...headers }, body: method === 'POST' ? body : undefined,
  }), env, { waitUntil() {} });
const sfOk = (text) => async () => new Response(JSON.stringify({ text }), { status: 200 });

test('硅基流动转成：格式、模型、文件名都对，标记与表情剥掉，繁体转简体', async (t) => {
  mute(t);
  let sent;
  t.mock.method(globalThis, 'fetch', async (u, o) => { sent = { u, o }; return sfOk('<|zh|><|NEUTRAL|>念佛時妄想很多，怎麼辦？😊')(); });
  const r = await post({ SILICONFLOW_API_KEY: 'k' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { text: '念佛时妄想很多，怎么办？' });
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(sent.u, 'https://api.siliconflow.cn/v1/audio/transcriptions');
  assert.equal(sent.o.headers['Content-Type'], undefined);
  assert.equal(sent.o.body.get('model'), 'FunAudioLLM/SenseVoiceSmall');
  assert.equal(sent.o.body.get('file').name, 'q.wav');
  assert.equal(sent.o.body.get('file').size, 32044);
});

test('硅基流动坏了（欠费、密钥失效）换 Whisper', async (t) => {
  mute(t);
  t.mock.method(globalThis, 'fetch', async () => new Response('balance', { status: 403 }));
  let got;
  const r = await post({ SILICONFLOW_API_KEY: 'k', AI: { run: async (m, o) => { got = { m, o }; return { text: '信願行' }; } } });
  assert.deepEqual(await r.json(), { text: '信愿行' });
  assert.equal(got.m, '@cf/openai/whisper-large-v3-turbo');
  assert.equal(Buffer.from(got.o.audio, 'base64').length, 32044);
});

test('两家都坏回 502，都没配回 503', async (t) => {
  mute(t);
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('down'); });
  assert.equal((await post({ SILICONFLOW_API_KEY: 'k', AI: { run: async () => { throw new Error('x'); } } })).status, 502);
  assert.equal((await post({})).status, 503);
});

test('不该收的不收：方法、格式、别站、过大、过小、太频繁', async (t) => {
  mute(t);
  t.mock.method(globalThis, 'fetch', () => { throw new Error('不该走到上游'); });
  const env = { SILICONFLOW_API_KEY: 'k' };
  assert.equal((await post(env, { method: 'PUT' })).status, 405);
  assert.equal((await post(env, { type: 'text/plain' })).status, 415);
  assert.equal((await post(env, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await post(env, { body: wav(2_300_000) })).status, 413);
  assert.equal((await post(env, { body: wav(10) })).status, 400);
  assert.equal((await post({ ...env, ASR_RL: { limit: async () => ({ success: false }) } })).status, 429);
});

test('自检：GET 回两家通不通，不漏上游原话，且有缓存', async (t) => {
  mute(t);
  const store = new Map(); let calls = 0;
  globalThis.caches = { default: { match: async (k) => store.get(k.url)?.clone(), put: async (k, v) => { store.set(k.url, v); } } };
  t.after(() => { delete globalThis.caches; });
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('secret detail', { status: 402 }); });
  const env = { SILICONFLOW_API_KEY: 'k', AI: { run: async () => ({ text: '' }) } };
  const a = await (await post(env, { method: 'GET' })).json();
  assert.equal(a.sf, '402'); assert.match(a.workersai, /^ok/);
  await post(env, { method: 'GET' });
  assert.equal(calls, 1);
});

test('日志不记说了什么', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (l) => lines.push(l)); t.mock.method(console, 'warn', (l) => lines.push(l));
  t.mock.method(globalThis, 'fetch', sfOk('一句私事'));
  await post({ SILICONFLOW_API_KEY: 'k' });
  assert.ok(lines.length && !lines.join().includes('私事'));
});

/* ---------- 页面 ---------- */
class El extends EventTarget {
  constructor() {
    super(); this.attrs = {}; this.kids = []; this.cls = new Set(); this.hidden = true; this.textContent = '';
    const c = this.cls;
    this.classList = { toggle: (n, on) => (on ? c.add(n) : c.delete(n)), contains: (n) => c.has(n) };
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  append(...k) { this.kids.push(...k); }
  contains() { return false; }
  before(x) { this.prev = x; }
}
const fire = (el, type, more = {}) => el.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), more));
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };

async function page(t, { note, gum, volume = 0.3, seconds = 2, reply = () => new Response('{"text":"念佛要紧的是什么"}') } = {}) {
  const w = {
    window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false, createElement: () => new El() }),
  };
  const s = { tracksStopped: 0, posts: [], texts: [], gumCalls: 0 };
  const stream = { getTracks: () => [{ stop() { s.tracksStopped++; } }] };
  class Rec {
    constructor() { this.mimeType = 'audio/webm;codecs=opus'; this.state = 'inactive'; s.rec = this; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => { this.ondataavailable({ data: new Blob([new Uint8Array(500)]) }); this.onstop?.(); }); }
  }
  w.window.MediaRecorder = Rec;
  w.window.OfflineAudioContext = class {
    constructor(c, l, rate) { this.rate = rate; }
    decodeAudioData(d, ok) {
      const pcm = new Float32Array(this.rate * seconds).map((_, i) => Math.sin(i / 8) * volume);
      ok({ numberOfChannels: 1, sampleRate: this.rate, getChannelData: () => pcm });
    }
  };
  const mediaDevices = { getUserMedia: (o) => { s.gumCalls++; s.gumOpts = o; return gum ? gum(stream) : Promise.resolve(stream); } };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices }, configurable: true });
  Object.assign(globalThis, w, { MediaRecorder: Rec });
  t.after(() => { Object.defineProperty(globalThis, 'navigator', had); delete globalThis.window; delete globalThis.document; delete globalThis.MediaRecorder; });
  t.mock.method(globalThis, 'fetch', async (u, o) => { s.posts.push({ u, o }); return reply(); });
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1e6 });
  const { bindMic } = await import('../public/js/mic.js');
  const btn = new El(), composer = new El();
  const ctl = bindMic(btn, { host: composer, onText: (x) => { s.texts.push(x); return note; } });
  const tip = composer.prev;
  const [state, clock, no, ok] = composer.kids[0].kids;
  return Object.assign(s, {
    btn, tip, stream, ctl, composer, no, ok,
    words: () => (tip.hidden ? '' : tip.textContent), state: () => (composer.kids[0].hidden ? '' : state.textContent), clock: () => clock.textContent,
    down: () => fire(btn, 'pointerdown', { button: 0 }), up: (at) => { fire(w.window, 'pointerup', at); fire(btn, 'click'); },
    pass: (ms) => t.mock.timers.tick(ms), win: w.window, doc: w.document,
  });
}

test('点一下开始、再点一下结束，文字交出来，话筒关掉', async (t) => {
  const p = await page(t);
  assert.equal(p.btn.hidden, false);
  p.down(); p.up(); await settle();
  assert.equal(p.state(), '正在听'); assert.ok(p.composer.cls.has('rec')); assert.equal(p.ok.hidden, false);
  assert.ok(p.btn.cls.has('on'));
  p.pass(3000); assert.match(p.clock(), /3 秒/);
  p.down(); p.up(); await settle();
  assert.deepEqual(p.texts, ['念佛要紧的是什么']);
  assert.match(p.words(), /已转成文字/);
  assert.equal(p.state(), ''); assert.ok(!p.composer.cls.has('rec'));
  assert.equal(p.tracksStopped, 1);
  assert.equal(p.posts[0].u, '/api/asr');
  assert.equal(p.posts[0].o.headers['Content-Type'], 'audio/wav');
  assert.equal(p.posts[0].o.body.byteLength, 44 + 2 * 16000 * 2);
  assert.equal(p.gumCalls, 1);
});

test('按住说、松开结束', async (t) => {
  const p = await page(t);
  p.down(); await settle();
  assert.equal(p.words(), '');
  p.pass(600); assert.match(p.words(), /说完松开手/);
  p.pass(2000); p.up(); await settle();
  assert.equal(p.texts.length, 1);
  assert.equal(p.gumCalls, 1);
});

test('老毛病：头一次用，手离开去点「允许」，录音照样开始', async (t) => {
  let allow;
  const p = await page(t, { gum: (s) => new Promise((ok) => { allow = () => ok(s); }) });
  p.down(); p.up(); fire(p.btn, 'pointerleave'); await settle();
  p.pass(600);
  assert.match(p.words(), /请选「允许」/);
  p.pass(4000); allow(); await settle();
  assert.equal(p.state(), '正在听');
  p.pass(2000); p.down(); p.up(); await settle();
  assert.equal(p.texts.length, 1);
});

test('没有静默的失败：每一种都说清楚', async (t) => {
  for (const [name, want] of [['NotAllowedError', /改成「允许」/], ['NotFoundError', /没有找到话筒/], ['NotReadableError', /被别的程序占用/], ['Odd', /换个浏览器/]]) {
    await t.test(name, async (t2) => {
      const p = await page(t2, { gum: () => Promise.reject(Object.assign(new Error(), { name })) });
      p.down(); p.up(); await settle();
      assert.match(p.words(), want); assert.ok(!p.btn.cls.has('busy'));
    });
  }
  const say = async (t2, o) => { const p = await page(t2, o); p.down(); p.up(); await settle(); p.pass(2000); p.down(); p.up(); await settle(); return p; };
  await t.test('服务坏了', async (t2) => assert.match((await say(t2, { reply: () => new Response('x', { status: 502 }) })).words(), /暂时用不了/));
  await t.test('太频繁', async (t2) => assert.match((await say(t2, { reply: () => new Response('x', { status: 429 }) })).words(), /过一分钟/));
  await t.test('断网', async (t2) => assert.match((await say(t2, { reply: () => { throw new TypeError(); } })).words(), /网络没有连上/));
  await t.test('没听清', async (t2) => assert.match((await say(t2, { reply: () => new Response('{"text":""}') })).words(), /没有听清/));
  await t.test('静音不送去识别', async (t2) => { const p = await say(t2, { volume: 0.001 }); assert.match(p.words(), /没有听到声音/); assert.equal(p.posts.length, 0); });
  await t.test('太短不送去识别', async (t2) => { const p = await say(t2, { seconds: 0.2 }); assert.match(p.words(), /太短/); assert.equal(p.posts.length, 0); });
});

test('满一分钟自动结束；离开页面、切到后台都关掉话筒且不送出', async (t) => {
  await t.test('一分钟', async (t2) => { const p = await page(t2); p.down(); p.up(); await settle(); p.pass(60000); await settle(); assert.equal(p.texts.length, 1); });
  await t.test('离开', async (t2) => { const p = await page(t2); p.down(); p.up(); await settle(); fire(p.win, 'hashchange'); await settle(); assert.equal(p.tracksStopped, 1); assert.equal(p.posts.length, 0); assert.equal(p.words(), ''); });
  await t.test('后台', async (t2) => { const p = await page(t2); p.down(); p.up(); await settle(); p.doc.hidden = true; fire(p.doc, 'visibilitychange'); await settle(); assert.equal(p.tracksStopped, 1); assert.equal(p.posts.length, 0); });
});

test('键盘也能用', async (t) => {
  const p = await page(t);
  fire(p.btn, 'click'); await settle();
  assert.equal(p.state(), '正在听');
  p.pass(2000); fire(p.btn, 'click'); await settle();
  assert.equal(p.texts.length, 1);
});

test('录音条：说完了、取消、Esc、滑到取消再松手', async (t) => {
  await t.test('说完了', async (t2) => { const p = await page(t2); p.down(); p.up(); await settle(); p.pass(2000); fire(p.ok, 'click'); await settle(); assert.equal(p.texts.length, 1); });
  const dropped = (p) => { assert.equal(p.posts.length, 0); assert.equal(p.texts.length, 0); assert.equal(p.tracksStopped, 1); assert.equal(p.state(), ''); assert.match(p.words(), /已取消/); };
  await t.test('取消', async (t2) => { const p = await page(t2); p.down(); p.up(); await settle(); p.pass(2000); fire(p.no, 'click'); await settle(); dropped(p); });
  await t.test('Esc', async (t2) => { const p = await page(t2); fire(p.btn, 'click'); await settle(); p.pass(2000); fire(p.composer, 'keydown', { key: 'Escape' }); await settle(); dropped(p); });
  await t.test('按住滑到取消', async (t2) => {
    const p = await page(t2); p.doc.elementFromPoint = () => p.no;
    p.down(); await settle(); p.pass(2000); p.up({ clientX: 1, clientY: 1 }); await settle(); dropped(p);
  });
  await t.test('转文字途中取消：迟到的文字不要', async (t2) => {
    let back; const p = await page(t2, { reply: () => new Promise((r) => { back = () => r(new Response('{"text":"迟到"}')); }) });
    p.down(); p.up(); await settle(); p.pass(2000); fire(p.ok, 'click'); await settle();
    assert.equal(p.state(), '正在转成文字'); assert.equal(p.ok.hidden, true);
    fire(p.no, 'click'); assert.ok(p.posts[0].o.signal.aborted); back(); await settle();
    assert.equal(p.texts.length, 0); assert.match(p.words(), /已取消/);
  });
  await t.test('取消后还能再录', async (t2) => { const p = await page(t2); p.down(); p.up(); await settle(); p.pass(2000); fire(p.no, 'click'); await settle(); p.pass(1000); p.down(); p.up(); await settle(); p.pass(2000); fire(p.ok, 'click'); await settle(); assert.equal(p.texts.length, 1); });
  await t.test('太长时说清楚', async (t2) => { const p = await page(t2, { note: '超出 20 字' }); p.down(); p.up(); await settle(); p.pass(2000); fire(p.ok, 'click'); await settle(); assert.equal(p.words(), '超出 20 字'); });
});

test('WAV 与降采样：长度、音高不变', async () => {
  const { toMono16k, wavOf, peakOf } = await import('../public/js/mic.js');
  const src = new Float32Array(48000).map((_, i) => Math.sin(2 * Math.PI * 440 * i / 48000) * 0.5);
  const out = toMono16k([src, src], 48000);
  assert.equal(out.length, 16000);
  let cross = 0; for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 && out[i] >= 0) cross++;
  assert.ok(Math.abs(cross - 440) <= 1, String(cross));
  assert.ok(peakOf(out) > 0.48);
  const v = new DataView(wavOf(out));
  assert.equal(v.byteLength, 32044); assert.equal(v.getUint32(24, true), 16000);
});
