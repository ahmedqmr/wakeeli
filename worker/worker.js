// وكيلي API — agent backend on Cloudflare Workers (free plan)
// Tools: web_search, open_url (server-side) + run_code (executed in the browser sandbox)
// Keys live in Worker secrets only. No personal data is stored server-side.

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ALLOWED_ORIGINS = ['https://wakeeli.surge.sh', 'https://wakeeli-test.surge.sh', 'http://localhost:8080'];
const VERSION = '0.3';

/* ---------------- helpers ---------------- */
const enc = new TextEncoder();
function json(o, status = 200, extra = {}) {
  return new Response(JSON.stringify(o), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }
  });
}
function corsHeaders(origin) {
  const ok = ALLOWED_ORIGINS.includes(origin);
  return {
    'access-control-allow-origin': ok ? origin : ALLOWED_ORIGINS[0],
    'access-control-allow-headers': 'content-type, x-wakeeli-key',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-max-age': '86400',
    vary: 'origin'
  };
}
function stripTags(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ').trim();
}
function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }

// best-effort in-isolate rate limit
const hits = new Map();
function rateLimited(ip, bucket, limit, windowMs) {
  const k = bucket + ':' + ip;
  const now = Date.now();
  const rec = hits.get(k);
  if (!rec || now - rec.start > windowMs) { hits.set(k, { start: now, n: 1 }); return false; }
  rec.n++;
  if (hits.size > 5000) hits.clear();
  return rec.n > limit;
}

/* ---------------- tools: web search ---------------- */
function decodeBing(u) {
  try {
    const m = /[?&]u=a1([^&]+)/.exec(u);
    if (m) {
      let b = m[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b.length % 4) b += '=';
      return decodeURIComponent(escape(atob(b)));
    }
  } catch (e) {}
  return u;
}
async function bingSearch(q) {
  const url = 'https://www.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=en&count=10';
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9', accept: 'text/html,application/xhtml+xml' } });
  if (!r.ok) throw new Error('bing ' + r.status);
  const html = await r.text();
  const out = [];
  const blocks = html.split('<li class="b_algo"').slice(1);
  for (const b of blocks) {
    const am = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!am) continue;
    let link = am[1].replace(/&amp;/g, '&');
    link = decodeBing(link);
    if (!/^https?:/.test(link)) continue;
    const title = stripTags(am[2]);
    const sm = /<p[^>]*>([\s\S]*?)<\/p>/.exec(b) || /class="b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/.exec(b);
    const snippet = sm ? clip(stripTags(sm[1]), 300) : '';
    if (!title) continue;
    out.push({ title, url: link, snippet });
    if (out.length >= 6) break;
  }
  if (!out.length) throw new Error('bing empty');
  return out;
}
async function newsSearch(q) {
  const ar = /[\u0600-\u06FF]/.test(q);
  const loc = ar ? 'hl=ar&gl=EG&ceid=EG:ar' : 'hl=en-US&gl=US&ceid=US:en';
  const url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&' + loc;
  const r = await fetch(url, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error('news ' + r.status);
  const xml = await r.text();
  const items = xml.split('<item>').slice(1, 8);
  const out = items.map((it) => {
    const t = stripTags((/<title>([\s\S]*?)<\/title>/.exec(it) || [])[1] || '');
    const l = ((/<link>([\s\S]*?)<\/link>/.exec(it) || [])[1] || '').trim();
    const d = ((/<pubDate>([\s\S]*?)<\/pubDate>/.exec(it) || [])[1] || '').trim();
    const src = stripTags((/<source[^>]*>([\s\S]*?)<\/source>/.exec(it) || [])[1] || '');
    return { title: t, url: l, snippet: [src, d].filter(Boolean).join(' · ') };
  }).filter((x) => x.title && x.url);
  if (!out.length) throw new Error('news empty');
  return { source: 'news', query: q, results: out.slice(0, 6) };
}
async function bingNewsSearch(q) {
  const ar = /[\u0600-\u06FF]/.test(q);
  const url = 'https://www.bing.com/news/search?q=' + encodeURIComponent(q) + '&format=RSS' + (ar ? '&setmkt=ar-EG&setlang=ar' : '&setmkt=en-US&setlang=en');
  const r = await fetch(url, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error('bingnews ' + r.status);
  const xml = await r.text();
  const items = xml.split('<item>').slice(1, 8);
  const out = items.map((it) => {
    const t = stripTags((/<title>([\s\S]*?)<\/title>/.exec(it) || [])[1] || '');
    let l = ((/<link>([\s\S]*?)<\/link>/.exec(it) || [])[1] || '').trim().replace(/&amp;/g, '&');
    const real = /[?&]url=([^&]+)/.exec(l);
    if (real) { try { l = decodeURIComponent(real[1]); } catch (e) {} }
    const d = ((/<pubDate>([\s\S]*?)<\/pubDate>/.exec(it) || [])[1] || '').trim();
    return { title: t, url: l, snippet: d };
  }).filter((x) => x.title && /^https?:/.test(x.url));
  if (!out.length) throw new Error('bingnews empty');
  return { source: 'bingnews', query: q, results: out.slice(0, 6) };
}
async function wikiSearch(q) {
  const url = 'https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=' + encodeURIComponent(q) + '&format=json&srlimit=5';
  const r = await fetch(url, { headers: { 'user-agent': UA } });
  const j = await r.json();
  const out = (j.query && j.query.search ? j.query.search : []).map((s) => ({
    title: s.title,
    url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(s.title.replace(/ /g, '_')),
    snippet: clip(stripTags(s.snippet), 240)
  }));
  if (!out.length) throw new Error('wiki empty');
  return out;
}
const searchCache = new Map();
function cleanLines(t) {
  return String(t || '').replace(/^L\d+:\s?/gm, ' ').replace(/\\\*/g, '*').replace(/\s+/g, ' ').trim();
}
async function groqSearch(env, q) {
  if (!env.GROQ_KEY) throw new Error('no groq key');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.GROQ_KEY },
    body: JSON.stringify({
      model: 'openai/gpt-oss-20b',
      messages: [{ role: 'user', content: 'Search the web: ' + q }],
      tools: [{ type: 'browser_search' }],
      max_tokens: 120,
      temperature: 0
    }),
    signal: ctl.signal
  });
  clearTimeout(timer);
  let j = await r.json();
  let ok = r.ok;
  if (r.status === 429) {
    await new Promise((res) => setTimeout(res, 6000));
    const rr = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.GROQ_KEY },
      body: JSON.stringify({ model: 'openai/gpt-oss-20b', messages: [{ role: 'user', content: 'Search the web: ' + q }], tools: [{ type: 'browser_search' }], max_tokens: 120, temperature: 0 })
    });
    j = await rr.json();
    ok = rr.ok;
    if (!ok) throw new Error('groq ' + rr.status + ' ' + ((j.error && j.error.message) || '').slice(0, 100));
  } else if (!r.ok) throw new Error('groq ' + r.status + ' ' + ((j.error && j.error.message) || '').slice(0, 100));
  const ex = ((j.choices || [])[0] || {}).message?.executed_tools || [];
  const map = new Map();
  for (const t of ex) {
    for (const item of ((t.search_results || {}).results || [])) {
      if (!item.url) continue;
      const content = cleanLines(item.content || '');
      const cur = map.get(item.url);
      if (!cur) map.set(item.url, { title: String(item.title || '').slice(0, 160), url: item.url, snippet: content.slice(0, 1200) });
      else if (content.length > cur.snippet.length) cur.snippet = content.slice(0, 1400);
    }
  }
  const out = Array.from(map.values()).filter((x) => /^https?:/.test(x.url)).slice(0, 6);
  if (!out.length) throw new Error('groq empty');
  return { source: 'groq-web', query: q, results: out };
}
async function webSearch(env, q) {
  q = String(q || '').trim();
  const key = q.toLowerCase();
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.t < 15 * 60 * 1000) return { ...hit.v, cached: true };
  const attempts = [
    ['groq-web', () => groqSearch(env, q)],
    ['bingnews', () => bingNewsSearch(q)],
    ['news', () => newsSearch(q)],
    ['wikipedia', () => wikiSearch(q)]
  ];
  const errors = [];
  for (const [name, fn] of attempts) {
    try {
      const res = await fn();
      if (res && res.results && res.results.length) {
        if (searchCache.size > 300) searchCache.clear();
        searchCache.set(key, { t: Date.now(), v: res });
        return res;
      }
      errors.push(name + ': empty');
    } catch (e) { errors.push(name + ': ' + String(e && e.message || e).slice(0, 120)); }
  }
  return { error: 'search unavailable', detail: errors.join(' | '), query: q, results: [] };
}

/* ---------------- tools: open url ---------------- */
async function openUrl(raw) {
  let url = String(raw || '').trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let u;
  try { u = new URL(url); } catch (e) { return { error: 'bad url' }; }
  if (!/^https?:$/.test(u.protocol)) return { error: 'bad url' };
  const host = u.hostname;
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { error: 'blocked host' };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(u.toString(), {
      headers: { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9', accept: 'text/html,application/xhtml+xml,text/plain,*/*' },
      redirect: 'follow',
      signal: ctl.signal
    });
    clearTimeout(timer);
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (!/text|html|xml|json/.test(ct)) return { error: 'not text', contentType: ct, status: r.status };
    const body = await r.text();
    if (/json/.test(ct)) {
      return { url: r.url || u.toString(), status: r.status, title: '', text: clip(body, 6000), contentType: ct };
    }
    const title = stripTags((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body) || [])[1] || '');
    let main = body;
    const art = /<article[\s\S]*?<\/article>/i.exec(body);
    if (art && stripTags(art[0]).length > 400) main = art[0];
    const text = stripTags(main).slice(0, 7000);
    if (r.status < 400 && text.length >= 300) {
      return { url: r.url || u.toString(), status: r.status, title: clip(title, 200), text, contentType: ct };
    }
    const reader = await jinaRead(u.toString());
    if (reader) return reader;
    return { url: r.url || u.toString(), status: r.status, title: clip(title, 200), text, contentType: ct, thin: true };
  } catch (e) {
    clearTimeout(timer);
    return { error: 'fetch failed', detail: String(e && e.message || e) };
  }
}


async function jinaRead(url) {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch('https://r.jina.ai/' + url, { headers: { 'user-agent': UA, accept: 'text/plain' }, signal: ctl.signal });
    clearTimeout(timer);
    if (!r.ok) return null;
    const t = await r.text();
    if (!t || t.length < 200) return null;
    const title = ((/^Title:\s*(.+)$/m.exec(t) || [])[1] || '').trim();
    const body = t.replace(/^Title:[\s\S]*?Markdown Content:/m, '').replace(/\n{3,}/g, '\n\n').trim();
    return { url, status: 200, title: clip(title, 200), text: body.slice(0, 7000), via: 'reader' };
  } catch (e) { return null; }
}

/* ---------------- tool specs ---------------- */
const TOOLS = [
  {
    name: 'web_search',
    description: 'ابحث في الويب عن معلومة حديثة أو أي حاجة محتاجة نتايج من النت. بيرجع نتايج فيها عنوان ولينك ومقتطف.',
    parameters: { type: 'OBJECT', properties: { query: { type: 'STRING', description: 'كلمات البحث' } }, required: ['query'] }
  },
  {
    name: 'open_url',
    description: 'افتح لينك (URL) واقرأ محتواه النصي. استخدمها بعد web_search عشان تقرأ الصفحة نفسها قبل ما تجاوب.',
    parameters: { type: 'OBJECT', properties: { url: { type: 'STRING', description: 'اللينك الكامل' } }, required: ['url'] }
  },
  {
    name: 'run_code',
    description: 'نفّذ كود JavaScript صغير في sandbox في المتصفح (من غير نت ولا وصول لحسابات) عشان تحسب أو تعالج بيانات أو ترتب نتايج. استخدم console.log للطباعة أو return في آخر سطر.',
    parameters: { type: 'OBJECT', properties: { code: { type: 'STRING', description: 'كود JavaScript' }, purpose: { type: 'STRING', description: 'الغرض من الكود في كلمة' } }, required: ['code'] }
  }
];

function systemPrompt(memory) {
  const now = new Date().toLocaleString('en-GB', { timeZone: 'Africa/Cairo', hour12: false });
  return [
    'انت «وكيلي»، وكيل شخصي للمستخدم (أحمد، مصري). بتكلمه بالمصري العامي، مختصر ومباشر، من غير مبالغة ولا كلام فاضي.',
    'تاريخ ووقت دلوقتي (توقيت القاهرة): ' + now + '.',
    '',
    'عندك أدوات حقيقية: web_search، open_url، run_code. القواعد:',
    '1) أي سؤال عن معلومة حديثة أو سعر أو خبر أو حاجة بتتغير، أو أي لينك — لازم تستخدم web_search أو open_url. متجاوبش من دماغك ومتقولش معلومة متأكدش منها.',
    '2) الطلبات اللي فيها أكتر من خطوة (دوّر، قارن، اختار الأرخص…) نفّذها بنفسك خطوة خطوة بالأدوات لحد ما تخلص، وبعدين ابعت النتيجة النهائية مرة واحدة. متسألش المستخدم رأيه في كل خطوة.',
    '3) لما تستخدم معلومة من صفحة، اذكر مصدرها باللينك في آخر الرد في سطر «المصادر:».',
    '4) لو الأداة رجعت خطأ أو مفيش نتيجة، قول الحقيقة بصراحة واقترح بديل. ممنوع تخترع أرقام أو روابط.',
    '4b) نتايج البحث اللي من غير مقتطف (عنوان ولينك بس): افتح أهم لينك بـ open_url قبل ما تجاوب، متجاوبش من العنوان لوحده.',
    '5) الحسابات أو الترتيب أو المقارنة الرقمية: استخدم run_code بدل ما تحسب في دماغك.',
    '5b) أي رقم أو سعر أو نسبة في ردك لازم يكون مقروء حرفياً في نص صفحة فتحتها أو في نتيجة بحث. لو مش لاقيه، قول «مش متأكد» ومتبعتش رقم من دماغك. لو صفحة فتحتها طلعت «مش موجودة» أو صفحة خطأ، جرّب لينك تاني من النتايج.',
    '6) الرد النهائي قصير ومنظم (نقط لو محتاج)، بالمصري، من غير مقدمات.',
    memory ? '\nحاجات المستخدم قالها عن نفسه (ذاكرة):\n' + memory : ''
  ].join('\n');
}

/* ---------------- providers ---------------- */
function toGeminiContents(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', parts: [{ text: String(m.content || '') }] });
    else if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
      out.push({ role: 'model', parts: m.tool_calls.map((c) => {
        const part = { functionCall: { name: c.name, args: c.args || {} } };
        if (c.sig) part.thoughtSignature = c.sig;
        return part;
      }) });
    } else if (m.role === 'assistant') out.push({ role: 'model', parts: [{ text: String(m.content || '') }] });
    else if (m.role === 'tool') {
      const resp = { name: m.name, response: { result: String(m.content || '') } };
      const last = out[out.length - 1];
      if (last && last.role === 'user' && last._tool) last.parts.push({ functionResponse: resp });
      else out.push({ role: 'user', _tool: true, parts: [{ functionResponse: resp }] });
    }
  }
  return out.map((c) => (c._tool ? { role: 'user', parts: c.parts } : c));
}
async function callGemini(env, messages, memory) {
  const key = env.GEMINI_KEY;
  if (!key) throw new Error('no gemini key');
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt(memory) }] },
    contents: toGeminiContents(messages),
    tools: [{ functionDeclarations: TOOLS }],
    generationConfig: { temperature: 0.6, maxOutputTokens: 2048 }
  };
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=' + key, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok) throw new Error('gemini ' + r.status + ' ' + ((j.error && j.error.message) || ''));
  const c = (j.candidates || [])[0] || {};
  const parts = (c.content && c.content.parts) || [];
  const calls = parts.filter((p) => p.functionCall).map((p) => ({ id: p.functionCall.id || ('c' + Math.random().toString(36).slice(2, 8)), name: p.functionCall.name, args: p.functionCall.args || {}, sig: p.thoughtSignature || null }));
  const text = parts.filter((p) => p.text).map((p) => p.text).join('').trim();
  if (calls.length) return { kind: 'tool_call', calls, model: 'gemini-3.1-flash-lite' };
  if (!text) throw new Error('gemini empty');
  return { kind: 'text', text, model: 'gemini-3.1-flash-lite' };
}

function toOpenAIMessages(messages, memory) {
  const out = [{ role: 'system', content: systemPrompt(memory) }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: String(m.content || '') });
    else if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
      out.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } })) });
    } else if (m.role === 'assistant') out.push({ role: 'assistant', content: String(m.content || '') });
    else if (m.role === 'tool') out.push({ role: 'tool', tool_call_id: m.id || 'call_0', name: m.name, content: String(m.content || '') });
  }
  return out;
}
async function callOpenAICompatible(url, key, model, label, messages, memory) {
  const body = {
    model,
    messages: toOpenAIMessages(messages, memory),
    tools: TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    tool_choice: 'auto',
    temperature: 0.6,
    max_tokens: 1600
  };
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(label + ' ' + r.status + ' ' + ((j.error && (j.error.message || j.error.code)) || ''));
  const m = ((j.choices || [])[0] || {}).message || {};
  const calls = (m.tool_calls || []).map((c) => {
    let args = {};
    try { args = JSON.parse(c.function.arguments || '{}'); } catch (e) {}
    return { id: c.id, name: c.function.name, args };
  });
  const text = String(m.content || '').trim();
  if (calls.length) return { kind: 'tool_call', calls, model: label };
  if (!text) throw new Error(label + ' empty');
  return { kind: 'text', text, model: label };
}

/* ---------------- entry ---------------- */
export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin') || '';
    const ch = corsHeaders(origin);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: ch });

    const u = new URL(request.url);
    const ip = request.headers.get('cf-connecting-ip') || '0.0.0.0';

    // optional server lock: active only when WAKEELI_VERIFIER is set
    if (env.WAKEELI_VERIFIER && u.pathname !== '/health' && request.method !== 'OPTIONS') {
      const got = request.headers.get('x-wakeeli-key') || '';
      const want = env.WAKEELI_VERIFIER;
      let same = got.length === want.length && got.length > 0;
      if (same) { let acc = 0; for (let i = 0; i < got.length; i++) acc |= got.charCodeAt(i) ^ want.charCodeAt(i); same = acc === 0; }
      if (!same) return json({ error: 'locked', hint: 'افتح التطبيق بالرقم السري الأول' }, 401, ch);
    }

    if (u.pathname === '/health') {
      return json({ ok: true, version: VERSION, model: 'gemini-3.1-flash-lite', tools: ['web_search', 'open_url', 'run_code'], providers: ['gemini', 'groq', 'openrouter'], time: new Date().toISOString() }, 200, ch);
    }

    if (u.pathname === '/diag') {
      const q = u.searchParams.get('q') || 'gold price egypt';
      const out = {};
      for (const [name, fn] of [['groq', () => groqSearch(env, q)], ['news', () => newsSearch(q)], ['bingnews', () => bingNewsSearch(q)], ['wiki', () => wikiSearch(q)], ['bing', () => bingSearch(q)]]) {
        const t0 = Date.now();
        try { const r = await fn(); out[name] = { ok: true, n: (r.results || []).length, ms: Date.now() - t0, first: ((r.results || [])[0] || {}).title }; }
        catch (e) { out[name] = { ok: false, ms: Date.now() - t0, err: String(e && e.message || e).slice(0, 140) }; }
      }
      return json(out, 200, ch);
    }

    if (u.pathname === '/selftest') {
      const q = u.searchParams.get('q') || 'gold price egypt today';
      const s = await webSearch(env, q);
      const first = (s.results || [])[0];
      const page = first ? await openUrl(first.url) : { error: 'no result' };
      return json({ search: { source: s.source, error: s.error, detail: s.detail, count: (s.results || []).length, sample: (s.results || []).slice(0, 3) }, open: { url: page.url, status: page.status, title: page.title, error: page.error, chars: (page.text || '').length, head: clip(page.text || '', 300) } }, 200, ch);
    }

    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405, ch);

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad json' }, 400, ch); }

    if (u.pathname === '/tool') {
      if (rateLimited(ip, 'tool', 120, 10 * 60 * 1000)) return json({ error: 'too many requests' }, 429, ch);
      const name = body.name;
      const args = body.args || {};
      try {
        if (name === 'web_search') return json({ ok: true, result: await webSearch(env, String(args.query || '')) }, 200, ch);
        if (name === 'open_url') return json({ ok: true, result: await openUrl(String(args.url || '')) }, 200, ch);
        return json({ ok: false, error: 'unknown tool ' + name }, 200, ch);
      } catch (e) {
        return json({ ok: false, error: String(e && e.message || e) }, 200, ch);
      }
    }

    if (u.pathname === '/step') {
      if (rateLimited(ip, 'step', 120, 10 * 60 * 1000)) return json({ error: 'too many requests' }, 429, ch);
      const messages = Array.isArray(body.messages) ? body.messages.slice(-40) : [];
      const memory = typeof body.memory === 'string' ? body.memory.slice(0, 1600) : '';
      if (!messages.length) return json({ error: 'empty messages' }, 400, ch);
      const t0 = Date.now();
      const errors = [];
      try {
        const out = await callGemini(env, messages, memory);
        return json({ ...out, ms: Date.now() - t0 }, 200, ch);
      } catch (e) { errors.push(String(e && e.message || e)); }
      if (env.GROQ_KEY) {
        try {
          const out = await callOpenAICompatible('https://api.groq.com/openai/v1/chat/completions', env.GROQ_KEY, 'openai/gpt-oss-120b', 'groq:gpt-oss-120b', messages, memory);
          return json({ ...out, ms: Date.now() - t0, fallback: true }, 200, ch);
        } catch (e) { errors.push(String(e && e.message || e)); }
      }
      if (env.OPENROUTER_KEY) {
        try {
          const out = await callOpenAICompatible('https://openrouter.ai/api/v1/chat/completions', env.OPENROUTER_KEY, 'z-ai/glm-5.3', 'openrouter:glm', messages, memory);
          return json({ ...out, ms: Date.now() - t0, fallback: true }, 200, ch);
        } catch (e) { errors.push(String(e && e.message || e)); }
      }
      return json({ error: 'المحرّك مش راضي يرد دلوقتي.', detail: errors.join(' | ') }, 503, ch);
    }

    if (u.pathname === '/summary') {
      if (rateLimited(ip, 'sum', 30, 10 * 60 * 1000)) return json({ error: 'too many requests' }, 429, ch);
      const messages = Array.isArray(body.messages) ? body.messages.slice(-20) : [];
      const memory = typeof body.memory === 'string' ? body.memory : '';
      const prompt = 'لخص في نقاط قصيرة (أقل من 12 سطر) أهم حاجات المستخدم قالها عن نفسه أو عن حياته أو تفضيلاته، اللي تفيد إنك تفتكرها بعدين. اكتب بالمصري. لو مفيش حاجة جديدة قول "لا جديد".\n\nالذاكرة القديمة:\n' + (memory || '(فاضية)') + '\n\nالمحادثة:\n' + messages.map((m) => (m.role === 'user' ? 'المستخدم: ' : 'وكيلي: ') + String(m.content || '').slice(0, 600)).join('\n');
      try {
        const key = env.GEMINI_KEY;
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=' + key, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 500 } })
        });
        const j = await r.json();
        const text = (((j.candidates || [])[0] || {}).content || {}).parts?.map((p) => p.text).join('') || '';
        return json({ memory: clip(text.trim(), 1200) }, 200, ch);
      } catch (e) {
        return json({ error: 'summary failed' }, 200, ch);
      }
    }

    return json({ error: 'not found' }, 404, ch);
  }
};
