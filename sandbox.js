/* sandbox.js — بيشغّل كود المستخدم في Web Worker معزول: مفيش شبكة، مفيش DOM، مفيش كوكيز */
self.onmessage = async function (ev) {
  var out = [];
  function fmt(a) {
    return Array.prototype.slice.call(a).map(function (x) {
      if (typeof x === 'string') return x;
      try { return JSON.stringify(x); } catch (e) { return String(x); }
    }).join(' ');
  }
  var con = {
    log: function () { out.push(fmt(arguments)); },
    info: function () { out.push(fmt(arguments)); },
    warn: function () { out.push(fmt(arguments)); },
    error: function () { out.push(fmt(arguments)); }
  };
  function blocked() { throw new Error('الشبكة مش متاحة جوه الـ sandbox'); }
  try {
    var fn = new Function('console', 'fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'require', 'localStorage', 'document', 'window',
      '"use strict";\n' + String(ev.data.code || ''));
    var r = fn(con, blocked, blocked, blocked, blocked, blocked, undefined, undefined, undefined);
    if (r && typeof r.then === 'function') r = await r;
    var value = (r === undefined) ? '' : (typeof r === 'string' ? r : JSON.stringify(r));
    self.postMessage({ ok: true, out: out.join('\n'), value: String(value).slice(0, 3000) });
  } catch (e) {
    self.postMessage({ ok: false, out: out.join('\n'), error: String((e && e.message) || e).slice(0, 500) });
  }
};
