// 问道检索降级的回归测试：用真的 worker 入口跑 /api/ask，硅基流动、向量库、D1、ASSETS 全是假的。
// 不连网、不花额度，几十毫秒跑完。改了 serveAsk 的检索或护栏就跑一遍：
//     node --test scripts/test-ask-fallback.mjs
// 守的是一条：向量那一路（嵌入或向量库）坏了而关键词有结果时照常有出处地答；
// 两路都没结果、或只剩关键词又全被相关度下限筛掉时，只说「暂时不可用」，绝不说「文库中未找到」。
// 另查各步失败都用 console.warn 记下了状态码与上游的话（wrangler tail 看得到），
// 生成一步有时限（等不到第一个字回 502，字出到一半停住就收尾），每问一行耗时。
// 时限的几题用 node:test 的假时钟，25 秒、20 秒一眨眼就过。
// P 开头的几题是只检索那道门 /api/ask/passages（给 lotus 的莲宝读原文自己作答）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

// WORKER 可指向别的副本（比如 git show 出来的旧版，看测试抓不抓得住老毛病）
const WORKER = process.env.WORKER
  ? pathToFileURL(process.env.WORKER).href
  : new URL('../worker/index.js', import.meta.url).href;
const worker = (await import(WORKER)).default;

const SF = 'https://api.siliconflow.cn/v1';
const CHUNKS = {
  c1: '念佛时要都摄六根，净念相继，这是大势至菩萨念佛圆通章的要领。',
  c2: '十念记数，是印光大师为散乱心重的人开的方便。',
  c3: '信愿行三资粮，缺一不可，信愿是往生的关键。',
};
const meta = (id) => ({ t: CHUNKS[id], title: '篇' + id, series: '讲记', path: `daan/${id}.txt`, kind: 'jiang' });
const lexRow = (id) => ({ cid: id, text: CHUNKS[id], title: '篇' + id, series: '讲记', path: `daan/${id}.txt`, kind: 'jiang' });
const sse = (texts) => texts.map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

let ipSeq = 0;

/** One /api/ask round with the given upstream behaviour. Returns what the client saw plus what was logged and cached. */
async function run(opts) {
  const {
    embed = () => jsonRes({ data: [{ index: 0, embedding: [0.1] }, { index: 1, embedding: [0.2] }] }),
    vectorize = async () => ({ matches: ['c1', 'c2'].map((id, i) => ({ id, score: 0.9 - i * 0.1, metadata: meta(id) })) }),
    lexical = async () => ({ results: ['c2', 'c3'].map(lexRow) }),
    rerank = (body) => jsonRes({ results: body.documents.map((_, i) => ({ index: i, relevance_score: 0.95 - i * 0.05 })) }),
    generate = () => new Response(sse(['念佛要「都摄六根」[1]，', '并发信愿[2]。'])),
    q = '念佛怎样摄心',
    path = '/api/ask',
    history,
    limiter,              // 假的 ASK_RL：(key) => 放不放行
    cache,                // 一个 Map 就当 caches.default，几问之间共用
    method = 'POST',
    rewriteReply = '{"q":"都摄六根 净念相继","kw":["都摄六根","念佛"]}',   // 小模型改写检索式的回话
    country,              // request.cf.country；不给就是没有 cf（按大陆算）
    extraEnv = {},        // 另几家的 Key、模型、AI 绑定
    sfSmall,              // 硅基流动的小调用（改写）怎么回；不给就照常
    deepseek,             // (body, init) => Response
    openrouter,           // (body, init) => Response
  } = opts;

  const warns = [];
  const logs = [];
  const puts = [];
  const chatBodies = [];
  const signals = [];
  let chatCalls = 0;
  const binds = [];         // 关键词检索收到的 MATCH 式
  const calls = [];         // 对话类调用依次去了哪家：{ p, stream, body, auth }
  const embedInputs = [];   // 向量化收到的检索式
  const origWarn = console.warn;
  const origLog = console.log;
  console.warn = (...a) => warns.push(a.join(' '));
  console.log = (...a) => logs.push(a.join(' '));
  globalThis.caches = { default: {
    match: async (k) => cache?.get(k.url)?.clone(),
    put: async (k, v) => { puts.push(k.url); cache?.set(k.url, v); },
  } };
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    signals.push(!!init?.signal);
    if (url === SF + '/embeddings') { embedInputs.push(...(body.input || [])); return embed(body, init); }
    if (url === SF + '/rerank') return rerank(body, init);
    if (url === 'https://api.deepseek.com/chat/completions' || url === 'https://openrouter.ai/api/v1/chat/completions') {
      const who = url.includes('deepseek') ? 'deepseek' : 'openrouter';
      calls.push({ p: who, stream: !!body.stream, body, auth: init.headers.Authorization });
      const h = who === 'deepseek' ? deepseek : openrouter;
      if (h) return h(body, init);
      return body.stream ? new Response(sse([`${who}答[1]。`])) : jsonRes({ choices: [{ message: { content: rewriteReply } }] });
    }
    if (url === SF + '/chat/completions') {
      calls.push({ p: 'sf', stream: !!body.stream, body });
      if (!body.stream && sfSmall) return sfSmall(body);
      if (!body.stream) {
        chatCalls++;
        if (String(body.messages?.[0]?.content).includes('改写成一句可独立用于检索')) {
          return jsonRes({ choices: [{ message: { content: '念佛时妄想多该怎么办' } }] });
        }
        return jsonRes({ choices: [{ message: { content: rewriteReply } }] });
      }
      chatBodies.push(body);
      return generate(body, init);
    }
    throw new Error('unexpected fetch ' + url);
  };
  const env = {
    SILICONFLOW_API_KEY: 'test', SF_CHAT_MODEL: 'chat', SF_I18N_MODEL: 'small',
    KB: { prepare: () => ({ bind: (...a) => { binds.push(a[0]); return { all: lexical }; } }) },
    WENKU: { query: vectorize },
    ...(limiter ? { ASK_RL: { limit: async ({ key }) => ({ success: limiter(key) }) } } : {}),
    ...extraEnv,
    ASSETS: { fetch: async (req) => {
      const id = new URL(req.url).pathname.match(/(c\d)\.txt$/)[1];
      return new Response('前文。\n' + CHUNKS[id] + '\n后文。');
    } },
  };
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const req = new Request('https://foyue.org' + path, {
    method, ...(method === 'POST' ? { body: JSON.stringify(history ? { q, history } : { q }) } : {}),
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.0.${ipSeq >> 8}.${++ipSeq & 255}` },
  });
  if (country) Object.defineProperty(req, 'cf', { value: { country } });   // Cloudflare 给的访问国家
  try {
    const res = await worker.fetch(req, env, ctx);
    const text = await res.text();
    await Promise.all(waits);
    if ((res.headers.get('Content-Type') || '').startsWith('application/json')) {
      return { status: res.status, json: JSON.parse(text), headers: res.headers, warns, logs, puts, chatBodies, signals, rewrites: chatCalls, binds, embedInputs, calls };
    }
    const events = {};
    let answer = '';
    for (const frame of text.split('\n\n')) {
      const ev = frame.match(/^event: (\w+)/m)?.[1];
      const data = frame.match(/^data: (.*)$/m)?.[1];
      if (!ev || !data) continue;
      const d = JSON.parse(data);
      if (ev === 'delta') answer += d.text; else events[ev] = d;
    }
    return { status: res.status, text, answer, sources: events.sources, done: events.done, warns, logs, puts, chatBodies, signals, binds, embedInputs, calls };
  } finally {
    console.warn = origWarn;
    console.log = origLog;
  }
}

/** 假时钟下跑一问：每让出一轮事件循环，时钟就走 250 毫秒，直到这一问跑完。 */
async function runTimed(t, opts) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  const started = Date.now();
  let settled = false;
  const p = run(opts).finally(() => { settled = true; });
  while (!settled) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(250);
  }
  const r = await p;
  r.elapsed = Date.now() - started;
  t.mock.timers.reset();
  return r;
}

/** 上游的流：先发 frames，然后挂着不动，直到这次请求被 abort。 */
function hangingStream(init, frames = []) {
  return new Response(new ReadableStream({
    start(c) {
      for (const f of frames) c.enqueue(new TextEncoder().encode(f));
      init.signal?.addEventListener('abort', () => c.error(init.signal.reason));
    },
  }));
}
const frame = (delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
const timingLine = (r) => [...r.logs, ...r.warns].find((l) => /^\[ask\] (answered|not-found|unavailable|generate-failed)/.test(l)) || '';

const UNAVAILABLE = '抱歉，文库检索暂时不可用';
const NOT_FOUND = '文库中未找到';
const sysPrompt = (r) => r.chatBodies[0]?.messages?.[0]?.content || '';

test('A. all upstreams fine: hybrid answer, cached, no warnings, one timing line', async () => {
  const r = await run({});
  assert.equal(r.status, 200);
  assert.equal(r.sources.length, 3);
  assert.match(r.answer, /都摄六根/);
  assert.equal(r.done.lexicalOnly, undefined);
  assert.equal(r.puts.length, 1, 'first-turn answer is cached');
  assert.deepEqual(r.warns, []);
  assert.match(sysPrompt(r), /如实说明「文库中未找到直接开示」/);
  const line = timingLine(r);
  assert.ok(r.logs.includes(line), 'a normal answer logs at console.log, not warn');
  for (const re of [/^\[ask\] answered \d+ms \| cn · rewrite\[sf\] \d+ms 200/, /embed \d+ms 200/, /vectorize \d+ms 2\/2/, /lexical \d+ms n=2/,
    /rerank \d+ms 200/, /parents \d+ms 3/, /first-token\[sf\] \d+ms 200/, /stream \d+ms \d+chars/]) {
    assert.match(line, re);
  }
  assert.match(line, /^\[ask\] answered \d+ms \| /);
  assert.ok(!line.includes('念佛怎样摄心'), 'the question itself is never logged');
  assert.ok(r.signals.every(Boolean), 'every upstream call has a deadline');
});

test('B. embeddings 429, keywords hit: answers from keywords with sources, not cached, logged', async () => {
  const r = await run({ embed: () => new Response('{"code":50603,"message":"System is too busy now. Please try again later."}', { status: 429 }) });
  assert.equal(r.status, 200);
  assert.equal(r.sources.length, 2);
  assert.deepEqual(r.sources.map((s) => s.path).sort(), ['daan/c2.txt', 'daan/c3.txt']);
  assert.ok(r.answer && !r.answer.startsWith(UNAVAILABLE) && !r.answer.startsWith(NOT_FOUND));
  assert.equal(r.done.lexicalOnly, true);
  assert.equal(typeof r.done.topScore, 'number');
  assert.equal(r.puts.length, 0, 'a keyword-only answer is not cached');
  assert.ok(r.warns.some((w) => w.includes('[ask] embed failed: HTTP 429') && w.includes('System is too busy')), r.warns.join('\n'));
  assert.ok(r.warns.some((w) => w.includes('vector path down, answering from 2 lexical hits')));
  assert.match(sysPrompt(r), /只用上了关键词检索/);
  assert.doesNotMatch(sysPrompt(r), /如实说明「文库中未找到直接开示」/);
});

test('C. embeddings 429, keywords find nothing: says unavailable, never "not found"', async () => {
  const r = await run({ embed: () => new Response('busy', { status: 429 }), lexical: async () => ({ results: [] }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.sources, []);
  assert.ok(r.answer.startsWith(UNAVAILABLE), r.answer);
  assert.equal(r.chatBodies.length, 0, 'no generation call');
  assert.equal(r.puts.length, 0);
  assert.ok(r.warns.some((w) => w.includes('retrieval down')));
});

test('D. embeddings fine but every Vectorize query throws, keywords hit: keyword answer', async () => {
  const r = await run({ vectorize: async () => { throw new Error('VECTOR_QUERY_ERROR (code = 40006)'); } });
  assert.equal(r.status, 200);
  assert.equal(r.done.lexicalOnly, true);
  assert.equal(r.sources.length, 2);
  assert.equal(r.warns.filter((w) => w.includes('[ask] vectorize failed: Error VECTOR_QUERY_ERROR')).length, 2, r.warns.join('\n'));
});

test('E. embeddings down, keyword hits all below RERANK_MIN: unavailable, not "not found"', async () => {
  const r = await run({
    embed: () => new Response('quota', { status: 403 }),
    rerank: (body) => jsonRes({ results: body.documents.map((_, i) => ({ index: i, relevance_score: 0.02 })) }),
  });
  assert.ok(r.answer.startsWith(UNAVAILABLE), r.answer);
  assert.deepEqual(r.sources, []);
  assert.equal(r.chatBodies.length, 0);
});

test('F. both paths fine, relevance below RERANK_MIN: still the honest "not found" (unchanged)', async () => {
  const r = await run({ rerank: (body) => jsonRes({ results: body.documents.map((_, i) => ({ index: i, relevance_score: 0.01 })) }) });
  assert.ok(r.answer.startsWith(NOT_FOUND), r.answer);
  assert.equal(r.puts.length, 0);
});

test('G. embeddings time out, rerank 402, keywords hit: answers in keyword order, logs both', async () => {
  const r = await run({
    embed: () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); },
    rerank: () => new Response('{"message":"Insufficient balance"}', { status: 402 }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.done.lexicalOnly, true);
  assert.equal(r.done.topScore, null);
  assert.deepEqual(r.sources.map((s) => s.path), ['daan/c2.txt', 'daan/c3.txt'], 'keeps the keyword rank');
  assert.ok(r.warns.some((w) => w.includes('[ask] embed failed: TimeoutError')), r.warns.join('\n'));
  assert.ok(r.warns.some((w) => w.includes('[ask] rerank failed: HTTP 402') && w.includes('Insufficient balance')));
});

test('H. generation 503: 502 to the client, upstream body logged', async () => {
  const r = await run({ generate: () => new Response('{"message":"Service Unavailable"}', { status: 503 }) });
  assert.equal(r.status, 502);
  assert.equal(r.text, '生成服务暂不可用');
  assert.ok(r.warns.some((w) => w.includes('[ask] generate[sf] failed: HTTP 503') && w.includes('Service Unavailable')));
});

test('H2. generation fetch throws: 502 instead of an uncaught exception', async () => {
  const r = await run({ generate: () => { throw new TypeError('fetch failed'); } });
  assert.equal(r.status, 502);
  assert.ok(r.warns.some((w) => w.includes('[ask] generate[sf] failed: TypeError fetch failed')));
});

test('I. keyword index errors, vectors fine: vector-only answer, cached, D1 error logged', async () => {
  const r = await run({ lexical: async () => { throw new Error('D1_ERROR: no such table: chunks_fts'); } });
  assert.equal(r.status, 200);
  assert.equal(r.done.lexicalOnly, undefined);
  assert.equal(r.sources.length, 2);
  assert.equal(r.puts.length, 1);
  assert.ok(r.warns.some((w) => w.includes('[ask] lexical failed: Error D1_ERROR')));
});

test('J. embeddings 403 and keyword index errors: unavailable', async () => {
  const r = await run({
    embed: () => new Response('{"message":"Invalid token"}', { status: 401 }),
    lexical: async () => { throw new Error('D1_ERROR: network'); },
  });
  assert.ok(r.answer.startsWith(UNAVAILABLE), r.answer);
  assert.ok(r.warns.some((w) => w.includes('[ask] embed failed: HTTP 401') && w.includes('Invalid token')));
  assert.ok(r.warns.some((w) => w.includes('[ask] lexical failed')));
});

test('K. generation never answers: 502 after 25 s, not two minutes', async (t) => {
  const r = await runTimed(t, {
    generate: (_, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  });
  assert.equal(r.status, 502);
  assert.equal(r.text, '生成服务暂不可用');
  assert.ok(r.elapsed >= 25000 && r.elapsed < 27000, `elapsed ${r.elapsed}`);
  assert.ok(r.warns.some((w) => w.includes('[ask] generate[sf] failed: TimeoutError no response in 25000ms')), r.warns.join('\n'));
  assert.match(timingLine(r), /^\[ask\] generate-failed .*generate\[sf\] 25\d\d\dms timeout/);
});

test('L. generation says 200 but only thinks, never writes: 502 after 25 s', async (t) => {
  const r = await runTimed(t, {
    generate: (_, init) => hangingStream(init, [frame({ reasoning_content: '嗯' }), frame({ reasoning_content: '……' })]),
  });
  assert.equal(r.status, 502);
  assert.ok(r.elapsed >= 25000 && r.elapsed < 27000, `elapsed ${r.elapsed}`);
  assert.ok(r.warns.some((w) => w.includes('[ask] generate[sf] failed: TimeoutError no text in 25000ms')), r.warns.join('\n'));
});

test('M. generation ends with no text at all: 502 at once, says what it saw', async () => {
  const r = await run({
    generate: () => new Response(frame({ reasoning_content: '嗯' }) + frame({ reasoning_content: '想想' }) + 'data: [DONE]\n\n'),
  });
  assert.equal(r.status, 502);
  assert.ok(r.warns.some((w) => w.includes('stream ended with no text (frames=2, reasoning=2)')), r.warns.join('\n'));
});

test('N. text starts, then the upstream stalls: what came is kept, the answer is closed, not cached', async (t) => {
  const r = await runTimed(t, {
    generate: (_, init) => hangingStream(init, [frame({ content: '念佛要都摄六根[1]。' })]),
  });
  assert.equal(r.status, 200);
  assert.equal(r.answer, '念佛要都摄六根[1]。');
  assert.ok(r.done, 'done is still sent');
  assert.ok(r.elapsed >= 20000 && r.elapsed < 22000, `elapsed ${r.elapsed}`);
  assert.equal(r.puts.length, 0, 'a cut-off answer is not cached');
  assert.ok(r.warns.some((w) => w.includes('[ask] generate-stream failed: TimeoutError')), r.warns.join('\n'));
  assert.match(timingLine(r), /^\[ask\] answered-cut .*stream \d+ms cut/);
});

test('O. slow retrieval leaves generation less time: first byte still inside 55 s', async (t) => {
  const r = await runTimed(t, {
    // 嵌入拖了 40 秒才回（真实里它 10 秒就断，这里只为把前面耗掉的时间做出来）
    embed: () => new Promise((res) => setTimeout(() => res(jsonRes({ data: [{ index: 0, embedding: [0.1] }, { index: 1, embedding: [0.2] }] })), 40000)),
    generate: (_, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  });
  assert.equal(r.status, 502);
  assert.ok(r.elapsed >= 55000 && r.elapsed < 57000, `elapsed ${r.elapsed}`);
  assert.ok(r.warns.some((w) => w.includes('no response in 15000ms')) || r.warns.some((w) => /no response in 1[45]\d\d\dms/.test(w)), r.warns.join('\n'));
});

// ─────────────── /api/ask/passages：只检索、不生成 ───────────────
const P = '/api/ask/passages';
const passagesLine = (r) => [...r.logs, ...r.warns].find((l) => l.startsWith('[ask] passages-')) || '';

test('P1. passages ok: the parent texts and card fields, no generation, cached a day', async () => {
  const r = await run({ path: P });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'ok');
  assert.equal(r.json.lexicalOnly, false);
  assert.equal(r.json.topScore, 0.95);
  assert.equal(r.json.passages.length, 3);
  for (const [i, x] of r.json.passages.entries()) {
    assert.deepEqual(Object.keys(x).sort(), ['a', 'kind', 'n', 'path', 'series', 'text', 'title', 'x']);
    assert.equal(x.n, i + 1);
    assert.ok(x.x.length > 0 && x.x.length <= 160);
    const id = x.path.match(/(c\d)\.txt$/)[1];
    assert.ok(x.text.includes(CHUNKS[id]) && x.text.includes('前文') && x.text.includes('后文'), 'text is the parent passage');
  }
  assert.equal(r.chatBodies.length, 0, 'never calls the writing model');
  assert.equal(r.puts.length, 1);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.match(passagesLine(r), /^\[ask\] passages-ok \d+ms \| cn · rewrite\[sf\] .*rerank \d+ms 200 · parents \d+ms 3$/);
  assert.ok(r.logs.includes(passagesLine(r)), 'a good one logs at console.log');
  assert.ok(!passagesLine(r).includes('念佛怎样摄心'), 'the question itself is never logged');
});

test('P1b. the same first question again comes from the cache, with its own key', async () => {
  const cache = new Map();
  const a = await run({ path: P, cache });
  const b = await run({ path: P, cache, embed: () => { throw new Error('must not be asked'); } });
  assert.deepEqual(b.json, a.json);
  assert.match(passagesLine(b), /^\[ask\] passages-ok \d+ms \| cache hit$/);
  const ask = await run({ cache });                 // /api/ask 同一问：不该拿到段落那份缓存
  assert.equal(ask.status, 200);
  assert.ok(ask.answer.length > 0, '/api/ask still writes its own answer');
  assert.notEqual(a.puts[0], ask.puts[0], 'two keys');
});

test('P2. passages none: search worked, nothing above RERANK_MIN', async () => {
  const r = await run({ path: P, rerank: (body) => jsonRes({ results: body.documents.map((_, i) => ({ index: i, relevance_score: 0.01 })) }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: 'none', lexicalOnly: false, topScore: 0.01, passages: [] });
  assert.equal(r.puts.length, 1, 'none is cached too');
  assert.match(passagesLine(r), /^\[ask\] passages-none /);
});

test('P3. passages unavailable: vectors down and keywords empty is 503, never none', async () => {
  const r = await run({ path: P, embed: () => new Response('busy', { status: 429 }), lexical: async () => ({ results: [] }) });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { status: 'unavailable' });
  assert.equal(r.puts.length, 0);
  assert.match(passagesLine(r), /^\[ask\] passages-unavailable /);
  assert.ok(r.warns.includes(passagesLine(r)));
});

test('P4. passages lexicalOnly: vectors down, keywords hit, not cached', async () => {
  const r = await run({ path: P, embed: () => new Response('{"message":"rate limited"}', { status: 429 }) });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'ok');
  assert.equal(r.json.lexicalOnly, true);
  assert.deepEqual(r.json.passages.map((x) => x.path).sort(), ['daan/c2.txt', 'daan/c3.txt']);
  assert.equal(r.puts.length, 0);
  assert.ok(r.warns.some((w) => w.includes('[ask] embed failed: HTTP 429')));
});

test('P4b. passages: keyword hits all below RERANK_MIN while vectors are down is 503, not none', async () => {
  const r = await run({
    path: P, embed: () => new Response('quota', { status: 403 }),
    rerank: (body) => jsonRes({ results: body.documents.map((_, i) => ({ index: i, relevance_score: 0.02 })) }),
  });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { status: 'unavailable' });
});

test('P4c. passages: rerank failed, so the passages are not relevance-checked: answered, topScore null, not cached', async () => {
  const r = await run({ path: P, rerank: () => new Response('busy', { status: 503 }) });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'ok');
  assert.equal(r.json.topScore, null);
  assert.equal(r.puts.length, 0);
});

test('P5. passages 429: the same ASK_RL by CF-Connecting-IP', async () => {
  const seen = [];
  const r = await run({ path: P, limiter: (key) => { seen.push(key); return false; } });
  assert.equal(r.status, 429);
  assert.equal(r.json.status, 'limited');
  assert.match(seen[0], /^10\.0\.\d+\.\d+$/);
  const ask = await run({ limiter: () => false });
  assert.equal(ask.status, 429, '/api/ask is limited the same way');
});

test('P6. passages with history: the follow-up is condensed first, and not cached', async () => {
  const r = await run({ path: P, q: '那怎么办', history: [{ role: 'user', content: '念佛时妄想多' }, { role: 'assistant', content: '……' }] });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'ok');
  assert.equal(r.rewrites, 2, 'condense, then rewrite');
  assert.match(passagesLine(r), /\| cn · condense\[sf\] \d+ms 200 · rewrite\[sf\]/);
  assert.equal(r.puts.length, 0);
});

test('P7. passages: past 20 s it is 503, whatever is still running', async (t) => {
  const r = await runTimed(t, {
    path: P,
    embed: () => new Promise((res) => setTimeout(() => res(jsonRes({ data: [{ index: 0, embedding: [0.1] }, { index: 1, embedding: [0.2] }] })), 40000)),
  });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { status: 'unavailable' });
  assert.ok(r.elapsed >= 20000 && r.elapsed < 22000, `elapsed ${r.elapsed}`);
  assert.ok(r.warns.some((w) => w.includes('[ask] passages: timeout no passages in 20000ms')), r.warns.join('\n'));
});

test('P8. passages: bad input and wrong method', async () => {
  const short = await run({ path: P, q: '念' });
  assert.equal(short.status, 400);
  assert.equal(short.json.status, 'bad');
  const get = await run({ path: P, method: 'GET' });
  assert.equal(get.status, 405);
});

// ─────────────── 繁体提问：检索用简体，答给人的仍是原话 ───────────────
const TRAD_Q = '臨終時怎麼助念';
const TRAD_REWRITE = '{"q":"臨終助念 帶業往生","kw":["臨終助念","帶業往生"]}';   // 小模型照着繁体回话
const hasTrad = (s) => /[臨終時麼帶業還淨]/.test(s);

test('T1. a Traditional question is searched in Simplified, on both paths', async () => {
  const r = await run({ q: TRAD_Q, rewriteReply: TRAD_REWRITE });
  assert.equal(r.status, 200);
  assert.deepEqual(r.embedInputs, ['临终时怎么助念', '临终助念 带业往生']);
  assert.equal(r.binds.length, 1);
  assert.ok(r.binds[0].includes('临终') && r.binds[0].includes('带业'), r.binds[0]);
  assert.ok(!hasTrad(r.binds[0]), 'no Traditional bigram reaches the Simplified index: ' + r.binds[0]);
});

test('T2. the model still gets the question in the words and letters the person wrote', async () => {
  const r = await run({ q: TRAD_Q, rewriteReply: TRAD_REWRITE });
  const user = r.chatBodies[0].messages.at(-1).content;
  assert.ok(user.endsWith(`【问题】${TRAD_Q}`), user.slice(-40));
});

test('T3. passages: Traditional and Simplified of one question share one cache entry', async () => {
  const cache = new Map();
  const a = await run({ path: P, q: TRAD_Q, rewriteReply: TRAD_REWRITE, cache });
  const b = await run({ path: P, q: '临终时怎么助念', cache, embed: () => { throw new Error('must not be asked'); } });
  assert.equal(a.json.status, 'ok');
  assert.deepEqual(b.json, a.json);
  assert.match(passagesLine(b), /\| cache hit$/);
});

test('T4. /api/ask keeps its answer cache by the words as written (an answer may follow the asker\'s letters)', async () => {
  const cache = new Map();
  const a = await run({ q: TRAD_Q, rewriteReply: TRAD_REWRITE, cache });
  const b = await run({ q: '临终时怎么助念', cache });
  assert.equal(a.puts.length, 1);
  assert.equal(b.puts.length, 1);
  assert.notEqual(a.puts[0], b.puts[0]);
});

test('T5. English and Simplified pass through untouched', async () => {
  const r = await run({ path: P, q: 'How do I stop wandering thoughts in 念佛', rewriteReply: '{"q":"念佛 妄想 都摄六根","kw":["妄想","都摄六根"]}' });
  assert.equal(r.embedInputs[0], 'How do I stop wandering thoughts in 念佛');
  assert.equal(r.embedInputs[1], '念佛 妄想 都摄六根');
});

// ─────────────── 对话类上游按地区挑：大陆 硅基流动→DeepSeek；海外 Workers AI→OpenRouter→硅基流动 ───────────────
/** 配齐另三家。ai 是 Workers AI 绑定的 run(model, input) 怎么回；aiRuns 记下每次调用。 */
function allProviders(ai) {
  const aiRuns = [];
  const env = {
    DEEPSEEK_API_KEY: 'ds-test', DS_CHAT_MODEL: 'deepseek-flash',
    OPENROUTER_KEY: 'or-test', OR_TRANSLATE_MODEL: 'deepseek/deepseek-chat',
    CF_CHAT_MODEL: '@cf/qwen/qwen3.8-27b',
    AI: { run: async (model, input) => { aiRuns.push({ model, input }); return ai(model, input); } },
  };
  return { env, aiRuns };
}
const aiStream = (frames) => new ReadableStream({
  start(c) { for (const f of frames) c.enqueue(new TextEncoder().encode(f)); c.close(); },
});
const aiDefault = (model, input) => input.stream
  ? aiStream([frame({ content: 'Workers AI 答[1]。' }), 'data: [DONE]\n\n'])
  : { choices: [{ message: { content: '{"q":"都摄六根","kw":["都摄六根","念佛"]}' } }] };
const steps = (r) => timingLine(r) || passagesLine(r);

test('R1. mainland: SiliconFlow refuses, DeepSeek answers (thinking off, its own key and model)', async () => {
  const { env } = allProviders(aiDefault);
  const r = await run({ country: 'CN', extraEnv: env, generate: () => new Response('{"message":"busy"}', { status: 429 }) });
  assert.equal(r.status, 200);
  assert.equal(r.answer, 'deepseek答[1]。');
  const ds = r.calls.find((c) => c.p === 'deepseek' && c.stream);
  assert.equal(ds.body.model, 'deepseek-flash');
  assert.deepEqual(ds.body.thinking, { type: 'disabled' });
  assert.equal(ds.auth, 'Bearer ds-test');
  assert.ok(!r.calls.some((c) => c.p === 'openrouter'), 'OpenRouter not needed');
  assert.match(steps(r), /\| cn · .*generate\[sf\] \d+ms 429 · first-token\[deepseek\] \d+ms 200/);
});

test('R2. mainland: SiliconFlow hangs, DeepSeek still gets its turn after 15 s', async (t) => {
  const { env } = allProviders(aiDefault);
  const r = await runTimed(t, {
    country: 'CN', extraEnv: env,
    generate: (_, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  });
  assert.equal(r.status, 200);
  assert.equal(r.answer, 'deepseek答[1]。');
  assert.ok(r.elapsed >= 15000 && r.elapsed < 17000, `elapsed ${r.elapsed}`);
  assert.ok(r.warns.some((w) => w.includes('[ask] generate[sf] failed: TimeoutError no response in 15000ms')), r.warns.join('\n'));
});

test('R3. overseas: Workers AI does rewrite and answer; SiliconFlow chat is never called', async () => {
  const { env, aiRuns } = allProviders(aiDefault);
  const r = await run({ country: 'US', extraEnv: env });
  assert.equal(r.status, 200);
  assert.equal(r.answer, 'Workers AI 答[1]。');
  assert.ok(!r.calls.some((c) => c.p === 'sf'), 'no SiliconFlow chat call overseas');
  assert.equal(aiRuns.length, 2);
  assert.equal(aiRuns[1].model, '@cf/qwen/qwen3.8-27b');
  assert.equal(aiRuns[1].input.stream, true);
  assert.deepEqual(aiRuns[1].input.chat_template_kwargs, { enable_thinking: false });
  assert.match(steps(r), /\| intl · rewrite\[workersai\] .*first-token\[workersai\]/);
  assert.equal(r.embedInputs.length, 2, 'embeddings still go to SiliconFlow (the index is its bge-m3)');
});

test('R4. overseas: Workers AI fails, OpenRouter answers with the translation model', async () => {
  const { env } = allProviders(() => { throw new Error('3040: Capacity temporarily exceeded'); });
  const r = await run({ country: 'US', extraEnv: env });
  assert.equal(r.status, 200);
  assert.equal(r.answer, 'openrouter答[1]。');
  const or = r.calls.find((c) => c.p === 'openrouter' && c.stream);
  assert.equal(or.body.model, 'deepseek/deepseek-chat');
  assert.equal(or.auth, 'Bearer or-test');
  assert.ok(r.warns.some((w) => w.includes('[ask] generate[workersai] failed: Error 3040')), r.warns.join('\n'));
});

test('R5. a <think> block at the start is dropped, in the old `response` frames too', async () => {
  const { env } = allProviders((model, input) => input.stream
    ? aiStream(['data: {"response":"<thi"}\n\n', 'data: {"response":"nk>想一想"}\n\n',
      'data: {"response":"</think>\\n\\n念佛"}\n\n', 'data: {"response":"要专一[1]。"}\n\n', 'data: [DONE]\n\n'])
    : aiDefault(model, input));
  const r = await run({ country: 'US', extraEnv: env });
  assert.equal(r.answer, '念佛要专一[1]。');
});

test('R6. mainland: the rewrite falls over to DeepSeek inside the same 4.5 s, and its keywords are used', async () => {
  const { env } = allProviders(aiDefault);
  const r = await run({
    country: 'CN', extraEnv: env,
    sfSmall: () => new Response('busy', { status: 429 }),
    deepseek: (body) => body.stream ? new Response(sse(['好。'])) : jsonRes({ choices: [{ message: { content: '{"q":"十念记数","kw":["十念记数"]}' } }] }),
  });
  assert.equal(r.status, 200);
  assert.ok(r.binds[0].includes('十念'), r.binds[0]);
  assert.match(steps(r), /rewrite\[sf\] \d+ms 429 · rewrite\[deepseek\] \d+ms 200/);
});

test('R7. no country known: the mainland chain, i.e. today\'s SiliconFlow first', async () => {
  const { env, aiRuns } = allProviders(aiDefault);
  const r = await run({ extraEnv: env });
  assert.equal(r.status, 200);
  assert.match(r.answer, /都摄六根/);
  assert.equal(aiRuns.length, 0);
});

test('R8. mainland: both fail fast, so 502, each logged; OpenRouter is never tried there', async () => {
  const { env } = allProviders(aiDefault);
  const r = await run({
    country: 'CN', extraEnv: env,
    generate: () => new Response('busy', { status: 503 }),
    deepseek: (body) => body.stream ? new Response('{"error":"Insufficient Balance"}', { status: 402 }) : jsonRes({ choices: [{ message: { content: '{}' } }] }),
    openrouter: () => new Response('rate', { status: 429 }),
  });
  assert.equal(r.status, 502);
  assert.match(steps(r), /generate\[sf\] \d+ms 503 · generate\[deepseek\] \d+ms 402$/);
  assert.ok(!r.calls.some((c) => c.p === 'openrouter'), 'no OpenRouter call for mainland');
  assert.ok(r.warns.some((w) => w.includes('[ask] generate[deepseek] failed: HTTP 402') && w.includes('Insufficient Balance')));
});

test('R9. passages overseas: Workers AI only for the rewrite, nothing is written', async () => {
  const { env, aiRuns } = allProviders(aiDefault);
  const r = await run({ path: P, country: 'US', extraEnv: env });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'ok');
  assert.equal(aiRuns.length, 1);
  assert.equal(aiRuns[0].input.stream, false);
  assert.match(passagesLine(r), /\| intl · rewrite\[workersai\]/);
});
