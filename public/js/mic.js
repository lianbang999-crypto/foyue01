// 语音提问：录下来，交给自己的服务器转成文字（/api/asr），结果放进输入框，不自动发送。
//
// 原先用浏览器自带的语音识别（webkitSpeechRecognition），有三个毛病：
//   一、它要连浏览器厂商的服务（Chrome 连谷歌），连不上就没有结果，而那时页面一声不吭；
//   二、只认「按住」，点一下等于没按；头一次按，浏览器弹窗问要不要允许话筒，
//      手一离开去点「允许」就算松开，录音随即作废；
//   三、火狐与多数 App 内置浏览器没有它，话筒干脆不出现。
// 现在只要浏览器能录音就能用，每一步都写在输入框上方，出错说明是哪一种、怎么办。
//
// 两种用法都行：点一下开始、再点一下结束；或按住说、松开结束。

const RATE = 16000;        // 语音识别通用的采样率；再高也不会更准，只会更大
const MAX_MS = 60000;      // 一次最多一分钟（约 1.9 MB）
const HOLD_MS = 500;       // 录上之后仍按着超过这么久，松手即结束；更短的算「点一下」
const MIN_SEC = 0.4;       // 比这更短，多半是误触
const QUIET = 0.012;       // 最响处都不到这么大：没收到声音。不送去识别，免得凭空编出字来
const POST_MS = 40000;     // 等服务器的时限（服务器那边两家合计不超过 30 秒）

/** 开话筒失败的缘由，说成人话。 */
export function micErrorText(e) {
  switch (e && e.name) {
    case 'NotAllowedError': case 'SecurityError': case 'PermissionDeniedError':
      return '话筒没有开放。请在浏览器的网站设置里，把话筒改成「允许」，再点一次';
    case 'NotFoundError': case 'DevicesNotFoundError': case 'OverconstrainedError':
      return '没有找到话筒。请接上话筒或耳机，再点一次';
    case 'NotReadableError': case 'TrackStartError': case 'AbortError':
      return '话筒打不开，可能正被别的程序占用。关掉它再点一次';
    default:
      return '话筒打不开。请换个浏览器试试，或先打字提问';
  }
}

/** 服务器没转成的缘由。 */
export function asrErrorText(status) {
  if (status === 429) return '用得太频繁了，请过一分钟再说';
  if (status === 413) return '这段话太长了，请分成几次说';
  if (status === 0) return '网络没有连上，请检查网络后再说一次';
  return '语音转文字的服务暂时用不了，请先打字提问';
}

/** 多声道并成一路，再换成 16000 赫兹。降采样取段内平均，兼作低通，免得高频折下来成杂音。 */
export function toMono16k(channels, rate) {
  const n = channels[0].length;
  const step = rate / RATE;
  const out = new Float32Array(Math.floor(n / step));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * step);
    const b = Math.max(a + 1, Math.min(n, Math.floor((i + 1) * step)));
    let sum = 0;
    for (const ch of channels) for (let j = a; j < b; j++) sum += ch[j];
    out[i] = sum / ((b - a) * channels.length);
  }
  return out;
}

export function peakOf(pcm) {
  let p = 0;
  for (let i = 0; i < pcm.length; i++) { const v = Math.abs(pcm[i]); if (v > p) p = v; }
  return p;
}

/** 单声道 16 位 WAV：各家浏览器录出的格式不一（webm、mp4、ogg），统一成谁都认的。 */
export function wavOf(pcm, rate = RATE) {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

async function decode(blob) {
  const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const data = await blob.arrayBuffer();
  let ctx;
  // 直接按 16000 解码，浏览器自会换算；老 Safari 不收这个采样率，退回 44100 再自己换
  try { ctx = new Off(1, 1, RATE); } catch { ctx = new Off(1, 1, 44100); }
  // 老 Safari 的 decodeAudioData 只认回调，不回 Promise
  const audio = await new Promise((ok, no) => { ctx.decodeAudioData(data, ok, no)?.catch?.(no); });
  const channels = [];
  for (let c = 0; c < audio.numberOfChannels; c++) channels.push(audio.getChannelData(c));
  return toMono16k(channels, audio.sampleRate);
}

async function transcribe(body, type) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), POST_MS);
  try {
    const r = await fetch('/api/asr', { method: 'POST', headers: { 'Content-Type': type }, body, signal: ctrl.signal });
    if (!r.ok) throw Object.assign(new Error('asr'), { status: r.status });
    return String((await r.json()).text || '').trim();
  } catch (e) {
    if (e.status === undefined) e.status = ctrl.signal.aborted ? 504 : 0;
    throw e;
  } finally { clearTimeout(timer); }
}

/** 给话筒钮接上录音。onText 收到转好的文字；tipBefore 是提示行要放在谁的上方。 */
export function bindMic(btn, { tipBefore, onText }) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return;   // 录不了音的浏览器：话筒不出现
  btn.setAttribute('aria-label', '语音提问');
  btn.hidden = false;

  const tip = document.createElement('p');
  tip.className = 'ask-mic-tip';
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  // 秒数单放一格：每秒都变，不该让读屏念，也不该被当成新文案送去翻译
  const words = document.createElement('span');
  const clock = document.createElement('span');
  clock.setAttribute('aria-hidden', 'true');
  tip.append(words, clock);
  tipBefore.before(tip);

  let state = 'idle';        // idle → opening → listening → busy → idle
  let run = 0;               // 每开始或取消一次加一，迟到的回调据此作废
  let stream = null, rec = null, startedAt = 0, ticking = 0, tipT = 0;
  let pressed = false;       // 开始录的那一按还没松手

  const say = (text, keepMs = 0) => {
    clearTimeout(tipT);
    clock.textContent = '';
    words.textContent = text;
    tip.hidden = !text;
    if (keepMs) tipT = setTimeout(() => { tip.hidden = true; }, keepMs);
  };
  const set = (s) => {
    state = s;
    btn.classList.toggle('on', s === 'listening');
    btn.classList.toggle('busy', s === 'opening' || s === 'busy');
    btn.setAttribute('aria-label', s === 'listening' ? '结束录音' : '语音提问');
  };
  const release = () => {
    clearInterval(ticking);
    stream?.getTracks().forEach((t) => t.stop());   // 不关掉，浏览器会一直亮着「正在使用话筒」
    stream = null; rec = null;
  };
  const cancel = () => {
    if (state !== 'opening' && state !== 'listening') return;
    run++;
    if (rec && rec.state !== 'inactive') { rec.onstop = null; try { rec.stop(); } catch { /* 已停 */ } }
    release(); set('idle'); say('');
  };

  async function start() {
    const my = ++run;
    set('opening');
    say('正在打开话筒……若浏览器询问，请选「允许」');
    let s;
    try {
      s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      if (my !== run) return;
      set('idle'); say(micErrorText(e), 9000);
      return;
    }
    if (my !== run) { s.getTracks().forEach((t) => t.stop()); return; }   // 等权限时已取消
    stream = s;
    const parts = [];
    try {
      rec = new MediaRecorder(s);
      rec.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data); };
      const type = rec.mimeType;
      rec.onstop = () => { if (my === run) finish(my, new Blob(parts, { type: type || parts[0]?.type || '' })); };
      rec.start();
    } catch (e) {
      release(); set('idle'); say(micErrorText(e), 9000);
      return;
    }
    startedAt = Date.now();
    set('listening');
    say(pressed ? '正在听……说完松开手' : '正在听……说完再点一下话筒');
    const tick = () => {
      const ms = Date.now() - startedAt;
      clock.textContent = ` ${Math.floor(ms / 1000)} 秒`;
      if (ms >= MAX_MS) stop();
    };
    tick();
    ticking = setInterval(tick, 500);
  }

  function stop() {
    if (state !== 'listening') return;
    set('busy');
    clearInterval(ticking);
    say('正在转成文字……');
    try { rec.stop(); } catch { cancelBusy('话筒中途断开了，请再说一次'); }
  }
  const cancelBusy = (text) => { run++; release(); set('idle'); say(text, 9000); };

  async function finish(my, blob) {
    // 录音被系统掐断（来电、拔耳机）时没经过 stop()，这里补上状态；录到的照样转
    if (state === 'listening') { set('busy'); say('正在转成文字……'); }
    release();
    try {
      let body = blob, type = (blob.type || 'audio/webm').split(';')[0];
      try {
        const pcm = await decode(blob);
        if (my !== run) return;
        if (pcm.length < RATE * MIN_SEC) { cancelBusy('说得太短了。点一下话筒，说完再点一下'); return; }
        if (peakOf(pcm) < QUIET) { cancelBusy('没有听到声音。请看看话筒是否静音，再说一次'); return; }
        body = wavOf(pcm); type = 'audio/wav';
      } catch { if (!blob.size) { cancelBusy('没有录到声音，请再说一次'); return; } /* 解不开就原样送去 */ }
      const text = await transcribe(body, type);
      if (my !== run) return;
      if (!text) { cancelBusy('没有听清，请靠近话筒再说一次'); return; }
      set('idle');
      onText(text);
      say('已转成文字，看过再发', 5000);
    } catch (e) {
      if (my === run) cancelBusy(asrErrorText(e.status));
    }
  }

  /* 指针：按下即开始；松手时若已录了半秒以上，就是「按住说」，随即结束；否则当作「点一下」，继续录。
     不看 pointerleave：头一次用要去点浏览器的「允许」，手本来就得离开。 */
  let viaPointer = 0, down = false;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    down = true;
    if (state === 'idle') { pressed = true; start(); }
    else if (state === 'listening') stop();
    else if (state === 'opening') cancel();
  });
  const up = () => {
    if (down) { down = false; viaPointer = Date.now(); }   // 随后那个 click 是同一按，不能再算一次
    if (!pressed) return;
    pressed = false;
    if (state !== 'listening') return;
    if (Date.now() - startedAt >= HOLD_MS) stop();
    else words.textContent = '正在听……说完再点一下话筒';
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', () => { pressed = false; down = false; });
  // 键盘与读屏只发 click，不经过指针
  btn.addEventListener('click', () => {
    if (down || Date.now() - viaPointer < 600) return;
    if (state === 'idle') start();
    else if (state === 'listening') stop();
    else if (state === 'opening') cancel();
  });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());   // 手机长按不弹菜单

  // 离开莲宝页或切到别处：关掉话筒，不留着偷听
  window.addEventListener('hashchange', cancel);
  document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'listening') cancel(); });
}
