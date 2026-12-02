/* global chrome, importScripts, AT */
importScripts('shared.js');

const SCRIPT_IDS = ['at-hook', 'at-content'];
const pending = new Map();
let buffer = [];
let minuteBuf = [];
let flushTimer = null;
let writeChain = Promise.resolve();

// ---------- content script registration ----------
// Several events (install, startup, permission changes, the popup) can ask for a re-sync at
// the same moment. Run them one at a time so two calls never register 'at-hook' twice.
let syncChain = Promise.resolve();
function syncScripts() {
  const run = syncChain.then(doSyncScripts, doSyncScripts);
  syncChain = run.catch(() => {});
  return run;
}

async function doSyncScripts() {
  const settings = await AT.getSettings();
  // Only keep sites we still have permission for.
  const granted = [];
  for (const site of settings.sites) {
    try { if (await chrome.permissions.contains({ origins: [AT.siteToPattern(site)] })) granted.push(site); } catch (e) { /* bad pattern */ }
  }
  if (granted.length !== settings.sites.length) await AT.saveSettings({ sites: granted });

  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPT_IDS });
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map(s => s.id) });
  } catch (e) { /* none registered */ }

  if (!granted.length) return;
  const matches = granted.map(AT.siteToPattern);
  // allFrames: also watch modals and panels that load inside iframes on the tracked site.
  // (Blank frames the app builds itself are watched by the parent page's copy.)
  const specs = [
    { id: 'at-hook', matches, js: ['hook.js'], runAt: 'document_start', world: 'MAIN', allFrames: true, persistAcrossSessions: true },
    { id: 'at-content', matches, js: ['content.js'], runAt: 'document_start', allFrames: true, persistAcrossSessions: true }
  ];
  try {
    await chrome.scripting.registerContentScripts(specs);
  } catch (e) {
    // Already registered (e.g. left over from before an update): update them in place instead.
    if (/duplicate script id/i.test(String(e && e.message || e))) {
      const have = (await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPT_IDS })).map(x => x.id);
      const upd = specs.filter(x => have.includes(x.id)), add = specs.filter(x => !have.includes(x.id));
      if (upd.length) await chrome.scripting.updateContentScripts(upd);
      if (add.length) await chrome.scripting.registerContentScripts(add);
    } else {
      throw e;
    }
  }
}

async function injectIntoTab(tabId) {
  for (const allFrames of [true, false]) {
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames }, files: ['hook.js'], world: 'MAIN' });
      await chrome.scripting.executeScript({ target: { tabId, allFrames }, files: ['content.js'] });
      return;
    } catch (e) { /* try top frame only */ }
  }
}

// After an update or reload, tabs that were already open lose their connection.
// Reconnect every open tab on a tracked site so nothing is missed.
async function reconnectOpenTabs() {
  const settings = await AT.getSettings();
  for (const site of settings.sites) {
    try {
      const tabs = await chrome.tabs.query({ url: AT.siteToPattern(site) });
      for (const t of tabs) await injectIntoTab(t.id);
    } catch (e) { /* ignore */ }
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await syncScripts(); await reconnectOpenTabs(); prune();
  // clean up troubleshooting data left over from 1.3.0
  const { dayIndex = [] } = await chrome.storage.local.get('dayIndex');
  chrome.storage.local.remove(dayIndex.map(k => 'tw:' + k).concat('lastAppUse'));
});
chrome.runtime.onStartup.addListener(() => { syncScripts().catch(() => {}); prune(); });
chrome.permissions.onRemoved.addListener(() => { syncScripts().catch(() => {}); });

// When the user grants a site (from the popup or dashboard), start tracking it right away,
// including tabs that are already open. Handled here because the popup can close
// while Chrome's permission prompt is showing.
chrome.permissions.onAdded.addListener(async perms => {
  const hosts = (perms.origins || [])
    .map(o => (o.match(/^\*:\/\/([^/]+)\/\*$/) || [])[1])
    .filter(Boolean);
  if (!hosts.length) return;
  const settings = await AT.getSettings();
  const sites = Array.from(new Set(settings.sites.concat(hosts)));
  await AT.saveSettings({ sites });
  await syncScripts();
  for (const h of hosts) {
    try {
      const tabs = await chrome.tabs.query({ url: AT.siteToPattern(h) });
      for (const t of tabs) await injectIntoTab(t.id);
    } catch (e) { /* ignore */ }
  }
});

// ---------- settings to the tracked pages ----------
// Pages get settings by message, not by watching storage (see content.js).
async function broadcastSettings() {
  const settings = await AT.getSettings();
  for (const site of settings.sites) {
    try {
      const tabs = await chrome.tabs.query({ url: AT.siteToPattern(site) });
      for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'atSettings', settings }).catch(() => {});
    } catch (e) { /* ignore */ }
  }
}

// ---------- event storage ----------
function record(ev) {
  if (!ev || !ev.t) return;
  delete ev.href0;
  buffer.push(ev);
  if (buffer.length >= 50) flush();
  else if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
}

const FLUSH_MS = 2500; // save in fewer, bigger batches: each save rewrites the day's list
let viewBuf = [];
function recordView(x) {
  if (!x || !x.t || !x.h) return;
  viewBuf.push({ t: x.t, h: x.h, p: x.p || '/' });
  if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
}

function recordMinute(x) {
  if (!x || !x.m || !x.h) return;
  minuteBuf.push({ m: x.m, h: x.h, p: x.p || '/' });
  if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
}

function flush() {
  clearTimeout(flushTimer); flushTimer = null;
  const batch = buffer; buffer = [];
  const mins = minuteBuf; minuteBuf = [];
  const views = viewBuf; viewBuf = [];
  if (!batch.length && !mins.length && !views.length) return writeChain;
  writeChain = writeChain.then(async () => {
    const byDay = {};
    for (const e of batch) (byDay[AT.dayKey(e.t)] = byDay[AT.dayKey(e.t)] || []).push(e);
    const minDay = {};
    for (const x of mins) (minDay[AT.dayKey(x.m * 60000)] = minDay[AT.dayKey(x.m * 60000)] || []).push(x);
    const viewDay = {};
    for (const v of views) (viewDay[AT.dayKey(v.t)] = viewDay[AT.dayKey(v.t)] || []).push(v);
    const keys = Object.keys(byDay);
    const mKeys = Object.keys(minDay);
    const vKeys = Object.keys(viewDay);
    const cur = await chrome.storage.local.get(keys.map(k => 'ev:' + k).concat(mKeys.map(k => 'tm:' + k), vKeys.map(k => 'pv:' + k), 'dayIndex'));
    const index = new Set(cur.dayIndex || []);
    const out = {};
    for (const k of keys) {
      const map = new Map((cur['ev:' + k] || []).map(e => [e.id, e]));
      for (const e of byDay[k]) { const old = map.get(e.id); if (!old || (old.fb && !e.fb)) map.set(e.id, e); }
      out['ev:' + k] = Array.from(map.values()).sort((a, b) => a.t - b.t);
      index.add(k);
    }
    // Active minutes: one entry per site per minute, even across several tabs.
    for (const k of mKeys) {
      const obj = cur['tm:' + k] || {};
      for (const x of minDay[k]) { const key = x.h + '|' + x.m; if (!obj[key]) obj[key] = x.p; }
      out['tm:' + k] = obj;
      index.add(k);
    }
    // Page views: kept apart from clicks so they never count as actions.
    for (const k of vKeys) {
      out['pv:' + k] = (cur['pv:' + k] || []).concat(viewDay[k]).sort((a, b) => a.t - b.t);
      index.add(k);
    }
    out.dayIndex = Array.from(index).sort();
    await chrome.storage.local.set(out);
  }).catch(err => console.warn('Action Tracker write failed', err));
  return writeChain;
}

// Merge the checker's activity file (read by the dashboard) into storage.
// Its clicks go to 'ec:' and its minutes to 'tc:', never mixed with yours.
function importChecker(lines) {
  writeChain = writeChain.then(async () => {
    const evDay = {}, minDay = {};
    const byId = new Map();
    for (const o of lines) {
      if (o && o.type === 'event' && o.ev && o.ev.t && o.ev.id) {
        const prev = byId.get(o.ev.id);
        if (!prev || !o.ev.fb || prev.fb) byId.set(o.ev.id, Object.assign({}, o.ev, { src: 'checker' }));
      }
    }
    for (const e of byId.values()) { const k = AT.dayKey(e.t); (evDay[k] = evDay[k] || []).push(e); }
    for (const o of lines) {
      if (o && o.type === 'event') {
        continue;
      } else if (o && o.type === 'minute' && o.h && o.m) {
        const k = AT.dayKey(o.m * 60000); (minDay[k] = minDay[k] || []).push(o);
      }
    }
    const eKeys = Object.keys(evDay), mKeys = Object.keys(minDay);
    const cur = await chrome.storage.local.get(eKeys.map(k => 'ec:' + k).concat(mKeys.map(k => 'tc:' + k), 'dayIndex'));
    const index = new Set(cur.dayIndex || []);
    const out = {};
    let added = 0;
    for (const k of eKeys) {
      const map = new Map((cur['ec:' + k] || []).map(e => [e.id, e]));
      for (const e of evDay[k]) { if (!map.has(e.id)) added++; map.set(e.id, e); }
      out['ec:' + k] = Array.from(map.values()).sort((a, b) => a.t - b.t); index.add(k);
    }
    for (const k of mKeys) {
      const obj = cur['tc:' + k] || {};
      for (const x of minDay[k]) { const key = x.h + '|' + x.m; if (!obj[key]) obj[key] = x.p || '/'; }
      out['tc:' + k] = obj; index.add(k);
    }
    out.dayIndex = Array.from(index).sort();
    await chrome.storage.local.set(out);
    return { added };
  });
  const result = writeChain;
  writeChain = writeChain.catch(err => console.warn('Action Tracker checker import failed', err));
  return result;
}

async function prune() {
  const settings = await AT.getSettings();
  const { dayIndex = [] } = await chrome.storage.local.get('dayIndex');
  const cutoff = AT.dayKey(Date.now() - settings.retentionDays * 86400000);
  const old = dayIndex.filter(k => k < cutoff);
  if (!old.length) return;
  await chrome.storage.local.remove(['ev:', 'tm:', 'tw:', 'ec:', 'tc:', 'pv:'].flatMap(p => old.map(k => p + k)));
  await chrome.storage.local.set({ dayIndex: dayIndex.filter(k => k >= cutoff) });
}

// If a click caused a full page load, the page may unload before it reports back.
// We keep a provisional copy and record it as a navigation if the tab moved on.
function fallback(id) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  chrome.tabs.get(p.tabId).then(tab => {
    if (tab && tab.url && tab.url !== p.url) record(Object.assign({}, p.ev, { o: 'navigate', fb: true }));
  }).catch(() => { /* tab closed: drop */ });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  if (msg.type === 'pending' && sender.tab) {
    const timer = setTimeout(() => fallback(msg.ev.id), 6000);
    pending.set(msg.ev.id, { ev: msg.ev, tabId: sender.tab.id, url: sender.tab.url, timer });
  } else if (msg.type === 'resolve') {
    const p = pending.get(msg.ev.id);
    if (p) { clearTimeout(p.timer); pending.delete(msg.ev.id); }
    record(msg.ev);
  } else if (msg.type === 'importChecker') {
    importChecker(msg.lines || []).then(r => sendResponse(r)).catch(err => sendResponse({ error: String(err) }));
    return true;
  } else if (msg.type === 'minute') {
    recordMinute(msg);
  } else if (msg.type === 'pageview') {
    recordView(msg);
  } else if (msg.type === 'sitesChanged') {
    syncScripts().then(async () => {
      if (msg.injectTabId) await injectIntoTab(msg.injectTabId);
      sendResponse({ ok: true });
    }).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  } else if (msg.type === 'settingsChanged') {
    broadcastSettings();
  } else if (msg.type === 'flush') {
    flush().then(() => sendResponse({ ok: true }));
    return true;
  } else if (msg.type === 'prune') {
    prune().then(() => sendResponse({ ok: true }));
    return true;
  }
});
