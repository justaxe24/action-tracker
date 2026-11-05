// Runs in the page's own JavaScript world so it can see the app's network calls.
// It only announces "a request started" (method + URL) to content.js. Nothing is stored here.
(function () {
  if (window.__actionTrackerHooked) return;
  window.__actionTrackerHooked = true;

  function emit(type, detail) {
    try { document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(detail) })); } catch (e) { /* ignore */ }
  }
  function net(method, url) {
    let u = '';
    try { u = new URL(String(url), location.href).href; } catch (e) { u = String(url); }
    emit('__at_net', { m: String(method || 'GET').toUpperCase(), u: u });
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        const method = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
        const url = typeof input === 'string' ? input : (input && (input.url || input.href)) || String(input);
        net(method, url);
      } catch (e) { /* ignore */ }
      return origFetch.apply(this, arguments);
    };
  }

  const XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHR) {
    const origOpen = XHR.open, origSend = XHR.send;
    XHR.open = function (method, url) {
      try { this.__at = [method, url]; } catch (e) { /* ignore */ }
      return origOpen.apply(this, arguments);
    };
    XHR.send = function () {
      try { if (this.__at) net(this.__at[0], this.__at[1]); } catch (e) { /* ignore */ }
      return origSend.apply(this, arguments);
    };
  }

  const WS = window.WebSocket && window.WebSocket.prototype;
  if (WS && WS.send) {
    const origWsSend = WS.send;
    WS.send = function () {
      try { net('WS', this.url); } catch (e) { /* ignore */ }
      return origWsSend.apply(this, arguments);
    };
  }

  ['pushState', 'replaceState'].forEach(function (k) {
    const orig = history[k];
    if (typeof orig !== 'function') return;
    history[k] = function () {
      const r = orig.apply(this, arguments);
      emit('__at_nav', { href: location.href });
      return r;
    };
  });
})();
