// 语音提问：录下来，交给自己的服务器转成文字（/api/asr），结果放进输入框，不自动发送。
//
// 原先用浏览器自带的语音识别（webkitSpeechRecognition），有三个毛病：
//   一、它要连浏览器厂商的服务（Chrome 连谷歌），连不上就没有结果，而那时页面一声不吭；
//   二、只认「按住」，点一下等于没按；头一次按，浏览器弹窗问要不要允许话筒，
//      手一离开去点「允许」就算松开，录音随即作废；
//   三、火狐与多数 App 内置浏览器没有它，话筒干脆不出现。
// 现在只要浏览器能录音就能用，出错说明是哪一种、怎么办（写在输入框上方那一行）。
//
// 录音时输入框让位给录音条：正在听几秒、「取消」、「说完了」。已写的字还在底下，录完或取消就回来。
// 三种用法都行：点话筒开始、点「说完了」结束；再点一下话筒也算结束；或按住说、松开结束，
// 按住时滑到「取消」再松手，这一段就不要了。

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

async function transcribe(body, type, ctrl) {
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

/** 给话筒钮接上录音。host 是输入框外壳：提示行放在它上方，录音条放进它里面。
    onText 收到转好的文字，可回一句话当提示（比如太长了），不回就说「看过再发」。
    返回 { cancel }：外面要停掉录音时用；录不了音的浏览器回 null，话筒不出现。 */
export function bindMic(btn, { host, onText }) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return null;
  btn.setAttribute('aria-label', '语音提问');
  btn.hidden = false;

  const tip = document.createElement('p');
  tip.className = 'ask-mic-tip';
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  host.before(tip);

  const el = (tag, cls, text = '') => { const n = document.createElement(tag); n.className = cls; n.textContent = text; return n; };
  const bar = el('div', 'ask-rec');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', '录音');
  bar.hidden = true;
  const words = el('span', 'rec-w');
  words.setAttribute('role', 'status');
  // 秒数单放一格：每秒都变，不该让读屏念，也不该被当成新文案送去翻译
  const clock = el('span', 'rec-t');
  clock.setAttribute('aria-hidden', 'true');
  const no = el('button', 'rec-x', '取消');
  const ok = el('button', 'rec-ok', '说完了');
  for (const b of [no, ok]) b.setAttribute('type', 'button');
  bar.append(words, clock, no, ok);
  host.append(bar);

  let state = 'idle';        // idle → opening → listening → busy → idle
  let run = 0;               // 每开始或取消一次加一，迟到的回调据此作废
  let stream = null, rec = null, post = null, startedAt = 0, ticking = 0, tipT = 0;
  let pressed = false;       // 开始录的那一按还没松手

  const say = (text, keepMs = 0) => {
    clearTimeout(tipT);
    tip.textContent = text;
    tip.hidden = !text;
    if (keepMs) tipT = setTimeout(() => { tip.hidden = true; }, keepMs);
  };
  /** 过一会儿还停在这一步才说，免得点一下就闪过一行字 */
  const hint = (text, still) => { say(''); tipT = setTimeout(() => { if (still()) say(text); }, HOLD_MS); };
  const BAR = { opening: '正在打开话筒', listening: '正在听', busy: '正在转成文字' };
  const set = (s) => {
    const held = bar.contains?.(document.activeElement);
    state = s;
    btn.classList.toggle('on', s === 'listening');
    btn.classList.toggle('busy', s === 'opening' || s === 'busy');
    btn.setAttribute('aria-label', s === 'listening' ? '说完了，结束录音' : '语音提问');
    host.classList.toggle('rec', s !== 'idle');
    words.textContent = BAR[s] || '';
    clock.textContent = '';
    ok.hidden = s !== 'listening';
    bar.hidden = s === 'idle';
    if (held && (s === 'idle' || ok.hidden)) btn.focus?.();   // 键盘正停在录音条的钮上，钮收起后焦点别丢
  };
  const release = () => {
    clearInterval(ticking);
    stream?.getTracks().forEach((t) => t.stop());   // 不关掉，浏览器会一直亮着「正在使用话筒」
    stream = null; rec = null;
  };
  /* 丢掉这一段。转文字途中只有自己点「取消」才算数：离开页面时录音已经说完了，照样等它转好。 */
  const cancel = (byHand = false) => {
    if (state === 'idle' || (state === 'busy' && !byHand)) return;
    run++;
    post?.abort(); post = null;
    if (rec && rec.state !== 'inactive') { rec.onstop = null; try { rec.stop(); } catch { /* 已停 */ } }
    release(); set('idle');
    if (byHand) say('已取消，这一段没有用上', 3000); else say('');
  };

  async function start() {
    const my = ++run;
    set('opening');
    hint('若浏览器询问能不能用话筒，请选「允许」', () => state === 'opening');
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
    hint('说完松开手。滑到「取消」再松手，这一段就不要了', () => state === 'listening' && pressed);
    const tick = () => {
      const ms = Date.now() - startedAt;
      clock.textContent = `${Math.floor(ms / 1000)} 秒`;
      if (ms >= MAX_MS) stop();
    };
    tick();
    ticking = setInterval(tick, 500);
  }

  function stop() {
    if (state !== 'listening') return;
    set('busy');
    clearInterval(ticking);
    say('');
    try { rec.stop(); } catch { cancelBusy('话筒中途断开了，请再说一次'); }
  }
  const cancelBusy = (text) => { run++; release(); set('idle'); say(text, 9000); };

  async function finish(my, blob) {
    // 录音被系统掐断（来电、拔耳机）时没经过 stop()，这里补上状态；录到的照样转
    if (state === 'listening') { set('busy'); say(''); }
    release();
    try {
      let body = blob, type = (blob.type || 'audio/webm').split(';')[0];
      try {
        const pcm = await decode(blob);
        if (my !== run) return;
        if (pcm.length < RATE * MIN_SEC) { cancelBusy('说得太短了。点一下话筒，说完再点「说完了」'); return; }
        if (peakOf(pcm) < QUIET) { cancelBusy('没有听到声音。请看看话筒是否静音，再说一次'); return; }
        body = wavOf(pcm); type = 'audio/wav';
      } catch { if (!blob.size) { cancelBusy('没有录到声音，请再说一次'); return; } /* 解不开就原样送去 */ }
      post = new AbortController();
      const text = await transcribe(body, type, post);
      if (my !== run) return;
      if (!text) { cancelBusy('没有听清，请靠近话筒再说一次'); return; }
      set('idle');
      say(onText(text) || '已转成文字，看过再发', 6000);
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
    else if (state === 'opening') cancel(true);
  });
  const overNo = (e) => e?.clientX !== undefined && no === document.elementFromPoint?.(e.clientX, e.clientY);
  const up = (e) => {
    if (down) { down = false; viaPointer = Date.now(); }   // 随后那个 click 是同一按，不能再算一次
    if (!pressed) return;
    pressed = false;
    if (state !== 'listening') return;
    if (overNo(e)) cancel(true);
    else if (Date.now() - startedAt >= HOLD_MS) stop();
    /* 否则只是点一下：继续录，等他点「说完了」 */
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', () => { pressed = false; down = false; });
  // 键盘与读屏只发 click，不经过指针
  btn.addEventListener('click', () => {
    if (down || Date.now() - viaPointer < 600) return;
    if (state === 'idle') start();
    else if (state === 'listening') stop();
    else if (state === 'opening') cancel(true);
  });
  no.addEventListener('click', () => cancel(true));
  ok.addEventListener('click', stop);
  host.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state !== 'idle') { e.stopPropagation?.(); cancel(true); } });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());   // 手机长按不弹菜单

  // 离开莲宝页或切到别处：关掉话筒，不留着偷听
  window.addEventListener('hashchange', () => cancel());
  document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'listening') cancel(); });
  return { cancel: () => cancel(true) };
}
