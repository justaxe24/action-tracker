/* global chrome, AT */
(async function () {
  const $ = id => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const OUT_ORDER = ['save', 'load', 'navigate', 'ui'];

  let settings = await AT.getSettings();
  let rangeDays = [1, 7, 30, 90, 365].includes(Number(settings.defaultRange)) ? Number(settings.defaultRange) : 1;
  // Custom range { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' } (from == to for one day), or null to use the buttons
  let custom = null;
  const todayKey = () => AT.dayKey(Date.now());
  const shiftDay = (key, n) => { const [y, m, d] = key.split('-').map(Number); return AT.dayKey(new Date(y, m - 1, d + n, 12).getTime()); };
  const daySpan = (from, to) => { const out = []; for (let k = from; k <= to && out.length < 3700; k = shiftDay(k, 1)) out.push(k); return out; };
  const rangeKeys = () => custom ? daySpan(custom.from, custom.to) : AT.daysBack(rangeDays);
  const prevRangeKeys = () => custom ? daySpan(shiftDay(custom.from, -rangeDays), shiftDay(custom.from, -1)) : AT.daysBack(rangeDays * 2).slice(0, rangeDays);
  const isPast = () => !!custom && !(custom.from === custom.to && custom.to === todayKey());
  // "Thu, Sep 24" for one day, "Sep 1 to Sep 24" for a range
  const shortDay = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
  const rangeLabel = (from, to) => from === to ? dayLabel(from, true) : shortDay(from) + ' to ' + shortDay(to);
  const customLabel = () => custom ? rangeLabel(custom.from, custom.to) : '';
  const markRange = () => {
    document.querySelectorAll('#range button').forEach(x => x.classList.toggle('sel', !custom && Number(x.dataset.days) === rangeDays));
    if (!$('dayFrom')) return;
    const keys = rangeKeys();
    $('dayFrom').max = $('dayTo').max = todayKey();
    $('dayFrom').value = keys[0];
    $('dayTo').value = keys[keys.length - 1];
    $('daypick').classList.toggle('sel', !!custom);
    $('dayNext').disabled = keys[keys.length - 1] >= todayKey();
    $('dayPrev').title = $('dayPrev').ariaLabel = rangeDays === 1 ? 'Previous day' : 'Previous ' + rangeDays + ' days';
    $('dayNext').title = $('dayNext').ariaLabel = rangeDays === 1 ? 'Next day' : 'Next ' + rangeDays + ' days';
  };
  function pickRange(from, to) {
    const t = todayKey();
    from = from || to; to = to || from;
    if (!from) return;
    if (from > to) [from, to] = [to, from];
    if (to > t) to = t;
    if (from > t) from = t;
    if (from === t && to === t) { custom = null; rangeDays = 1; }   // just today = the normal Today view
    else { custom = { from, to }; rangeDays = daySpan(from, to).length; }
    markRange();
    load();
  }
  markRange();
  let source = 'you'; // 'you' | 'checker' | 'both'
  // Areas to combine. Empty = all areas. Remembered on this computer between visits.
  let areaSel = new Set();
  try { areaSel = new Set(JSON.parse(localStorage.getItem('at-areas') || '[]')); } catch (e) { /* not available */ }
  let areaNames = [];
  const saveAreaSel = () => { try { localStorage.setItem('at-areas', JSON.stringify(Array.from(areaSel))); } catch (e) { /* not available */ } };
  const areaLabel = () => areaSel.size ? areaNames.filter(n => areaSel.has(n)).join(' + ') : 'All areas';
  let siteEvents = [], siteMinutes = []; // before the area filter, for the Areas card
  let siteFilter = '';
  let events = [];      // current range, all outcomes, site filtered
  let prevEvents = [];  // previous period of equal length
  let minutes = [];     // active minutes in range (Pendo style), site filtered
  let prevMinutes = [];
  let views = [];       // page views in range (yours only), site and area filtered; never actions
  let prevViews = [];
  let showTable = false;
  const chipState = { save: true, load: true, navigate: true, ui: true, dead: false };

  // ---------- helpers ----------
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k === 'style') n.style.cssText = attrs[k];
      else n.setAttribute(k, attrs[k]);
    }
    for (const kid of kids) if (kid != null) n.append(kid);
    return n;
  }
  function svg(tag, attrs) {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }
  const fmt = n => Number(n).toLocaleString();
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const hourName = h => (h % 12 || 12) + (h < 12 ? 'am' : 'pm');
  const actionsOf = list => list.filter(e => AT.isAction(e, settings));
  const outcomes = () => OUT_ORDER.filter(o => o !== 'ui' || settings.countUiChanges);
  function dayLabel(key, long) {
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return long ? dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : (m + '/' + d);
  }
  function outcomePill(o) {
    return el('span', { class: 'pill out po-' + o, title: AT.OUTCOMES[o].desc }, el('span', { class: 'dot' }), AT.OUTCOMES[o].label);
  }
  function stackBar(counts, list) {
    const bar = el('div', { class: 'stackbar' });
    for (const o of list) if (counts[o]) bar.append(el('div', { class: 'o-' + o, style: 'flex:' + counts[o], title: AT.OUTCOMES[o].label + ': ' + counts[o] }));
    return bar;
  }
  function rowBar(frac) {
    return el('div', { class: 'rowbar' }, el('div', { style: 'width:' + Math.max(1, frac * 100) + '%' }));
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---------- tooltip ----------
  const tip = $('tip');
  function showTip(x, y, title, rows, total) {
    tip.replaceChildren(el('div', { class: 'tt-title', text: title }));
    for (const r of rows) {
      const key = el('span', { class: 'k' }, el('i', { style: 'background:' + r.color }), r.label);
      tip.append(el('div', { class: 'tt-row' }, key, el('b', { text: r.text != null ? r.text : fmt(r.value) })));
    }
    if (total != null) tip.append(el('div', { class: 'tt-row', style: 'margin-top:4px;border-top:1px solid var(--grid);padding-top:4px' }, el('span', { class: 'k', text: 'Total' }), el('b', { text: fmt(total) })));
    tip.classList.add('show');
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left = x + 14, top = y - h - 10;
    if (left + w > window.innerWidth - 8) left = x - w - 14;
    if (top < 8) top = y + 16;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  }
  const hideTip = () => tip.classList.remove('show');
  function bindTip(node, getContent) {
    node.addEventListener('pointermove', e => { const c = getContent(); showTip(e.clientX, e.clientY, c.title, c.rows, c.total); });
    node.addEventListener('pointerleave', hideTip);
    node.addEventListener('focus', () => { const r = node.getBoundingClientRect(); const c = getContent(); showTip(r.left + r.width / 2, r.top, c.title, c.rows, c.total); });
    node.addEventListener('blur', hideTip);
  }

  // ---------- data ----------
  async function load() {
    document.body.classList.add('loading');
    await Promise.race([chrome.runtime.sendMessage({ type: 'flush' }).catch(() => {}), new Promise(r => setTimeout(r, 1500))]); // save waiting clicks, but don't hang on it
    const keys = rangeKeys();
    const prevKeys = prevRangeKeys();
    const wantYou = source !== 'checker', wantChk = source !== 'you';
    const none = async () => [];
    const [vY, pvY] = await Promise.all([wantYou ? AT.loadDays(keys, 'pv:') : none(), wantYou ? AT.loadDays(prevKeys, 'pv:') : none()]);
    const [cY, pY, mY, pmY, cC, pC, mC, pmC] = await Promise.all([
      wantYou ? AT.loadDays(keys) : none(), wantYou ? AT.loadDays(prevKeys) : none(),
      wantYou ? AT.loadMinutes(keys) : none(), wantYou ? AT.loadMinutes(prevKeys) : none(),
      wantChk ? AT.loadDays(keys, 'ec:') : none(), wantChk ? AT.loadDays(prevKeys, 'ec:') : none(),
      wantChk ? AT.loadMinutes(keys, 'tc:') : none(), wantChk ? AT.loadMinutes(prevKeys, 'tc:') : none()
    ]);
    const tagC = list => list.map(x => Object.assign(x, { src: 'checker' }));
    // Both: a minute where you and the checker were active counts once, like one Pendo visitor.
    const union = (a, b) => { const seen = new Set(a.map(x => x.h + '|' + x.m)); return a.concat(b.filter(x => !seen.has(x.h + '|' + x.m))); };
    const cur = cY.concat(tagC(cC)), prev = pY.concat(tagC(pC));
    const curM = union(mY, tagC(mC)), prevM = union(pmY, tagC(pmC));
    const hosts = new Set(settings.sites);
    for (const e of cur) hosts.add(e.h);
    for (const x of curM) hosts.add(x.h);
    const sel = $('siteFilter');
    const keep = sel.value;
    sel.replaceChildren(el('option', { value: '', text: 'All sites' }));
    for (const h of Array.from(hosts).sort()) sel.append(el('option', { value: h, text: h }));
    sel.value = hosts.has(keep) ? keep : '';
    siteFilter = sel.value;
    const bySite = e => !siteFilter || e.h === siteFilter || (siteFilter.startsWith('*.') && AT.hostMatches(siteFilter, e.h));
    // clean page names and tag each record with its area
    const tag = x => { x.p = AT.normPage(x.p); x.a = AT.areaOf(x.p, settings.areas); return x; };
    [cur, prev, curM, prevM, vY, pvY].forEach(list => list.forEach(tag));
    // area dropdown: configured areas in order, plus Other if it has data
    const names = (settings.areas || []).map(a => a.name);
    if (cur.concat(curM).some(x => x.a === 'Other')) names.push('Other');
    areaNames = names;
    for (const n of Array.from(areaSel)) if (!names.includes(n)) areaSel.delete(n);
    if (areaSel.size === names.length) areaSel.clear(); // every area picked = all areas
    renderAreaPicker();
    const byArea = x => !areaSel.size || areaSel.has(x.a);
    // With all sites selected, a minute counts once even if two sites were active in it.
    const oncePerMinute = list => { if (siteFilter) return list; const seen = new Set(); return list.filter(x => !seen.has(x.m) && seen.add(x.m)); };
    siteEvents = cur.filter(bySite);
    siteMinutes = oncePerMinute(curM.filter(bySite));
    events = siteEvents.filter(byArea);
    prevEvents = prev.filter(bySite).filter(byArea);
    minutes = siteMinutes.filter(byArea);
    prevMinutes = oncePerMinute(prevM.filter(bySite)).filter(byArea);
    views = vY.filter(bySite).filter(byArea);
    prevViews = pvY.filter(bySite).filter(byArea);
    render();
    document.body.classList.remove('loading');
    $('updatedAt').textContent = 'Updated ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function render() {
    renderKpis();
    renderAreas();
    renderDaily();
    renderTime();
    renderHeatmap();
    renderTopPages();
    renderTopActions();
    renderTopRequests();
    renderEvents();
  }

  // ---------- KPIs ----------
  function renderKpis() {
    const acts = actionsOf(events);
    const prevActs = actionsOf(prevEvents);
    const activeDays = new Set(acts.map(e => AT.dayKey(e.t))).size;
    const saves = acts.filter(e => e.o === 'save').length;
    const dead = events.filter(e => e.o === 'dead').length;
    const rage = events.filter(e => e.r).length;
    const deadRate = pct(dead, events.length);

    const tiles = [];
    let delta = null, up = false;
    if (prevActs.length) {
      const d = Math.round((acts.length - prevActs.length) / prevActs.length * 100);
      up = d >= 0;
      const pk = prevRangeKeys();
      delta = (d >= 0 ? '+' : '') + d + '% vs ' + (isPast() ? rangeLabel(pk[0], pk[pk.length - 1]) : 'previous ' + (rangeDays === 1 ? 'day' : rangeDays + ' days'));
    } else delta = isPast() ? customLabel() : rangeDays === 1 ? 'Today so far' : 'Last ' + rangeDays + ' days';
    tiles.push({ l: 'Actions', v: fmt(acts.length), d: delta, up: prevActs.length && up });
    const activeMin = minutes.length;
    const timeDays = new Set(minutes.map(x => AT.dayKey(x.m * 60000))).size;
    let tDelta = timeDays ? AT.fmtDur(activeMin / timeDays) + ' avg per active day' : 'No active time yet';
    if (rangeDays === 1) tDelta = isPast() ? customLabel() : 'Today so far';
    tiles.push({ l: 'Time on app', v: AT.fmtDur(activeMin), d: tDelta });
    tiles.push({ l: 'Actions per day', v: fmt(activeDays ? Math.round(acts.length / activeDays) : 0), d: activeDays + ' active day' + (activeDays === 1 ? '' : 's') });
    tiles.push({ l: 'Saves', v: fmt(saves), d: pct(saves, acts.length) + '% of actions sent data' });
    // Tracked but never counted as actions
    tiles.push({ l: 'Dead and rage clicks', split: [
      { v: fmt(dead), s: 'dead', d: deadRate + '% of clicks' },
      { v: fmt(rage), s: 'rage', d: '3+ fast clicks' }
    ], meter: deadRate, title: 'Dead clicks did nothing. Rage clicks are 3 or more fast clicks on the same thing. Neither is counted in Actions.' });
    const pageCount = new Set(views.map(v => v.h + v.p)).size;
    let vDelta = source === 'checker' ? 'Not tracked for the checker' : views.length ? fmt(pageCount) + ' page' + (pageCount === 1 ? '' : 's') + ', not in Actions' : 'Not counted in Actions';
    tiles.push({ l: 'Page views', v: source === 'checker' ? '0' : fmt(views.length), d: vDelta,
      title: 'Page loads and in-app page changes, like Pendo page views. Tracked separately and never counted in Actions.' });

    $('kpis').replaceChildren(...tiles.map(t => {
      if (t.split) {
        const card = el('div', { class: 'card kpi', title: t.title || '' }, el('div', { class: 'l', text: t.l }),
          el('div', { class: 'split' }, ...t.split.map(x => el('div', null,
            el('div', { class: 'v' }, x.v, el('span', { class: 'unit', text: ' ' + x.s })),
            el('div', { class: 'd', text: x.d })))));
        if (t.meter != null) card.append(el('div', { class: 'meter' }, rowBar(t.meter / 100)));
        return card;
      }
      const card = el('div', { class: 'card kpi', title: t.title || '' }, el('div', { class: 'l', text: t.l }), el('div', { class: 'v', text: t.v }), el('div', { class: 'd' + (t.up ? ' up' : ''), text: t.d }));
      if (t.meter != null) card.append(el('div', { class: 'meter' }, rowBar(t.meter / 100)));
      return card;
    }));
  }

  // ---------- areas ----------
  function toggleArea(name) {
    if (areaSel.has(name)) areaSel.delete(name); else areaSel.add(name);
    if (areaSel.size === areaNames.length) areaSel.clear();
    saveAreaSel(); load();
  }
  function renderAreaPicker() {
    $('areaSummary').textContent = areaLabel();
    const menu = $('areaMenu');
    const all = el('label', null, el('input', { type: 'checkbox' }), 'All areas');
    all.querySelector('input').checked = !areaSel.size;
    all.querySelector('input').addEventListener('change', () => { areaSel.clear(); saveAreaSel(); load(); });
    const rows = areaNames.map(n => {
      const row = el('label', null, el('input', { type: 'checkbox' }), n);
      row.querySelector('input').checked = areaSel.has(n);
      row.querySelector('input').addEventListener('change', () => toggleArea(n));
      return row;
    });
    menu.replaceChildren(all, el('hr'), ...rows, el('div', { class: 'hint', text: 'Tick the areas to combine' }));
  }
  document.addEventListener('click', e => { const d = $('areaPicker'); if (d.open && !d.contains(e.target)) d.open = false; });

  function renderAreas() {
    const acts = actionsOf(siteEvents);
    const stat = pick => {
      const a = pick ? acts.filter(e => pick(e.a)) : acts;
      const m = pick ? siteMinutes.filter(x => pick(x.a)) : siteMinutes;
      return { acts: a.length, mins: m.length };
    };
    const total = stat(null);
    const tile = (title, note, st, frac, pressed, check, onClick, tip) => {
      const btn = el('button', { class: 'area', 'aria-pressed': String(pressed), title: tip },
        el('div', { class: 'an' }, el('span', null, check ? el('i', { class: 'check' }) : null, title), el('small', { text: note })),
        el('div', { class: 'av' }, el('b', { text: fmt(st.acts) }), el('span', { text: 'actions' }), el('b', { text: AT.fmtDur(st.mins) }), el('span', { text: 'on app' })),
        rowBar(frac));
      btn.addEventListener('click', onClick);
      return btn;
    };
    // first tile: everything, or the combination you picked
    const combo = areaSel.size ? stat(a => areaSel.has(a)) : total;
    const first = tile(areaLabel(), areaSel.size ? 'combined, click for all' : 'combined', combo,
      total.acts ? combo.acts / total.acts : 1, !areaSel.size, false,
      () => { areaSel.clear(); saveAreaSel(); load(); }, 'Show all areas combined');
    const tiles = areaNames.map(n => {
      const st = stat(a => a === n);
      return tile(n, pct(st.acts, total.acts) + '% of actions', st, total.acts ? st.acts / total.acts : 0,
        areaSel.has(n), true, () => toggleArea(n), (areaSel.has(n) ? 'Remove ' : 'Add ') + n + (areaSel.size ? ' from the combination' : ' (show only this area)'));
    });
    $('areas').replaceChildren(first, ...tiles);
  }

  // ---------- daily / hourly stacked bars ----------
  function buckets() {
    const acts = actionsOf(events);
    let list;
    if (rangeDays === 1) {
      list = Array.from({ length: 24 }, (_, h) => ({ key: h, label: hourName(h), long: hourName(h) + ' to ' + hourName((h + 1) % 24), c: {} }));
      for (const e of acts) { const b = list[new Date(e.t).getHours()]; b.c[e.o] = (b.c[e.o] || 0) + 1; }
    } else {
      const keys = rangeKeys();
      const idx = new Map(keys.map((k, i) => [k, i]));
      list = keys.map(k => ({ key: k, label: dayLabel(k), long: dayLabel(k, true), c: {} }));
      for (const e of acts) { const i = idx.get(AT.dayKey(e.t)); if (i != null) { const b = list[i]; b.c[e.o] = (b.c[e.o] || 0) + 1; } }
    }
    for (const b of list) b.total = outcomes().reduce((s, o) => s + (b.c[o] || 0), 0);
    return list;
  }

  // Axis top with 4 whole-number steps (e.g. 45 -> 60 in steps of 15)
  function niceMax(v) {
    const raw = Math.max(1, v) / 4;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) { const st = Math.round(m * p * 1e6) / 1e6; if (st >= raw && Number.isInteger(st)) return st * 4; }
    return Math.ceil(raw) * 4;
  }
  function topRounded(x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }

  function renderDaily() {
    const outs = outcomes();
    const data = buckets();
    const host = $('dailyChart');
    $('dailyTitle').textContent = rangeDays === 1 ? 'Actions per hour, ' + (isPast() ? customLabel() : 'today') : 'Actions per day';

    const legend = $('dailyLegend');
    legend.replaceChildren(...outs.map(o => el('span', { title: AT.OUTCOMES[o].desc }, el('i', { class: 'swatch o-' + o }), AT.OUTCOMES[o].label)));

    // table view (always available: relief for low contrast colors)
    const table = el('table', null,
      el('thead', null, el('tr', null, el('th', { text: rangeDays === 1 ? 'Hour' : 'Day' }), ...outs.map(o => el('th', { class: 'num', text: AT.OUTCOMES[o].label })), el('th', { class: 'num', text: 'Total' }))),
      el('tbody', null, ...data.slice().reverse().map(b => el('tr', null, el('td', { text: b.long }), ...outs.map(o => el('td', { class: 'num', text: fmt(b.c[o] || 0) })), el('td', { class: 'num', text: fmt(b.total) })))));
    $('dailyTable').replaceChildren(table);
    $('dailyTable').hidden = !showTable;
    host.hidden = showTable;
    if (showTable) return;

    const W = Math.max(320, host.clientWidth || 800), H = 240;
    const m = { l: 40, r: 8, t: 22, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const maxV = niceMax(Math.max(1, ...data.map(b => b.total)));
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Stacked bar chart of actions by outcome' });

    for (let i = 0; i <= 4; i++) {
      const v = maxV / 4 * i, y = m.t + ih - ih * (v / maxV);
      if (i > 0) s.append(svg('line', { class: 'gridline', x1: m.l, x2: W - m.r, y1: y, y2: y }));
      const t = svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', class: 'num' }); t.textContent = fmt(v); s.append(t);
    }
    s.append(svg('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: m.t + ih + 0.5, y2: m.t + ih + 0.5 }));

    const step = iw / data.length;
    const bw = Math.max(2, Math.min(44, step - Math.max(2, step * 0.3)));
    const labelEvery = Math.ceil(data.length / Math.floor(iw / 46));
    let maxIdx = -1, maxTot = 0;
    data.forEach((b, i) => { if (b.total > maxTot) { maxTot = b.total; maxIdx = i; } });

    data.forEach((b, i) => {
      const x = m.l + step * i + (step - bw) / 2;
      const g = svg('g', {});
      let yCur = m.t + ih;
      const drawn = outs.filter(o => b.c[o]);
      drawn.forEach((o, j) => {
        const h = ih * (b.c[o] / maxV);
        const isTop = j === drawn.length - 1;
        const gap = j > 0 ? 2 : 0;
        const hh = Math.max(1, h - gap);
        const y = yCur - h;
        const fill = `var(--${o})`;
        if (isTop) g.append(svg('path', { d: topRounded(x, y, bw, hh, 4), fill }));
        else g.append(svg('rect', { x, y: y + (0), width: bw, height: hh, fill }));
        yCur = y;
      });
      s.append(g);
      if (i === maxIdx && maxTot > 0) {
        const t = svg('text', { x: x + bw / 2, y: m.t + ih - ih * (b.total / maxV) - 6, 'text-anchor': 'middle', class: 'dlabel num' });
        t.textContent = fmt(b.total); s.append(t);
      }
      if (i % labelEvery === 0 || data.length <= 8) {
        const t = svg('text', { x: m.l + step * i + step / 2, y: H - 8, 'text-anchor': 'middle' }); t.textContent = b.label; s.append(t);
      }
      const hit = svg('rect', { class: 'hit', x: m.l + step * i, y: m.t, width: step, height: ih, tabindex: 0, 'aria-label': b.long + ': ' + b.total + ' actions' });
      bindTip(hit, () => ({ title: b.long, rows: outs.map(o => ({ color: `var(--${o})`, label: AT.OUTCOMES[o].label, value: b.c[o] || 0 })), total: b.total }));
      hit.addEventListener('pointerenter', () => g.classList.add('hover'));
      hit.addEventListener('pointerleave', () => g.classList.remove('hover'));
      s.append(hit);
    });
    host.replaceChildren(s);
  }

  // ---------- time on app (single series bars) ----------
  function renderTime() {
    const host = $('timeChart');
    $('timeTitle').textContent = rangeDays === 1 ? 'Time on app per hour, ' + (isPast() ? customLabel() : 'today') : 'Time on app per day';
    let data;
    if (rangeDays === 1) {
      data = Array.from({ length: 24 }, (_, h) => ({ label: hourName(h), long: hourName(h) + ' to ' + hourName((h + 1) % 24), v: 0 }));
      for (const x of minutes) data[new Date(x.m * 60000).getHours()].v++;
    } else {
      const keys = rangeKeys();
      const idx = new Map(keys.map((k, i) => [k, i]));
      data = keys.map(k => ({ label: dayLabel(k), long: dayLabel(k, true), v: 0 }));
      for (const x of minutes) { const i = idx.get(AT.dayKey(x.m * 60000)); if (i != null) data[i].v++; }
    }
    const W = Math.max(320, host.clientWidth || 800), H = 200;
    const m = { l: 52, r: 8, t: 22, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const maxRaw = Math.max(1, ...data.map(d => d.v));
    // ticks in friendly steps: 15m, 30m, 1h, 2h ...
    const steps = [5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720];
    const stepV = steps.find(st => st * 4 >= maxRaw) || 720;
    const maxV = stepV * 4;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Bar chart of active time on app' });
    for (let i = 0; i <= 4; i++) {
      const v = stepV * i, y = m.t + ih - ih * (v / maxV);
      if (i > 0) s.append(svg('line', { class: 'gridline', x1: m.l, x2: W - m.r, y1: y, y2: y }));
      const t = svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', class: 'num' }); t.textContent = v === 0 ? '0' : v < 60 ? v + 'm' : v % 60 === 0 ? (v / 60) + 'h' : AT.fmtDur(v); s.append(t);
    }
    s.append(svg('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: m.t + ih + 0.5, y2: m.t + ih + 0.5 }));
    const step = iw / data.length;
    const bw = Math.max(2, Math.min(44, step - Math.max(2, step * 0.3)));
    const labelEvery = Math.ceil(data.length / Math.floor(iw / 46));
    let maxIdx = -1, maxVal = 0;
    data.forEach((d, i) => { if (d.v > maxVal) { maxVal = d.v; maxIdx = i; } });
    data.forEach((d, i) => {
      const x = m.l + step * i + (step - bw) / 2;
      const h = ih * (d.v / maxV);
      if (d.v) s.append(svg('path', { d: topRounded(x, m.t + ih - h, bw, h, 4), fill: 'var(--time)' }));
      if (i === maxIdx && maxVal > 0) {
        const t = svg('text', { x: x + bw / 2, y: m.t + ih - h - 6, 'text-anchor': 'middle', class: 'dlabel num' }); t.textContent = AT.fmtDur(d.v); s.append(t);
      }
      if (i % labelEvery === 0 || data.length <= 8) {
        const t = svg('text', { x: m.l + step * i + step / 2, y: H - 8, 'text-anchor': 'middle' }); t.textContent = d.label; s.append(t);
      }
      const hit = svg('rect', { class: 'hit', x: m.l + step * i, y: m.t, width: step, height: ih, tabindex: 0, 'aria-label': d.long + ': ' + AT.fmtDur(d.v) + ' active' });
      bindTip(hit, () => ({ title: d.long, rows: [{ color: 'var(--time)', label: 'Time on app', value: d.v, text: AT.fmtDur(d.v) }] }));
      s.append(hit);
    });
    host.replaceChildren(s);
  }

  // ---------- heatmap ----------
  function renderHeatmap() {
    const acts = actionsOf(events);
    const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
    for (const e of acts) { const d = new Date(e.t); grid[(d.getDay() + 6) % 7][d.getHours()]++; }
    const max = Math.max(0, ...grid.flat());
    const host = $('heatmap');
    const W = Math.max(300, host.clientWidth || 600);
    const m = { l: 36, r: 4, t: 4, b: 20 };
    const cw = (W - m.l - m.r) / 24;
    const ch = Math.min(34, Math.max(16, cw * 1.25));
    const H = m.t + ch * 7 + m.b;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Heatmap of actions by weekday and hour' });
    const level = v => v === 0 ? 0 : Math.min(6, 1 + Math.floor((v / max) * 5.999));
    grid.forEach((row, r) => {
      const t = svg('text', { x: m.l - 8, y: m.t + ch * r + ch / 2 + 4, 'text-anchor': 'end' }); t.textContent = DAY_NAMES[r]; s.append(t);
      row.forEach((v, c) => {
        const cell = svg('rect', { x: m.l + cw * c + 1, y: m.t + ch * r + 1, width: Math.max(1, cw - 2), height: ch - 2, rx: 3, fill: `var(--seq-${level(v)})`, tabindex: 0, 'aria-label': `${DAY_NAMES[r]} ${hourName(c)}: ${v} actions` });
        bindTip(cell, () => ({ title: `${DAY_NAMES[r]}, ${hourName(c)} to ${hourName((c + 1) % 24)}`, rows: [{ color: 'var(--seq-4)', label: 'Actions', value: v }] }));
        s.append(cell);
      });
    });
    for (let h = 0; h < 24; h += 3) {
      const t = svg('text', { x: m.l + cw * h + cw / 2, y: H - 4, 'text-anchor': 'middle' }); t.textContent = hourName(h); s.append(t);
    }
    host.replaceChildren(s);
    const scale = $('heatScale');
    const dayTot = grid.map(r => r.reduce((a, b) => a + b, 0));
    const hourTot = Array.from({ length: 24 }, (_, h) => grid.reduce((a, r) => a + r[h], 0));
    const byDay = new Map();
    for (const e of acts) { const k = AT.dayKey(e.t); const d = byDay.get(k) || [e.t, e.t]; d[0] = Math.min(d[0], e.t); d[1] = Math.max(d[1], e.t); byDay.set(k, d); }
    const mins = t => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };
    const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
    const clock = m => { m = Math.round(m); const h = Math.floor(m / 60), mm = m % 60; return (h % 12 || 12) + ':' + String(mm).padStart(2, '0') + (h < 12 ? 'am' : 'pm'); };
    const spans = Array.from(byDay.values());
    const stats = acts.length ? [
      [DAY_NAMES[dayTot.indexOf(Math.max(...dayTot))], 'Busiest weekday'],
      [hourName(hourTot.indexOf(Math.max(...hourTot))) + ' to ' + hourName((hourTot.indexOf(Math.max(...hourTot)) + 1) % 24), 'Peak hour'],
      [clock(avg(spans.map(s => mins(s[0])))) + ' to ' + clock(avg(spans.map(s => mins(s[1])))), 'Typical first to last action']
    ] : [['None', 'Busiest weekday'], ['None', 'Peak hour'], ['None', 'Typical first to last action']];
    $('heatStats').replaceChildren(...stats.map(([v, l]) => el('div', null, el('b', { text: v }), el('span', { text: l }))));
    scale.replaceChildren(el('span', { text: 'Fewer' }), ...[0, 1, 2, 3, 4, 5, 6].map(i => el('i', { style: `background:var(--seq-${i})` })), el('span', { text: max ? 'More (busiest hour: ' + fmt(max) + ')' : 'More' }));
  }

  // ---------- ranked lists ----------
  function groupCount(list, keyFn) {
    const map = new Map();
    for (const e of list) {
      const k = keyFn(e);
      if (!k) continue;
      const g = map.get(k) || { k, c: 0, items: [] };
      g.c++; g.items.push(e); map.set(k, g);
    }
    return Array.from(map.values()).sort((a, b) => b.c - a.c);
  }
  function rankList(hostId, groups, nameFn, empty, total, timeFn) {
    const host = $(hostId);
    if (!groups.length) { host.replaceChildren(el('div', { class: 'empty', text: empty })); return; }
    const max = groups[0].c;
    host.replaceChildren(...groups.map(g => el('div', { class: 'rank' },
      el('div', { class: 'name' }, nameFn(g)),
      el('div', { class: 'val' }, timeFn ? el('span', { class: 'time', title: 'Active time on this page', text: timeFn(g) }) : null, fmt(g.c), el('small', { text: pct(g.c, total) + '%' })),
      rowBar(g.c / max))));
  }

  function renderTopPages() {
    const acts = actionsOf(events);
    const multi = new Set(acts.map(e => e.h)).size > 1;
    const pageMin = new Map();
    for (const x of minutes) pageMin.set(x.h + x.p, (pageMin.get(x.h + x.p) || 0) + 1);
    const groups = groupCount(acts, e => e.h + e.p).slice(0, 8);
    rankList('topPages', groups, g => {
      const e = g.items[0];
      const frag = document.createDocumentFragment();
      frag.append(el('code', { text: e.p }));
      if (areaSel.size !== 1) frag.append(el('span', { class: 'pill areatag', text: e.a }));
      if (multi) frag.append(el('span', { class: 'sub', text: '  ' + e.h }));
      return frag;
    }, 'No actions in this range yet.', acts.length, g => AT.fmtDur(pageMin.get(g.k) || 0));
  }

  function renderTopRequests() {
    const acts = actionsOf(events).filter(e => e.x);
    const groups = groupCount(acts, e => e.x).slice(0, 10);
    rankList('topRequests', groups, g => el('code', { text: g.k }), 'No server calls recorded in this range yet.', acts.length);
  }

  function renderTopActions() {
    const acts = actionsOf(events);
    const multi = new Set(acts.map(e => e.h)).size > 1;
    const groups = groupCount(acts, e => e.h + '\u0000' + e.l + '\u0000' + e.k + '\u0000' + (e.src || 'you')).slice(0, 20);
    const host = $('topActions');
    if (!groups.length) { host.replaceChildren(el('div', { class: 'empty', text: settings.sites.length ? 'No actions in this range yet. Use your tracked site and they will show up here.' : 'You are not tracking any sites yet. Open the Settings tab or use the toolbar button on the site you want to track.' })); return; }
    const max = groups[0].c;
    const outs = outcomes();
    const rows = groups.map(g => {
      const e = g.items[0];
      const counts = {};
      for (const it of g.items) counts[it.o] = (counts[it.o] || 0) + 1;
      const pages = groupCount(g.items, it => it.p);
      const last = Math.max(...g.items.map(it => it.t));
      return el('tr', null,
        el('td', null, el('span', { class: 'clip', title: e.l, text: e.l }), multi ? el('span', { class: 'sub', text: e.h }) : null,
          e.k === 'paste' ? el('span', { class: 'sub', text: fmt(g.items.reduce((s, it) => s + (it.c || 0), 0)) + ' items pasted' }) : null),
        el('td', null, el('span', { class: 'pill kind', text: e.k }), source === 'both' && e.src === 'checker' ? el('span', { class: 'pill bot', text: 'checker', style: 'margin-left:4px' }) : null),
        el('td', null, el('code', { text: pages[0].k }), pages.length > 1 ? el('span', { class: 'sub', text: ' +' + (pages.length - 1) }) : null),
        el('td', null, el('div', { class: 'mini' }, stackBar(counts, outs))),
        el('td', { class: 'num sub', text: new Date(last).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }),
        el('td', { class: 'num' }, el('b', { text: fmt(g.c) })),
        el('td', null, el('div', { class: 'share' }, rowBar(g.c / max), el('span', { class: 'sub num', text: pct(g.c, acts.length) + '%' }))));
    });
    host.replaceChildren(el('table', null,
      el('thead', null, el('tr', null, ...['Action', 'Element', 'Page', 'Result mix', 'Last used', 'Count', 'Share'].map((h, i) => el('th', { class: i === 4 || i === 5 ? 'num' : '', text: h })))),
      el('tbody', null, ...rows)));
  }

  // ---------- event log ----------
  function renderChips() {
    const host = $('outcomeChips');
    host.replaceChildren(...Object.keys(AT.OUTCOMES).map(o => {
      const b = el('button', { class: 'chip', 'aria-pressed': String(chipState[o]) }, el('i', { class: 'swatch o-' + o }), AT.OUTCOMES[o].label);
      b.addEventListener('click', () => { chipState[o] = !chipState[o]; evLimit = 500; renderChips(); renderEvents(); });
      return b;
    }));
  }
  let evLimit = 500;
  // let long paths wrap at each / instead of mid-word
  const slashBreaks = t => String(t).replace(/\//g, '/\u200b');
  function renderEvents() {
    const q = $('search').value.trim().toLowerCase();
    const list = events.filter(e => chipState[e.o] && (!q || (e.l + ' ' + e.p + ' ' + (e.x || '') + ' ' + e.h + ' ' + e.k).toLowerCase().includes(q)));
    list.sort((a, b) => b.t - a.t);
    const shown = list.slice(0, evLimit);
    $('eventCount').textContent = list.length > shown.length ? `Showing the latest ${fmt(shown.length)} of ${fmt(list.length)} events` : `${fmt(list.length)} events`;
    const host = $('eventTable');
    if (!shown.length) { host.replaceChildren(el('div', { class: 'empty', text: 'No events match.' })); return; }
    host.replaceChildren(el('table', null,
      el('thead', null, el('tr', null, ...['Time', 'Action', 'Element', 'Result', 'Page', 'Server call', 'Site'].map(h => el('th', { text: h })))),
      el('tbody', null, ...shown.map(e => el('tr', null,
        el('td', { style: 'white-space:nowrap;font-variant-numeric:tabular-nums', text: new Date(e.t).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) }),
        el('td', { class: 'wrapcell' }, el('span', { text: e.l }), e.c ? el('span', { class: 'sub', text: fmt(e.c) + (e.c === 1 ? ' item' : ' items') }) : null),
        el('td', null, el('span', { class: 'pill kind', text: e.k }), e.src === 'checker' ? el('span', { class: 'pill bot', text: 'checker', style: 'margin-left:4px' }) : null, e.r ? el('span', { class: 'pill rage', text: 'rage', style: 'margin-left:4px' }) : null),
        el('td', null, outcomePill(e.o)),
        el('td', { class: 'wrapcell' }, el('code', { text: slashBreaks(e.p) }), e.a ? el('span', { class: 'sub', text: e.a }) : null),
        el('td', { class: 'wrapcell' }, e.x ? el('code', { text: slashBreaks(e.x) }) : el('span', { class: 'sub', text: '' })),
        el('td', { class: 'sub', style: 'white-space:nowrap', text: e.h }))))));
    if (list.length > shown.length) {
      const more = el('button', { class: 'btn', text: 'Show ' + fmt(Math.min(500, list.length - shown.length)) + ' more' });
      more.addEventListener('click', () => { const top = host.scrollTop; evLimit += 500; renderEvents(); host.scrollTop = top; });
      const all = el('button', { class: 'btn', text: 'Show all ' + fmt(list.length), style: 'margin-left:8px' });
      all.addEventListener('click', () => { const top = host.scrollTop; evLimit = Infinity; renderEvents(); host.scrollTop = top; });
      host.append(el('div', { class: 'moreRow' }, more, all));
    }
  }

  // ---------- settings ----------
  function renderSettings() {
    const list = $('siteList');
    if (!settings.sites.length) list.replaceChildren(el('span', { class: 'sub', text: 'No sites yet.' }));
    else list.replaceChildren(...settings.sites.map(site => {
      const x = el('button', { title: 'Stop tracking ' + site, 'aria-label': 'Stop tracking ' + site, text: '×' });
      x.addEventListener('click', async () => {
        settings = await AT.saveSettings({ sites: settings.sites.filter(s => s !== site) });
        try { await chrome.permissions.remove({ origins: [AT.siteToPattern(site)] }); } catch (e) { /* ignore */ }
        await chrome.runtime.sendMessage({ type: 'sitesChanged' }).catch(() => {});
        renderSettings();
      });
      return el('span', { class: 'pill' }, el('span', { class: 'dot', style: 'color:var(--good-ink)' }), site, x);
    }));
    $('windowMs').value = settings.windowMs;
    $('windowVal').textContent = (settings.windowMs / 1000).toFixed(2).replace(/0$/, '') + 's';
    $('countUi').checked = settings.countUiChanges;
    $('maskNumbers').checked = settings.maskNumbers;
    $('ignore').value = (settings.ignorePatterns || []).join('\n');
    $('retention').value = String(settings.retentionDays);
    $('defaultRange').value = String(settings.defaultRange || 1);
    $('areasCfg').value = (settings.areas || []).map(a => a.name + ': ' + a.match).join('\n');
    chrome.storage.local.getBytesInUse(null).then(b => {
      $('storageInfo').textContent = 'Using ' + (b / 1024 / 1024).toFixed(2) + ' MB of browser storage.';
    }).catch(() => {});
  }

  $('addSite').addEventListener('submit', async e => {
    e.preventDefault();
    const site = AT.cleanSite($('newSite').value);
    $('siteErr').textContent = '';
    if (!site) { $('siteErr').textContent = 'Enter a hostname like app.example.com or *.example.com'; return; }
    if (settings.sites.includes(site)) { $('siteErr').textContent = 'Already tracking ' + site; return; }
    let ok = false;
    try { ok = await chrome.permissions.request({ origins: [AT.siteToPattern(site)] }); }
    catch (err) { $('siteErr').textContent = String(err.message || err); return; }
    if (!ok) { $('siteErr').textContent = 'Chrome permission was not granted.'; return; }
    $('newSite').value = '';
  });
  $('windowMs').addEventListener('input', e => { $('windowVal').textContent = (e.target.value / 1000).toFixed(2).replace(/0$/, '') + 's'; });
  $('saveSettings').addEventListener('click', async () => {
    settings = await AT.saveSettings({
      windowMs: Number($('windowMs').value),
      countUiChanges: $('countUi').checked,
      maskNumbers: $('maskNumbers').checked,
      ignorePatterns: $('ignore').value.split('\n').map(s => s.trim()).filter(Boolean),
      retentionDays: Number($('retention').value),
      defaultRange: Number($('defaultRange').value),
      areas: $('areasCfg').value.split('\n').map(line => {
        const i = line.indexOf(':');
        return i > 0 ? { name: line.slice(0, i).trim(), match: line.slice(i + 1).trim() } : null;
      }).filter(a => a && a.name && a.match)
    });
    await chrome.runtime.sendMessage({ type: 'prune' }).catch(() => {});
    rangeDays = settings.defaultRange || 1; custom = null; markRange();
    $('saved').textContent = 'Saved';
    setTimeout(() => { $('saved').textContent = ''; }, 1800);
    load();
  });

  async function allEvents() {
    const { dayIndex = [] } = await chrome.storage.local.get('dayIndex');
    const mine = await AT.loadDays(dayIndex);
    const chk = (await AT.loadDays(dayIndex, 'ec:')).map(e => Object.assign(e, { src: 'checker' }));
    const all = mine.concat(chk).sort((x, y) => x.t - y.t);
    all.forEach(e => { e.p = AT.normPage(e.p); e.a = AT.areaOf(e.p, settings.areas); });
    return { dayIndex, events: all };
  }
  const stamp = () => AT.dayKey(Date.now());
  $('exportCsv').addEventListener('click', () => download(`action-tracker_${source}_${areaSel.size ? Array.from(areaSel).join('+') : 'all-areas'}_${siteFilter || 'all-sites'}_${custom ? (custom.from === custom.to ? custom.from : custom.from + '_to_' + custom.to) : rangeDays + 'd'}_${stamp()}.csv`, AT.toCSV(events.slice().sort((a, b) => a.t - b.t)), 'text/csv'));
  $('exportAllCsv').addEventListener('click', async () => { const { events: all } = await allEvents(); download(`action-tracker_all_${stamp()}.csv`, AT.toCSV(all), 'text/csv'); });
  $('exportTimeCsv').addEventListener('click', async () => {
    const { dayIndex = [] } = await chrome.storage.local.get('dayIndex');
    const chk = (await AT.loadMinutes(dayIndex, 'tc:')).map(x => Object.assign(x, { src: 'checker' }));
    const allM = (await AT.loadMinutes(dayIndex)).concat(chk);
    allM.forEach(x => { x.p = AT.normPage(x.p); x.a = AT.areaOf(x.p, settings.areas); });
    download(`action-tracker_time_${stamp()}.csv`, AT.minutesCSV(allM), 'text/csv');
  });
  $('exportJson').addEventListener('click', async () => {
    const { dayIndex } = await allEvents();
    const days = await chrome.storage.local.get(['ev:', 'tm:', 'ec:', 'tc:', 'pv:'].flatMap(p => dayIndex.map(k => p + k)));
    download(`action-tracker_backup_${stamp()}.json`, JSON.stringify({ app: 'action-tracker', version: 1, settings, days }), 'application/json');
  });
  $('importJson').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'action-tracker' || !data.days) throw new Error('Not an Action Tracker backup');
      const { dayIndex = [] } = await chrome.storage.local.get('dayIndex');
      const keys = Object.keys(data.days).filter(k => /^(ev|tm|ec|tc|pv):\d{4}-\d{2}-\d{2}$/.test(k));
      const cur = await chrome.storage.local.get(keys);
      const out = {};
      const idx = new Set(dayIndex);
      for (const k of keys) {
        if (k.startsWith('tm:') || k.startsWith('tc:')) { out[k] = Object.assign({}, data.days[k], cur[k] || {}); idx.add(k.slice(3)); continue; }
        if (k.startsWith('pv:')) {
          const arr = cur[k] || [], seen = new Set(arr.map(v => v.t + '|' + v.h + '|' + v.p));
          for (const v of data.days[k]) if (!seen.has(v.t + '|' + v.h + '|' + v.p)) arr.push(v);
          out[k] = arr.sort((a, b) => a.t - b.t); idx.add(k.slice(3)); continue;
        }
        const arr = cur[k] || [];
        const seen = new Set(arr.map(x => x.id));
        for (const ev of data.days[k]) if (!seen.has(ev.id)) arr.push(ev);
        arr.sort((a, b) => a.t - b.t);
        out[k] = arr; idx.add(k.slice(3));
      }
      out.dayIndex = Array.from(idx).sort();
      await chrome.storage.local.set(out);
      alert('Imported ' + new Set(keys.map(k => k.slice(3))).size + ' days of data.');
      load();
    } catch (err) { alert('Import failed: ' + (err.message || err)); }
    e.target.value = '';
  });
  $('clearData').addEventListener('click', async () => {
    if (!confirm('Delete all tracked events and time on app? Your tracked sites and settings are kept. This cannot be undone.')) return;
    const { dayIndex = [] } = await chrome.storage.local.get('dayIndex');
    await chrome.storage.local.remove(['ev:', 'tm:', 'tw:', 'ec:', 'tc:', 'pv:'].flatMap(p => dayIndex.map(k => p + k)).concat('dayIndex', 'checkerSync'));
    load(); renderSettings();
  });

  // ---------- checker activity file ----------
  // The file handle is kept in IndexedDB so you only pick the file once.
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('action-tracker', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function kvGet(k) { const db = await idb(); return new Promise(res => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); }
  async function kvSet(k, v) { const db = await idb(); return new Promise(res => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => res(); }); }

  function checkerStatus(text) {
    $('checkerStatus').textContent = text;
    // mirror it on the top Sync checker button while something is happening or went wrong
    const top = $('syncCheckerTop'), busy = /^Syncing/.test(text), bad = /failed|stopped|Click Sync|did not allow|moved|Not connected/i.test(text);
    top.textContent = busy ? text.replace('checker activity', 'checker') : bad ? 'Checker: ' + (text.length > 48 ? text.slice(0, 47) + '…' : text) : 'Sync checker';
    top.title = text;
    clearTimeout(checkerStatus.t);
    if (!busy) checkerStatus.t = setTimeout(() => { top.textContent = 'Sync checker'; }, bad ? 15000 : 1500);
  }
  async function showCheckerStatus() {
    const { checkerSync } = await chrome.storage.local.get('checkerSync');
    if (!checkerSync || !checkerSync.path) return checkerStatus('Press Sync now to read the checker file.');
    checkerStatus('Last synced ' + new Date(checkerSync.t).toLocaleString() + ' (' + fmt(checkerSync.events) + ' checker clicks, ' + AT.fmtDur(checkerSync.minutes) + ' of active time in the file).');
  }


  // interactive = started by a click, so Chrome may show its file prompts
  // One sync at a time. A sync that's still making progress is never cut off (extra presses just
  // wait for it); one that makes no progress for 30 seconds is reported with the step it stalled on,
  // and the next press starts fresh.
  let syncing = null, syncBeat = 0, syncStep = '';
  function beat(step, msg) { syncBeat = Date.now(); syncStep = step; if (msg) checkerStatus(msg); }
  function syncChecker(interactive, pickNew) {
    if (syncing && Date.now() - syncBeat < 30000) return syncing;
    syncBeat = Date.now(); syncStep = 'starting';
    let watchdog;
    const run = new Promise(resolve => {
      watchdog = setInterval(() => {
        if (Date.now() - syncBeat < 30000) return;
        checkerStatus('Checker sync stalled while ' + syncStep + '. Press Sync now to try again.');
        resolve(false);
      }, 2000);
      syncCheckerNow(interactive, pickNew).then(resolve, () => resolve(false));
    }).finally(() => { clearInterval(watchdog); if (syncing === run) syncing = null; });
    syncing = run;
    return run;
  }
  // Saves checker lines straight into storage from this page (no round trip through the
  // background, which could stall). Same rules as before: checker clicks in 'ec:', minutes in 'tc:'.
  async function importCheckerHere(lines) {
    const byId = new Map(), minDay = {};
    for (const o of lines) {
      if (o && o.type === 'event' && o.ev && o.ev.t && o.ev.id) {
        const prev = byId.get(o.ev.id);
        if (!prev || !o.ev.fb || prev.fb) byId.set(o.ev.id, Object.assign({}, o.ev, { src: 'checker' }));
      } else if (o && o.type === 'minute' && o.h && o.m) {
        const k = AT.dayKey(o.m * 60000); (minDay[k] = minDay[k] || []).push(o);
      }
    }
    const evDay = {};
    for (const e of byId.values()) { const k = AT.dayKey(e.t); (evDay[k] = evDay[k] || []).push(e); }
    const eKeys = Object.keys(evDay), mKeys = Object.keys(minDay);
    if (!eKeys.length && !mKeys.length) return;
    const cur = await chrome.storage.local.get(eKeys.map(k => 'ec:' + k).concat(mKeys.map(k => 'tc:' + k)));
    const out = {};
    for (const k of eKeys) {
      const map = new Map((cur['ec:' + k] || []).map(e => [e.id, e]));
      for (const e of evDay[k]) { const old = map.get(e.id); if (!old || !e.fb || old.fb) map.set(e.id, e); }
      out['ec:' + k] = Array.from(map.values()).sort((a, b) => a.t - b.t);
    }
    for (const k of mKeys) {
      const obj = cur['tc:' + k] || {};
      for (const x of minDay[k]) { const key = x.h + '|' + x.m; if (!obj[key]) obj[key] = x.p || '/'; }
      out['tc:' + k] = obj;
    }
    await chrome.storage.local.set(out);
    const { dayIndex = [] } = await chrome.storage.local.get('dayIndex');   // read again right before writing
    const idx = new Set(dayIndex); eKeys.concat(mKeys).forEach(k => idx.add(k));
    await chrome.storage.local.set({ dayIndex: Array.from(idx).sort() });
  }
  // The checker's activity file is read straight from your Mac. This needs "Allow access to file
  // URLs" switched on for Action Tracker (chrome://extensions > Details). No file picker, no
  // permission prompt, nothing saved in the browser that can get stuck.
  const CHECKER_FILE = 'file:///Users/justinmartinez/Documents/action-tracker-data/checker-activity.jsonl';
  const checkerPath = () => (settings && settings.checkerFile) || CHECKER_FILE;
  async function syncCheckerNow(interactive) {
    const show = interactive;
    try {
      beat('checking file access', show && 'Syncing checker: opening the file…');
      const allowed = await new Promise(r => { try { chrome.extension.isAllowedFileSchemeAccess(r); } catch (e) { r(false); } });
      if (!allowed) { checkerStatus('Turn on "Allow access to file URLs" for Action Tracker: chrome://extensions > Action Tracker > Details. Then press Sync now.'); return false; }
      beat('reading the checker file', show && 'Syncing checker: reading the file…');
      let text;
      try {
        const res = await Promise.race([fetch(checkerPath(), { cache: 'no-store' }), new Promise((_, rej) => setTimeout(() => rej(new Error('reading the file took over 20 seconds')), 20000))]);
        text = await res.text();
      } catch (e) {
        checkerStatus('Couldn\'t read ' + checkerPath().replace('file://', '') + ' (' + (e.message || e) + '). Has the checker run on this Mac yet?');
        return false;
      }
      const prev = (await chrome.storage.local.get('checkerSync')).checkerSync || {};
      const resume = prev.path === checkerPath() && prev.chars > 0 && prev.chars <= text.length;
      const start = resume ? prev.chars : 0;
      let chunk = text.slice(start);
      const lastNl = chunk.lastIndexOf('\n');
      chunk = lastNl >= 0 ? chunk.slice(0, lastNl + 1) : '';     // a half written last line waits for next time
      const endAll = start + chunk.length;
      // each line with where it ends, so progress can be saved as it goes
      const rows = [];
      let pos = start;
      for (const line of chunk.split('\n')) {
        pos += line.length + 1;
        if (!line.trim()) continue;
        try { rows.push({ o: JSON.parse(line), end: pos }); } catch (e) { /* partial line */ }
      }
      // First sync with this version: everything up to the last sync was imported already,
      // so only newer lines are saved (10 minutes of overlap; repeats are skipped).
      const since = !resume && prev.t ? prev.t - 10 * 60000 : 0;
      const timeOf = o => (o.type === 'event' && o.ev ? o.ev.t : o.type === 'minute' ? o.m * 60000 : 0) || 0;
      let events = resume ? prev.events || 0 : 0, minutes = resume ? prev.minutes || 0 : 0;
      const minSeen = new Set();                                  // a minute counts once, however many windows logged it
      const count = o => { if (o.type === 'event' && o.ev && !o.ev.fb) events++; else if (o.type === 'minute' && !minSeen.has(o.m)) { minSeen.add(o.m); minutes++; } };
      let first = 0;
      if (since) { first = rows.findIndex(r => timeOf(r.o) >= since); if (first < 0) first = rows.length; }
      rows.slice(0, first).forEach(r => count(r.o));
      const STEP = 1500;
      for (let i = first; i < rows.length; i += STEP) {
        const part = rows.slice(i, i + STEP);
        const pct = Math.round(((i - first) / Math.max(1, rows.length - first)) * 100);
        beat('saving checker activity (' + pct + '%)', show && 'Syncing checker: saving ' + pct + '%…');
        const lines = part.map(r => r.o);
        lines.forEach(count);
        const keep = since ? lines.filter(o => timeOf(o) >= since) : lines;
        if (!keep.length) continue;
        await importCheckerHere(keep);
        await chrome.storage.local.set({ checkerSync: { t: since ? prev.t : Date.now(), events, minutes, path: checkerPath(), chars: part[part.length - 1].end } });
      }
      await chrome.storage.local.set({ checkerSync: { t: Date.now(), events, minutes, path: checkerPath(), chars: endAll } });
      beat('done', false);
      await showCheckerStatus();
      if (interactive) { const top = $('syncCheckerTop'); top.textContent = 'Synced ✓'; clearTimeout(checkerStatus.t); checkerStatus.t = setTimeout(() => { top.textContent = 'Sync checker'; }, 2000); }
      return true;
    } catch (err) {
      checkerStatus('Sync failed while ' + syncStep + ': ' + (err.message || err));
      return false;
    }
  }
  $('connectChecker').addEventListener('click', () => syncChecker(true));
  $('syncChecker').addEventListener('click', () => syncChecker(true));
  $('syncCheckerTop').addEventListener('click', async () => { if (await syncChecker(true)) load(); else setTab('settings'); });
  document.querySelectorAll('#source button').forEach(b => b.addEventListener('click', async () => {
    document.querySelectorAll('#source button').forEach(x => x.classList.toggle('sel', x === b));
    source = b.dataset.src;
    $('syncCheckerTop').hidden = source === 'you';
    load();                                                   // show what's saved right away
    if (source !== 'you') syncChecker(false).then(ok => { if (ok && source !== 'you') load(); }); // then add anything new
  }));
  // quietly pick up new checker activity when the dashboard opens or regains focus
  window.addEventListener('focus', () => { syncChecker(false).then(ok => { if (ok && source !== 'you') load(); }); });

  // ---------- refresh ----------
  // Pulls in the newest activity (yours and the checker's) and redraws, keeping every filter as is.
  async function refresh() {
    const b = $('refreshBtn');
    if (b.disabled) return;
    b.disabled = true; b.classList.add('spinning');
    const cap = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]); // never wait forever on one step
    try {
      // Checker file first, while the click still counts: Chrome only shows its file permission
      // prompt right after a click. Then redraw (load saves any waiting clicks before it reads).
      await cap(syncChecker(true).catch(() => false), 30000);
      await cap(load(), 15000);
    } catch (e) {
      console.warn('Action Tracker refresh failed', e);
    } finally {
      b.disabled = false; b.classList.remove('spinning');
    }
  }
  $('refreshBtn').addEventListener('click', refresh);

  // ---------- wiring ----------
  function setTab(name) {
    document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    for (const t of ['overview', 'events', 'settings']) $('tab-' + t).hidden = t !== name;
    $('filters').style.display = name === 'settings' ? 'none' : '';
    if (name === 'settings') { renderSettings(); showCheckerStatus(); }
    document.body.classList.toggle('wide', name === 'events');
    if (name === 'overview') { renderDaily(); renderTime(); renderHeatmap(); }
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  }
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  document.querySelectorAll('#range button').forEach(b => b.addEventListener('click', () => {
    custom = null;
    rangeDays = Number(b.dataset.days);
    markRange();
    load();
  }));
  // Custom dates: the boxes always show what you're looking at, so changing one keeps the other.
  // A From after the To (or a To before the From) moves both, which gives that single day.
  $('dayFrom').addEventListener('change', e => {
    const f = e.target.value; if (!f) return markRange();
    const k = rangeKeys(), to = k[k.length - 1];
    pickRange(f, f > to ? f : to);
  });
  $('dayTo').addEventListener('change', e => {
    const t = e.target.value; if (!t) return markRange();
    const from = rangeKeys()[0];
    pickRange(from > t ? t : from, t);
  });
  // Arrows move the whole window back or forward by its own length (a day, a week...)
  const stepRange = dir => { const k = rangeKeys(); pickRange(shiftDay(k[0], dir * k.length), shiftDay(k[k.length - 1], dir * k.length)); };
  $('dayPrev').addEventListener('click', () => stepRange(-1));
  $('dayNext').addEventListener('click', () => stepRange(1));
  $('siteFilter').addEventListener('change', () => load());
  $('toggleTable').addEventListener('click', e => {
    showTable = !showTable;
    e.target.setAttribute('aria-pressed', String(showTable));
    e.target.textContent = showTable ? 'Chart view' : 'Table view';
    renderDaily();
  });
  $('search').addEventListener('input', () => { evLimit = 500; renderEvents(); });
  let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { renderDaily(); renderTime(); renderHeatmap(); }, 120); });

  let live;
  chrome.storage.onChanged.addListener(ch => {
    if (ch.settings && ch.settings.newValue) {
      settings = Object.assign({}, AT.DEFAULT_SETTINGS, ch.settings.newValue);
      if (!$('tab-settings').hidden) renderSettings();
    }
    if (Object.keys(ch).some(k => /^(ev|tm|ec|tc|pv):/.test(k))) { clearTimeout(live); live = setTimeout(load, 1000); }
  });

  syncChecker(false);
  renderChips();
  setTab(['overview', 'events', 'settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : (settings.sites.length ? 'overview' : 'settings'));
  load();
})();
