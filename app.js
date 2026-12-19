/* وكيلي — v0.3 — وكيل بأدوات: بحث، فتح صفحات، تنفيذ كود، خطوات متعددة */
(function () {
  'use strict';

  var API_BASE = 'https://wakeeli-api.wakeeli.workers.dev';
  var STORE = 'wakeeli.v4';
  var APP_VERSION = '0.3';
  var HISTORY_SEND = 12;
  var MAX_STEPS = 8;
  var SUMMARIZE_EVERY = 8;

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var el = {
    chat: $('#chat'), msgs: $('#msgs'), empty: $('#empty'),
    input: $('#input'), form: $('#composer'), send: $('#sendBtn'),
    note: $('#composerNote'), engineLine: $('#engineLine'),
    sheet: $('#sheet'), toast: $('#toast')
  };

  /* ---------------- state ---------------- */
  var state = load();
  var busy = false;
  var sinceSummary = 0;

  function load() {
    try {
      var raw = localStorage.getItem(STORE);
      if (raw) {
        var s = JSON.parse(raw);
        if (s && s.v === 4) {
          s.msgs = Array.isArray(s.msgs) ? s.msgs : [];
          s.mem = typeof s.mem === 'string' ? s.mem : '';
          s.model = s.model || '';
          return s;
        }
      }
    } catch (e) {}
    try {
      var old = localStorage.getItem('wakeeli.v3');
      if (old) {
        var o = JSON.parse(old);
        if (o && Array.isArray(o.msgs)) {
          var m4 = { v: 4, msgs: o.msgs.map(function (x) { return { r: x.r, t: x.t, ts: x.ts, m: x.m }; }), mem: o.mem || '', model: o.model || '', created: o.created || Date.now() };
          localStorage.setItem(STORE, JSON.stringify(m4));
          return m4;
        }
      }
    } catch (e2) {}
    return { v: 4, msgs: [], mem: '', model: '', created: Date.now() };
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); }
    catch (e) { toast('مش قادر أحفظ على الجهاز — المساحة مليانة؟'); }
  }

  /* ---------------- helpers ---------------- */
  function now() { return Date.now(); }
  function fmtTime(ts) {
    try { return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { hour: 'numeric', minute: '2-digit' }).format(new Date(ts)); }
    catch (e) { return ''; }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function shortUrl(u) {
    try {
      var x = new URL(u);
      var host = x.hostname.replace(/^www\./, '');
      var path = decodeURIComponent(x.pathname || '').replace(/\/$/, '');
      var s = host + path;
      if (s.length > 52) s = s.slice(0, 49) + '…';
      return s;
    } catch (e) { return String(u).slice(0, 52); }
  }
  function md(t) {
    var h = esc(t);
    h = h.replace(/```([\s\S]*?)```/g, function (_, c) { return '<pre>' + c.replace(/^\n+|\n+$/g, '') + '</pre>'; });
    h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    h = h.replace(/(^|[\s(])(https?:\/\/[^\s<)"]+)/g, function (m, p, u) { return p + '<a href="' + u + '" target="_blank" rel="noopener">' + shortUrl(u) + '</a>'; });
    h = h.replace(/^\s*[-*•]\s+/gm, '• ');
    h = h.replace(/\n/g, '<br>');
    return h;
  }
  var toastTimer;
  function toast(msg) {
    el.toast.textContent = msg; el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 2600);
  }
  function setNote(msg, bad) {
    el.note.textContent = msg || '';
    el.note.className = 'composer-note' + (bad ? ' bad' : '');
  }
  function scrollBottom(force) {
    var near = el.chat.scrollHeight - el.chat.scrollTop - el.chat.clientHeight < 200;
    if (force || near) el.chat.scrollTop = el.chat.scrollHeight;
  }

  /* ---------------- rendering ---------------- */
  function stepsNode(steps) {
    var box = document.createElement('div');
    box.className = 'steps';
    (steps || []).forEach(function (s) { box.appendChild(stepRow(s)); });
    return box;
  }
  function stepRow(s) {
    var row = document.createElement('div');
    row.className = 's-row' + (s.ok === false ? ' bad' : '');
    var ico = document.createElement('span');
    ico.className = 's-ico' + (s.ok === null || s.ok === undefined ? ' live' : '');
    ico.textContent = s.ok === false ? '✕' : s.ok ? '✓' : '';
    var label = document.createElement('span');
    label.className = 's-label';
    label.textContent = s.label;
    row.appendChild(ico); row.appendChild(label);
    if (s.note) {
      var n = document.createElement('span');
      n.className = 's-note';
      n.textContent = s.note;
      row.appendChild(n);
    }
    return row;
  }
  function bubble(role, text, opts) {
    opts = opts || {};
    var row = document.createElement('div');
    row.className = 'row-msg ' + (role === 'u' ? 'me' : role === 'e' ? 'err' : 'ai');
    var b = document.createElement('div');
    b.className = 'bubble';
    if (opts.steps) b.appendChild(stepsNode(opts.steps));
    if (text) {
      var body = document.createElement('div');
      body.className = 'body';
      body.innerHTML = md(text);
      b.appendChild(body);
    }
    if (opts.sources && opts.sources.length) {
      var sl = document.createElement('div');
      sl.className = 'mem-src';
      sl.textContent = 'من كلامك: ' + opts.sources.slice(0, 4).map(function (x) { return (x.date || '') + (x.svc ? ' · ' + x.svc : ''); }).join('  |  ');
      b.appendChild(sl);
    }
    if (opts.ts) {
      var m = document.createElement('span');
      m.className = 'meta';
      m.textContent = fmtTime(opts.ts) + (opts.model ? ' · ' + opts.model : '');
      b.appendChild(m);
    }
    if (opts.retry) {
      var r = document.createElement('button');
      r.className = 'retry';
      r.textContent = 'جرّب تاني';
      r.onclick = function () { row.remove(); retryLast(); };
      b.appendChild(r);
    }
    row.appendChild(b);
    return row;
  }
  function renderAll() {
    el.msgs.textContent = '';
    if (!state.msgs.length) { el.empty.hidden = false; }
    else {
      el.empty.hidden = true;
      state.msgs.forEach(function (m) {
        el.msgs.appendChild(bubble(m.r === 'u' ? 'u' : 'a', m.t, { ts: m.ts, model: m.m === 1 ? state.model : '', steps: m.st, sources: m.src }));
      });
    }
    scrollBottom(true);
  }

  /* ---------------- api ---------------- */
  var keyProofCache = '';
  function memReady() { return !!(window.WakeeliMemory && window.WakeeliMemory.isReady && window.WakeeliMemory.isReady()); }
  function headersWithKey() {
    var h = { 'content-type': 'application/json' };
    if (!memReady()) return Promise.resolve(h);
    if (keyProofCache) { h['x-wakeeli-key'] = keyProofCache; return Promise.resolve(h); }
    return window.WakeeliMemory.keyProof().then(function (p) {
      keyProofCache = p || '';
      if (p) h['x-wakeeli-key'] = p;
      return h;
    }, function () { return h; });
  }
  function apiPost(path, body, timeoutMs) {
    return headersWithKey().then(function (hdrs) {
      var ctl = new AbortController();
      var timer = setTimeout(function () { ctl.abort(); }, timeoutMs || 60000);
      return fetch(API_BASE + path, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify(body),
        signal: ctl.signal
      }).then(function (res) {
      clearTimeout(timer);
      return res.text().then(function (txt) {
        var data = null;
        try { data = JSON.parse(txt); } catch (e) {}
        if (!res.ok) {
          var msg = (data && (data.error || data.message)) || ('السيرفر رجع خطأ ' + res.status);
          return Promise.reject({ code: 'http_' + res.status, msg: msg, status: res.status });
        }
        if (!data) return Promise.reject({ code: 'bad_json', msg: 'رد السيرفر مش مفهوم.' });
        return data;
      });
    }, function (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') return Promise.reject({ code: 'timeout', msg: 'خد وقت أطول من المعتاد.' });
      return Promise.reject({ code: 'network', msg: 'مش قادر أوصل للسيرفر. يمكن النت قطع.' });
      });
    });
  }

  function friendlyError(e) {
    if (!e) return 'حصلت مشكلة مش معروفة.';
    if (e.code === 'network') return 'مفيش اتصال بالنت دلوقتي. جرّب تاني لما النت يرجع.';
    if (e.code === 'timeout') return 'خد وقت أطول من المعتاد. جرّب تاني.';
    if (e.code === 'http_429') return 'الحد المجاني خلص دلوقتي. استنى شوية وجرّب تاني.';
    if (e.code === 'http_503') return 'الموديل مشغول دلوقتي عند الشركة. جرّب تاني بعد دقيقة.';
    return e.msg || 'مش راضي يرد دلوقتي.';
  }

  /* ---------------- conversation ---------------- */
  function pushMsg(r, t, extra) {
    var m = { r: r, t: t, ts: now() };
    if (extra) for (var k in extra) m[k] = extra[k];
    state.msgs.push(m);
    if (state.msgs.length > 300) state.msgs = state.msgs.slice(-300);
    save();
    return m;
  }
  function history() {
    return state.msgs.filter(function (m) { return m.r === 'u' || m.r === 'a'; })
      .slice(-HISTORY_SEND)
      .map(function (m) { return { role: m.r === 'u' ? 'user' : 'assistant', content: String(m.t || '') }; });
  }

  /* ---------------- sandbox: run_code on the device ---------------- */
  function runInSandbox(code, ms) {
    return new Promise(function (resolve) {
      var w;
      try { w = new Worker('sandbox.js'); } catch (e) { return resolve({ error: 'sandbox مش متاح على المتصفح ده' }); }
      var done = false;
      var timer = setTimeout(function () {
        if (done) return; done = true; try { w.terminate(); } catch (e) {}
        resolve({ error: 'الكود خد أكتر من ' + Math.round((ms || 6000) / 1000) + ' ثانية واتوقف' });
      }, ms || 6000);
      w.onmessage = function (e) { if (done) return; done = true; clearTimeout(timer); try { w.terminate(); } catch (x) {} resolve(e.data); };
      w.onerror = function (e) { if (done) return; done = true; clearTimeout(timer); try { w.terminate(); } catch (x) {} resolve({ error: (e && e.message) || 'sandbox error' }); };
      w.postMessage({ code: String(code || '') });
    });
  }

  /* ---------------- tools ---------------- */
  function toolLabel(call) {
    var a = call.args || {};
    if (call.name === 'web_search') return 'بيدور في النت: ' + String(a.query || '').slice(0, 60);
    if (call.name === 'open_url') return 'بيفتح: ' + String(a.url || '').replace(/^https?:\/\//, '').slice(0, 60);
    if (call.name === 'run_code') return 'بينفذ كود' + (a.purpose ? ': ' + String(a.purpose).slice(0, 40) : '');
    return call.name;
  }
  function runTool(call) {
    var args = call.args || {};
    if (call.name === 'run_code') {
      return runInSandbox(args.code, 6000).then(function (r) {
        var out = [r.out, r.value ? '=> ' + r.value : '', r.error ? 'خطأ: ' + r.error : ''].filter(Boolean).join('\n');
        return {
          ok: !r.error,
          note: r.error ? 'فشل' : 'تم',
          payload: { ok: !r.error, output: out.slice(0, 4000), error: r.error || null }
        };
      });
    }
    return apiPost('/tool', { name: call.name, args: args }, 60000).then(function (d) {
      var r = d.result || {};
      if (call.name === 'web_search') {
        var list = r.results || [];
        var payload = {
          source: r.source || null,
          error: r.error || null,
          results: list.slice(0, 6).map(function (x) { return { title: x.title, url: x.url, snippet: x.snippet }; })
        };
        return { ok: list.length > 0, note: list.length ? list.length + ' نتيجة' : 'مفيش نتايج', payload: payload };
      }
      if (call.name === 'open_url') {
        if (r.error) return { ok: false, note: r.error, payload: r };
        return {
          ok: true,
          note: String(r.text || '').length + ' حرف',
          payload: { url: r.url, title: r.title, text: String(r.text || '').slice(0, 5500), via: r.via || 'direct' }
        };
      }
      return { ok: false, note: 'أداة مش معروفة', payload: { error: 'unknown tool' } };
    }, function (e) {
      return { ok: false, note: 'فشل الاتصال', payload: { error: friendlyError(e) } };
    });
  }

  /* ---------------- agent loop ---------------- */
  function send(text) {
    if (busy) return;
    text = (text || '').trim();
    if (!text) return;
    busy = true;
    el.send.disabled = true;
    setNote('');
    el.empty.hidden = true;

    var m = pushMsg('u', text);
    el.msgs.appendChild(bubble('u', m.t, { ts: m.ts }));
    el.input.value = '';
    autoGrow();
    scrollBottom(true);

    var mc = null;
    try { if (memReady()) mc = window.WakeeliMemory.buildContext(text); } catch (e) { mc = null; }
    var memCtx = (mc && mc.context) ? mc.context : (state.mem || '');
    var liveSteps = [];
    var live = bubble('a', '', { steps: liveSteps });
    el.msgs.appendChild(live);
    var liveBox = live.querySelector('.steps') || live.querySelector('.bubble').appendChild(document.createElement('div'));
    if (!liveBox.className) liveBox.className = 'steps';
    var msgs = history();

    function addStep(call) {
      var s = { label: toolLabel(call), ok: null, note: '' };
      liveSteps.push(s);
      liveBox.appendChild(stepRow(s));
      scrollBottom(true);
      return {
        done: function (ok, note) {
          s.ok = ok; s.note = note || '';
          var old = liveBox.children[liveSteps.length - 1];
          if (old) liveBox.replaceChild(stepRow(s), old);
          scrollBottom(false);
        }
      };
    }

    function finish(reply, model) {
      busy = false; el.send.disabled = false;
      if (live.parentNode) live.remove();
      var clean = liveSteps.map(function (s) { return { label: s.label, ok: s.ok, note: s.note }; });
      if (!reply) {
        el.msgs.appendChild(bubble('e', 'مفيش رد وصل. جرّب تاني.', { retry: true }));
        return;
      }
      state.model = model || state.model;
      var a = pushMsg('a', reply, { m: 1, st: clean, src: (mc && mc.sources) ? mc.sources : undefined });
      el.msgs.appendChild(bubble('a', a.t, { ts: a.ts, model: state.model, steps: clean, sources: mc && mc.sources }));
      scrollBottom(true);
      setEngine(true, state.model);
      sinceSummary++;
      if (sinceSummary >= SUMMARIZE_EVERY) { sinceSummary = 0; summarize(); }
    }

    function fail(e) {
      busy = false; el.send.disabled = false;
      if (live.parentNode) live.remove();
      var keep = liveSteps.map(function (s) { return { label: s.label, ok: s.ok, note: s.note }; });
      el.msgs.appendChild(bubble('e', friendlyError(e), { retry: true, steps: keep }));
      scrollBottom(true);
      setEngine(false, null, e && e.status === 429 ? 'quota' : '');
    }

    function step(i) {
      if (i >= MAX_STEPS) {
        return apiPost('/step', {
          messages: msgs.concat([{ role: 'user', content: 'ابعت النتيجة النهائية دلوقتي بالمصري، أقصر شكل، من غير أدوات.' }]),
          memory: memCtx
        }, 45000).then(function (d) { finish(d.text || '', d.model); }, fail);
      }
      apiPost('/step', { messages: msgs, memory: memCtx }, 60000).then(function (d) {
        if (d.kind === 'text' || (d.text && !d.calls)) { finish(d.text || '', d.model); return; }
        var calls = d.calls || [];
        if (!calls.length) { finish(d.text || '', d.model); return; }
        msgs.push({ role: 'assistant', tool_calls: calls });
        var chain = Promise.resolve();
        calls.forEach(function (c) {
          chain = chain.then(function () {
            var ui = addStep(c);
            return runTool(c).then(function (out) {
              ui.done(out.ok, out.note);
              msgs.push({ role: 'tool', id: c.id, name: c.name, content: JSON.stringify(out.payload).slice(0, 6000) });
            });
          });
        });
        chain.then(function () { step(i + 1); }, fail);
      }, fail);
    }
    step(0);
  }

  function retryLast() {
    var lastUser = null;
    for (var i = state.msgs.length - 1; i >= 0; i--) {
      if (state.msgs[i].r === 'u') { lastUser = state.msgs[i]; break; }
    }
    if (!lastUser) return;
    var idx = state.msgs.lastIndexOf(lastUser);
    if (idx >= 0) state.msgs.splice(idx, 1);
    save();
    renderAll();
    send(lastUser.t);
  }

  function summarize() {
    var slice = history();
    if (slice.length < 4) return;
    apiPost('/summary', { messages: slice, memory: state.mem || '' }, 45000).then(function (d) {
      if (d && d.memory) {
        state.mem = d.memory.slice(0, 1200);
        save();
        refreshMemUI();
        if (window.WakeeliMemory && window.WakeeliMemory.setRuntimeMemory) window.WakeeliMemory.setRuntimeMemory(state.mem);
      }
    }).catch(function () {});
  }

  /* ---------------- engine status ---------------- */
  function setEngine(ok, model, kind) {
    if (ok) {
      el.engineLine.textContent = 'متصل · ' + (model || 'شغال');
      el.engineLine.style.color = 'var(--ok)';
    } else if (kind === 'quota') {
      el.engineLine.textContent = 'الحد المجاني خلص مؤقتاً';
      el.engineLine.style.color = 'var(--warn)';
    } else {
      el.engineLine.textContent = 'مش موصول بالسيرفر';
      el.engineLine.style.color = 'var(--bad)';
    }
    var st = $('#engineState');
    if (st) { st.textContent = ok ? 'متصل' : (kind === 'quota' ? 'محدود مؤقتاً' : 'مش موصول'); st.className = 'state ' + (ok ? 'on' : 'bad'); }
    var lm = $('#lastModel');
    if (lm) lm.textContent = 'آخر رد: ' + (state.model || '—');
  }

  function health() {
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, 12000);
    fetch(API_BASE + '/health', { signal: ctl.signal })
      .then(function (r) { clearTimeout(t); return r.json(); })
      .then(function (d) {
        if (d && d.ok) {
          setEngine(true, d.model || state.model);
          var tl = $('#toolLine');
          if (tl) tl.textContent = (d.tools || []).length + ' أدوات شغالة على السيرفر: ' + (d.tools || []).join(' · ');
        } else setEngine(false);
      })
      .catch(function () { clearTimeout(t); setEngine(false); });
  }

  /* ---------------- ui wiring ---------------- */
  function autoGrow() {
    el.input.style.height = 'auto';
    el.input.style.height = Math.min(el.input.scrollHeight, 132) + 'px';
  }
  el.form.addEventListener('submit', function (e) { e.preventDefault(); send(el.input.value); });
  el.input.addEventListener('input', function () { autoGrow(); if (el.note.textContent) setNote(''); });
  el.input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 720) { e.preventDefault(); send(el.input.value); }
  });
  el.input.addEventListener('focus', function () { setTimeout(function () { scrollBottom(true); }, 260); });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', function () { scrollBottom(false); });
  document.querySelectorAll('.chip').forEach(function (c) {
    c.addEventListener('click', function () { send(c.getAttribute('data-say')); });
  });

  function openSheet(open) {
    el.sheet.hidden = !open;
    if (open) { refreshMemUI(); health(); }
  }
  $('#settingsBtn').addEventListener('click', function () { openSheet(true); });
  el.sheet.addEventListener('click', function (e) { if (e.target.getAttribute('data-close')) openSheet(false); });

  function refreshMemUI() {
    var box = $('#memBox'), cnt = $('#memCount');
    if (!box) return;
    box.textContent = state.mem ? state.mem : 'لسه مفيش حاجة. كل ما تحكيلي عن نفسك هفتكرها.';
    if (cnt) cnt.textContent = state.mem ? (state.mem.split('\n').filter(Boolean).length + ' سطر') : 'فاضية';
  }
  $('#clearMemBtn').addEventListener('click', function () { state.mem = ''; save(); refreshMemUI(); toast('الذاكرة اتمسحت.'); });
  $('#wipeBtn').addEventListener('click', function () {
    if (!confirm('هتمسح المحادثة والذاكرة من الجهاز ده. متأكد؟')) return;
    state = { v: 4, msgs: [], mem: '', model: '', created: now() };
    save(); renderAll(); refreshMemUI(); openSheet(false); toast('كل حاجة اتمسحت.');
  });
  $('#exportBtn').addEventListener('click', function () {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'wakeeli-backup.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  });
  $('#testBtn').addEventListener('click', function () {
    var out = $('#testOut');
    out.hidden = false; out.className = 'test-out'; out.textContent = 'بختبر الأدوات…';
    apiPost('/tool', { name: 'web_search', args: { query: 'test' } }, 40000).then(function (d) {
      var n = (d.result && d.result.results || []).length;
      out.textContent = n ? 'البحث شغال ✓ — ' + n + ' نتايج' : 'البحث رجع فاضي';
      out.className = 'test-out' + (n ? '' : ' bad');
    }).catch(function (e) {
      out.className = 'test-out bad';
      out.textContent = 'البحث فشل: ' + friendlyError(e);
    });
  });

  /* ---------------- boot ---------------- */
  function startApp() {
    var about = $('#aboutLine');
    if (about) about.textContent = 'نسخة ' + APP_VERSION + ' — وكيل بأدوات: بحث في النت، فتح صفحات، تنفيذ كود، وخطوات متعددة.';
    if (window.WakeeliMemory && window.WakeeliMemory.setRuntimeMemory) window.WakeeliMemory.setRuntimeMemory(state.mem || '');
    renderAll();
    refreshMemUI();
    health();
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
    }
  }

  if (window.WakeeliMemory && window.WakeeliMemory.CFG) {
    window.WakeeliMemory.CFG.proofUrl = API_BASE + '/memory';
  }
  if (window.WakeeliMemory && window.WakeeliMemory.resume) {
    window.WakeeliMemory.resume().then(function (r) {
      if (r && r.ok) startApp();
      else window.WakeeliMemory.gate({ onUnlocked: function () { startApp(); } });
    }).catch(function () {
      window.WakeeliMemory.gate({ onUnlocked: function () { startApp(); } });
    });
  } else {
    startApp();
  }
})();
