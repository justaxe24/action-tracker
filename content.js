// Watches clicks on a tracked site and decides whether each one actually did something.
/* global chrome */
(function () {
  // After an extension update the old copy stays in the page but can no longer save.
  // Only skip if a live copy is already running.
  if (window.__actionTrackerAlive && window.__actionTrackerAlive()) return;
  window.__actionTrackerAlive = function () { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };

  let settings = { paused: false, windowMs: 1500, maskNumbers: true, ignorePatterns: [] };
  try {
    chrome.storage.local.get('settings').then(function (r) {
      if (r && r.settings) settings = Object.assign(settings, r.settings);
      if (document.visibilityState === 'visible') markActive(); // page load counts, like Pendo
      recordView(); // page view (kept separate, never an action)
    });
    // Settings changes arrive as a message. Listening to storage changes here would hand this page a
    // copy of every saved batch of clicks (the whole day's list), which made busy pages lag.
    chrome.runtime.onMessage.addListener(function (msg) { if (msg && msg.type === 'atSettings' && msg.settings) settings = Object.assign(settings, msg.settings); });
  } catch (e) { /* ignore */ }

  // Third party telemetry and polling that should never count as "the click did something".
  const NOISE = /google-analytics|googletagmanager|analytics\.google|doubleclick|googlesyndication|segment\.(io|com)|mixpanel|amplitude|heapanalytics|heap-api|hotjar|fullstory|pendo\.io|intercom|sentry|datadoghq|browser-intake|newrelic|nr-data|logrocket|clarity\.ms|facebook\.com\/tr|bat\.bing|hs-analytics|hubspot\.com\/.*(track|collect)|launchdarkly|statsig|posthog|rudderstack|bugsnag|appcues|walkme|gainsight|userpilot|chameleon|beacon|\/collect\b|\/telemetry|\/metrics\b|\/rum\b|\/log(s|ging)?\b|\/heartbeat|\/ping\b|\/health/i;

  const ACTIONABLE = 'a[href],button,summary,select,label,input[type=submit],input[type=button],input[type=checkbox],input[type=radio],input[type=reset],input[type=image],' +
    '[role=button],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=checkbox],[role=radio],[role=switch],[role=treeitem],[role=row],[role=gridcell],' +
    '[onclick],[data-testid],[data-test],[data-action],[tabindex]:not([tabindex="-1"]),tr,li';
  const TYPING = 'input:not([type]),input[type=text],input[type=search],input[type=email],input[type=password],input[type=number],input[type=tel],input[type=url],input[type=date],input[type=datetime-local],input[type=time],textarea,[contenteditable=""],[contenteditable=true]';

  // Where the click "lives". Blank iframes and about:blank popups report their parent page.
  function L() {
    if (/^https?:$/.test(location.protocol)) return location;
    try { if (window.parent && window.parent !== window && window.parent.location.href) return window.parent.location; } catch (e) { /* cross origin */ }
    try { if (window.opener && window.opener.location.href) return window.opener.location; } catch (e) { /* cross origin */ }
    return location;
  }

  // ---------- time on app (Pendo style active minutes) ----------
  // A minute counts when it contains a click, focus, change, submit or page load.
  // Idle minutes and background tabs never count. Typed text is never read.
  let lastMinute = -1;
  function markActive() {
    if (settings.paused || !L().hostname) return;
    const m = Math.floor(Date.now() / 60000);
    if (m === lastMinute) return;
    lastMinute = m;
    send({ type: 'minute', m: m, h: L().hostname, p: pagePath() });
  }
  function onFocusOrChange(e) {
    if (!e.isTrusted) return;
    if (ownedElsewhere(e.target)) return;
    markActive();
    if (e.type === 'change' && e.target && e.target.tagName === 'SELECT' && !settings.paused) { onSelect(e.target); return; }
    // Checking a box or picking an option changes the page state even without a server call.
    if (e.type === 'change' && active) active.dom++;
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') lastMinute = -1; });

  // ---------- page views (tracked on their own, like dead clicks: never counted as actions) ----------
  // One view per page load, plus one each time the app moves to a different address without
  // reloading (single page apps). Same address again (replaceState) does not count twice.
  // Only the page name is stored, never the query string.
  let lastView = '';
  function viewKey() {
    const l = location;
    let k = l.pathname + l.search;
    if (l.hash && /^#!?\//.test(l.hash)) k += l.hash; // hash routed apps
    return k;
  }
  function recordView() {
    if (settings.paused || !/^https?:$/.test(location.protocol)) return;
    try { if (window.top !== window) return; } catch (e) { return; } // top page only, not frames
    const k = viewKey();
    if (k === lastView) return;
    lastView = k;
    send({ type: 'pageview', t: Date.now(), h: location.hostname, p: pagePath() });
  }
  window.addEventListener('pageshow', function (e) { if (e.persisted) { lastView = ''; recordView(); } }); // back button restore

  let active = null;
  let seq = 0;
  const recent = []; // for rage click detection

  function clean(s, max) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    s = s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
    if (settings.maskNumbers) s = s.replace(/\d[\d,.:/-]*/g, '#');
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  function normPath(pathname) {
    return pathname.split('/').map(function (seg) {
      if (!seg) return seg;
      if (/^\d+$/.test(seg)) return ':id';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
      if (/^[0-9a-f]{12,}$/i.test(seg)) return ':id';
      if (seg.length >= 16 && /\d/.test(seg) && /^[\w-]+$/.test(seg)) return ':id';
      if (seg.length >= 5 && /\d/.test(seg) && /[A-Z]/.test(seg) && /^[\w-]+$/.test(seg)) return ':id'; // PU_DY8P5W
      return seg;
    }).join('/').replace(/(.)\/+$/, '$1') || '/';
  }
  function pagePath() {
    let p = normPath(L().pathname);
    if (L().hash && /^#!?\//.test(L().hash)) p += '#' + normPath(L().hash.replace(/^#!?/, '').split('?')[0]);
    return p;
  }
  function requestLabel(method, url) {
    try {
      const u = new URL(url);
      const host = u.host === L().host ? '' : u.host;
      return method + ' ' + host + normPath(u.pathname);
    } catch (e) { return method + ' ' + String(url).slice(0, 80); }
  }

  function textOf(el) {
    if (!el) return '';
    const aria = el.getAttribute && el.getAttribute('aria-label');
    if (aria) return aria;
    const lb = el.getAttribute && el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb.split(/\s+/).map(function (id) { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' ');
      if (t.trim()) return t;
    }
    if (el.tagName === 'INPUT') {
      if (/^(checkbox|radio)$/i.test(el.type)) {
        const lab = (el.labels && el.labels[0]) || el.closest('label');
        const t = lab ? lab.innerText || lab.textContent : '';
        return t || el.getAttribute('title') || el.getAttribute('name') || el.id || el.type;
      }
      return el.value || el.getAttribute('title') || el.getAttribute('name') || '';
    }
    if (el.tagName === 'SELECT') return (el.getAttribute('name') || el.id || 'dropdown');
    let t = '';
    if (el.childElementCount < 40) t = el.innerText || el.textContent || '';
    else t = (el.textContent || '').slice(0, 200);
    if (t.trim()) return t;
    const img = el.querySelector && el.querySelector('img[alt],svg[aria-label],[title]');
    if (img) return img.getAttribute('alt') || img.getAttribute('aria-label') || img.getAttribute('title') || '';
    return el.getAttribute('title') || el.getAttribute('data-testid') || el.getAttribute('data-test') || el.getAttribute('name') || el.id || '';
  }
  // Buttons with only an icon: use the tooltip, then the icon's name (fa-paper-plane -> "Paper plane").
  function tipOf(el) {
    const attrs = ['data-tooltip', 'data-tip', 'data-original-title', 'data-bs-original-title', 'data-title', 'aria-description', 'data-label'];
    for (const n of [el].concat(Array.from(el.querySelectorAll ? el.querySelectorAll('[title],[data-tooltip],[data-original-title],[data-bs-original-title]') : []).slice(0, 4))) {
      for (const a of attrs) { const v = n.getAttribute && n.getAttribute(a); if (v && v.trim()) return v; }
      const t = n.getAttribute && n.getAttribute('title'); if (t && t.trim()) return t;
    }
    const d = el.getAttribute && el.getAttribute('aria-describedby');
    if (d) { const t = d.split(/\s+/).map(id => { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' '); if (t.trim()) return t; }
    return '';
  }
  const ICON_SKIP = /^(fa|fas|far|fal|fad|fab|fa-solid|fa-regular|fa-light|fa-duotone|fa-brands|fa-fw|fa-lg|fa-sm|fa-xs|fa-[0-9]x|bi|icon|icons|svg-inline--fa|material-icons|material-symbols-outlined|glyphicon|mdi|ti|feather|lucide)$/i;
  function iconOf(el) {
    const ic = el.querySelector && el.querySelector('svg,i,[class*="icon"],[class*="fa-"],[data-icon]');
    if (!ic) return '';
    const di = ic.getAttribute('data-icon'); if (di) return di;
    const st = ic.querySelector && ic.querySelector('title'); if (st && st.textContent.trim()) return st.textContent;
    const use = ic.querySelector && ic.querySelector('use'); const href = use && (use.getAttribute('href') || use.getAttribute('xlink:href'));
    if (href) return href.replace(/^.*#/, '');
    const lig = (ic.tagName === 'I' || ic.tagName === 'SPAN') && /material/i.test(ic.className) ? ic.textContent : ''; if (lig && lig.trim()) return lig;
    const cls = (typeof ic.className === 'string' ? ic.className : (ic.getAttribute('class') || '')).split(/\s+/)
      .filter(c => c && !ICON_SKIP.test(c) && /^(fa-|bi-|icon-|mdi-|ti-|lucide-|glyphicon-)/i.test(c));
    return cls.length ? cls[0].replace(/^(fa|bi|icon|mdi|ti|lucide|glyphicon)-/i, '') : '';
  }
  const pretty = s => { s = String(s || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };
  // The pop-up (modal) a click happened in, by its title, so "Update" reads as "Edit order: Update".
  const MODAL_SEL = '[role=dialog],[role=alertdialog],dialog,.modal,.modal-dialog,.ReactModal__Content,[aria-modal=true]';
  function modalTitle(m) {
    let t = m.getAttribute('aria-label') || '';
    if (!t && m.getAttribute('aria-labelledby')) t = m.getAttribute('aria-labelledby').split(/\s+/).map(id => { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' ');
    if (!t.trim()) { const h = m.querySelector('.modal-title,[class*="title" i],h1,h2,h3,h4,h5,header'); t = h ? (h.innerText || h.textContent || '') : ''; }
    t = clean(t, 50);
    return t || 'Pop-up';
  }
  function modalOf(el) {
    const m = el.closest && el.closest(MODAL_SEL);
    return m ? modalTitle(m) : '';
  }
  const visibleModals = () => Array.from(document.querySelectorAll(MODAL_SEL)).filter(m => m.getClientRects().length && getComputedStyle(m).visibility !== 'hidden');
  function kindOf(el) {
    const role = el.getAttribute('role');
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'input') return (el.type || 'input');
    if (tag === 'tr') return 'row';
    if (tag === 'li') return 'list item';
    return tag;
  }
  function describe(target) {
    let el = target && target.closest ? target.closest(ACTIONABLE) : null;
    if (!el) el = target && target.nodeType === 1 ? target : (target && target.parentElement);
    if (!el || !el.tagName) return null;
    let label = clean(textOf(el), 80);
    if (!label) { const tip = tipOf(el); if (tip) label = clean(tip, 80); }
    if (!label) { const ic = iconOf(el); if (ic) label = clean(pretty(ic) + ' icon', 80); }
    if (!label) {
      const cls = (typeof el.className === 'string' ? el.className : '').split(/\s+/).filter(Boolean).slice(0, 2).join('.');
      label = '<' + el.tagName.toLowerCase() + (cls ? '.' + cls : '') + '>';
    }
    let navHref = null;
    const a = el.closest('a[href]');
    if (a) {
      const href = a.getAttribute('href') || '';
      if (href && href[0] !== '#' && !/^javascript:/i.test(href)) navHref = a.href;
    }
    const role = el.getAttribute('role');
    if (role === 'option' || role === 'menuitemradio') {
      const box = el.closest('[role=listbox],[role=menu],[role=radiogroup]');
      let boxLabel = box ? box.getAttribute('aria-label') : '';
      if (box && !boxLabel && box.getAttribute('aria-labelledby')) {
        boxLabel = box.getAttribute('aria-labelledby').split(/\s+/).map(id => { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' ');
      }
      if (boxLabel && boxLabel.trim()) return { el: el, label: clean('Select ' + boxLabel, 80), kind: 'select', navHref: navHref };
    }
    const modal = modalOf(el);
    if (modal) label = clean(modal + ': ' + label, 100);
    return { el: el, label: label, kind: kindOf(el), navHref: navHref };
  }

  // ---------- pastes ----------
  // Records that you pasted and how many items, never what you pasted.
  function fieldLabel(el) {
    const aria = el.getAttribute && el.getAttribute('aria-label');
    if (aria) return aria;
    const lab = (el.labels && el.labels[0]) || (el.closest && el.closest('label'));
    if (lab && (lab.innerText || lab.textContent || '').trim()) return lab.innerText || lab.textContent;
    return el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || el.id || 'text box';
  }
  // "123, 456" or one per line -> 2 items. Space separated only when every piece looks like an ID.
  function countItems(text) {
    text = String(text || '').trim();
    if (!text) return 0;
    let parts = text.split(/[\r\n,;\t]+/).map(s => s.trim()).filter(Boolean);
    if (parts.length === 1) {
      const words = text.split(/\s+/).filter(Boolean);
      if (words.length > 1 && words.every(w => /\d/.test(w) && /^[\w#.-]+$/.test(w))) parts = words;
    }
    return parts.length;
  }
  function onPaste(e) {
    if (!e.isTrusted || settings.paused) return;
    if (ownedElsewhere(e.target)) return;
    const t = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement;
    const field = t && t.closest ? t.closest(TYPING) : null;
    if (!field) return; // only pastes into text boxes
    markActive();
    let items = 0;
    try { items = countItems((e.clipboardData || window.clipboardData).getData('text')); } catch (err) { /* no clipboard text */ }
    startObservation({ label: 'Paste into ' + clean(fieldLabel(field), 60), kind: 'paste', navHref: null, items: items }, 'paste', field.ownerDocument);
  }

  // ---------- dropdown choices ----------
  // Records "Select Site type" as the action. Which option you picked is not recorded.
  function onSelect(sel) {
    startObservation({ label: clean('Select ' + fieldLabel(sel), 80), kind: 'select', navHref: null }, 'select', sel.ownerDocument);
  }

  function startObservation(info, source, doc) {
    if (active) finish(false);
    const now = Date.now();
    // rage click: 3+ clicks on the same thing within a second
    recent.push({ t: now, l: info.label });
    while (recent.length && now - recent[0].t > 1000) recent.shift();
    const rage = recent.filter(function (r) { return r.l === info.label; }).length >= 3;

    const obs = {
      id: now + '-' + (++seq) + '-' + Math.random().toString(36).slice(2, 7),
      t: now, h: L().hostname, p: pagePath(), l: info.label, k: info.kind, s: source, r: rage,
      href0: L().href, n: 0, w: 0, x: '', xw: '', dom: 0, nav: false, navHref: info.navHref, c: info.items,
      modals0: /^</.test(info.label) ? visibleModals() : null,
      mo: null, timer: null
    };
    try {
      obs.mo = new MutationObserver(function (list) {
        for (const m of list) {
          if (m.type === 'characterData' || m.type === 'attributes') { obs.dom++; continue; }
          for (const n of m.addedNodes) if (n.nodeType === 1 && !/^(SCRIPT|STYLE|LINK|META|NOSCRIPT)$/.test(n.nodeName)) obs.dom++;
          for (const n of m.removedNodes) if (n.nodeType === 1 && !/^(SCRIPT|STYLE|LINK|META|NOSCRIPT)$/.test(n.nodeName)) obs.dom++;
        }
      });
      obs.mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['aria-checked', 'aria-selected', 'aria-expanded', 'aria-pressed', 'checked', 'selected', 'open'] });
      if (doc && doc !== document && doc.documentElement) obs.mo.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) { /* ignore */ }
    obs.timer = setTimeout(function () { finish(false); }, Math.max(300, settings.windowMs || 1500));
    active = obs;
    send({ type: 'pending', ev: toEvent(obs, 'navigate') });
  }

  function outcomeOf(obs, unloading) {
    if (unloading) return 'navigate';
    if (obs.nav || L().href !== obs.href0) return 'navigate';
    if (obs.w > 0) return 'save';
    if (obs.n > 0) return 'load';
    if (obs.dom > 0) return 'ui';
    if (obs.s === 'paste' || obs.k === 'select') return 'ui'; // the value changed even if nothing else did
    return 'dead';
  }
  function toEvent(obs, outcome) {
    return { id: obs.id, t: obs.t, h: obs.h, p: obs.p, l: obs.l, k: obs.k, o: outcome, n: obs.n, w: obs.w, x: obs.xw || obs.x, r: obs.r || undefined, s: obs.s, c: obs.c || undefined };
  }
  function finish(unloading) {
    const obs = active;
    if (!obs) return;
    active = null;
    clearTimeout(obs.timer);
    try { obs.mo && obs.mo.disconnect(); } catch (e) { /* ignore */ }
    // A button with no name that opened a pop-up is named after it: "Open Send Tickets".
    if (obs.modals0 && !unloading) { try { const opened = visibleModals().filter(m => obs.modals0.indexOf(m) === -1 && !m.closest('[hidden]')); if (opened.length) obs.l = clean('Open ' + modalTitle(opened[opened.length - 1]), 80); } catch (e) { /* ignore */ } }
    send({ type: 'resolve', ev: toEvent(obs, outcomeOf(obs, unloading)) });
  }
  function send(msg) {
    try { chrome.runtime.sendMessage(msg).catch(function () {}); } catch (e) { /* extension reloaded */ }
  }

  document.addEventListener('__at_net', function (e) {
    if (!active) return;
    let d; try { d = JSON.parse(e.detail); } catch (err) { return; }
    const u = d.u || '';
    if (NOISE.test(u)) return;
    const extra = settings.ignorePatterns || [];
    for (const p of extra) if (p && u.indexOf(p) !== -1) return;
    active.n++;
    const isWrite = !/^(GET|HEAD|OPTIONS|WS)$/.test(d.m);
    if (isWrite) { active.w++; if (!active.xw) active.xw = requestLabel(d.m, u); }
    else if (!active.x) active.x = requestLabel(d.m, u);
  });
  document.addEventListener('__at_nav', function () {
    if (active && L().href !== active.href0) active.nav = true;
    if (document.visibilityState === 'visible') markActive(); // in-app page change counts as a page load
    recordView();
  });
  window.addEventListener('popstate', function () { if (active) active.nav = true; recordView(); });
  window.addEventListener('hashchange', function () { if (active) active.nav = true; recordView(); });
  window.addEventListener('pagehide', function () { if (active) finish(true); });

  // A click inside a real page loaded in an iframe is handled by that frame's own copy.
  function ownedElsewhere(node) {
    const d = node && node.ownerDocument;
    return !!(d && d !== document && d.defaultView && d.defaultView.frameElement && isRealFrame(d.defaultView.frameElement));
  }
  function isRealFrame(frame) {
    if (frame.hasAttribute('srcdoc')) return false;
    const src = (frame.getAttribute('src') || '').trim();
    return !!src && !/^(about:|javascript:)/i.test(src);
  }

  function onClick(e) {
    if (!e.isTrusted || settings.paused) return;
    if (ownedElsewhere(e.target)) return;
    markActive();
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    if (!target || target.nodeType !== 1) return;
    if (target.closest && target.closest(TYPING)) return; // focusing a text field is not an action
    if (target.closest && target.closest('select')) return; // the choice is recorded when you pick an option
    const info = describe(target);
    if (!info) return;
    startObservation(info, 'click', target.ownerDocument);
  }

  // Pressing Enter to submit a form counts as an action too.
  function onSubmit(e) {
    if (!e.isTrusted || settings.paused) return;
    if (ownedElsewhere(e.target)) return;
    markActive();
    if (active && Date.now() - active.t < 400) return; // already tracking the click that submitted it
    const form = e.target;
    const btn = form.querySelector && form.querySelector('[type=submit],button:not([type])');
    const label = clean(form.getAttribute('aria-label') || (btn && textOf(btn)) || form.getAttribute('name') || form.id || 'Form', 80);
    startObservation({ label: label, kind: 'form (Enter)', navHref: null }, 'enter');
  }

  // Listen on this page, and on blank frames the app builds inside it (some modals and editors).
  function attach(win, doc) {
    (win === window ? win : doc).addEventListener('click', onClick, true);
    doc.addEventListener('submit', onSubmit, true);
    doc.addEventListener('focusin', onFocusOrChange, true);
    doc.addEventListener('change', onFocusOrChange, true);
    doc.addEventListener('paste', onPaste, true);
  }
  attach(window, document);
  function tryFrame(frame) {
    if (isRealFrame(frame)) return; // real pages get their own copy of this script
    try {
      const w = frame.contentWindow, d = frame.contentDocument;
      if (w && d) attach(w, d); // adding the same listener twice is a no op, so re-attaching after a rewrite is safe
    } catch (err) { /* cross origin frame: not ours to watch */ }
  }
  function scanFrames(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.tagName === 'IFRAME') { tryFrame(root); root.addEventListener('load', function () { tryFrame(root); }); }
    root.querySelectorAll('iframe').forEach(function (f) { tryFrame(f); f.addEventListener('load', function () { tryFrame(f); }); });
  }
  try {
    new MutationObserver(function (list) {
      for (const m of list) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'IFRAME' || (n.firstElementChild && n.getElementsByTagName('iframe').length)) scanFrames(n); // skip the many updates with no frames in them
      }
    }).observe(document, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', function () { scanFrames(document.documentElement); });
  } catch (err) { /* ignore */ }
})();
