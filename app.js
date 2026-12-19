/* وكيلي — v0.2 — وكيل شخصي: محادثة + ذاكرة على الجهاز */
(function () {
  'use strict';

  var API_BASE = 'https://wakeeli-api.wakeeli.workers.dev';
  var STORE = 'wakeeli.v3';
  var APP_VERSION = '0.2';
  var HISTORY_SEND = 18;      // عدد الرسايل اللي بتتبعت مع كل سؤال
  var SUMMARIZE_EVERY = 8;    // كل كام رد نحدّث الذاكرة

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
        if (s && s.v === 3) {
          s.msgs = Array.isArray(s.msgs) ? s.msgs : [];
          s.mem = typeof s.mem === 'string' ? s.mem : '';
          s.model = s.model || '';
          return s;
        }
      }
    } catch (e) {}
    return { v: 3, msgs: [], mem: '', model: '', created: Date.now() };
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); }
    catch (e) { toast('مش قادر أحفظ على الجهاز — المساحة مليانة؟'); }
  }

  /* ---------------- helpers ---------------- */
  function now() { return Date.now(); }
  function esc(s) { return String(s == null ? '' : s); }
  function fmtTime(ts) {
    try { return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { hour: 'numeric', minute: '2-digit' }).format(new Date(ts)); }
    catch (e) { return ''; }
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
    var near = el.chat.scrollHeight - el.chat.scrollTop - el.chat.clientHeight < 160;
    if (force || near) el.chat.scrollTop = el.chat.scrollHeight;
  }

  /* ---------------- rendering ---------------- */
  function bubble(role, text, opts) {
    opts = opts || {};
    var row = document.createElement('div');
    row.className = 'row-msg ' + (role === 'u' ? 'me' : role === 'e' ? 'err' : 'ai');

    var b = document.createElement('div');
    b.className = 'bubble';
    b.textContent = text;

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
        el.msgs.appendChild(bubble(m.r === 'u' ? 'u' : 'a', m.t, { ts: m.ts, model: m.m === 1 ? state.model : '' }));
      });
    }
    scrollBottom(true);
  }

  function showTyping() {
    var row = document.createElement('div');
    row.className = 'row-msg ai typing';
    row.id = 'typingRow';
    var b = document.createElement('div');
    b.className = 'bubble';
    for (var i = 0; i < 3; i++) b.appendChild(document.createElement('i'));
    row.appendChild(b);
    el.msgs.appendChild(row);
    scrollBottom(true);
  }
  function hideTyping() {
    var t = document.getElementById('typingRow');
    if (t) t.remove();
  }

  /* ---------------- api ---------------- */
  function apiPost(path, body, timeoutMs) {
    if (!API_BASE || API_BASE.indexOf('PLACEHOLDER') >= 0) {
      return Promise.reject({ code: 'no_server', msg: 'السيرفر لسه مش متظبط في النسخة دي.' });
    }
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, timeoutMs || 60000);
    return fetch(API_BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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
      if (err && err.name === 'AbortError') return Promise.reject({ code: 'timeout', msg: 'المحرّك خد وقت أطول من المعتاد.' });
      return Promise.reject({ code: 'network', msg: 'مش قادر أوصل للسيرفر. يمكن النت قطع.' });
    });
  }

  function friendlyError(e) {
    if (!e) return 'حصلت مشكلة مش معروفة.';
    if (e.code === 'network') return 'مفيش اتصال بالنت دلوقتي. رسالتك محفوظة على جهازك — جرّب تاني لما النت يرجع.';
    if (e.code === 'timeout') return 'المحرّك اتأخر في الرد. جرّب تاني.';
    if (e.code === 'http_429') return 'الحد المجاني للموديل خلص دلوقتي. استنى شوية وجرّب تاني.';
    if (e.code === 'http_503') return 'الموديل مشغول دلوقتي عند الشركة. جرّب تاني بعد دقيقة.';
    if (e.code === 'http_413') return 'الرسالة طويلة أوي. قصّرها شوية.';
    return e.msg || 'المحرّك مش راضي يرد دلوقتي.';
  }

  /* ---------------- conversation ---------------- */
  function pushMsg(r, t, extra) {
    var m = { r: r, t: t, ts: now() };
    if (extra) for (var k in extra) m[k] = extra[k];
    state.msgs.push(m);
    if (state.msgs.length > 400) state.msgs = state.msgs.slice(-400);
    save();
    return m;
  }

  function payload() {
    var slice = state.msgs.filter(function (m) { return m.r === 'u' || m.r === 'a'; }).slice(-HISTORY_SEND);
    return slice.map(function (m) { return { role: m.r === 'u' ? 'user' : 'assistant', content: m.t }; });
  }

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
    showTyping();
    scrollBottom(true);

    apiPost('/chat', { messages: payload(), memory: state.mem || '' }, 60000).then(function (data) {
      hideTyping();
      busy = false; el.send.disabled = false;
      var reply = (data.reply || '').trim();
      if (!reply) throw { code: 'empty', msg: 'السيرفر رجع رد فاضي.' };
      state.model = data.model || state.model;
      var a = pushMsg('a', reply, { m: 1 });
      el.msgs.appendChild(bubble('a', a.t, { ts: a.ts, model: state.model }));
      scrollBottom(true);
      setEngine(true, data.model);
      sinceSummary++;
      if (sinceSummary >= SUMMARIZE_EVERY) { sinceSummary = 0; summarize(); }
    }).catch(function (e) {
      hideTyping();
      busy = false; el.send.disabled = false;
      var msg = friendlyError(e);
      el.msgs.appendChild(bubble('e', msg, { retry: true }));
      scrollBottom(true);
      if (e && (e.code === 'network' || e.code === 'no_server')) setEngine(false);
      else setEngine(false, null, e && e.status === 429 ? 'quota' : '');
    });
  }

  function retryLast() {
    var lastUser = null;
    for (var i = state.msgs.length - 1; i >= 0; i--) {
      if (state.msgs[i].r === 'u') { lastUser = state.msgs[i]; break; }
    }
    if (!lastUser) return;
    // شيل آخر رسالة يوزر عشان ما تتكررش في السياق
    var idx = state.msgs.lastIndexOf(lastUser);
    if (idx >= 0) state.msgs.splice(idx, 1);
    save();
    renderAll();
    send(lastUser.t);
  }

  function summarize() {
    var slice = payload();
    if (slice.length < 4) return;
    apiPost('/summary', { messages: slice, memory: state.mem || '' }, 45000).then(function (d) {
      if (d && d.memory) {
        state.mem = d.memory.slice(0, 1200);
        save();
        refreshMemUI();
      }
    }).catch(function () { /* الذاكرة تفشل بهدوء، المحادثة نفسها شغالة */ });
  }

  /* ---------------- engine status ---------------- */
  function setEngine(ok, model, kind) {
    if (ok) {
      el.engineLine.textContent = 'متصل · ' + (model || 'المحرّك شغال');
      el.engineLine.style.color = 'var(--ok)';
    } else if (kind === 'quota') {
      el.engineLine.textContent = 'الحد المجاني خلص مؤقتاً';
      el.engineLine.style.color = 'var(--warn)';
    } else {
      el.engineLine.textContent = 'مش موصول بالسيرفر';
      el.engineLine.style.color = 'var(--bad)';
    }
    var st = $('#engineState');
    if (st) {
      st.textContent = ok ? 'متصل' : (kind === 'quota' ? 'محدود مؤقتاً' : 'مش موصول');
      st.className = 'state ' + (ok ? 'on' : 'bad');
    }
    var lm = $('#lastModel');
    if (lm) lm.textContent = 'آخر رد: ' + (state.model || '—');
  }

  function health() {
    if (!API_BASE || API_BASE.indexOf('PLACEHOLDER') >= 0) { setEngine(false); return; }
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, 12000);
    fetch(API_BASE + '/health', { signal: ctl.signal })
      .then(function (r) { clearTimeout(t); return r.json(); })
      .then(function (d) {
        if (d && d.ok) setEngine(true, d.model || state.model);
        else setEngine(false);
      })
      .catch(function () { clearTimeout(t); setEngine(false); });
  }

  /* ---------------- ui wiring ---------------- */
  function autoGrow() {
    el.input.style.height = 'auto';
    el.input.style.height = Math.min(el.input.scrollHeight, 132) + 'px';
  }

  el.form.addEventListener('submit', function (e) {
    e.preventDefault();
    send(el.input.value);
  });
  el.input.addEventListener('input', function () {
    autoGrow();
    if (el.note.textContent) setNote('');
  });
  el.input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 720) {
      e.preventDefault();
      send(el.input.value);
    }
  });
  el.input.addEventListener('focus', function () {
    setTimeout(function () { scrollBottom(true); }, 260);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () { scrollBottom(false); });
  }
  document.querySelectorAll('.chip').forEach(function (c) {
    c.addEventListener('click', function () { send(c.getAttribute('data-say')); });
  });

  function openSheet(open) {
    el.sheet.hidden = !open;
    if (open) { refreshMemUI(); health(); }
  }
  $('#settingsBtn').addEventListener('click', function () { openSheet(true); });
  el.sheet.addEventListener('click', function (e) {
    if (e.target.getAttribute('data-close')) openSheet(false);
  });

  function refreshMemUI() {
    var box = $('#memBox'), cnt = $('#memCount');
    if (!box) return;
    box.textContent = state.mem ? state.mem : 'لسه مفيش حاجة. كل ما تحكيلي عن نفسك هفتكرها.';
    if (cnt) cnt.textContent = state.mem ? (state.mem.split('\n').filter(Boolean).length + ' سطر') : 'فاضية';
  }

  $('#clearMemBtn').addEventListener('click', function () {
    state.mem = ''; save(); refreshMemUI(); toast('الذاكرة اتمسحت.');
  });
  $('#wipeBtn').addEventListener('click', function () {
    if (!confirm('هتمسح المحادثة والذاكرة من الجهاز ده. متأكد؟')) return;
    state = { v: 3, msgs: [], mem: '', model: '', created: now() };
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
    out.hidden = false; out.className = 'test-out'; out.textContent = 'بختبر…';
    apiPost('/chat', { messages: [{ role: 'user', content: 'قول كلمة واحدة بس: تمام' }], memory: '' }, 30000)
      .then(function (d) {
        out.textContent = 'شغال ✓ — الموديل: ' + (d.model || '؟') + ' · ' + (d.ms || 0) + 'ms';
        setEngine(true, d.model);
      })
      .catch(function (e) {
        out.className = 'test-out bad';
        out.textContent = 'فشل: ' + friendlyError(e);
        setEngine(false);
      });
  });

  /* ---------------- boot ---------------- */
  var about = $('#aboutLine');
  if (about) about.textContent = 'نسخة ' + APP_VERSION + ' — موديل حقيقي وذاكرة على الجهاز.';
  renderAll();
  refreshMemUI();
  health();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }
})();
