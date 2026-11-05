/* global chrome, AT */
(async function () {
  const $ = id => document.getElementById(id);
  let settings = await AT.getSettings();
  let tab = null;
  let host = null;

  $('enabled').checked = !settings.paused;
  $('enabled').addEventListener('change', async e => {
    settings = await AT.saveSettings({ paused: !e.target.checked });
    renderSite();
  });
  $('openDash').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') }));

  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const u = new URL(tab.url);
    if (/^https?:$/.test(u.protocol)) host = u.hostname;
  } catch (e) { /* no url */ }

  function trackedSiteFor(h) {
    return settings.sites.find(s => AT.hostMatches(s, h)) || null;
  }

  function renderSite() {
    const btn = $('toggleSite');
    const pill = $('status');
    if (!host) {
      $('host').textContent = 'This page';
      pill.className = 'pill off'; $('statusText').textContent = "Can't track this page";
      btn.hidden = true;
      return;
    }
    $('host').textContent = host;
    const site = trackedSiteFor(host);
    btn.hidden = false;
    if (site) {
      pill.className = settings.paused ? 'pill off' : 'pill on';
      $('statusText').textContent = settings.paused ? 'Paused' : 'Tracking' + (site.startsWith('*.') ? ' (' + site + ')' : '');
      btn.textContent = 'Stop tracking';
      btn.className = 'btn';
    } else {
      pill.className = 'pill off'; $('statusText').textContent = 'Not tracked';
      btn.textContent = 'Track this site';
      btn.className = 'btn primary';
    }
  }

  $('toggleSite').addEventListener('click', async () => {
    const site = trackedSiteFor(host);
    if (site) {
      settings = await AT.saveSettings({ sites: settings.sites.filter(s => s !== site) });
      try { await chrome.permissions.remove({ origins: [AT.siteToPattern(site)] }); } catch (e) { /* ignore */ }
      await chrome.runtime.sendMessage({ type: 'sitesChanged' });
    } else {
      // Must be called directly from the click so Chrome shows its permission prompt.
      // The background worker adds the site and starts tracking when the grant lands.
      let ok = false;
      try { ok = await chrome.permissions.request({ origins: [AT.siteToPattern(host)] }); }
      catch (err) { showError('Could not request access: ' + (err.message || err)); return; }
      if (!ok) { showError('Chrome access was not granted, so this site is not tracked.'); return; }
    }
    renderSite();
  });

  chrome.storage.onChanged.addListener(ch => {
    if (ch.settings && ch.settings.newValue) { settings = Object.assign({}, AT.DEFAULT_SETTINGS, ch.settings.newValue); renderSite(); }
  });

  function showError(msg) {
    let n = $('popupErr');
    if (!n) { n = document.createElement('div'); n.id = 'popupErr'; n.style.cssText = 'color:var(--critical);font-size:12px;margin:-4px 0 10px'; $('toggleSite').closest('.card').after(n); }
    n.textContent = msg;
  }

  renderSite();

  // ---------- today's stats ----------
  await chrome.runtime.sendMessage({ type: 'flush' }).catch(() => {});
  const [yKey, tKey] = AT.daysBack(2);
  const events = await AT.loadDays([tKey]);
  const yesterday = await AT.loadDays([yKey]);
  const acts = events.filter(e => AT.isAction(e, settings));
  const dead = events.filter(e => e.o === 'dead').length;

  $('todayCount').textContent = acts.length.toLocaleString();
  const yActs = yesterday.filter(e => AT.isAction(e, settings)).length;
  if (yActs) {
    const diff = acts.length - yActs;
    $('todayDelta').textContent = (diff >= 0 ? '+' : '') + diff.toLocaleString() + ' vs yesterday';
  }

  const counts = {};
  for (const e of acts) counts[e.o] = (counts[e.o] || 0) + 1;
  const bar = $('todayBar'), legend = $('todayLegend');
  for (const o of AT.ACTION_OUTCOMES) {
    if (o === 'ui' && !settings.countUiChanges) continue;
    const c = counts[o] || 0;
    if (c) {
      const seg = document.createElement('div');
      seg.className = 'o-' + o; seg.style.flex = String(c);
      bar.appendChild(seg);
    }
    const item = document.createElement('span');
    const sw = document.createElement('i'); sw.className = 'swatch o-' + o;
    item.append(sw, document.createTextNode(AT.OUTCOMES[o].label + ' ' + c));
    legend.appendChild(item);
  }

  $('kSaves').textContent = (counts.save || 0).toLocaleString();
  $('kTime').textContent = AT.fmtDur((await AT.loadMinutes([tKey])).length);
  $('kDead').textContent = events.length ? Math.round(dead / events.length * 100) + '%' : '0%';
  const hours = new Array(24).fill(0);
  for (const e of acts) hours[new Date(e.t).getHours()]++;
  const maxH = Math.max(...hours);
  if (maxH > 0) {
    const h = hours.indexOf(maxH);
    const fmt = x => (x % 12 || 12) + (x < 12 ? 'a' : 'p');
    $('kHour').textContent = fmt(h) + ' to ' + fmt((h + 1) % 24);
  }

  const groups = new Map();
  for (const e of acts) {
    const k = e.l + '\u0000' + e.h;
    const g = groups.get(k) || { l: e.l, h: e.h, c: 0 };
    g.c++; groups.set(k, g);
  }
  const top = Array.from(groups.values()).sort((a, b) => b.c - a.c).slice(0, 5);
  const list = $('topList');
  if (!top.length) {
    const li = document.createElement('li'); li.className = 'empty';
    li.textContent = settings.sites.length ? 'No actions yet today.' : 'Open a site you use and click "Track this site".';
    list.appendChild(li);
  }
  for (const g of top) {
    const li = document.createElement('li');
    const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = g.l; lbl.title = g.l + ' on ' + g.h;
    const cnt = document.createElement('span'); cnt.className = 'cnt num'; cnt.textContent = g.c;
    const rb = document.createElement('div'); rb.className = 'rowbar';
    const fill = document.createElement('div'); fill.style.width = (g.c / top[0].c * 100) + '%';
    rb.appendChild(fill);
    li.append(lbl, cnt, rb);
    list.appendChild(li);
  }
})();
