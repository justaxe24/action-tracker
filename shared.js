// Shared helpers used by the background worker, popup and dashboard.
/* global chrome */
var AT = (function () {
  const DEFAULT_SETTINGS = {
    sites: [],            // hostnames, e.g. "app.example.com" or "*.example.com"
    paused: false,
    windowMs: 1500,       // how long after a click we watch for a result
    countUiChanges: true, // count clicks that only changed the page (menus, tabs, modals)
    maskNumbers: true,    // replace digits in labels with #
    retentionDays: 365,
    defaultRange: 1,      // days the dashboard opens with: 1 = Today
    ignorePatterns: [],   // extra request URL substrings to ignore (polling, telemetry)
    // Page areas, checked top to bottom. A page belongs to the first area whose text appears in its link.
    areas: [{ name: 'B2B', match: '/b2b' }, { name: 'POS', match: '/pos' }, { name: 'Sync', match: '/sync' }]
  };

  const OUTCOMES = {
    save:     { label: 'Saved',      desc: 'Sent data to the server (POST, PUT, PATCH, DELETE)' },
    load:     { label: 'Loaded',     desc: 'Fetched data from the server' },
    navigate: { label: 'Navigated',  desc: 'Moved to a different page or view' },
    ui:       { label: 'UI change',  desc: 'Changed the page without a server call (menus, tabs, modals)' },
    dead:     { label: 'Dead click', desc: 'Nothing happened' }
  };
  const ACTION_OUTCOMES = ['save', 'load', 'navigate', 'ui'];

  function pad(n) { return String(n).padStart(2, '0'); }
  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function daysBack(n) {
    // returns list of day keys, oldest first, ending today
    const out = [];
    const now = new Date();
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12);
      out.push(dayKey(d.getTime()));
    }
    return out;
  }

  async function getSettings() {
    const { settings } = await chrome.storage.local.get('settings');
    return Object.assign({}, DEFAULT_SETTINGS, settings || {});
  }
  async function saveSettings(patch) {
    const cur = await getSettings();
    const next = Object.assign(cur, patch);
    await chrome.storage.local.set({ settings: next });
    // tell the tracked pages (the background passes it on); harmless if nobody is listening
    try { chrome.runtime.sendMessage({ type: 'settingsChanged' }).catch(function () {}); } catch (e) { /* ignore */ }
    return next;
  }

  function siteToPattern(site) {
    return '*://' + site + '/*';
  }
  function hostMatches(site, host) {
    if (site.startsWith('*.')) {
      const base = site.slice(2);
      return host === base || host.endsWith('.' + base);
    }
    return host === site;
  }
  function cleanSite(input) {
    let s = String(input || '').trim().toLowerCase();
    s = s.replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
    if (!/^(\*\.)?[a-z0-9.-]+$/.test(s) || !s.includes('.') && s !== 'localhost') return null;
    return s;
  }

  // prefix 'ev:' = your clicks, 'ec:' = the checker's clicks
  async function loadDays(keys, prefix) {
    prefix = prefix || 'ev:';
    const res = await chrome.storage.local.get(keys.map(k => prefix + k));
    const out = [];
    for (const k of keys) {
      const arr = res[prefix + k];
      if (arr) for (const e of arr) out.push(e);
    }
    return out;
  }

  // Active minutes for the given days: [{ h: host, m: minute number, p: page }]
  // Active minutes, counted like Pendo. prefix 'tm:' = you, 'tc:' = the checker
  async function loadMinutes(keys, prefix) {
    prefix = prefix || 'tm:';
    const res = await chrome.storage.local.get(keys.map(k => prefix + k));
    const out = [];
    for (const k of keys) {
      const obj = res[prefix + k];
      if (!obj) continue;
      for (const key in obj) {
        const i = key.lastIndexOf('|');
        out.push({ h: key.slice(0, i), m: Number(key.slice(i + 1)), p: obj[key] });
      }
    }
    return out;
  }

  // 45 -> "45m", 135 -> "2h 15m", 120 -> "2h 0m"
  function fmtDur(mins) {
    mins = Math.round(mins || 0);
    if (mins < 60) return mins + 'm';
    return Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm';
  }

  function minutesCSV(mins) {
    const rows = ['date,minute_start,site,page,area,source'];
    mins.slice().sort((a, b) => a.m - b.m).forEach(x => {
      const d = new Date(x.m * 60000);
      rows.push([dayKey(d.getTime()), pad(d.getHours()) + ':' + pad(d.getMinutes()), x.h, x.p, x.a || '', x.src || 'you'].map(csvCell).join(','));
    });
    return rows.join('\n');
  }

  // A link segment that is a record ID rather than a page name: 48213, a UUID, PU_DY8P5W...
  function isIdSegment(seg) {
    if (!seg) return false;
    if (/^\d+$/.test(seg)) return true;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return true;
    if (/^[0-9a-f]{12,}$/i.test(seg)) return true;
    if (seg.length >= 16 && /\d/.test(seg) && /^[\w-]+$/.test(seg)) return true;
    if (seg.length >= 5 && /\d/.test(seg) && /[A-Z]/.test(seg) && /^[\w-]+$/.test(seg)) return true; // PU_DY8P5W
    return false;
  }
  // Clean up page names so the same page always groups together (also fixes older records).
  function normPage(p) {
    p = String(p || '/');
    const i = p.indexOf('#');
    const fix = part => { let out = part.split('/').map(seg => isIdSegment(seg) ? ':id' : seg).join('/'); if (out.length > 1) out = out.replace(/\/+$/, ''); return out || '/'; };
    return i === -1 ? fix(p) : fix(p.slice(0, i)) + '#' + fix(p.slice(i + 1));
  }
  function areaOf(p, areas) {
    for (const a of areas || []) {
      const m = String(a.match || '').trim().replace(/\/+$/, '');
      if (!m) continue;
      if (p === m || p.endsWith(m) || p.indexOf(m + '/') !== -1 || p.indexOf(m + '#') !== -1) return a.name;
    }
    return 'Other';
  }

  function isAction(e, settings) {
    if (e.o === 'dead') return false;
    if (e.o === 'ui' && settings && !settings.countUiChanges) return false;
    return true;
  }

  function csvCell(v) {
    if (v === undefined || v === null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(events) {
    const head = ['timestamp', 'date', 'hour', 'site', 'page', 'action_label', 'element', 'outcome', 'request', 'requests', 'writes', 'rage_click', 'trigger', 'items_pasted', 'area', 'source'];
    const rows = [head.join(',')];
    for (const e of events) {
      const d = new Date(e.t);
      rows.push([
        d.toISOString(), dayKey(e.t), d.getHours(), e.h, e.p, e.l, e.k, e.o, e.x || '', e.n || 0, e.w || 0, e.r ? 1 : 0, e.s || 'click', e.c || '', e.a || '', e.src || 'you'
      ].map(csvCell).join(','));
    }
    return rows.join('\n');
  }

  return { DEFAULT_SETTINGS, OUTCOMES, ACTION_OUTCOMES, dayKey, daysBack, getSettings, saveSettings, siteToPattern, hostMatches, cleanSite, loadDays, loadMinutes, isIdSegment, normPage, areaOf, fmtDur, minutesCSV, isAction, toCSV };
})();
