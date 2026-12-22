// Warehouse stock app – front end (one page, pages switched by the #/ address)
'use strict';

const app = document.getElementById('app');

// ---------- language (English / Português do Brasil), remembered on this device ----------
let LANG = (() => { try { return localStorage.getItem('stock-lang') === 'pt' ? 'pt' : 'en'; } catch (e) { return 'en'; } })();
// t('Text {n}', { n: 3 }) – the English text is the key; PT holds the Brazilian Portuguese (see i18n.js)
function t(s, vars) {
  let out = s;
  if (LANG === 'pt') {
    if (PT[s]) out = PT[s];
    else for (const [re, fn] of PT_PATTERNS) { const m = s.match(re); if (m) { out = fn(...m.slice(1)); break; } }
  }
  if (vars) out = out.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
  return out;
}
const LOCALE = () => (LANG === 'pt' ? 'pt-BR' : 'en-GB');

// ---------- helpers ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const money = (p) => (p === null || p === undefined ? '–' : (p < 0 ? '-£' : '£') + (Math.abs(Number(p)) / 100).toFixed(2));
// "1.2" or "1.20" -> 120 pence; '' -> null; bad input -> undefined
function toPence(v) {
  v = String(v ?? '').trim().replace(/^£/, '').replace(',', '.');
  if (v === '') return null;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(v)) return undefined;
  return Math.round(parseFloat(v) * 100);
}
const CUR_SIGN = { GBP: '£', USD: '$', EUR: '€' };
// Cost cell in an imported sheet: "$12.50", "US$12.50", "12.50 €", "£4" … → { txt: '12.50', cur: 'USD' | 'EUR' | 'GBP' | '' }
function costCell(v) {
  let txt = String(v ?? '').trim(), cur = '';
  const m = txt.match(/^(US\$|\$|€|£)\s*(.*)$/i) || txt.match(/^(.*?)\s*(\$|€|£|USD|EUR|GBP)$/i);
  if (m) {
    const sign = (/^(US\$|\$|€|£)/i.test(m[1]) ? m[1] : m[2]).toUpperCase();
    txt = /^(US\$|\$|€|£)/i.test(m[1]) ? m[2] : m[1];
    cur = sign.includes('$') || sign === 'USD' ? 'USD' : sign === '€' || sign === 'EUR' ? 'EUR' : 'GBP';
  }
  return { txt: txt.trim(), cur };
}
// Currency of the cost prices in a sheet being imported (remembered on this device). A Currency column or a $ / € sign in a cell wins.
let IMPORT_CUR = (() => { try { return localStorage.getItem('stock-import-cur') || 'GBP'; } catch (e) { return 'GBP'; } })();
function importCurHtml() {
  return `<div class="imp-cur"><b>${t('Cost prices in the sheet are in')}</b>
    <div class="toggles" data-impcur>${Object.entries(CUR_SIGN).map(([k, v]) => `<button type="button" class="tgl" data-cur="${k}" aria-pressed="${IMPORT_CUR === k}">${v} ${k}</button>`).join('')}</div>
    <p class="note">${t('Sell prices are always £. $ and € costs are changed to £ with today\'s rate (or a Rate column), and the original price is kept on the part.')}</p></div>`;
}
function bindImportCur(root, onChange) {
  root.querySelector('[data-impcur]').onclick = (ev) => {
    const b = ev.target.closest('[data-cur]'); if (!b || b.dataset.cur === IMPORT_CUR) return;
    IMPORT_CUR = b.dataset.cur; saveSetting('stock-import-cur', IMPORT_CUR === 'GBP' ? '' : IMPORT_CUR);
    root.querySelectorAll('[data-impcur] [data-cur]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.cur === IMPORT_CUR));
    onChange();
  };
}
const curMoney = (c, cur) => (c === null || c === undefined ? '' : (CUR_SIGN[cur] || '') + (c / 100).toFixed(2));
// today's rates (£ for $1 / €1), fetched once per page load
let RATES = null;
async function getRates() { if (!RATES) RATES = await api('rates'); return RATES; }
const penceIn = (p) => (p === null || p === undefined ? '' : (p / 100).toFixed(2));
function niceDateTime(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit' });
}
// Phones: don't jump into the first box when a form opens (the keyboard covers the form). PCs: do.
function deskFocus(el) { if (el && matchMedia('(hover: hover) and (pointer: fine)').matches) el.focus(); }
// Suggested SKU: Part ID, colour, -U for used (the server makes the same suggestion)
// Part IDs are shown with at least 4 digits: 3 → 0003
const pad4 = (v) => { const s = String(v ?? '').trim(); return /^\d{1,3}$/.test(s) ? s.padStart(4, '0') : s; };
function skuFor(no, colour, used) {
  const c = String(colour || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  return [pad4(no), c, used ? 'U' : ''].filter(Boolean).join('-');
}

class ApiError extends Error { constructor(msg, status, data) { super(msg); this.status = status; this.data = data; } }
async function api(path, options = {}) {
  const res = await fetch('api/' + path, {
    ...options,
    headers: { 'content-type': 'application/json', 'x-stock-app': '1' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('auth/')) { ME = null; showLogin(t('Please sign in again')); }
    throw new ApiError(t(data.error || 'Something went wrong'), res.status, data);
  }
  return data;
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3500);
}

// ---------- shared data (loaded once, refreshed after changes) ----------
let ME = null;
const isViewer = () => !!ME && ME.role === 'viewer'; // view-only login: sees everything, changes nothing
let CATS = [];   // all categories, archived too
let PARTS = [];  // all parts, archived too, with variants and stock
let SETTINGS = { shops: ['Shop 1', 'Shop 2'] };
async function loadCats() { CATS = await api('categories'); return CATS; }
async function loadParts() { PARTS = await api('parts'); PT_BY_NO = new Map(PARTS.filter((p) => p.name_pt).map((p) => [p.part_no, p.name_pt])); return PARTS; }
// Part names in the language the app is shown in: Portuguese (if there is one) when the app is in PT-BR
let PT_BY_NO = new Map();
const PN = (x) => (LANG === 'pt' && x ? x.name_pt || PT_BY_NO.get(x.part_no) || x.name : x ? x.name : '');
const PNOTES = (p) => (LANG === 'pt' && p.notes_pt ? p.notes_pt : p.notes);
// search text for a part: both languages
const PSEARCH = (p) => [p.part_no, p.name, p.name_pt, p.order_name, p.notes, p.notes_pt];
let TEMP_CATS = []; // new main categories from an Excel import, until they are really made
const catById = (id) => CATS.find((c) => c.id === id) || TEMP_CATS.find((c) => c.id === id);
const mainCats = (all = false) => CATS.filter((c) => !c.parent_id && (all || !c.deleted));
const subCats = (pid, all = false) => CATS.filter((c) => c.parent_id === pid && (all || !c.deleted));
// category names in the language the app is shown in
const CN = (c) => (c ? (LANG === 'pt' && c.name_pt ? c.name_pt : c.name) : '');
function catPath(id) {
  const c = catById(id);
  if (!c) return t('No category');
  const p = c.parent_id ? catById(c.parent_id) : null;
  return p ? `${CN(p)} › ${CN(c)}` : CN(c);
}
// Position of a category: 1 = first. Main categories among themselves, sub-categories inside their main category.
const catPos = (c) => (c.parent_id ? subCats(c.parent_id, true) : mainCats(true)).filter((x) => !x.deleted || x.id === c.id).indexOf(c) + 1;
// Sort key for parts: main category position, then sub-category position (parts sitting directly in the main come first)
function catRank(id) {
  const c = catById(id);
  if (!c) return [9999, 0];
  const m = c.parent_id ? catById(c.parent_id) : c;
  return [mainCats(true).indexOf(m), c.parent_id ? subCats(m.id, true).indexOf(c) + 1 : 0];
}
const topOf = (id) => { const c = catById(id); return c ? (c.parent_id || c.id) : null; };
const rangeText = (c) => (c.range_from !== null && c.range_from !== undefined ? `${c.range_from}–${c.range_to}` : '');
const liveVariants = (p) => p.variants.filter((v) => !v.deleted);
const versionName = (v) => [v.colour || (v.used ? '' : t('No type')), v.used ? t('Used') : ''].filter(Boolean).join(' · ');
const costOf = (p, v) => (v.cost_pence ?? p.cost_pence);
const sellOf = (p, v) => (v.sell_pence ?? p.sell_pence);
// "£5.00" or "£5.00–£9.00" when the part's types have different prices
function priceSpan(p, of) {
  const xs = liveVariants(p).filter((v) => !v.used).map((v) => of(p, v)).filter((x) => x !== null && x !== undefined);
  if (!xs.length) return money(of === costOf ? p.cost_pence : p.sell_pence);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`;
}
// Low stock: only parts with Track on. A colour (new stock) is low at or below the part's "Low at" number.
// state 'order' = something low is not on an open order yet; 'ordered' = everything low is already on order
function lowInfo(p) {
  if (!p.track || p.deleted) return null;
  const at = p.low_at ?? 1;
  const low = liveVariants(p).filter((v) => !v.used && v.stock <= at);
  if (!low.length) return null;
  return { low, at, state: low.every((v) => v.on_order > 0) ? 'ordered' : 'order' };
}
const onOrderQty = (p) => liveVariants(p).filter((v) => !v.used).reduce((a, v) => a + (v.on_order || 0), 0);

// Category picker: main categories, with their sub-categories underneath
function catOptions(selected) {
  return mainCats().map((m) => {
    const subs = subCats(m.id);
    return `<option value="${m.id}" ${m.id === selected ? 'selected' : ''}>${esc(CN(m))}${rangeText(m) ? ` (${rangeText(m)})` : ''}</option>`
      + subs.map((s) => `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>&nbsp;&nbsp;› ${esc(CN(s))}${rangeText(s) ? ` (${rangeText(s)})` : ''}</option>`).join('');
  }).join('');
}

// ---------- pages ----------
function pageMenu() {
  app.innerHTML = `
    <h1>${t('Menu')}</h1>${isViewer() ? `<p class="info">👁 ${t('View only: you can look at everything, but not change anything.')}</p>` : ''}
    <nav class="menu-grid">
      <a class="ybox low-tile" href="#/parts"><b>${t('Parts')}</b><small>${t('Stock, types & used')}</small><small data-low-sum></small></a>
      <a class="ybox" href="#/turnover"><b>${t('Turnover')}</b><small>${t('Orders in, stock out to the shops')}</small></a>
      <a class="ybox" href="#/counts"><b>${t('Stock counts')}</b><small>${t('Count, compare, correct')}</small></a>
      <a class="ybox" href="#/reports"><b>${t('Reports')}</b><small>${t('Movements, shops, stock, orders')}</small></a>
      <a class="ybox" href="#/settings"><b>${t('Settings')}</b><small>${t('Categories, shops, backups')}</small></a>
    </nav>
`;
  loadParts().then(() => {
    const el = app.querySelector('[data-low-sum]');
    if (!el) return;
    const l = PARTS.map(lowInfo).filter(Boolean);
    const a = l.filter((x) => x.state === 'order').length, b = l.length - a;
    el.textContent = l.length ? t('Low stock: {a} to order · {b} ordered', { a, b }) : '';
    el.closest('a').classList.toggle('alert', a > 0);
    if (a > 0) el.closest('a').href = '#/parts/low';
  }).catch(() => {});
}

// ===================== LOW STOCK =====================
async function pageLow(host) {
  host.innerHTML = `
    <p class="note" style="margin-bottom:12px">${t('Parts with Track on, where a type is at or below its "Low at" number. Turn Track on or off in the part\'s card. A part stays here, tagged Ordered, until the order arrives.')}</p>
    <div id="low-body"><p class="note">${t('Loading…')}</p></div>`;
  const body = document.getElementById('low-body');
  try { await Promise.all([loadParts(), CATS.length ? null : loadCats()]); } catch (e) { body.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  const rows = PARTS.map((p) => ({ p, l: lowInfo(p) })).filter((x) => x.l).sort((x, y) => byName(x.p, y.p));
  const line = ({ p, l }) => `<li class="card low-line" data-no="${esc(p.part_no)}"><div class="head" tabindex="0" role="button"><div>
      <div class="title">${esc(PN(p))}${p.order_name ? ` <span class="ord-name">(${esc(p.order_name)})</span>` : ''}</div>
      <div class="alt">ID: ${esc(p.part_no)} · ${esc(catPath(p.category_id))}</div>
      ${l.low.map((v) => `<div class="sub row3"><span>${v.colour ? esc(versionName(v)) + ': ' : ''}${t('Stock: {n}', { n: v.stock })} · ${t('low at {n}', { n: l.at })}</span><span class="tags">${v.stock <= 0 ? `<span class="badge out-tag">${t('Out of stock')}</span>` : `<span class="badge low-tag">${t('Low')}</span>`}${v.on_order ? `<span class="badge amber">${t('Ordered: {n}', { n: v.on_order })}</span>` : ''}</span></div>`).join('')}
    </div></div></li>`;
  const toOrder = rows.filter((x) => x.l.state === 'order'), ordered = rows.filter((x) => x.l.state === 'ordered');
  body.innerHTML = !rows.length ? `<p class="check good">${t('Nothing is low. Only parts with Track on are watched.')}</p>` : `
    <h2 class="low-h">🛒 ${t('To order')} (${toOrder.length})</h2>
    <ul class="list">${toOrder.length ? toOrder.map(line).join('') : `<li class="empty">${t('Nothing to order.')}</li>`}</ul>
    <h2 class="low-h">📦 ${t('Ordered, waiting')} (${ordered.length})</h2>
    <ul class="list">${ordered.length ? ordered.map(line).join('') : `<li class="empty">${t('Nothing on order.')}</li>`}</ul>`;
  body.onclick = (ev) => {
    const c = ev.target.closest('.low-line');
    if (!c) return;
    F.q = c.dataset.no; F.top = ''; F.subs = []; F.arch = false;
    location.hash = '#/parts';
  };
}

// ===================== PARTS =====================
// top: one main category or '' (all); subs: any number of its sub-categories (none = the whole main category)
const F = { q: '', top: '', subs: [], arch: false, stock: false };

const byName = (a, b) => PN(a).localeCompare(PN(b), LANG === 'pt' ? 'pt-BR' : 'en-GB', { sensitivity: 'base', numeric: true });
// Parts page: tabs Parts and Low stock
const lowCount = () => PARTS.map(lowInfo).filter((x) => x && x.state === 'order').length;
function partsTabs(cur) {
  const n = lowCount();
  return `<h1>${t('Parts')}</h1>${tabsHtml('parts', [['all', t('All parts')], ['low', t('Low stock') + (n ? ` <span class="nbadge">${n}</span>` : '')]], cur)}`;
}
async function pageParts(tab) {
  if (tab === 'low') {
    app.innerHTML = partsTabs('low') + '<div id="low-host"></div>';
    await pageLow(document.getElementById('low-host'));
    app.querySelector('.tabs').outerHTML = partsTabs('low').replace(/^<h1>.*?<\/h1>/, ''); // parts have loaded now: refresh the tab's number
    return;
  }
  app.innerHTML = partsTabs('all') + `
    <div class="page-head"><h2>${t('All parts')}</h2><span class="cat-btns"><button class="ybox small white" id="more" type="button" aria-expanded="false" aria-label="${esc(t('More'))}">⋯</button>
      <button class="ybox small" id="add" type="button">+ ${t('New part')}</button></span></div>
    <div id="more-row" class="chips more-grid" hidden><div class="more-acts"><button class="chip" id="imp" type="button">📥 ${t('Import from Excel')}</button><button class="chip" id="gs" type="button">🔄 ${t('Check my Google Sheet')}</button><button class="chip" id="exp" type="button">⬇ ${t('Download my parts list')}</button>
      <button type="button" class="chip" id="arch-btn" aria-pressed="${F.arch}">🗄 ${t('Show archived parts')}</button></div>
      <div class="more-filters"><button type="button" class="chip stock-tgl" id="stock-btn" aria-pressed="${F.stock}">📦 ${t('In stock only')}<b>${F.stock ? t('On') : t('Off')}</b></button></div></div>
    <input id="q" type="search" placeholder="${esc(t('Search: name, order name, Part ID or SKU'))}" value="${esc(F.q)}" style="margin-bottom:14px">
    <div id="filters"></div>
    <div id="form"></div>
    <div id="totals" class="note" style="margin-bottom:8px"></div>
    <ul class="list" id="list"><li class="empty">${t('Loading…')}</li></ul>`;
  const listEl = document.getElementById('list');
  const formEl = document.getElementById('form');
  try { await Promise.all([loadCats(), loadParts()]); } catch (e) { listEl.innerHTML = `<li class="empty">${esc(e.message)}</li>`; return; }
  // coming to Parts from another page opens the first main category (unless a search was set, e.g. from Low stock)
  if (PARTS_FRESH && !F.q.trim() && !F.arch) { F.top = mainCats()[0]?.id || ''; F.subs = []; }
  PARTS_FRESH = false;
  { const tb = app.querySelector('.tabs'); if (tb) tb.outerHTML = partsTabs('all').replace(/^<h1>.*?<\/h1>/, ''); }
  if (!mainCats().length) {
    listEl.innerHTML = `<li class="empty">${t('Start by adding your categories.')} <a href="#/settings/categories">${t('Go to Categories')}</a></li>`;
    document.getElementById('add').hidden = true;
    document.getElementById('imp').hidden = true;
    document.getElementById('exp').hidden = true;
    return;
  }
  document.getElementById('imp').onclick = () => { document.getElementById('more-row').hidden = true; importPanel(formEl, async () => { await loadParts(); render(); }); };
  document.getElementById('gs').onclick = () => { document.getElementById('more-row').hidden = true; gsheetCheck(formEl, async () => { await loadParts(); render(); }); };
  document.getElementById('exp').onclick = () => { document.getElementById('more-row').hidden = true; exportPanel(formEl); };
  document.getElementById('add').onclick = () => openPartForm(formEl, null, async () => { await loadParts(); render(); });
  const moreRow = document.getElementById('more-row');
  if (F.arch) moreRow.hidden = false;
  document.getElementById('more').onclick = (ev) => { moreRow.hidden = !moreRow.hidden; ev.currentTarget.setAttribute('aria-expanded', String(!moreRow.hidden)); };
  const setStock = (on) => { F.stock = on; const b = document.getElementById('stock-btn'); b.setAttribute('aria-pressed', String(on)); b.querySelector('b').textContent = on ? t('On') : t('Off'); render(); };
  document.getElementById('stock-btn').onclick = () => setStock(!F.stock);
  document.getElementById('arch-btn').onclick = (ev) => { F.arch = !F.arch; ev.currentTarget.setAttribute('aria-pressed', String(F.arch)); render(); };
  const q = document.getElementById('q');
  q.addEventListener('input', () => { F.q = q.value; render(); });

  // Category buttons. Main: one at a time, tap it again to see everything. Sub-categories: tap to turn on or off, several at once.
  function filtersHtml() {
    const subs = F.top ? subCats(F.top) : [];
    return `<div class="chips">${mainCats().map((c) => `<button type="button" class="chip" data-top="${c.id}" aria-pressed="${F.top === c.id}">${esc(CN(c))}</button>`).join('')}</div>
      ${subs.length ? `<div class="chips sub-chips">${subs.map((c) => `<button type="button" class="chip" data-sub="${c.id}" aria-pressed="${F.subs.includes(c.id)}">${esc(CN(c))}</button>`).join('')}</div>` : ''}
      ${F.stock ? `<p class="note">📦 ${t('In stock only')} · <button type="button" class="btn-plain" data-stock-off>${t('Show all')}</button></p>` : ''}
      ${F.arch ? `<p class="note">🗄 ${t('Showing archived parts')} · <button type="button" class="btn-plain" data-arch-off>${t('Back to normal')}</button></p>` : ''}`;
  }
  document.getElementById('filters').onclick = (ev) => {
    if (ev.target.closest('[data-stock-off]')) return setStock(false);
    const b = ev.target.closest('[data-top],[data-sub],[data-arch-off]');
    if (!b) return;
    if (b.hasAttribute('data-arch-off')) { F.arch = false; document.getElementById('arch-btn').setAttribute('aria-pressed', 'false'); }
    else if (b.dataset.top) { F.top = F.top === b.dataset.top ? '' : b.dataset.top; F.subs = []; }
    else F.subs = F.subs.includes(b.dataset.sub) ? F.subs.filter((x) => x !== b.dataset.sub) : [...F.subs, b.dataset.sub];
    render();
  };

  function matches(p) {
    if (!!p.deleted !== F.arch) return false;
    if (F.stock && !liveVariants(p).some((v) => !v.used && v.stock > 0)) return false; // In stock only: some new stock
    const vs = liveVariants(p);
    const s = F.q.trim().toLowerCase();
    // typing a search looks in every category
    if (s) return [...PSEARCH(p), ...vs.map((v) => v.sku), ...vs.map((v) => v.colour)].some((x) => String(x || '').toLowerCase().includes(s));
    if (F.top && topOf(p.category_id) !== F.top) return false;
    if (F.subs.length && !F.subs.includes(p.category_id)) return false;
    return true;
  }

  function render() {
    document.getElementById('filters').innerHTML = filtersHtml();
    // grouped by main category, then sub-category (in their order numbers), A to Z inside each group
    const rank = new Map(PARTS.map((p) => [p.id, catRank(p.category_id)]));
    const rows = PARTS.filter(matches).sort((a, b) => { const x = rank.get(a.id), y = rank.get(b.id); return x[0] - y[0] || x[1] - y[1] || byName(a, b); });
    let lastCat = null;
    const grpHead = (p) => { if (p.category_id === lastCat) return ''; lastCat = p.category_id; return `<li class="grp-h">${esc(catPath(p.category_id))}</li>`; };
    // stock shown is new stock; used stock is shown as its own small tag
    let units = 0, used = 0, value = 0;
    for (const p of rows) for (const v of liveVariants(p)) { if (v.used) used += v.stock; else units += v.stock; value += v.stock * (costOf(p, v) || 0); }
    document.getElementById('totals').textContent = t('{n} parts · {u} in stock · {v} at cost', { n: rows.length, u: units, v: money(value) }) + (used ? ' · ' + t('Used: {n}', { n: used }) : '')
      + (F.q.trim() && (F.top || F.subs.length) ? ' · ' + t('searching all categories') : '');
    listEl.innerHTML = rows.length ? rows.map((p) => grpHead(p) + (() => {
      const all = liveVariants(p);
      const vs = all.filter((v) => !v.used);
      const newQ = vs.reduce((a, v) => a + v.stock, 0);
      const usedVs = all.filter((v) => v.used);
      const usedQ = usedVs.reduce((a, v) => a + v.stock, 0);
      const stockTxt = t('Stock: {n}', { n: newQ });
      const usedTag = usedVs.length ? `<span class="badge used-tag">${t('Used: {n}', { n: usedQ })}</span>` : '';
      const thumb = p.photo_id ? `<img class="thumb" src="api/photos/${esc(p.photo_id)}?size=thumb" alt="" loading="lazy">` : '<div class="thumb none"></div>';
      const neg = all.some((v) => v.stock < 0);
      const li = lowInfo(p), oq = onOrderQty(p);
      const out = !p.deleted && vs.length && newQ <= 0; // no new stock at all (used stock doesn't count)
      const lowTags = (out ? `<span class="badge out-tag">${t('Out of stock')}</span>` : li ? `<span class="badge low-tag">${t('Low')}</span>` : '') + (oq ? `<span class="badge amber">${t('Ordered')}</span>` : '');
      return `<li class="card" data-id="${p.id}">
        <div class="head has-thumb" tabindex="0" role="button" aria-expanded="false">${thumb}<div>
          <div class="title">${esc(PN(p))}${p.deleted ? `<span class="badge grey">${t('Archived')}</span>` : ''}${neg ? `<span class="nbadge">${t('Below zero')}</span>` : ''}</div>
          <div class="alt">ID: ${esc(p.part_no)} · ${t('Cost')}: ${priceSpan(p, costOf)} · ${t('Sell')}: ${priceSpan(p, sellOf)}</div>
          <div class="sub row3"><span>${esc(catPath(p.category_id))} · ${esc(stockTxt)}${vs.length > 1 ? ' · ' + t('{n} types', { n: vs.length }) : ''}</span><span class="tags">${lowTags}${usedTag}</span></div>
        </div></div>
        <div class="details" hidden></div></li>`;
    })()).join('') : `<li class="empty">${t('No parts match.')}</li>`;
  }
  render();

  listEl.addEventListener('click', (ev) => {
    const head = ev.target.closest('.head');
    if (!head) return;
    toggleCard(head.closest('.card'));
  });
  listEl.addEventListener('keydown', (ev) => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('head')) { ev.preventDefault(); toggleCard(ev.target.closest('.card')); }
  });
  function toggleCard(card) {
    const det = card.querySelector('.details');
    const head = card.querySelector('.head');
    const open = det.hidden;
    det.hidden = !open;
    head.setAttribute('aria-expanded', String(open));
    if (open) partDetails(det, PARTS.find((p) => p.id === card.dataset.id), async () => { await loadParts(); render(); reopen(card.dataset.id); }, formEl, render);
  }
  function reopen(id) {
    const card = listEl.querySelector(`.card[data-id="${id}"]`);
    if (card) toggleCard(card);
  }
}

// Delete needs a second tap: the first one turns the button into "Tap again to delete for good"
function secondTap(btn) {
  if (btn.dataset.armed) return true;
  btn.dataset.armed = '1';
  btn.textContent = t('Tap again to delete for good');
  setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = '🗑 ' + t('Delete'); } }, 5000);
  return false;
}
function partDetails(el, p, refresh, formEl, render) {
  const vs = p.variants.filter((v) => !v.deleted);
  el.innerHTML = `
    <div class="det2">
      <div><b>${t('Part ID')}</b><span>${esc(p.part_no)}</span></div>
      <div><b>${t('Order name')}</b><span>${p.order_name ? esc(p.order_name) : '–'}</span></div>
      <div><b>${t('Category')}</b><span>${esc(catPath(p.category_id))}</span></div>
      <div><b>${t('Sell price')}</b><span>${money(p.sell_pence)}</span></div>
      <div class="wide"><b>${t('Cost price')}</b><span>${money(p.cost_pence)}${p.cost_cur ? ` <small class="note">(${t('from {a} at {r}', { a: curMoney(p.cost_orig, p.cost_cur), r: p.cost_rate })})</small>` : ''}</span></div>
      ${PNOTES(p) ? `<div class="wide"><b>${t('Notes')}</b><span>${esc(PNOTES(p))}</span></div>` : ''}
      ${p.name_pt || p.notes_pt ? `<div class="wide"><b>${LANG === 'pt' ? t('In English') : t('In Portuguese')}</b><span>${esc(LANG === 'pt' ? p.name : p.name_pt || '')}${(LANG === 'pt' ? p.notes : p.notes_pt) ? `<br><small class="note">${esc(LANG === 'pt' ? p.notes : p.notes_pt)}</small>` : ''}</span></div>` : ''}
    </div>
    ${p.deleted ? '' : `<div class="track-row">
      <button type="button" class="chip" data-act="track" aria-pressed="${p.track ? 'true' : 'false'}" ${isViewer() ? 'disabled' : ''}>🔔 ${t('Track')}: ${p.track ? t('On') : t('Off')}</button>
      ${p.track ? `<label class="low-at">${t('Low at')}<input type="number" inputmode="numeric" min="0" step="1" data-low value="${p.low_at ?? 1}" ${isViewer() ? 'disabled' : ''}></label>` : ''}
    </div>`}
    <table class="vt"><thead><tr><th>${t('Type')}</th><th>SKU</th><th class="num">${t('Stock')}</th><th class="num">${t('Cost')}</th><th class="num">${t('Sell')}</th></tr></thead>
      <tbody>${vs.map((v) => `<tr><td>${esc(versionName(v))}<br><small class="note">${v.last_counted ? t('Last counted {d}', { d: niceDate(v.last_counted.slice(0, 10)) }) : t('Never counted')}</small></td><td>${esc(v.sku)}</td><td class="num${v.stock < 0 ? ' neg' : ''}">${v.stock}</td><td class="num">${money(costOf(p, v))}</td><td class="num">${money(sellOf(p, v))}</td></tr>`).join('')}</tbody></table>
    <div class="photo-row">
      ${p.photo_count ? '<div class="det-photos"></div>' : ''}
      ${p.deleted ? '' : `<label class="ybox small white file-btn" data-act="photo">📷 ${t('Take photo')}<input type="file" accept="image/*" capture="environment" hidden data-cam></label>`}
    </div>
    ${p.deleted ? '' : `<div class="actions stock-btns">
      <button type="button" class="ybox small" data-act="used">+ ${t('Add used')}</button>
      <button type="button" class="ybox small" data-act="adjust">± ${t('Adjust stock')}</button>
    </div>`}
    <div class="actions end">
      <button type="button" class="btn-plain" data-act="hist">🕘 ${t('History')}</button>
      <span class="end-btns">${p.deleted ? `<button type="button" class="ybox small white" data-act="restore">${t('Restore')}</button><button type="button" class="btn-plain btn-danger" data-act="delete">🗑 ${t('Delete')}</button>`
        : `<button type="button" class="ybox small white" data-act="edit">${t('Edit')}</button>`}</span>
    </div>
    <div class="sub-form"></div>`;
  if (p.photo_count) {
    api(`parts/${p.id}/photos`).then((ids) => {
      el.querySelector('.det-photos').innerHTML = ids.map((id) => `<a href="api/photos/${id}" target="_blank" rel="noopener"><img src="api/photos/${id}?size=thumb" alt="" loading="lazy"></a>`).join('');
    }).catch(() => {});
  }
  const sub = el.querySelector('.sub-form');
  const lowIn = el.querySelector('[data-low]');
  if (lowIn) lowIn.onchange = async () => {
    try { await api(`parts/${p.id}/track`, { method: 'POST', body: { track: true, low_at: lowIn.value } }); toast(t('Saved')); await refresh(); } catch (e) { toast(e.message); }
  };
  const cam = el.querySelector('[data-cam]');
  if (cam) cam.onchange = async () => {
    const file = cam.files[0];
    if (!file) return;
    toast(t('Uploading photo…'));
    try { await uploadPhoto(p.id, file); toast(t('Photo added')); await refresh(); } catch (e) { toast(e.message); }
    cam.value = '';
  };
  el.onclick = async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (!act || act === 'photo') return;
    if (act === 'edit') return editInPlace(el, p, refresh);
    if (act === 'track') {
      try { await api(`parts/${p.id}/track`, { method: 'POST', body: { track: !p.track, low_at: p.low_at ?? 1 } }); await refresh(); } catch (e) { toast(e.message); }
      return;
    }
    if (act === 'used') return usedForm(sub, p, refresh);
    if (act === 'adjust') return adjustForm(sub, p, refresh);
    if (act === 'hist') return partHistory(sub, p);
    if (act === 'restore') {
      try { await api(`parts/${p.id}/restore`, { method: 'POST', body: {} }); toast(t('Restored')); await refresh(); } catch (e) { toast(e.message); }
    }
    if (act === 'delete') {
      if (!secondTap(ev.target.closest('[data-act]'))) return;
      try {
        const r = await api(`parts/${p.id}/delete`, { method: 'POST', body: {} });
        toast(r.kept_for_history ? t('Deleted. Its past movements stay in reports and history.') : t('Deleted'));
        await loadParts(); render();
      } catch (e) { toast(e.message); }
    }
  };
}

// Add used stock: makes the Used version the first time (SKU ending -U), then just adds stock
function usedForm(el, p, done) {
  const news = liveVariants(p).filter((v) => !v.used);
  const usedOf = (colour) => liveVariants(p).find((v) => v.used && (v.colour || '').toLowerCase() === (colour || '').toLowerCase());
  el.innerHTML = `<form class="panel" novalidate>
    <h2>${t('Add used stock')}</h2>
    ${news.length > 1 || news[0]?.colour ? `<label>${t('Type')}<select name="colour">${news.map((v) => `<option value="${esc(v.colour || '')}">${esc(v.colour || t('No type'))}</option>`).join('')}</select></label>` : ''}
    <p class="note" data-info></p>
    <label>${t('How many')}<input name="qty" type="number" inputmode="numeric" min="1" step="1" style="max-width:160px"></label>
    <p class="note">${t('Cost: the part\'s own cost price ({c}), as it was bought new.', { c: money(p.cost_pence) })}</p>
    <label>${t('Note (optional)')}<input name="note" type="text" maxlength="500" placeholder="${esc(t('e.g. from a stripped bike'))}"></label>
    <div class="actions"><button type="submit" class="ybox small">${t('Add')}</button><button type="button" class="btn-plain" data-act="x">${t('Cancel')}</button></div>
  </form>`;
  const f = el.querySelector('form');
  const info = () => {
    const colour = f.elements.colour ? f.elements.colour.value : (news[0]?.colour || '');
    const u = usedOf(colour);
    f.querySelector('[data-info]').textContent = u
      ? t('Used version {s}: {n} in stock now.', { s: u.sku, n: u.stock })
      : t('First used stock for this one: a Used version with SKU {s} will be made.', { s: skuFor(p.part_no, colour, true) });
  };
  info();
  f.elements.colour?.addEventListener('change', info);
  deskFocus(f.elements.qty);
  f.querySelector('[data-act=x]').onclick = (ev) => { ev.stopPropagation(); el.innerHTML = ''; };
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await api('moves', { method: 'POST', body: { type: 'used_in', part_id: p.id, colour: f.elements.colour ? f.elements.colour.value : (news[0]?.colour || null),
        qty: Number(f.elements.qty.value), note: f.elements.note.value } });
      toast(t('Added. {s} now has {n}', { s: r.sku, n: r.stock }));
      await done();
    } catch (e) { toast(e.message); }
  };
}

const REASONS = [['damaged', 'Damaged'], ['lost', 'Lost'], ['found', 'Found'], ['miscounted', 'Miscounted'], ['other', 'Other']];
function adjustForm(el, p, done) {
  const vs = liveVariants(p);
  el.innerHTML = `<form class="panel" novalidate>
    <h2>${t('Adjust stock')}</h2>
    ${vs.length > 1 ? `<label>${t('Version')}<select name="variant">${vs.map((v) => `<option value="${v.id}">${esc(versionName(v))} – ${esc(v.sku)} (${v.stock})</option>`).join('')}</select></label>` : `<p class="note">${esc(vs[0].sku)}: ${t('{n} in stock now', { n: vs[0].stock })}</p>`}
    <div class="toggles" data-dir><button type="button" class="tgl" data-d="1" aria-pressed="false">+ ${t('Add')}</button><button type="button" class="tgl" data-d="-1" aria-pressed="true">− ${t('Remove')}</button></div>
    <label>${t('How many')}<input name="qty" type="number" inputmode="numeric" min="1" step="1"></label>
    <div class="toggles" data-reasons>${REASONS.map(([k, l]) => `<button type="button" class="tgl" data-r="${k}" aria-pressed="false">${t(l)}</button>`).join('')}</div>
    <label>${t('Note')}<input name="note" type="text" maxlength="500"></label>
    <div data-warn></div>
    <div class="actions"><button type="submit" class="ybox small">${t('Save')}</button><button type="button" class="btn-plain" data-act="x">${t('Cancel')}</button></div>
  </form>`;
  const f = el.querySelector('form');
  let dir = -1, reason = '';
  f.querySelector('[data-dir]').onclick = (ev) => {
    const b = ev.target.closest('[data-d]'); if (!b) return;
    dir = Number(b.dataset.d);
    f.querySelectorAll('[data-d]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  };
  f.querySelector('[data-reasons]').onclick = (ev) => {
    const b = ev.target.closest('[data-r]'); if (!b) return;
    reason = b.dataset.r;
    f.querySelectorAll('[data-r]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  };
  f.querySelector('[data-act=x]').onclick = (ev) => { ev.stopPropagation(); el.innerHTML = ''; };
  deskFocus(f.elements.qty);
  async function send(confirm) {
    const body = { type: 'adjust', variant_id: f.elements.variant ? f.elements.variant.value : vs[0].id, qty: dir * Number(f.elements.qty.value), reason, note: f.elements.note.value, confirm };
    try {
      const r = await api('moves', { method: 'POST', body });
      toast(t('Saved. Stock is now {n}', { n: r.stock }));
      await done();
    } catch (e) {
      if (e.status === 409) {
        const w = f.querySelector('[data-warn]');
        w.innerHTML = `<p class="check bad">${t('Stock is {s}. This would make it {a}. Are you sure?', { s: e.data.stock, a: e.data.after })}</p>
          <div class="actions"><button type="button" class="ybox small" data-act="yes">${t('Yes, save anyway')}</button></div>`;
        w.querySelector('[data-act=yes]').onclick = (x) => { x.stopPropagation(); send(true); };
      } else toast(e.message);
    }
  }
  f.onsubmit = (ev) => { ev.preventDefault(); send(false); };
}

const MOVE_NAME = { opening: 'Opening stock', received: 'Received', sent: 'Sent to shop', adjust: 'Adjustment', count: 'Count', used_in: 'Used stock added' };
async function partHistory(el, p) {
  el.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  try {
    const [moves, log] = await Promise.all([api(`parts/${p.id}/moves`), api(`changelog?record=${p.id}`)]);
    el.innerHTML = `<div class="panel"><h2>🕘 ${t('History')}</h2>
      <h3 class="hist-h">${t('Stock movements')}</h3>
      ${moves.length ? `<ul class="hist-list">${moves.map((m) => `<li><strong class="${m.qty < 0 ? 'neg' : ''}">${m.qty > 0 ? '+' : ''}${m.qty}</strong> · ${esc(t(MOVE_NAME[m.type] || m.type))}${m.reason ? ' (' + esc(t(REASONS.find(([k]) => k === m.reason)?.[1] || m.reason)) + ')' : ''}${m.shop ? ' → ' + esc(m.shop) : ''}
        · ${esc(m.sku)}<br><small>${esc(niceDateTime(m.at))} · ${esc(m.who || '')}${m.note ? ' · ' + esc(m.note) : ''}</small></li>`).join('')}</ul>` : `<p class="note">${t('No movements yet.')}</p>`}
      <h3 class="hist-h">${t('Changes')}</h3>
      ${log.rows.length ? `<ul class="hist-list">${log.rows.map((r) => `<li>${esc(logText(r))}<br><small>${esc(niceDateTime(r.at))} · ${esc(r.who || '')}</small></li>`).join('')}</ul>` : `<p class="note">${t('No changes yet.')}</p>`}
      <div class="actions"><button type="button" class="btn-plain" data-act="x">${t('Close')}</button></div></div>`;
    el.querySelector('[data-act=x]').onclick = (ev) => { ev.stopPropagation(); el.innerHTML = ''; };
  } catch (e) { el.innerHTML = `<p class="note">${esc(e.message)}</p>`; }
}

// One readable line for a change-log entry
const LOG_TABLE = { counts: 'Stock count', orders: 'Order', deliveries: 'Delivery', shipments: 'Sent to shop', parts: 'Part', variants: 'Version', categories: 'Category', photos: 'Photo', moves: 'Stock', settings: 'Settings', users: 'Account', backup: 'Backup' };
const FIELD_NAME = { part_no: 'Part ID', name: 'Name', order_name: 'Order name', category_id: 'Category', cost_pence: 'Cost price', sell_pence: 'Sell price',
  notes: 'Notes', colour: 'Type', sku: 'SKU', range_from: 'Range from', range_to: 'Range to', shops: 'Shops' };
function logVal(k, v) {
  if (v === null || v === undefined || v === '') return '–';
  if (k.endsWith('_pence')) return money(v);
  if (k === 'category_id') return catPath(v);
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}
function logText(r) {
  const d = r.data || {};
  const thing = t(LOG_TABLE[r.table_name] || r.table_name || '');
  if (r.action === 'edit') {
    const ch = Object.entries(d).filter(([k, v]) => v && typeof v === 'object' && 'from' in v);
    return `${thing}: ` + (ch.length ? ch.map(([k, v]) => `${t(FIELD_NAME[k] || k)} ${logVal(k, v.from)} → ${logVal(k, v.to)}`).join('; ') : t('changed'));
  }
  const bits = [d.order_no ? ordNo(d.order_no) : null, d.ship_no ? sendNo(d.ship_no) : null, d.count_no ? countNo(d.count_no) : null, d.scope, d.shop, d.part_no, d.name, d.sku, d.qty !== undefined ? (d.qty > 0 ? '+' : '') + d.qty : null, d.reason ? t(REASONS.find(([k]) => k === d.reason)?.[1] || d.reason) : null].filter((x) => x !== null && x !== undefined);
  return `${thing}: ${t(r.action)}${bits.length ? ' – ' + bits.join(' · ') : ''}`;
}

// New / edit part. Versions = the part's colours (each has its own SKU and stock).
// Edit swaps the open card for its form; Cancel or Save swaps it back, keeping the card where it was on screen
function editInPlace(det, p, refresh) {
  const card = det.closest('.card'), head = card.querySelector('.head');
  const y = card.getBoundingClientRect().top;
  const box = document.createElement('div');
  box.className = 'inplace';
  head.hidden = true; det.hidden = true;
  card.appendChild(box);
  const keep = () => {
    const c = document.querySelector(`.card[data-id="${p.id}"]`);
    if (c) window.scrollBy(0, c.getBoundingClientRect().top - y);
  };
  const hold = () => { keep(); requestAnimationFrame(keep); setTimeout(keep, 300); };
  openPartForm(box, p, async () => { box.remove(); await refresh(); hold(); }, () => { box.remove(); head.hidden = false; det.hidden = false; hold(); });
  hold();
}
function openPartForm(formEl, p, done, onCancel) {
  const isNew = !p;
  const vs = isNew ? [] : liveVariants(p);
  const row = (v = {}) => `<div class="vrow" data-vid="${v.id || ''}" data-used="${v.used ? 1 : 0}">
      <input name="v_colour" type="text" maxlength="60" placeholder="${esc(v.used ? t('Used') : t('Type (blank = no type)'))}" value="${esc(v.colour || '')}" aria-label="${esc(t('Type'))}">
      <input name="v_sku" type="text" maxlength="60" placeholder="SKU" value="${esc(v.sku || '')}" aria-label="SKU">
      ${isNew ? `<input name="v_qty" type="number" inputmode="numeric" min="0" step="1" placeholder="${esc(t('Qty'))}" aria-label="${esc(t('Starting quantity'))}">` : '<span></span>'}
      <button type="button" class="x" data-act="v-del" aria-label="${esc(t('Remove'))}">×</button>
      <div class="vprices">
        <label>${t('Cost £')}<input name="v_cost" type="text" inputmode="decimal" placeholder="${esc(t('= part'))}" value="${penceIn(v.cost_pence)}"></label>
        ${v.used ? '<span></span>' : `<label>${t('Sell £')}<input name="v_sell" type="text" inputmode="decimal" placeholder="${esc(t('= part'))}" value="${penceIn(v.sell_pence)}"></label>`}
      </div>
    </div>`;
  formEl.innerHTML = `<form class="panel" novalidate>
      <h2>${isNew ? t('New part') : t('Edit part')}</h2>
      <label>${t('Category')} *<select name="category_id"><option value="">${t('Choose…')}</option>${catOptions(p?.category_id)}</select></label>
      <div class="row2">
        <label>${t('Part ID')} *<input name="part_no" type="text" inputmode="numeric" maxlength="6" value="${esc(p?.part_no || '')}"></label>
        <div data-next class="note" style="align-self:end;padding-bottom:12px"></div>
      </div>
      <label>${t('Name')} *<input name="name" type="text" maxlength="200" value="${esc(p?.name || '')}"></label>
      <label>${t('Order name (the factory\'s name)')}<input name="order_name" type="text" maxlength="200" value="${esc(p?.order_name || '')}"></label>
      <div class="row2">
        <label>${t('Cost price')} <span class="cur-pick"><select name="cur" aria-label="${esc(t('Currency'))}">${Object.entries(CUR_SIGN).map(([k, v]) => `<option value="${k}" ${(p?.cost_cur || 'GBP') === k ? 'selected' : ''}>${v} ${k}</option>`).join('')}</select></span>
          <input name="cost" type="text" inputmode="decimal" placeholder="0.00" value="${p?.cost_cur ? penceIn(p.cost_orig) : penceIn(p?.cost_pence)}"></label>
        <label>${t('Sell price (£)')}<input name="sell" type="text" inputmode="decimal" placeholder="0.00" value="${penceIn(p?.sell_pence)}"></label>
      </div>
      <div class="row2" data-fx ${p?.cost_cur ? '' : 'hidden'}>
        <label>${t('Rate: £ for 1')} <span data-cur-sign>${CUR_SIGN[p?.cost_cur] || '$'}</span><input name="rate" type="text" inputmode="decimal" value="${p?.cost_rate ?? ''}"></label>
        <p class="note" data-fx-out style="align-self:end"></p>
      </div>
      <label>${t('Notes')}<textarea name="notes" rows="2" maxlength="2000">${esc(p?.notes || '')}</textarea></label>
      <details class="box" ${p?.pt_manual ? 'open' : ''}><summary>${t('In Portuguese (shown when the app is in PT-BR)')}</summary>
        <label>${t('Name in Portuguese')}<input name="name_pt" type="text" maxlength="200" value="${esc(p?.name_pt || '')}"></label>
        <label>${t('Notes in Portuguese')}<textarea name="notes_pt" rows="2" maxlength="2000">${esc(p?.notes_pt || '')}</textarea></label>
        <p class="note">${t('Filled in automatically when you save. If you change it, the app keeps your wording. Clear both boxes to let the app translate again.')}</p>
      </details>
      <fieldset class="box"><legend>${t('Types and SKUs')}</legend>
        <p class="note">${isNew ? t('One line per type (colour, size…), each with its own stock and prices. Only one type? Leave it blank. SKU fills in by itself if left empty.')
          : t('Each line is counted separately. Used versions are added with "Add used stock".')}</p>
        <div class="vrows">${(isNew ? [{}] : vs).map(row).join('')}</div>
        <button type="button" class="btn-plain" data-act="v-add">+ ${t('Add type')}</button>
        <template>${row()}</template>
      </fieldset>
      <fieldset class="box"><legend>${t('Photos')}</legend>
        ${isNew ? '' : `<div class="gallery"><span class="note">${t('Loading…')}</span></div>`}
        <div class="actions"><label class="ybox small file-btn">📷 ${t('Take photo')}<input name="photo_cam" type="file" accept="image/*" capture="environment" hidden></label>
        <label class="ybox small white file-btn">+ ${t('Choose from gallery')}<input name="photo_files" type="file" accept="image/*" multiple hidden></label></div>
        ${isNew ? `<span class="note">${t('Photos upload when you press Save.')}</span>` : ''}
      </fieldset>
      <div class="actions">
        <button type="submit" class="ybox small">${t('Save')}</button>
        <button type="button" class="btn-plain" data-act="cancel">${t('Cancel')}</button>
        ${isNew ? '' : `<button type="button" class="btn-plain btn-danger" data-act="archive">${t('Archive')}</button>`}
      </div>
    </form>`;
  if (!onCancel) formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const f = formEl.querySelector('form');
  if (!onCancel) deskFocus(f.elements.category_id);
  const nextEl = f.querySelector('[data-next]');

  // Part ID: suggest the next free number in the category's range, warn if outside it
  async function checkId(suggest) {
    const c = catById(f.elements.category_id.value);
    nextEl.textContent = '';
    if (!c) return;
    if (c.range_from === null) { nextEl.textContent = t('This category has no number range.'); return; }
    const no = Number(f.elements.part_no.value);
    if (suggest && isNew && !f.elements.part_no.value) {
      try {
        const r = await api(`parts/next-id?category=${c.id}`);
        if (r.next) { f.elements.part_no.value = r.next; fillSkus(); }
        nextEl.textContent = r.next ? t('Next free ID in {r}', { r: rangeText(c) }) : t('No free IDs left in {r}', { r: rangeText(c) });
      } catch (e) { /* ignore */ }
      return;
    }
    if (f.elements.part_no.value && (no < c.range_from || no > c.range_to)) nextEl.innerHTML = `<span class="neg">⚠ ${esc(t('Outside this category\'s range ({r})', { r: rangeText(c) }))}</span>`;
    else nextEl.textContent = t('Range {r}', { r: rangeText(c) });
  }
  // Empty SKU boxes show the suggested SKU as a hint
  function fillSkus() {
    f.querySelectorAll('.vrow').forEach((r) => {
      r.querySelector('[name=v_sku]').placeholder = skuFor(f.elements.part_no.value, r.querySelector('[name=v_colour]').value, r.dataset.used === '1') || 'SKU';
    });
  }
  f.elements.category_id.addEventListener('change', () => checkId(true));
  f.elements.part_no.addEventListener('input', () => { checkId(false); fillSkus(); });
  f.elements.part_no.addEventListener('blur', () => { f.elements.part_no.value = pad4(f.elements.part_no.value); fillSkus(); });
  f.addEventListener('input', (ev) => { if (ev.target.name === 'v_colour') fillSkus(); });
  checkId(false); fillSkus();

  const removed = [];
  f.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'v-add') {
      f.querySelector('.vrows').insertAdjacentHTML('beforeend', f.querySelector('template').innerHTML);
      fillSkus();
      f.querySelector('.vrows .vrow:last-child input').focus();
    } else if (act === 'v-del') {
      const r = ev.target.closest('.vrow');
      if (f.querySelectorAll('.vrow').length === 1) return toast(t('A part needs at least one line'));
      if (r.dataset.vid) removed.push(r.dataset.vid);
      r.remove();
    } else if (act === 'cancel') { formEl.innerHTML = ''; if (onCancel) onCancel(); }
    else if (act === 'archive') {
      try { await api(`parts/${p.id}/archive`, { method: 'POST', body: {} }); toast(t('Archived')); formEl.innerHTML = ''; await done(); } catch (e) { toast(e.message); }
    } else if (act === 'ph-del') {
      try { await api(`photos/${ev.target.dataset.pid}`, { method: 'DELETE' }); ev.target.closest('.ph').remove(); } catch (e) { toast(e.message); }
    }
  });

  const gallery = f.querySelector('.gallery');
  async function loadGallery() {
    if (!gallery) return;
    try {
      const ids = await api(`parts/${p.id}/photos`);
      gallery.innerHTML = ids.length ? ids.map((id) => `<div class="ph"><img src="api/photos/${id}?size=thumb" alt=""><button type="button" class="ph-del" data-act="ph-del" data-pid="${id}" aria-label="${esc(t('Remove photo'))}">×</button></div>`).join('')
        : `<span class="note">${t('No photos yet.')}</span>`;
    } catch (e) { gallery.innerHTML = `<span class="note">${esc(e.message)}</span>`; }
  }
  loadGallery();
  const pending = []; // photos for a new part, uploaded when it is saved
  const onPhotos = async (input) => {
    const files = [...input.files];
    input.value = '';
    if (isNew) { pending.push(...files); toast(t('{n} photo(s) will upload when you save', { n: pending.length })); return; }
    for (const file of files) {
      try { await uploadPhoto(p.id, file); } catch (e) { toast(e.message); }
    }
    loadGallery();
  };
  f.elements.photo_files.addEventListener('change', () => onPhotos(f.elements.photo_files));
  f.elements.photo_cam.addEventListener('change', () => onPhotos(f.elements.photo_cam));

  // cost in $ or €: shown converted to £ with the rate (today's rate filled in, or type your own)
  const fxRow = f.querySelector('[data-fx]'), fxOut = f.querySelector('[data-fx-out]');
  function costFx() {
    const cur = f.elements.cur.value;
    const amount = toPence(f.elements.cost.value);
    if (cur === 'GBP' || amount === undefined) return { cur: 'GBP', pence: amount, orig: null, rate: null };
    if (amount === null) return { cur: 'GBP', pence: null, orig: null, rate: null };
    const rate = Number(String(f.elements.rate.value).replace(',', '.'));
    if (!(rate > 0 && rate < 100)) return { cur, pence: amount, error: t('Type the exchange rate (£ for 1 {c})', { c: CUR_SIGN[cur] }) };
    return { cur, orig: amount, rate, pence: Math.round(amount * rate) };
  }
  const showFx = () => {
    const fx = costFx();
    fxOut.textContent = fx.cur !== 'GBP' && !fx.error && fx.pence !== undefined ? `= ${money(fx.pence)}${RATES && RATES.date && Number(f.elements.rate.value) === RATES[fx.cur] ? ' · ' + t('rate of {d}', { d: niceDate(RATES.date) }) : ''}` : '';
  };
  f.elements.cur.onchange = async () => {
    const cur = f.elements.cur.value;
    fxRow.hidden = cur === 'GBP';
    f.querySelector('[data-cur-sign]').textContent = CUR_SIGN[cur];
    if (cur !== 'GBP') {
      f.elements.rate.value = '';
      try { const r = await getRates(); f.elements.rate.value = r[cur]; } catch (e) { toast(e.message); }
    }
    showFx();
  };
  f.elements.rate.oninput = showFx;
  f.elements.cost.addEventListener('input', showFx);
  showFx();
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const fx = costFx();
    const cost = fx.pence, sell = toPence(f.elements.sell.value);
    if (cost === undefined) return toast(t('Cost price looks wrong'));
    if (fx.error) return toast(fx.error);
    if (sell === undefined) return toast(t('Sell price looks wrong'));
    const namePt = f.elements.name_pt.value.trim(), notesPt = f.elements.notes_pt.value.trim();
    const ptTouched = namePt !== (p?.name_pt || '') || notesPt !== (p?.notes_pt || '');
    const body = { part_no: pad4(f.elements.part_no.value), name: f.elements.name.value, order_name: f.elements.order_name.value,
      category_id: f.elements.category_id.value, cost_pence: cost, sell_pence: sell, notes: f.elements.notes.value,
      cost_cur: fx.cur, cost_orig: fx.orig, cost_rate: fx.rate,
      ...(ptTouched ? { name_pt: namePt, notes_pt: notesPt, pt_manual: !!(namePt || notesPt) } : {}) };
    const rows = [...f.querySelectorAll('.vrow')].map((r) => ({ id: r.dataset.vid, used: r.dataset.used === '1',
      colour: r.querySelector('[name=v_colour]').value.trim(), sku: r.querySelector('[name=v_sku]').value.trim(),
      qty: r.querySelector('[name=v_qty]')?.value, cost: toPence(r.querySelector('[name=v_cost]')?.value), sell: toPence(r.querySelector('[name=v_sell]')?.value) }));
    if (rows.some((x) => x.cost === undefined)) return toast(t('Cost price looks wrong'));
    if (rows.some((x) => x.sell === undefined)) return toast(t('Sell price looks wrong'));
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (isNew) {
        const r = await api('parts', { method: 'POST', body: { ...body, variants: rows.map((x) => ({ colour: x.colour, sku: x.sku, opening_qty: x.qty, cost_pence: x.cost, sell_pence: x.sell })) } });
        for (const file of pending) { try { await uploadPhoto(r.id, file); } catch (e) { toast(e.message); } }
        toast(t('Part saved'));
      } else {
        await api(`parts/${p.id}`, { method: 'PUT', body });
        for (const vid of removed) await api(`variants/${vid}/archive`, { method: 'POST', body: {} });
        for (const x of rows) {
          if (x.id) {
            const old = vs.find((v) => v.id === x.id);
            const sell = x.used ? old.sell_pence ?? null : x.sell;
            const sku = x.sku || skuFor(body.part_no, x.colour, x.used);
            if ((old.colour || '') !== x.colour || old.sku !== sku || (old.cost_pence ?? null) !== x.cost || (old.sell_pence ?? null) !== sell) {
              await api(`variants/${x.id}`, { method: 'PUT', body: { colour: x.colour, sku, cost_pence: x.cost, sell_pence: sell } });
            }
          } else {
            await api(`parts/${p.id}/variants`, { method: 'POST', body: { colour: x.colour, sku: x.sku, cost_pence: x.cost, sell_pence: x.sell } });
          }
        }
        toast(t('Saved'));
      }
      formEl.innerHTML = '';
      await done();
    } catch (e) {
      toast(e.message);
      if (!isNew) { await loadParts(); }
    } finally { btn.disabled = false; }
  };
}

// ===================== IMPORT (Excel saved as CSV) =====================
// Columns (any order, names not case-sensitive): ID, Name, Order name, Colour, Quantity, Cost, Sell, SKU.
// Rows with the same ID and different colours become one part with colour options.
// The category comes from the ID's number range. Quantity becomes "Opening stock".
function parseCsv(textIn) {
  const txt = textIn.replace(/^﻿/, '');
  const first = txt.split(/\r?\n/)[0] || '';
  const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (q) {
      if (ch === '"' && txt[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && txt[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}
const IMPORT_COLS = {
  part_no: ['id', 'part id', 'part no', 'part number', 'code'], name: ['name', 'part name', 'description'],
  order_name: ['order name', 'factory name', 'supplier name'], colour: ['type', 'colour', 'color', 'size', 'tipo', 'cor'],
  qty: ['quantity', 'qty', 'stock', 'quantidade'], cost: ['cost', 'cost price', 'custo'], sell: ['sell', 'sell price', 'price', 'venda'], sku: ['sku'],
  notes: ['notes', 'note', 'notas', 'comments'],
  cur: ['currency', 'cur', 'moeda'], rate: ['rate', 'exchange rate', 'taxa'],
};
function categoryForId(no) {
  const n = Number(no);
  const hits = CATS.filter((c) => !c.deleted && c.range_from !== null && n >= c.range_from && n <= c.range_to);
  return hits.find((c) => c.parent_id) || hits[0] || null;
}
const hasRange = (c) => c && c.range_from !== null && c.range_from !== undefined;
const inRange = (c, n) => hasRange(c) && Number(n) >= c.range_from && Number(n) <= c.range_to;
const normName = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
const IMPORT_HEAD = ['ID', 'Name', 'Type', 'Quantity', 'Cost', 'Sell', 'Order name', 'SKU', 'Notes'];
// A heading row (e.g. "ELECTRICAL"): only a name, written in capitals
const isHeading = (name, others) => /[A-Z]/.test(name) && name === name.toUpperCase() && others.every((x) => x === '');
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s\-/&])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
// A main category's range may include its own sub-categories' ranges; any other overlap is refused.
const rangeRelated = (r, c) => r.id === c.parent_id || (r.parent || null) === c.id;
// A free block of numbers for a new category: inside its main category's range if that has one, else from 1000 up in steps of 100.
// Free = no clash with another category's range and no part already using a number in it.
function freeBlock(taken, size, c) {
  const parent = c.parent_id ? catById(c.parent_id) : null;
  // (not inside a range the app itself just suggested for a new main category: that one is only for the parts directly in it)
  const tries = hasRange(parent) && !parent.autoRange ? [[parent.range_from, parent.range_to, 1]] : [];
  tries.push([1000, 999999, 100]);
  for (const [lo, hi, step] of tries) {
    const inside = step === 1;
    for (let n = lo; n + size - 1 <= hi; n += step) {
      const to = n + size - 1;
      const hit = taken.find((r) => r.a <= to && r.b >= n && !(inside && rangeRelated(r, c)));
      if (hit) { if (step === 1) n = hit.b - step + 1; continue; }
      if (PARTS.some((p) => Number(p.part_no) >= n && Number(p.part_no) <= to)) continue;
      taken.push({ a: n, b: to, id: c.id || c.key, parent: c.parent_id || null, name: c.name, fresh: true }); return [n, to];
    }
  }
  return null;
}

// Reads the rows and sorts everything into: ready to import, fixed for you, your choice (duplicate names), can't be guessed.
// CSV: buildImport(rows, chosenId) – chosenId '' = work out the category from each ID; otherwise all rows go into that category.
// Excel workbook: buildImport({ sheets: [{ name, rows }] }) – each tab is a main category (matched by name, or a new one).
// overrides: edits made in the check popup, for new sub-categories (key = their key) and new main categories ('main:' + key).
function buildImport(input, chosenId, overrides = {}) {
  const book = input && input.sheets ? input.sheets : null;
  const sheets = book || [{ name: '', rows: input }];
  const taken = CATS.filter((c) => !c.deleted && hasRange(c)).map((c) => ({ a: c.range_from, b: c.range_to, id: c.id, parent: c.parent_id || null, name: c.name }));
  const newSubs = new Map();  // key -> { key, name, parent_id, range_from, range_to, groups: [] }
  const newMains = new Map(); // key -> { key, id: 'new-main:…', tab, name, parent_id: null, isNew, skip }
  let headingsIgnored = 0;
  const bad = [];         // { line, tab, si, raw, why }
  const fixed = [];       // text lines
  const groups = new Map(); // key -> { part_no, name, rows: [...] }
  const heads = [];       // column names row, per tab
  TEMP_CATS = [];
  sheets.forEach((sh, si) => {
    const tab = book ? String(sh.name || '').trim() : '';
    const rows = sh.rows || [];
    // The column names can be under a title (e.g. row 3): use the first row that has a "Name" column
    const hi = rows.slice(0, 15).findIndex((r) => (r || []).some((h) => IMPORT_COLS.name.includes(String(h ?? '').trim().toLowerCase())));
    if (hi < 0) { if (book && rows.some((r) => r && r.some((x) => String(x ?? '').trim()))) fixed.push(t('Tab "{x}" was skipped: no "Name" column', { x: tab })); return; }
    const head = rows[hi].map((h) => String(h ?? '').trim().toLowerCase());
    heads[si] = rows[hi];
    const col = {};
    for (const [k, names] of Object.entries(IMPORT_COLS)) col[k] = head.findIndex((h) => names.includes(h));
    // which main category this tab (or the chosen category) is
    let chosen;
    if (book) {
      const mk = 'main:' + normName(tab);
      const o = overrides[mk] || {};
      const want = normName(o.name || tab);
      chosen = mainCats().find((c) => normName(c.name) === want);
      if (chosen && o.name && normName(o.name) !== normName(tab)) fixed.push(t('Tab "{x}" goes into the main category {c}', { x: tab, c: chosen.name }));
      if (!chosen) {
        chosen = newMains.get(mk);
        if (!chosen) {
          chosen = { key: mk, id: 'new-main:' + normName(tab), tab, name: o.name || tab, parent_id: null, range_from: null, range_to: null, isNew: true, skip: !!o.skip, deleted: 0 };
          newMains.set(mk, chosen);
          TEMP_CATS.push(chosen);
        }
        if (chosen.skip) return;
      }
    } else chosen = chosenId ? catById(chosenId) : null;
    const chosenMain = chosen && !chosen.parent_id ? chosen : null;
    let section = null; // heading row in force: { cat } existing sub-category or { sub } new one
    const get = (r, k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
    rows.slice(hi + 1).forEach((r0, i) => {
      const r = r0 || [];
      const line = book ? hi + i + 2 : hi + i + 2;
      const filled = r.map((x) => String(x ?? '').trim()).filter(Boolean);
      if (!filled.length) return; // empty row
      const no = pad4(get(r, 'part_no').replace(/\.0+$/, ''));
      const name = get(r, 'name');
      const fail = (why) => bad.push({ line, tab, si, raw: r, why });
      // a heading is a row with one filled cell in capitals (merged heading cells land in the first column, so any column counts)
      if (filled.length === 1 && !/^\d+$/.test(filled[0]) && isHeading(filled[0], [])) {
        if (!chosenMain) { headingsIgnored++; return; }
        const head0 = filled[0];
        const nn = normName(head0);
        const key = book ? normName(tab) + '|' + nn : nn;
        const sub = chosenMain.isNew ? null : subCats(chosenMain.id).find((c) => normName(c.name) === nn);
        if (sub) { section = { cat: sub }; return; }
        if (!newSubs.has(key)) newSubs.set(key, { key, heading: head0, name: (overrides[key] && overrides[key].name) || titleCase(head0), parent_id: chosenMain.id, groups: [], line, tab });
        section = { sub: newSubs.get(key) };
        return;
      }
      if (!name && !no) return fail(t('missing name and ID'));
      if (no && !/^\d{1,6}$/.test(no)) return fail(t('ID "{x}" is not a number', { x: no }));
      const qtyTxt = get(r, 'qty');
      const qty = qtyTxt === '' ? 0 : Number(qtyTxt);
      if (!Number.isInteger(qty) || qty < 0) return fail(t('quantity "{x}" is not a whole number', { x: qtyTxt }));
      const cc = costCell(get(r, 'cost'));
      let cost = toPence(cc.txt);
      const sell = toPence(get(r, 'sell'));
      if (cost === undefined) return fail(t('cost "{x}" looks wrong', { x: get(r, 'cost') }));
      // Currency: a Currency column ($ / USD / € / EUR) wins, then a $ / € sign in the cell, then the choice on the import screen.
      // $ and € costs are converted to £ with the Rate column, or today's rate.
      const curTxt = (get(r, 'cur').toUpperCase().replace('$', 'USD').replace('€', 'EUR').replace('£', 'GBP').replace(/^US.*/, 'USD')) || cc.cur || IMPORT_CUR;
      let fx = null;
      if (curTxt && curTxt !== 'GBP' && cost !== null) {
        if (!['USD', 'EUR'].includes(curTxt)) return fail(t('currency "{x}" is not £, $ or €', { x: get(r, 'cur') }));
        const rate = get(r, 'rate') ? Number(get(r, 'rate').replace(',', '.')) : RATES && RATES[curTxt];
        if (!(rate > 0 && rate < 100)) return fail(t('no exchange rate for {c}: add a Rate column, or try again when online', { c: curTxt }));
        fx = { cost_cur: curTxt, cost_orig: cost, cost_rate: rate };
        cost = Math.round(cost * rate);
      }
      if (sell === undefined) return fail(t('sell price "{x}" looks wrong', { x: get(r, 'sell') }));
      // rows with an ID group by ID; rows without one group by name (same name, different colours = one part)
      const secKey = section ? (section.cat ? section.cat.id : 'new:' + section.sub.key) : 'tab:' + (chosen ? chosen.id : '');
      const key = no ? 'id:' + no : 'name:' + secKey + ':' + normName(name);
      let g = groups.get(key);
      if (!g) {
        if (!name) return fail(t('missing name'));
        g = { key, part_no: no, name, order_name: get(r, 'order_name'), notes: get(r, 'notes'), cost_pence: cost, ...(fx || {}), sell_pence: sell, rows: [], lines: [], tab, si, chosen,
          section: section ? section.cat || null : null, newSub: section && section.sub ? section.sub : null };
        groups.set(key, g);
      }
      const colour = get(r, 'colour');
      if (g.rows.some((v) => v.colour.toLowerCase() === colour.toLowerCase())) return fail(t('listed twice{c}', { c: colour ? ' (' + colour + ')' : '' }));
      if (g.rows.length && (!colour || !g.rows[0].colour)) return fail(t('same part on several rows, so each row needs a type'));
      g.rows.push({ colour, sku: get(r, 'sku'), opening_qty: qty, cost_pence: cost, sell_pence: sell, line, tab, si, raw: r });
      g.lines.push(line);
    });
  });
  if (!heads.some(Boolean) && !newMains.size) return { fatal: t('No "Name" column found') };
  const where = (g) => (g.tab ? g.tab + ' · ' : '');
  const dropGroup = (g, why) => { for (const v of g.rows) bad.push({ line: v.line, tab: v.tab, si: v.si, raw: v.raw, why }); groups.delete(g.key); };
  const byNo = new Map(PARTS.map((p) => [p.part_no, p]));
  const usedNos = new Set([...PARTS.map((p) => p.part_no), ...[...groups.values()].map((g) => g.part_no).filter(Boolean)]);
  const appByName = new Map();
  for (const p of PARTS) if (!appByName.has(normName(p.name))) appByName.set(normName(p.name), p);
  const choices = []; // duplicate names: { g, existing, canAdd, canTopUp, choice }
  const ready = [];
  const updates = []; // parts already in the app that the sheet changes: { g, p, fields, newColours, apply }
  let unchanged = 0;
  const live = (p) => !p.deleted;
  // which existing part is this row? by ID, else by name in the same sub-category (or the chosen category / tab)
  function findMatch(g) {
    if (g.part_no) return byNo.get(g.part_no) || null;
    if (g.newSub) return null;
    const nn = normName(g.name);
    const scope = g.section ? [g.section.id] : g.chosen ? [g.chosen.id, ...subCats(g.chosen.id).map((c) => c.id)] : null;
    const hits = PARTS.filter((p) => live(p) && normName(p.name) === nn && (!scope || scope.includes(p.category_id)));
    return hits.length === 1 ? hits[0] : null;
  }
  function changesFor(g, p) {
    const f = [];
    const add = (key, label, from, to, show = (x) => x) => f.push({ key, label, from, to, text: `${t(label)}: ${show(from) || '–'} → ${show(to) || '–'}` });
    if (g.part_no && normName(p.name) !== normName(g.name)) add('name', 'Name', p.name, g.name);
    const sameFx = g.cost_cur && g.cost_cur === p.cost_cur && g.cost_orig === p.cost_orig; // same $ / € price: a new day's rate is not a change
    if (g.cost_pence !== null && g.cost_pence !== p.cost_pence && !sameFx) add('cost_pence', 'Cost price', p.cost_pence, g.cost_pence, (x) => (x === null || x === undefined ? '' : money(x)));
    if (g.sell_pence !== null && g.sell_pence !== p.sell_pence) add('sell_pence', 'Sell price', p.sell_pence, g.sell_pence, (x) => (x === null || x === undefined ? '' : money(x)));
    if (g.order_name && g.order_name !== (p.order_name || '')) add('order_name', 'Order name', p.order_name, g.order_name);
    if (g.notes && g.notes !== (p.notes || '')) add('notes', 'Notes', p.notes, g.notes);
    if (g.section && g.section.id !== p.category_id) add('category_id', 'Category', catPath(p.category_id), catPath(g.section.id));
    else if (g.newSub) add('category_id', 'Category', catPath(p.category_id), `${catPath(g.newSub.parent_id)} › ${g.newSub.name} (${t('new')})`);
    const liveV = p.variants.filter((v) => !v.deleted && !v.used);
    const hasColours = liveV.some((v) => v.colour);
    const newColours = g.rows.map((r) => r.colour).filter((c) => c && !liveV.some((v) => String(v.colour || '').toLowerCase() === c.toLowerCase()));
    let colourNote = null;
    if (newColours.length && !hasColours) { colourNote = t('has no types in the app yet, so new types were not added. Edit the part to add them.'); newColours.length = 0; }
    if (newColours.length) f.push({ key: 'colours', text: t('New types: {c}', { c: newColours.join(', ') }) });
    return { fields: f, newColours, colourNote };
  }
  // numbers inside a category's sub-categories are skipped, so new IDs stay in that category itself
  function nextId(c) {
    for (let n = c.range_from; n <= c.range_to; n++) {
      if (usedNos.has(pad4(n)) || [...CATS, ...newSubs.values()].some((s) => s.parent_id === c.id && !s.deleted && inRange(s, n))) continue;
      usedNos.add(pad4(n)); return pad4(n);
    }
    return null;
  }
  const seenInFile = new Map();
  for (const g of [...groups.values()]) {
    const chosen = g.chosen;
    // already in the app: show what the sheet changes (stock is not changed by a re-upload)
    const match = findMatch(g);
    if (match) {
      if (match.deleted) { dropGroup(g, t('ID {x} is an archived part. Restore it first.', { x: g.part_no })); continue; }
      seenInFile.set(match.category_id + '|' + normName(g.name), g);
      if (g.newSub) g.newSub.used = true;
      const ch = changesFor(g, match);
      if (ch.colourNote) bad.push({ line: g.lines[0], tab: g.tab, si: g.si, raw: g.rows[0].raw, why: `${match.part_no} ${match.name} ${ch.colourNote}` });
      if (ch.fields.length) updates.push({ g, p: match, ...ch, apply: true });
      else { unchanged++; updates.push({ g, p: match, fields: [], newColours: [], same: true }); }
      groups.delete(g.key);
      continue;
    }
    // category (worked out now, used only if the part is really added)
    let catWhy = null;
    if (g.part_no) {
      const auto = categoryForId(g.part_no);
      if (g.section && (!hasRange(g.section) || inRange(g.section, g.part_no))) g.category_id = g.section.id;
      else if (g.newSub) g.category_id = null; // set once the sub-category is made
      else if (chosen) {
        if (auto && (auto.id === chosen.id || auto.parent_id === chosen.id)) g.category_id = auto.id;
        else if (chosen.isNew && auto) catWhy = t('ID {x} is in the range of {c}, not in a new main category', { x: g.part_no, c: catPath(auto.id) });
        else if (!hasRange(chosen) || inRange(chosen, g.part_no)) g.category_id = chosen.id;
        else catWhy = t('ID {x} is not in {c} ({r})', { x: g.part_no, c: catPath(chosen.id), r: rangeText(chosen) });
      } else if (auto) g.category_id = auto.id;
      else catWhy = t('no category has a range that includes ID {x}', { x: g.part_no });
    } else if (g.newSub) { g.needsId = true; }
    else if (g.section) {
      if (!hasRange(g.section)) catWhy = t('no ID, and {c} has no number range to take one from', { c: catPath(g.section.id) });
      else { g.category_id = g.section.id; g.needsId = true; }
    } else if (!chosen) catWhy = t('no ID. Choose a category above and the app will give it one');
    else if (chosen.isNew) { g.category_id = chosen.id; g.needsId = true; g.newMain = chosen; }
    else if (!hasRange(chosen)) catWhy = t('no ID, and {c} has no number range to take one from', { c: catPath(chosen.id) });
    else { g.category_id = chosen.id; g.needsId = true; }
    // duplicate names: the same name in the same category (in the app, or earlier in this file). Same name in another category is fine.
    const nn = normName(g.name);
    const catKey = g.newSub ? 'new:' + g.newSub.key : g.category_id || null;
    const existing = catKey ? (g.newSub ? null : PARTS.find((p) => p.category_id === catKey && normName(p.name) === nn) || null) : appByName.get(nn);
    const fileTwin = seenInFile.get((catKey || '') + '|' + nn);
    seenInFile.set((catKey || '') + '|' + nn, g);
    if (existing || fileTwin) {
      const target = existing || null;
      const liveV = target ? target.variants.filter((v) => !v.deleted && !v.used) : [];
      const canTopUp = !!target && !target.deleted && g.rows.every((r) => liveV.some((v) => String(v.colour || '').toLowerCase() === r.colour.toLowerCase()));
      const canAdd = !catWhy;
      if (!canTopUp && !canAdd) { dropGroup(g, catWhy || t('ID {x} is already used by "{n}"', { x: g.part_no, n: target.name })); continue; }
      choices.push({ g, existing: target, twin: fileTwin ? where(fileTwin) + t('Row {r}', { r: fileTwin.lines[0] }) : null, canAdd, canTopUp, choice: 'skip' });
      continue;
    }
    if (catWhy) { dropGroup(g, catWhy); continue; }
    g.include = true;
    ready.push(g);
  }
  // Number ranges for new categories. You can set them yourself in the check popup. A main category's range may include
  // its sub-categories' ranges; other overlaps are refused. Otherwise: new sub-categories get a free block of 100 IDs
  // (inside their main category's range if it has one); a new main category gets one only if parts directly in it need
  // IDs, and you can clear it to make the main category without a range.
  const ov = (ns) => overrides[ns.key];
  const manual = (ns) => { const o = ov(ns); return !!o && (String(o.from ?? '') !== '' || String(o.to ?? '') !== ''); };
  const cleared = (ns) => ns.isNew && !!ov(ns) && !manual(ns);
  const mains = [...newMains.values()].filter((m) => !m.skip);
  const subs = [...newSubs.values()];
  const order = [...mains.filter(manual), ...subs.filter(manual), ...mains.filter((m) => !manual(m)), ...subs.filter((x) => !manual(x))];
  for (const ns of order) {
    const o = ov(ns);
    if (manual(ns)) {
      if (String(o.from ?? '') === '' || String(o.to ?? '') === '') { ns.rangeError = t('Fill in both ends of the number range, or neither'); continue; }
      const a = Number(o.from), b = Number(o.to);
      const clash = taken.find((r) => r.a <= b && r.b >= a && !rangeRelated(r, ns));
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b > 999999 || a > b) ns.rangeError = t('Number range: "from" must be lower than "to"');
      else if (clash) ns.rangeError = clash.fresh ? t('That number range overlaps another new category') : t('That number range overlaps with "{x}"', { x: clash.name });
      if (!ns.rangeError) { ns.range_from = a; ns.range_to = b; taken.push({ a, b, id: ns.id || ns.key, parent: ns.parent_id || null, name: ns.name, fresh: true }); }
      continue;
    }
    if (cleared(ns)) continue;
    const n = [...groups.values()].filter((g) => (ns.isNew ? g.newMain === ns && g.needsId : g.newSub === ns)).length;
    if (ns.isNew && !n) continue;
    const block = freeBlock(taken, Math.max(100, Math.ceil(n / 100) * 100), ns);
    if (block) { ns.range_from = block[0]; ns.range_to = block[1]; ns.autoRange = true; }
  }
  // IDs for rows without one (in file order, after duplicates are known so skipped ones don't use up numbers)
  const assign = (g) => {
    if (!g.needsId || g.part_no) return true;
    const c = g.newSub || g.newMain || catById(g.category_id);
    const id = hasRange(c) ? nextId(c) : null;
    if (!id) {
      const nc = g.newSub || g.newMain;
      dropGroup(g, nc ? (nc.rangeError ? `${nc.name}: ${nc.rangeError}` : hasRange(nc) ? t('no free ID left in {c} ({r})', { c: nc.name, r: rangeText(nc) })
        : nc.isNew ? t('no ID, and {c} has no number range to take one from', { c: nc.name }) : t('no free number block for the new sub-category {c}', { c: nc.name })) : t('no free ID left in {c} ({r})', { c: catPath(c.id), r: rangeText(c) }));
      return false;
    }
    g.part_no = id;
    if (g.newSub) g.newSub.groups.push(g);
    fixed.push(where(g) + t('Row {r} "{n}" has no ID: it gets {x}', { r: g.lines.join(', '), n: g.name, x: id }));
    return true;
  };
  for (const g of [...ready]) if (!assign(g)) ready.splice(ready.indexOf(g), 1);
  // SKUs must be unique across the file and the app
  const skus = new Map(PARTS.flatMap((p) => p.variants.map((v) => [v.sku, p.part_no])));
  for (const g of [...ready]) {
    const mine = g.rows.map((v) => (v.sku || skuFor(g.part_no, v.colour, false)).toUpperCase().replace(/\s+/g, '-'));
    const clash = mine.find((s) => skus.has(s));
    if (clash) { ready.splice(ready.indexOf(g), 1); dropGroup(g, t('SKU {s} is already used', { s: clash })); continue; }
    mine.forEach((s) => skus.set(s, g.part_no));
  }
  bad.sort((a, b) => (a.si || 0) - (b.si || 0) || a.line - b.line);
  const subsShown = [...newSubs.values()].filter((ns) => ns.used || bad.some((b) => b.why.startsWith(ns.name + ':')) || [...groups.values()].some((g) => g.newSub === ns));
  if (headingsIgnored) fixed.push(t('{n} heading rows (in capitals) were skipped. To use them as sub-categories, choose a main category above.', { n: headingsIgnored }));
  return { ready, choices, fixed, bad, assign, book: !!book, head: heads.find(Boolean) || [], heads, tabs: sheets.map((s) => String(s.name || '').trim()),
    newSubs: [...newSubs.values()], subsShown, newMains: [...newMains.values()], updates, unchanged };
}
const rowLbl = (tab, r) => (tab ? tab + ' · ' : '') + t('Row {r}', { r });
// The skipped rows, to fix and import again: an .xlsx with the same tabs for a workbook, else a CSV
function badDownload(res) {
  if (!res.book) return csvDownload('skipped-rows', res.head, res.bad.map((b) => b.raw));
  const sheets = [];
  res.tabs.forEach((name, si) => {
    const rows = res.bad.filter((b) => b.si === si).map((b) => b.raw.map((x) => String(x ?? '')));
    if (rows.length) sheets.push({ name, rows: [res.heads[si] || [], ...rows], kinds: ['head'] });
  });
  fileDownload(XLSX.write(sheets), `skipped-rows-${todayIso()}.xlsx`);
}
const asPart = (g) => ({ part_no: g.part_no, name: g.name, order_name: g.order_name, notes: g.notes, category_id: g.category_id, cost_pence: g.cost_pence, sell_pence: g.sell_pence,
  ...(g.cost_cur ? { cost_cur: g.cost_cur, cost_orig: g.cost_orig, cost_rate: g.cost_rate } : {}),
  // a type row with a different price from the part's first row keeps its own price
  variants: g.rows.map((v) => ({ colour: v.colour, sku: v.sku, opening_qty: v.opening_qty,
    cost_pence: v.cost_pence !== null && v.cost_pence !== g.cost_pence ? v.cost_pence : null, sell_pence: v.sell_pence !== null && v.sell_pence !== g.sell_pence ? v.sell_pence : null })) });

function importPanel(formEl, done) {
  formEl.innerHTML = `<div class="panel"><h2>📥 ${t('Import from Excel')}</h2>
    <ol class="note steps">
      <li>${t('The column names: ID, Name, Quantity, Cost, Sell, Type (Order name, SKU and Notes are optional; Currency $ or € and Rate too, for costs not in £). Title rows above them are fine.')}</li>
      <li>${t('Costs in $ or €: tap the currency below, or type the sign in the cell (e.g. $12.50).')}</li>
      <li>${t('A part with several types (colours, sizes…): one row per type, same ID (or same name if it has no ID yet).')}</li>
      <li>${t('Whole workbook (best): each tab is a main category, matched by the tab name. Heading rows in CAPITALS (e.g. ELECTRICAL) become sub-categories. Google Sheets: File → Download → Microsoft Excel (.xlsx). Excel: just save it.')}</li>
      <li>${t('One tab only: save it as CSV (Excel: File → Save a copy → "CSV UTF-8". Google Sheets: File → Download → .csv) and choose its category below.')}</li>
      <li>${t('Choose the file. You get a check before anything is saved.')}</li>
    </ol>
    <p><button type="button" class="btn-plain" data-act="tpl">⬇ ${t('Download a blank template')}</button></p>
    ${importCurHtml()}
    <label class="ybox small file-btn">${t('Choose Excel or CSV file')}<input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label>
    <details><summary>${t('For a CSV file: category (optional)')}</summary>
    <label>${t('Category')}<select name="cat"><option value="">${t('Work it out from the IDs')}</option>${catOptions('')}</select></label>
    <p class="note">${t('Pick a category to put the whole list there. Rows without an ID then get the next free IDs from its number range. Not used for an Excel workbook: there the tab names decide.')}</p></details>
    <div data-out></div>
    <div class="actions"><button type="button" class="btn-plain" data-act="x">${t('Close')}</button></div></div>`;
  formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const out = formEl.querySelector('[data-out]');
  const fileIn = formEl.querySelector('input[type=file]');
  formEl.querySelector('[data-act=x]').onclick = () => { formEl.innerHTML = ''; };
  formEl.querySelector('[data-act=tpl]').onclick = () => fileDownload(XLSX.write([
    { name: t('Example category'), rows: [[t('Example category') + ' – ' + t('parts list')], [], ['ID', 'Name', 'Quantity', 'Cost', 'Sell', 'Order Name', 'Notes', 'Type', 'SKU'], ['ELECTRICAL']],
      kinds: ['title', '', 'head', 'section'], widths: EXPORT_WIDTHS, freezeRow: 3 }]), 'stock-import-template.xlsx');
  formEl.querySelector('[name=cat]').onchange = () => { fileIn.value = ''; out.innerHTML = ''; };
  bindImportCur(formEl, () => { fileIn.value = ''; out.innerHTML = ''; });
  fileIn.onchange = async () => {
    const file = fileIn.files[0];
    if (!file) return;
    if (/\.xls$/i.test(file.name)) { out.innerHTML = `<p class="check bad">${t('That is an old Excel file (.xls). In Excel use File → Save As → Excel Workbook (.xlsx).')}</p>`; return; }
    let res;
    try {
      await loadCats(); await loadParts();
      await getRates().catch(() => null); // for a Currency column
      if (/\.xlsx$/i.test(file.name)) {
        let sheets;
        try { sheets = await XLSX.read(await file.arrayBuffer()); } catch { throw new Error(t('That Excel file could not be read. Save it again as .xlsx and try once more.')); }
        if (!sheets.length) throw new Error(t('The file has no rows under the column names'));
        const input = { sheets };
        res = buildImport(input); res.rerun = (o) => buildImport(input, '', o);
      } else {
        const rows = parseCsv(await file.text());
        if (rows.length < 2) throw new Error(t('The file has no rows under the column names'));
        const catId = formEl.querySelector('[name=cat]').value;
        res = buildImport(rows, catId); res.rerun = (o) => buildImport(rows, catId, o);
      }
    } catch (e) { out.innerHTML = `<p class="check bad">${esc(e.message)}</p>`; return; }
    fileIn.value = '';
    if (res.fatal) { out.innerHTML = `<p class="check bad">${esc(res.fatal)}</p>`; return; }
    importCheck(res, done, out);
  };
}

// Download the parts list in the same layout as the import sheet (title, totals, column names, CAPITALS heading per sub-category)
const EXPORT_HEAD = ['ID', 'Name', 'Quantity', 'Cost', 'Sell', 'Order Name', 'Notes', 'Type', 'SKU'];
const EXPORT_WIDTHS = [9, 38, 10, 10, 10, 26, 34, 14, 18];
function partsListSheet(main) {
  const num = (p) => (p === null || p === undefined ? '' : (p / 100).toFixed(2));
  const rowsFor = (p) => {
    const vs = p.variants.filter((v) => !v.deleted && !v.used);
    return (vs.length ? vs : [{ colour: '', stock: 0, sku: '' }]).map((v) => [p.part_no, p.name, String(v.stock), num(p.cost_pence), num(p.sell_pence), p.order_name || '', p.notes || '', v.colour || '', v.sku]);
  };
  const live = PARTS.filter((p) => !p.deleted);
  const body = [], kinds = [];
  const push = (r, k = '') => { body.push(r); kinds.push(k); };
  for (const p of live.filter((x) => x.category_id === main.id)) rowsFor(p).forEach((r) => push(r));
  for (const sub of subCats(main.id)) {
    const ps = live.filter((p) => p.category_id === sub.id);
    if (!ps.length) continue;
    push([sub.name.toUpperCase()], 'section');
    for (const p of ps) rowsFor(p).forEach((r) => push(r));
  }
  const data = body.filter((r) => r.length > 1);
  const nParts = new Set(data.map((r) => r[0])).size;
  const nUnits = data.reduce((a, r) => a + Number(r[2] || 0), 0);
  return { name: main.name, nParts,
    rows: [[`${main.name} – ${t('parts list')}`], [`${t('Total parts')}: ${nParts} | ${t('Total stock units')}: ${nUnits}`], EXPORT_HEAD, ...body],
    kinds: ['title', '', 'head', ...kinds], widths: EXPORT_WIDTHS, freezeRow: 3, textCols: [8] };
}
function exportPanel(formEl) {
  const mains = mainCats();
  formEl.innerHTML = `<div class="panel"><h2>⬇ ${t('Download my parts list')}</h2>
    <p class="note">${t('Same layout as your sheet, with the app\'s IDs, so you can edit it and import it again. One tab per main category. Quantity is the stock now (new only; used stock is not included).')}</p>
    <div class="actions"><button type="button" class="ybox small" data-act="xlsx">⬇ ${t('Download all (Excel .xlsx)')}</button></div>
    <p class="note">${t('Google Sheets: open drive.google.com, upload the file, then open it (or File → Import → Upload → "Replace spreadsheet"). Your own colours and bold text are not kept: the file has the app\'s own simple styling.')}</p>
    <details><summary>${t('One main category as CSV')}</summary>
    <label>${t('Main category')}<select name="cat">${mains.map((m) => `<option value="${m.id}">${esc(CN(m))}</option>`).join('')}</select></label>
    <div class="actions"><button type="button" class="btn-plain" data-act="csv">${t('Download CSV')}</button></div></details>
    <div class="actions"><button type="button" class="btn-plain" data-act="x">${t('Close')}</button></div></div>`;
  formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  formEl.querySelector('[data-act=x]').onclick = () => { formEl.innerHTML = ''; };
  formEl.querySelector('[data-act=xlsx]').onclick = () => {
    const sheets = mains.map(partsListSheet);
    if (!sheets.length) return toast(t('No categories yet'));
    fileDownload(XLSX.write(sheets), `parts-list-${todayIso()}.xlsx`);
    toast(t('Downloaded'));
  };
  formEl.querySelector('[data-act=csv]').onclick = () => {
    const main = catById(formEl.querySelector('[name=cat]').value);
    if (!main) return;
    const sh = partsListSheet(main);
    csvDownload(`${main.name.replace(/[^\w\- ]+/g, '').trim() || 'parts'}-parts-list-${todayIso()}`, sh.rows[0], sh.rows.slice(1));
    toast(t('Downloaded'));
  };
}

// The check popup: fixed for you / your choice / can't be guessed → Proceed or Stop
function importCheck(res, done, out) {
  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.innerHTML = `<div class="modal-box panel" role="dialog" aria-modal="true" aria-labelledby="imp-h"><h2 id="imp-h">${t('Check before importing')}</h2><div data-body></div></div>`;
  document.body.appendChild(modal);
  document.body.classList.add('modal-open');
  const body = modal.querySelector('[data-body]');
  const close = () => { modal.remove(); document.body.classList.remove('modal-open'); };
  const units = (g) => g.rows.reduce((a, v) => a + v.opening_qty, 0);
  let addQty = false;
  const upd = res.updates.filter((u) => !u.same);
  function plan() {
    const add = [...res.ready.filter((g) => g.include), ...res.choices.filter((c) => c.choice === 'add').map((c) => c.g)];
    const topUp = res.choices.filter((c) => c.choice === 'topup');
    const change = upd.filter((u) => u.apply);
    return { add, topUp, change };
  }
  function draw() {
    const { add, topUp, change } = plan();
    const sheetQty = res.updates.some((u) => units(u.g) > 0);
    const colourText = (g) => g.rows.map((v) => `${v.colour || t('no type')}: ${v.opening_qty}`).join(', ');
    body.innerHTML = `
      ${res.newMains.length ? `<div class="info"><h3>📂 ${t('New main categories: one for each tab')}</h3>
        <p class="note">${t('These tabs have no main category with the same name. Change the name to put a tab into a main category you already have. A number range is optional.')}</p>
        ${res.newMains.map((m) => `<div class="sub-edit" data-main="${esc(m.key)}">
          <p><b>${t('Tab')}: ${esc(m.tab)}</b></p>
          <label class="tick-row"><input type="checkbox" data-f="use" ${m.skip ? '' : 'checked'}><span>${t('Import this tab')}</span></label>
          <label>${t('Name')}<input type="text" maxlength="80" data-f="name" value="${esc(m.name)}"></label>
          <label>${t('From')}<input type="number" inputmode="numeric" data-f="from" value="${m.range_from ?? ''}"></label>
          <label>${t('To')}<input type="number" inputmode="numeric" data-f="to" value="${m.range_to ?? ''}"></label>
          ${m.rangeError ? `<p class="neg">${esc(m.rangeError)}</p>` : ''}
          ${m.skip ? '' : `<small class="note">${t('{n} parts go here', { n: add.filter((g) => g.chosen === m).length })}</small>`}</div>`).join('')}
        <div class="actions"><button type="button" class="ybox small white" data-act="subs">${t('Update IDs')}</button></div></div>` : ''}
      ${res.subsShown.length ? `<div class="info"><h3>📁 ${t('New sub-categories: check before they are made')}</h3>
        <p class="note">${t('Change the name or number range if you like, then press Update IDs.')}</p>
        ${res.subsShown.map((ns, i) => `${i === 0 || res.subsShown[i - 1].parent_id !== ns.parent_id ? `<h4>${t('Inside {m}', { m: esc(catPath(ns.parent_id)) })}</h4>` : ''}<div class="sub-edit" data-sub="${esc(ns.key)}">
          <label>${t('Name')}<input type="text" maxlength="80" data-f="name" value="${esc(ns.name)}"></label>
          <label>${t('From')}<input type="number" inputmode="numeric" data-f="from" value="${ns.range_from ?? ''}"></label>
          <label>${t('To')}<input type="number" inputmode="numeric" data-f="to" value="${ns.range_to ?? ''}"></label>
          ${ns.rangeError ? `<p class="neg">${esc(ns.rangeError)}</p>` : ''}
          <small class="note">${t('{n} parts go here', { n: add.filter((g) => g.newSub === ns).length + change.filter((u) => u.g.newSub === ns).length })}</small></div>`).join('')}
        <div class="actions"><button type="button" class="ybox small white" data-act="subs">${t('Update IDs')}</button></div></div>` : ''}
      <p class="check">${t('{n} new parts to add', { n: add.length })}${change.length ? ' · ' + t('{n} parts to update', { n: change.length }) : ''}${res.unchanged ? ' · ' + t('{n} unchanged', { n: res.unchanged }) : ''}${topUp.length ? ' · ' + t('{n} existing parts get more stock', { n: topUp.length }) : ''}${res.bad.length ? ' · ' + t('{n} rows skipped', { n: res.bad.length }) : ''}</p>
      ${upd.length ? `<div class="info"><h3>✏️ ${t('Changes to parts already in the app')}</h3>
        <p class="note">${t('Blank cells in the sheet never clear what is in the app. Stock is not changed by a re-upload.')}</p>
        ${upd.map((u, i) => `<label class="tick-row"><input type="checkbox" data-upd="${i}" ${u.apply ? 'checked' : ''}>
          <span><b>${esc(u.p.part_no)} · ${esc(u.p.name)}</b><br>${u.fields.map((f) => `<small>${esc(f.text)}</small>`).join('<br>')}</span></label>`).join('')}</div>` : ''}
      ${res.ready.length ? `<div class="info ok"><h3>🆕 ${t('New parts')}</h3>
        ${res.ready.map((g, i) => `<label class="tick-row"><input type="checkbox" data-new="${i}" ${g.include ? 'checked' : ''}>
          <span><b>${esc(g.part_no || t('new ID'))} · ${esc(g.name)}</b> <small class="note">${esc(g.newSub ? `${g.newSub.name} (${t('new')})` : catPath(g.category_id))} · ${esc(colourText(g))}</small></span></label>`).join('')}</div>` : ''}
      ${sheetQty ? `<label class="tick-row"><input type="checkbox" data-addqty ${addQty ? 'checked' : ''}><span>${t("Also add the sheet's quantities to stock for parts already in the app")} <small class="note">(${t('usually leave this off')})</small></span></label>` : ''}
      ${res.fixed.length ? `<div class="info ok"><h3>✅ ${t('Fixed for you')}</h3><ul>${res.fixed.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${res.choices.length ? `<div class="info"><h3>⚠ ${t('Your choice: names already used')}</h3>
        ${res.choices.map((c, i) => `<div class="dup-row"><p><b>${esc(rowLbl(c.g.tab, c.g.lines.join(', ')))}: ${esc(c.g.name)}</b> <small class="note">(${esc(colourText(c.g))})</small><br>
          <small>${c.existing ? t('Already in the app as {x}', { x: `${esc(c.existing.part_no)} · ${esc(c.existing.name)}${c.existing.deleted ? ' (' + t('archived') + ')' : ''}` }) : t('Same name as {r} in this file', { r: esc(c.twin) })}</small></p>
          <div class="toggles">
            <button type="button" class="tgl small-tgl" data-dup="${i}" data-v="skip" aria-pressed="${c.choice === 'skip'}">${t('Skip')}</button>
            ${c.canAdd ? `<button type="button" class="tgl small-tgl" data-dup="${i}" data-v="add" aria-pressed="${c.choice === 'add'}">${t('Add as a new part anyway')}</button>` : ''}
            ${c.canTopUp ? `<button type="button" class="tgl small-tgl" data-dup="${i}" data-v="topup" aria-pressed="${c.choice === 'topup'}">${t('Add the quantity to {x}', { x: esc(c.existing.part_no) })}</button>` : ''}
          </div></div>`).join('')}</div>` : ''}
      ${res.bad.length ? `<div class="info bad-box"><h3>❌ ${t("Can't be guessed: these rows will be skipped")}</h3>
        <ul>${res.bad.slice(0, 60).map((b) => `<li>${esc(rowLbl(b.tab, b.line))}: ${esc(b.why)}</li>`).join('')}</ul>${res.bad.length > 60 ? `<p>${t('…and {n} more', { n: res.bad.length - 60 })}</p>` : ''}
        <p><button type="button" class="btn-plain" data-act="bad-csv">⬇ ${t('Download the skipped rows')}</button> <small class="note">${t('Fix them in Excel and import that file again.')}</small></p></div>` : ''}
      ${add.length ? `<details><summary>${t('Show what will be added')}</summary><table class="vt"><thead><tr><th>${t('Part ID')}</th><th>${t('Name')}</th><th>${t('Category')}</th><th>${t('Type')}</th><th class="num">${t('Qty')}</th></tr></thead>
        <tbody>${add.slice(0, 300).map((g) => g.rows.map((v, i) => `<tr><td>${i ? '' : esc(g.part_no || t('new ID'))}</td><td>${i ? '' : esc(g.name)}</td><td>${i ? '' : esc(g.newSub ? `${catPath(g.newSub.parent_id)} › ${g.newSub.name} (${t('new')})` : catPath(g.category_id))}</td><td>${esc(v.colour || '–')}</td><td class="num">${v.opening_qty}</td></tr>`).join('')).join('')}</tbody></table></details>` : ''}
      <p class="note" data-prog></p>
      <div class="actions">${add.length || topUp.length || change.length || addQty ? `<button type="button" class="ybox small" data-act="go">${t('Proceed')}</button>` : ''}<button type="button" class="btn-plain" data-act="stop">${t('Stop')}</button></div>`;
  }
  draw();
  modal.addEventListener('change', (ev) => {
    const x = ev.target;
    if (x.dataset.upd !== undefined) upd[Number(x.dataset.upd)].apply = x.checked;
    else if (x.dataset.new !== undefined) res.ready[Number(x.dataset.new)].include = x.checked;
    else if (x.hasAttribute('data-addqty')) addQty = x.checked;
    else return;
    const y = modal.scrollTop; draw(); modal.scrollTop = y;
  });
  const subInputs = () => {
    const o = {};
    modal.querySelectorAll('[data-sub]').forEach((el) => {
      const v = (f) => el.querySelector(`[data-f=${f}]`).value.trim();
      o[el.dataset.sub] = { name: v('name'), from: v('from'), to: v('to') };
    });
    modal.querySelectorAll('[data-main]').forEach((el) => {
      const v = (f) => el.querySelector(`[data-f=${f}]`).value.trim();
      o[el.dataset.main] = { name: v('name'), from: v('from'), to: v('to'), skip: !el.querySelector('[data-f=use]').checked };
    });
    return o;
  };
  const subsChanged = () => [...res.subsShown, ...res.newMains].some((ns) => { const o = subInputs()[ns.key]; return o && (o.name !== ns.name || o.from !== String(ns.range_from ?? '') || o.to !== String(ns.range_to ?? '') || !!o.skip !== !!ns.skip); });
  modal.addEventListener('click', async (ev) => {
    if (ev.target.closest('[data-act=subs]') || (ev.target.closest('[data-act=go]') && subsChanged())) {
      const o = subInputs();
      for (const k of Object.keys(o)) if (!o[k].name) return toast(t('Enter a name for each new category'));
      const goPressed = !!ev.target.closest('[data-act=go]');
      const next = res.rerun(o);
      next.rerun = res.rerun;
      close();
      importCheck(next, done, out);
      if (goPressed) toast(t('IDs updated. Check them, then press Proceed again.'));
      return;
    }
    const d = ev.target.closest('[data-dup]');
    if (d) { res.choices[Number(d.dataset.dup)].choice = d.dataset.v; draw(); return; }
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'stop') { close(); out.innerHTML = `<p class="note">${t('Stopped. Nothing was saved.')}</p>`; return; }
    if (act === 'bad-csv') { badDownload(res); return; }
    if (act !== 'go') return;
    modal.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    const { add, topUp, change } = plan();
    // rows chosen "add anyway" without an ID get theirs now
    for (const g of add) if (g.needsId && !g.part_no) res.assign(g);
    const prog = body.querySelector('[data-prog]');
    let ok = 0; const failed = [];
    // create the new main categories (Excel tabs) and sub-categories that parts are going into
    const subNeeded = (ns) => add.some((g) => g.newSub === ns) || change.some((u) => u.g.newSub === ns);
    for (const m of res.newMains) {
      if (m.skip || (!add.some((g) => g.chosen === m) && !res.newSubs.some((ns) => ns.parent_id === m.id && subNeeded(ns)))) continue;
      try {
        const c = await api('categories', { method: 'POST', body: { name: m.name, parent_id: null, range_from: m.range_from, range_to: m.range_to } });
        m.realId = c.id;
      } catch (e) { failed.push(`${m.name}: ${e.message}`); }
    }
    const realMain = (id) => { const m = res.newMains.find((x) => x.id === id); return m ? m.realId : id; };
    for (const g of add) if (g.category_id) g.category_id = realMain(g.category_id);
    for (const ns of res.newSubs) {
      if (!subNeeded(ns)) continue;
      if (!realMain(ns.parent_id)) { failed.push(`${ns.name}: ${t('its main category could not be made')}`); continue; }
      try {
        const c = await api('categories', { method: 'POST', body: { name: ns.name, parent_id: realMain(ns.parent_id), range_from: ns.range_from, range_to: ns.range_to } });
        ns.id = c.id;
      } catch (e) { failed.push(`${ns.name}: ${e.message}`); }
    }
    for (const g of add) if (g.newSub) g.category_id = g.newSub.id;
    for (const g of add) {
      if (g.newSub && !g.newSub.id) { failed.push(`${g.name}: ${t('its sub-category could not be made')}`); continue; }
      if (!g.category_id) { failed.push(`${g.name}: ${t('its main category could not be made')}`); continue; }
      if (!g.part_no) { failed.push(`${g.name}: ${t('no free ID left')}`); continue; }
      try { await api('parts', { method: 'POST', body: asPart(g) }); ok++; } catch (e) { failed.push(`${g.part_no} ${g.name}: ${e.message}`); }
      prog.textContent = t('Imported {n} of {m}…', { n: ok + failed.length, m: add.length });
    }
    let updated = 0;
    for (const u of change) {
      const p = u.p, body = { part_no: p.part_no, name: p.name, order_name: p.order_name, category_id: p.category_id, cost_pence: p.cost_pence, sell_pence: p.sell_pence, notes: p.notes };
      for (const f of u.fields) if (f.key !== 'colours' && f.key !== 'category_id') body[f.key] = f.to;
      if (u.fields.some((f) => f.key === 'category_id')) body.category_id = u.g.newSub ? u.g.newSub.id : u.g.section.id;
      if (u.fields.some((f) => f.key === 'cost_pence') && u.g.cost_cur) Object.assign(body, { cost_cur: u.g.cost_cur, cost_orig: u.g.cost_orig, cost_rate: u.g.cost_rate });
      try {
        if (!body.category_id) throw new Error(t('its sub-category could not be made'));
        if (u.fields.some((f) => f.key !== 'colours')) await api(`parts/${p.id}`, { method: 'PUT', body });
        for (const c of u.newColours) await api(`parts/${p.id}/variants`, { method: 'POST', body: { colour: c } });
        updated++;
      } catch (e) { failed.push(`${p.part_no} ${p.name}: ${e.message}`); }
      prog.textContent = t('Updated {n} of {m}…', { n: updated, m: change.length });
    }
    // optional: the sheet's quantities for parts already in the app are added as "found" stock
    if (addQty) {
      if (change.some((u) => u.newColours.length)) await loadParts();
      for (const u of res.updates) {
        const fresh = PARTS.find((x) => x.id === u.p.id) || u.p;
        topUp.push({ g: u.g, existing: fresh });
      }
    }
    let topped = 0;
    if (topUp.length) {
      const lines = [];
      for (const c of topUp) for (const r of c.g.rows) {
        if (!r.opening_qty) continue;
        const v = c.existing.variants.find((x) => !x.deleted && !x.used && String(x.colour || '').toLowerCase() === r.colour.toLowerCase());
        if (!v) continue;
        const same = lines.find((l) => l.variant_id === v.id);
        if (same) same.qty += r.opening_qty; else lines.push({ variant_id: v.id, qty: r.opening_qty });
      }
      if (lines.length) {
        try { const r = await api('moves/found', { method: 'POST', body: { note: 'Excel import', lines } }); topped = r.units; } catch (e) { failed.push(t('Adding to existing parts: {e}', { e: e.message })); }
      }
    }
    close();
    out.innerHTML = `<p class="check">${esc(t('Done: {n} parts imported.', { n: ok }))}${updated ? ' ' + esc(t('{n} parts updated.', { n: updated })) : ''}${topped ? ' ' + esc(t('{u} units added to existing parts.', { u: topped })) : ''}</p>
      ${failed.length ? `<p class="neg">${esc(t('Not imported:'))}<br>${failed.map(esc).join('<br>')}</p>` : ''}
      ${res.bad.length ? `<p class="note">${t('{n} rows were skipped.', { n: res.bad.length })} <button type="button" class="btn-plain" data-act="bad-csv2">⬇ ${t('Download the skipped rows')}</button></p>` : ''}`;
    const b2 = out.querySelector('[data-act=bad-csv2]');
    if (b2) b2.onclick = () => badDownload(res);
    await done();
    if (ok || updated) translateMissing(true);
  });
}

// Shrink a photo on the device before upload: main up to 1600px, thumbnail up to 480px
async function shrink(file, maxSide, quality) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}
async function uploadPhoto(partId, file) {
  if (!file.type.startsWith('image/')) throw new Error(t('That file is not a photo'));
  const fd = new FormData();
  fd.append('photo', await shrink(file, 1600, 0.85), 'photo.jpg');
  fd.append('thumb', await shrink(file, 480, 0.78), 'thumb.jpg');
  const res = await fetch(`api/parts/${partId}/photos`, { method: 'POST', body: fd, headers: { 'x-stock-app': '1' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(t(data.error || 'Upload failed'));
  return data;
}

// ===================== PART PICKER (used by orders and send to shop) =====================
// Search box → tap a result to add it. Each colour / Used version is its own line.
function allVersions() {
  const out = [];
  for (const p of PARTS) {
    if (p.deleted) continue;
    for (const v of liveVariants(p)) out.push({ ...v, part: p, label: `${p.part_no} · ${PN(p)}${v.colour || v.used ? ' – ' + versionName(v) : ''}` });
  }
  return out;
}
function pickerHtml() {
  return `<div class="picker"><input type="search" data-pick placeholder="${esc(t('Add a part: type name, Part ID, SKU or order name'))}" autocomplete="off">
    <ul class="pick-list" hidden></ul></div>`;
}
function wirePicker(root, onPick, opts = {}) {
  const input = root.querySelector('[data-pick]');
  const list = root.querySelector('.pick-list');
  const all = allVersions();
  function show() {
    const s = input.value.trim().toLowerCase();
    if (!s) { list.hidden = true; list.innerHTML = ''; return; }
    const hits = all.filter((v) => [...PSEARCH(v.part), v.sku, v.colour].some((x) => String(x || '').toLowerCase().includes(s))).slice(0, 12);
    list.innerHTML = hits.length ? hits.map((v) => `<li><button type="button" data-vid="${v.id}">${esc(v.label)} <small>${esc(v.sku)} · ${t('{n} in stock', { n: v.stock })}</small></button></li>`).join('')
      : `<li class="note">${t('No parts match.')}</li>`;
    list.hidden = false;
  }
  input.addEventListener('input', show);
  list.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-vid]');
    if (!b) return;
    onPick(all.find((v) => v.id === b.dataset.vid));
    input.value = ''; show(); input.focus();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); const first = list.querySelector('[data-vid]'); if (first) first.click(); }
  });
}
const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const niceDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short', year: 'numeric' });
const ordNo = (n) => 'ORD-' + String(n).padStart(4, '0');
const sendNo = (n) => 'SEND-' + String(n).padStart(4, '0');
const lineName = (l) => `${l.part_no} · ${PN(l)}${l.colour || l.used ? ' – ' + versionName(l) : ''}`;

// ===================== ORDERS =====================
const ORDER_STATUS = { open: ['Ordered', 'amber'], part: ['Part received', 'amber'], received: ['Received', 'ok'], closed: ['Closed', 'grey'], archived: ['Archived', 'grey'] };
let ORDER_FILTER = 'due'; // due, received, closed, or archived (from the ⋯ menu)
async function pageOrders(host) {
  host.innerHTML = `
    <div class="page-head"><h2>${t('Orders')}</h2><span class="cat-btns"><button class="ybox small white" id="more" type="button" aria-expanded="false" aria-label="${esc(t('More'))}">⋯</button>
      <button class="ybox small" id="add" type="button">+ ${t('New order')}</button></span></div>
    <div id="more-row" class="chips" hidden><button class="chip" type="button" data-arch>🗄 ${t('Show archived orders')}</button></div>
    <p class="note" style="margin-bottom:12px">${t('Record what was ordered, then tick off each delivery. Only what actually arrives adds stock.')}</p>
    <div id="filters"></div>
    <div id="form"></div>
    <ul class="list" id="list"><li class="empty">${t('Loading…')}</li></ul>`;
  const listEl = document.getElementById('list'), formEl = document.getElementById('form');
  let orders = [];
  async function load() {
    try { [orders] = await Promise.all([api('orders'), CATS.length ? null : loadCats(), loadParts()]); } catch (e) { listEl.innerHTML = `<li class="empty">${esc(e.message)}</li>`; return; }
    render();
  }
  function render() {
    const chip = (k, l) => `<button type="button" class="chip" data-f="${k}" aria-pressed="${ORDER_FILTER === k}">${esc(l)}</button>`;
    document.getElementById('filters').innerHTML = `<div class="chips">${chip('due', t('Still due'))}${chip('received', t('Received'))}${chip('closed', t('Closed'))}</div>${ORDER_FILTER === 'archived' ? `<p class="note">🗄 ${t('Archived orders')}</p>` : ''}`;
    const rows = orders.filter((o) => ORDER_FILTER === 'due' ? ['open', 'part'].includes(o.status) : o.status === ORDER_FILTER);
    listEl.innerHTML = rows.length ? rows.map((o) => {
      const [st, cls] = ORDER_STATUS[o.status];
      const diff = o.received - o.ordered;
      return `<li class="card" data-id="${o.id}">
        <div class="head" tabindex="0" role="button" aria-expanded="false"><div>
          <div class="title">${ordNo(o.order_no)} · ${esc(niceDate(o.ordered_on))}<span class="badge ${cls}">${esc(t(st))}</span>${o.status === 'received' && diff ? `<span class="nbadge">${t('Difference')}</span>` : ''}</div>
          <div class="sub">${t('{l} lines · {o} ordered · {r} received · {d} still due', { l: o.lines.length, o: o.ordered, r: o.received, d: o.due })}${o.note ? ' · ' + esc(o.note) : ''}</div>
        </div></div><div class="details" hidden></div></li>`;
    }).join('') : `<li class="empty">${t('No orders here.')}</li>`;
  }
  document.getElementById('filters').onclick = (ev) => { const b = ev.target.closest('[data-f]'); if (b) { ORDER_FILTER = b.dataset.f; render(); } };
  document.getElementById('add').onclick = () => orderForm(formEl, null, load);
  const moreRow = document.getElementById('more-row');
  document.getElementById('more').onclick = (ev) => { moreRow.hidden = !moreRow.hidden; ev.currentTarget.setAttribute('aria-expanded', String(!moreRow.hidden)); };
  moreRow.querySelector('[data-arch]').onclick = () => { moreRow.hidden = true; ORDER_FILTER = 'archived'; render(); };
  listEl.addEventListener('click', (ev) => { const h = ev.target.closest('.head'); if (h) toggle(h.closest('.card')); });
  listEl.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('head')) { ev.preventDefault(); toggle(ev.target.closest('.card')); } });
  function toggle(card) {
    const det = card.querySelector('.details'), open = det.hidden;
    det.hidden = !open;
    card.querySelector('.head').setAttribute('aria-expanded', String(open));
    if (open) orderDetails(det, orders.find((o) => o.id === card.dataset.id), formEl, async () => { await load(); const c = listEl.querySelector(`.card[data-id="${card.dataset.id}"]`); if (c) toggle(c); });
  }
  await load();
}

function orderDetails(el, o, formEl, refresh) {
  const diffCell = (l) => {
    const due = l.qty - l.received;
    if (due > 0) return `<td class="num${o.closed ? ' neg' : ''}">${o.closed ? '−' + due : t('{n} due', { n: due })}</td>`;
    if (due < 0) return `<td class="num neg">+${-due}</td>`;
    return '<td class="num">✓</td>';
  };
  el.innerHTML = `
    <table class="vt"><thead><tr><th>${t('Part')}</th><th>SKU</th><th class="num">${t('Ordered')}</th><th class="num">${t('Received')}</th><th class="num">${t('Difference')}</th></tr></thead>
      <tbody>${o.lines.map((l) => `<tr><td>${esc(lineName(l))}${l.order_name ? `<br><small class="note">${esc(l.order_name)}</small>` : ''}</td><td>${esc(l.sku)}</td>
        <td class="num">${l.qty}</td><td class="num">${l.received}</td>${diffCell(l)}</tr>`).join('')}</tbody></table>
    ${o.deliveries.length ? `<h3 class="hist-h">${t('Deliveries')}</h3><ul class="hist-list">${o.deliveries.map((d) =>
      `<li>${esc(niceDate(d.received_on))} · ${t('{n} units', { n: d.units })}${d.note ? ' · ' + esc(d.note) : ''}<br><small>${esc(d.who || '')}</small></li>`).join('')}</ul>` : ''}
    ${o.note ? `<p class="note">${esc(o.note)}</p>` : ''}
    <div class="actions">
      ${o.deleted ? `<button type="button" class="ybox small white" data-act="restore">${t('Restore')}</button><button type="button" class="btn-plain btn-danger" data-act="delete">🗑 ${t('Delete')}</button>` : `
      ${o.closed ? '' : `<button type="button" class="ybox small" data-act="receive">✓ ${t('Receive delivery')}</button>`}
      <button type="button" class="ybox small white" data-act="edit">${t('Edit')}</button>
      ${o.status === 'received' ? '' : o.closed ? `<button type="button" class="btn-plain" data-act="reopen">${t('Reopen')}</button>`
        : o.received ? `<button type="button" class="btn-plain" data-act="close">${t('Close (rest not coming)')}</button>` : ''}
      ${o.received ? '' : `<button type="button" class="btn-plain btn-danger" data-act="archive">${t('Archive')}</button>`}`}
      <button type="button" class="btn-plain" data-act="print">🖨 ${t('Print')}</button>
    </div>
    <div class="sub-form"></div>`;
  const sub = el.querySelector('.sub-form');
  el.onclick = async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (!act || ev.target.closest('.sub-form')) return;
    if (act === 'receive') return receiveForm(sub, o, refresh);
    if (act === 'edit') return orderForm(formEl, o, refresh);
    if (act === 'print') return printOrder(o);
    if (act === 'delete' && !secondTap(ev.target.closest('[data-act]'))) return;
    try { await api(`orders/${o.id}/${act}`, { method: 'POST', body: {} }); toast(t('Saved')); await refresh(); } catch (e) { toast(e.message); }
  };
}

function receiveForm(el, o, done) {
  el.innerHTML = `<form class="panel" novalidate><h2>${t('Receive delivery')}</h2>
    <p class="note">${t('Enter what actually arrived. Leave a line blank if none of it came.')}</p>
    <label>${t('Delivery date')}<input name="date" type="date" value="${todayIso()}"></label>
    <table class="vt rx"><thead><tr><th>${t('Part')}</th><th class="num">${t('Still due')}</th><th class="num">${t('Arrived')}</th></tr></thead>
      <tbody>${o.lines.map((l) => `<tr><td>${esc(lineName(l))}<br><small class="note">${esc(l.sku)}</small></td><td class="num">${Math.max(0, l.qty - l.received)}</td>
        <td class="num"><input type="number" inputmode="numeric" min="0" step="1" data-line="${l.id}" data-due="${Math.max(0, l.qty - l.received)}" aria-label="${esc(t('Arrived'))}"></td></tr>`).join('')}</tbody></table>
    <div class="actions"><button type="button" class="btn-plain" data-act="fill">${t('Fill in everything still due')}</button></div>
    <label>${t('Note (optional)')}<input name="note" type="text" maxlength="500"></label>
    <div class="actions"><button type="submit" class="ybox small">${t('Save delivery')}</button><button type="button" class="btn-plain" data-act="x">${t('Cancel')}</button></div></form>`;
  const f = el.querySelector('form');
  f.onclick = (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'x') el.innerHTML = '';
    if (act === 'fill') f.querySelectorAll('[data-line]').forEach((i) => { if (!i.value && i.dataset.due !== '0') i.value = i.dataset.due; });
  };
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const lines = [...f.querySelectorAll('[data-line]')].filter((i) => i.value !== '' && Number(i.value) > 0).map((i) => ({ line_id: i.dataset.line, qty: Number(i.value) }));
    try {
      await api(`orders/${o.id}/deliveries`, { method: 'POST', body: { received_on: f.elements.date.value, note: f.elements.note.value, lines } });
      toast(t('Delivery saved. Stock updated.'));
      await done();
    } catch (e) { toast(e.message); }
  };
}

function orderForm(formEl, o, done) {
  const isNew = !o;
  let lines = isNew ? [] : o.lines.map((l) => ({ id: l.id, variant_id: l.variant_id, qty: l.qty, label: lineName(l), sku: l.sku, received: l.received }));
  formEl.innerHTML = `<form class="panel" novalidate><h2>${isNew ? t('New order') : t('Edit order {n}', { n: ordNo(o.order_no) })}</h2>
    <div class="row2"><label>${t('Order date')}<input name="date" type="date" value="${o ? o.ordered_on : todayIso()}"></label>
      <label>${t('Note / reference (optional)')}<input name="note" type="text" maxlength="500" value="${esc(o?.note || '')}"></label></div>
    ${pickerHtml()}
    <table class="vt"><thead><tr><th>${t('Part')}</th><th class="num">${t('Qty ordered')}</th><th></th></tr></thead><tbody data-lines></tbody></table>
    <div class="actions"><button type="submit" class="ybox small">${t('Save order')}</button><button type="button" class="btn-plain" data-act="x">${t('Cancel')}</button></div></form>`;
  formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const f = formEl.querySelector('form'), body = f.querySelector('[data-lines]');
  function draw() {
    body.innerHTML = lines.length ? lines.map((l, i) => `<tr><td>${esc(l.label)}<br><small class="note">${esc(l.sku)}</small></td>
      <td class="num"><input type="number" inputmode="numeric" min="1" step="1" value="${l.qty || ''}" data-i="${i}" aria-label="${esc(t('Qty ordered'))}"></td>
      <td>${l.received ? '' : `<button type="button" class="x" data-del="${i}" aria-label="${esc(t('Remove'))}">×</button>`}</td></tr>`).join('')
      : `<tr><td colspan="3" class="note">${t('No parts yet. Search above to add them.')}</td></tr>`;
  }
  draw();
  wirePicker(f, (v) => {
    if (lines.some((l) => l.variant_id === v.id)) return toast(t('Already on the list'));
    lines.push({ variant_id: v.id, qty: '', label: v.label, sku: v.sku });
    draw();
    body.querySelector(`[data-i="${lines.length - 1}"]`).focus();
  });
  body.addEventListener('input', (ev) => { const i = ev.target.dataset.i; if (i !== undefined) lines[i].qty = ev.target.value; });
  body.addEventListener('click', (ev) => { const d = ev.target.closest('[data-del]'); if (d) { lines.splice(Number(d.dataset.del), 1); draw(); } });
  f.querySelector('[data-act=x]').onclick = () => { formEl.innerHTML = ''; };
  deskFocus(f.querySelector('[data-pick]'));
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const payload = { ordered_on: f.elements.date.value, note: f.elements.note.value, lines: lines.map((l) => ({ id: l.id, variant_id: l.variant_id, qty: Number(l.qty) })) };
    try {
      if (isNew) { const r = await api('orders', { method: 'POST', body: payload }); toast(t('Order {n} saved', { n: ordNo(r.order_no) })); }
      else { await api(`orders/${o.id}`, { method: 'PUT', body: payload }); toast(t('Saved')); }
      formEl.innerHTML = '';
      await done();
    } catch (e) { toast(e.message); }
  };
}

// Printable order (e.g. to check a delivery against)
function printOrder(o) {
  const w = window.open('', '_blank');
  if (!w) return toast(t('Allow pop-ups to print'));
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${ordNo(o.order_no)}</title>
    <style>body{font:14px/1.4 system-ui,sans-serif;margin:24px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:6px;text-align:left}
    .n{text-align:right}h1{font-size:20px}</style></head><body>
    <h1>${ordNo(o.order_no)} · ${esc(niceDate(o.ordered_on))}</h1>${o.note ? `<p>${esc(o.note)}</p>` : ''}
    <table><thead><tr><th>${t('Part ID')}</th><th>${t('Name')}</th><th>${t('Order name')}</th><th>${t('Type')}</th><th>SKU</th><th class="n">${t('Ordered')}</th><th class="n">${t('Received')}</th><th>${t('Arrived')}</th></tr></thead>
    <tbody>${o.lines.map((l) => `<tr><td>${esc(l.part_no)}</td><td>${esc(PN(l))}</td><td>${esc(l.order_name || '')}</td><td>${esc(versionName(l))}</td><td>${esc(l.sku)}</td>
      <td class="n">${l.qty}</td><td class="n">${l.received}</td><td style="width:80px"></td></tr>`).join('')}</tbody></table>
    <script>print()<\/script></body></html>`);
  w.document.close();
}

// ===================== SEND TO SHOP =====================
// Turnover: Orders, Send to shop and Shop requests as tabs on one page
function pageTurnover(tab) {
  const cur = ['orders', 'send', 'requests'].includes(tab) ? tab : 'orders';
  const nNew = BADGE.n;
  app.innerHTML = `<h1>${t('Turnover')}</h1>${tabsHtml('turnover', [['orders', t('Orders')], ['send', t('Send to shop')], ['requests', t('Shop requests') + (nNew ? ` <span class="nbadge">${nNew}</span>` : '')]], cur)}<div id="turn-body"></div>`;
  const el = document.getElementById('turn-body');
  if (cur === 'orders') return pageOrders(el);
  if (cur === 'requests') return pageRequests(el);
  return pageSend(el);
}
async function pageSend(el) {
  if (isViewer()) {
    el.innerHTML = `<h2 class="hist-h">${t('Recently sent')}</h2><ul class="list" id="list"></ul>`;
    return sentList(document.getElementById('list'));
  }
  el.innerHTML = `<div id="form"><p class="note">${t('Loading…')}</p></div>
    <h2 class="hist-h" style="margin-top:26px">${t('Recently sent')}</h2><ul class="list" id="list"></ul>`;
  const formEl = document.getElementById('form'), listEl = document.getElementById('list');
  try { await Promise.all([loadParts(), api('settings').then((s) => { SETTINGS = s; })]); } catch (e) { formEl.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  let shop = null, lines = [];
  formEl.innerHTML = `<form class="panel" novalidate>
    <div class="toggles" data-shops>${SETTINGS.shops.map((n, i) => `<button type="button" class="tgl" data-shop="${i}" aria-pressed="false">${esc(n)}</button>`).join('')}</div>
    <div class="row2"><label>${t('Date')}<input name="date" type="date" value="${todayIso()}"></label>
      <label>${t('Note (optional)')}<input name="note" type="text" maxlength="500"></label></div>
    ${pickerHtml()}
    <table class="vt"><thead><tr><th>${t('Part')}</th><th class="num">${t('In stock')}</th><th class="num">${t('Send')}</th><th></th></tr></thead><tbody data-lines></tbody></table>
    <div data-warn></div>
    <div class="actions"><button type="submit" class="ybox small">${t('Confirm – take out of stock')}</button><button type="button" class="btn-plain" data-act="clear">${t('Clear')}</button></div></form>`;
  const f = formEl.querySelector('form'), body = f.querySelector('[data-lines]'), warn = f.querySelector('[data-warn]');
  function draw() {
    body.innerHTML = lines.length ? lines.map((l, i) => `<tr><td>${esc(l.label)}<br><small class="note">${esc(l.sku)}</small></td><td class="num${l.stock <= 0 ? ' neg' : ''}">${l.stock}</td>
      <td class="num"><input type="number" inputmode="numeric" min="1" step="1" value="${l.qty || ''}" data-i="${i}" aria-label="${esc(t('Send'))}"></td>
      <td><button type="button" class="x" data-del="${i}" aria-label="${esc(t('Remove'))}">×</button></td></tr>`).join('')
      : `<tr><td colspan="4" class="note">${t('No parts yet. Search above to add them.')}</td></tr>`;
    warn.innerHTML = '';
  }
  draw();
  wirePicker(f, (v) => {
    if (lines.some((l) => l.variant_id === v.id)) return toast(t('Already on the list'));
    lines.push({ variant_id: v.id, qty: '', label: v.label, sku: v.sku, stock: v.stock });
    draw();
    body.querySelector(`[data-i="${lines.length - 1}"]`).focus();
  });
  f.querySelector('[data-shops]').onclick = (ev) => {
    const b = ev.target.closest('[data-shop]'); if (!b) return;
    shop = Number(b.dataset.shop);
    f.querySelectorAll('[data-shop]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  };
  body.addEventListener('input', (ev) => { const i = ev.target.dataset.i; if (i !== undefined) { lines[i].qty = ev.target.value; warn.innerHTML = ''; } });
  body.addEventListener('click', (ev) => { const d = ev.target.closest('[data-del]'); if (d) { lines.splice(Number(d.dataset.del), 1); draw(); } });
  f.querySelector('[data-act=clear]').onclick = () => { lines = []; draw(); };
  async function send(confirm) {
    if (shop === null) return toast(t('Choose the shop'));
    try {
      const r = await api('shipments', { method: 'POST', body: { shop, sent_on: f.elements.date.value, note: f.elements.note.value, confirm,
        lines: lines.map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty) })) } });
      toast(t('{n} sent to {s}', { n: sendNo(r.ship_no), s: SETTINGS.shops[shop] }));
      pageTurnover('send');
    } catch (e) {
      if (e.status === 409) {
        warn.innerHTML = `<div class="info"><h3>${t('Not enough in stock')}</h3><ul>${e.data.short.map((x) => `<li>${esc(x.sku)} ${esc(x.name)}: ${t('stock {s}, sending {q}', { s: x.stock, q: x.qty })}</li>`).join('')}</ul>
          <div class="actions"><button type="button" class="ybox small" data-act="yes">${t('Yes, send anyway')}</button></div></div>`;
        warn.querySelector('[data-act=yes]').onclick = () => send(true);
      } else toast(e.message);
    }
  }
  f.onsubmit = (ev) => { ev.preventDefault(); send(false); };
  sentList(listEl);
}
async function sentList(listEl) {
  try {
    const recent = await api('shipments');
    listEl.innerHTML = recent.length ? recent.map((s) => {
      const units = s.lines.reduce((a, l) => a - l.qty, 0), value = s.lines.reduce((a, l) => a - l.qty * (l.cost_pence || 0), 0);
      return `<li class="card"><div class="head" tabindex="0" role="button" aria-expanded="false"><div>
        <div class="title">${sendNo(s.ship_no)} · ${esc(s.shop)} · ${esc(niceDate(s.sent_on))}</div>
        <div class="sub">${t('{n} units · {v} at cost', { n: units, v: money(value) })}${s.note ? ' · ' + esc(s.note) : ''}</div></div></div>
        <div class="details" hidden><table class="vt"><tbody>${s.lines.map((l) => `<tr><td>${esc(lineName(l))}</td><td>${esc(l.sku)}</td><td class="num">${-l.qty}</td></tr>`).join('')}</tbody></table></div></li>`;
    }).join('') : `<li class="empty">${t('Nothing sent yet.')}</li>`;
    listEl.onclick = (ev) => { const h = ev.target.closest('.head'); if (!h) return; const d = h.nextElementSibling; d.hidden = !d.hidden; h.setAttribute('aria-expanded', String(!d.hidden)); };
  } catch (e) { listEl.innerHTML = `<li class="empty">${esc(e.message)}</li>`; }
}

// ===================== SHOP REQUESTS (sent from the shop page) =====================
const reqNo = (n) => 'REQ-' + String(n).padStart(4, '0');
async function pageRequests(el) {
  el.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  let list;
  try { [list] = await Promise.all([api('requests'), loadParts(), api('settings').then((s) => { SETTINGS = s; })]); } catch (e) { el.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  const fresh = list.filter((r) => r.status === 'new'), done = list.filter((r) => r.status !== 'new');
  el.innerHTML = `<p class="note">${t('Requests the shops send from the shop page. Check the quantities, then send them: they become a normal "Sent to shop".')}</p>
    <ul class="list" id="req-new">${fresh.length ? '' : `<li class="empty">${t('No new requests.')}</li>`}</ul>
    <h2 class="hist-h" style="margin-top:26px">${t('Earlier requests')}</h2>
    <ul class="list" id="req-done">${done.length ? done.map(doneCard).join('') : `<li class="empty">${t('None yet.')}</li>`}</ul>`;
  const newEl = el.querySelector('#req-new');
  if (isViewer()) { newEl.innerHTML += fresh.map(doneCard).join(''); newEl.onclick = el.querySelector('#req-done').onclick = (ev) => { const h = ev.target.closest('.head'); if (!h) return; const d = h.nextElementSibling; d.hidden = !d.hidden; }; return; }
  for (const r of fresh) {
    const li = document.createElement('li');
    li.className = 'card open';
    newEl.appendChild(li);
    requestCard(li, r, () => { refreshBadge(); pageTurnover('requests'); });
  }
  el.querySelector('#req-done').onclick = (ev) => { const h = ev.target.closest('.head'); if (!h) return; const d = h.nextElementSibling; d.hidden = !d.hidden; h.setAttribute('aria-expanded', String(!d.hidden)); };
}
function reqTitle(r) {
  return `${reqNo(r.req_no)} · ${esc(r.shop)} · ${esc(niceDateTime(r.created_at))}${r.staff_name ? ' · ' + esc(r.staff_name) : ''}`;
}
function doneCard(r) {
  const status = r.status === 'sent' ? `<span class="ok-t">${t('Sent as {n}', { n: r.ship_no ? sendNo(r.ship_no) : '' })}</span>` : r.status === 'new' ? `<b>${t('New')}</b>` : `<span class="neg">${t('Declined')}</span>`;
  const sent = Object.fromEntries((r.sent || []).map((l) => [l.variant_id, l.qty]));
  const ids = [...new Set([...r.lines.map((l) => l.variant_id), ...(r.sent || []).map((l) => l.variant_id)])];
  const byId = Object.fromEntries([...(r.sent || []), ...r.lines].map((l) => [l.variant_id, l]));
  const asked = Object.fromEntries(r.lines.map((l) => [l.variant_id, l.qty]));
  return `<li class="card"><div class="head" tabindex="0" role="button" aria-expanded="false"><div>
    <div class="title">${reqTitle(r)}</div>
    <div class="sub">${status}${r.reply ? ' · ' + esc(r.reply) : ''}</div></div></div>
    <div class="details" hidden>${r.note ? `<p><b>${t('Shop note')}:</b> ${esc(r.note)}</p>` : ''}
      <table class="vt"><thead><tr><th>${t('Part')}</th><th class="num">${t('Asked')}</th>${r.status === 'sent' ? `<th class="num">${t('Sent')}</th>` : ''}</tr></thead>
      <tbody>${ids.map((id) => `<tr><td>${esc(lineName(byId[id]))}<br><small class="note">${esc(byId[id].sku)}</small></td><td class="num">${asked[id] || 0}</td>
        ${r.status === 'sent' ? `<td class="num${(sent[id] || 0) !== (asked[id] || 0) ? ' neg' : ''}">${sent[id] || 0}</td>` : ''}</tr>`).join('')}</tbody></table></div></li>`;
}
function requestCard(li, r, done) {
  let lines = r.lines.map((l) => ({ variant_id: l.variant_id, asked: l.qty, qty: String(l.qty), label: lineName(l), sku: l.sku, stock: l.stock }));
  li.innerHTML = `<div class="head"><div><div class="title">${reqTitle(r)}</div>
      <div class="sub">${t('{n} parts asked for', { n: r.lines.length })}${r.note ? ' · ' + esc(r.note) : ''}</div></div></div>
    <div class="details"><form novalidate>
      <table class="vt"><thead><tr><th>${t('Part')}</th><th class="num">${t('In stock')}</th><th class="num">${t('Asked')}</th><th class="num">${t('Send')}</th><th></th></tr></thead><tbody data-lines></tbody></table>
      ${pickerHtml()}
      <div class="row2"><label>${t('Date')}<input name="date" type="date" value="${todayIso()}"></label>
        <label>${t('Note for the shop (optional)')}<input name="note" type="text" maxlength="450"></label></div>
      <div data-warn></div>
      <div class="actions"><button type="submit" class="ybox small">${t('Send – take out of stock')}</button>
        <button type="button" class="btn-plain" data-act="decline">${t('Decline')}</button></div>
    </form></div>`;
  const f = li.querySelector('form'), body = f.querySelector('[data-lines]'), warn = f.querySelector('[data-warn]');
  function draw() {
    body.innerHTML = lines.map((l, i) => `<tr><td>${esc(l.label)}<br><small class="note">${esc(l.sku)}</small></td>
      <td class="num${l.stock < (Number(l.qty) || 0) ? ' neg' : ''}">${l.stock}</td><td class="num">${l.asked ?? '–'}</td>
      <td class="num"><input type="number" inputmode="numeric" min="0" step="1" value="${esc(l.qty)}" data-i="${i}" aria-label="${esc(t('Send'))}"></td>
      <td>${l.asked === null ? `<button type="button" class="x" data-del="${i}" aria-label="${esc(t('Remove'))}">×</button>` : ''}</td></tr>`).join('');
    warn.innerHTML = '';
  }
  draw();
  wirePicker(f, (v) => {
    if (lines.some((l) => l.variant_id === v.id)) return toast(t('Already on the list'));
    lines.push({ variant_id: v.id, asked: null, qty: '', label: v.label, sku: v.sku, stock: v.stock });
    draw();
    body.querySelector(`[data-i="${lines.length - 1}"]`).focus();
  });
  body.addEventListener('input', (ev) => { const i = ev.target.dataset.i; if (i !== undefined) { lines[i].qty = ev.target.value; ev.target.closest('tr').children[1].classList.toggle('neg', lines[i].stock < (Number(lines[i].qty) || 0)); warn.innerHTML = ''; } });
  body.addEventListener('click', (ev) => { const d = ev.target.closest('[data-del]'); if (d) { lines.splice(Number(d.dataset.del), 1); draw(); } });
  async function send(confirm) {
    const out = lines.filter((l) => String(l.qty).trim() !== '' && Number(l.qty) !== 0).map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty) }));
    if (!out.length) return toast(t('Nothing to send. To refuse the whole request, press Decline.'));
    try {
      const res = await api(`requests/${r.id}/send`, { method: 'POST', body: { sent_on: f.elements.date.value, note: f.elements.note.value, confirm, lines: out } });
      toast(t('{n} sent to {s}', { n: sendNo(res.ship_no), s: r.shop }));
      done();
    } catch (e) {
      if (e.status === 409 && e.data.short) {
        warn.innerHTML = `<div class="info"><h3>${t('Not enough in stock')}</h3><ul>${e.data.short.map((x) => `<li>${esc(x.sku)} ${esc(x.name)}: ${t('stock {s}, sending {q}', { s: x.stock, q: x.qty })}</li>`).join('')}</ul>
          <div class="actions"><button type="button" class="ybox small" data-act="yes">${t('Yes, send anyway')}</button></div></div>`;
        warn.querySelector('[data-act=yes]').onclick = () => send(true);
      } else toast(e.message);
    }
  }
  f.onsubmit = (ev) => { ev.preventDefault(); send(false); };
  f.querySelector('[data-act=decline]').onclick = () => {
    warn.innerHTML = `<div class="info"><h3>${t('Decline this request?')}</h3>
      <label>${t('Reason for the shop (optional)')}<input type="text" maxlength="500" data-reply></label>
      <div class="actions"><button type="button" class="ybox small white" data-act="yes">${t('Yes, decline')}</button></div></div>`;
    deskFocus(warn.querySelector('[data-reply]'));
    warn.querySelector('[data-act=yes]').onclick = async () => {
      try { await api(`requests/${r.id}/decline`, { method: 'POST', body: { reply: warn.querySelector('[data-reply]').value } }); toast(t('Request declined')); done(); } catch (e) { toast(e.message); }
    };
  };
}

// Number of new shop requests: badge on "Send" in the menu, on the menu tile and on the app icon
const BADGE = { n: 0, c: 0, timer: null };
async function refreshBadge() {
  if (!ME) return;
  let sm;
  try { sm = await api('requests/summary'); } catch (e) { return; }
  BADGE.n = sm.new || 0; BADGE.c = sm.to_check || 0;
  const a = nav.querySelector('a[data-page="turnover"]');
  a.textContent = t(a.dataset.label);
  if (BADGE.n) a.insertAdjacentHTML('beforeend', ` <span class="nbadge">${BADGE.n}</span>`);
  const ca = nav.querySelector('a[data-page="counts"]');
  ca.textContent = t(ca.dataset.label);
  if (BADGE.c) ca.insertAdjacentHTML('beforeend', ` <span class="nbadge">${BADGE.c}</span>`);
  const ctile = document.querySelector('.menu-grid a[href="#/counts"] b');
  if (ctile) ctile.innerHTML = esc(t('Stock counts')) + (BADGE.c ? ` <span class="nbadge">${BADGE.c}</span>` : '');
  const tile = document.querySelector('.menu-grid a[href="#/turnover"] b');
  if (tile) tile.innerHTML = esc(t('Turnover')) + (BADGE.n ? ` <span class="nbadge">${BADGE.n}</span>` : '');
  if (navigator.setAppBadge) (BADGE.n ? navigator.setAppBadge(BADGE.n) : navigator.clearAppBadge()).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshBadge(); });
setInterval(() => { if (document.visibilityState === 'visible') refreshBadge(); }, 60000);

// ===================== STOCK COUNTS =====================
const countNo = (n) => 'COUNT-' + String(n).padStart(4, '0');
async function pageCounts(id) {
  if (id === 'add') return foundScreen();
  if (id) return countScreen(id);
  app.innerHTML = `<h1>${t('Stock counts')}</h1><div id="form"></div><ul class="list" id="list"><li class="empty">${t('Loading…')}</li></ul>`;
  const formEl = document.getElementById('form'), listEl = document.getElementById('list');
  try { await loadCats(); } catch (e) { formEl.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  if (isViewer()) return countList(listEl);
  const picked = new Set();
  formEl.innerHTML = `<form class="panel" novalidate><h2>${t('Start a count')}</h2>
    <p class="note">${t('Count the whole warehouse, or tap one or more categories. A main category includes its sub-categories.')}</p>
    <div class="toggles" data-cats><button type="button" class="tgl" data-all aria-pressed="true">${t('Whole warehouse')}</button></div>
    ${mainCats().map((m) => `<div class="toggles" data-cats><button type="button" class="tgl" data-c="${m.id}" aria-pressed="false"><b>${esc(CN(m))}</b></button>
      ${subCats(m.id).map((s) => `<button type="button" class="tgl" data-c="${s.id}" data-parent="${m.id}" aria-pressed="false">${esc(CN(s))}</button>`).join('')}</div>`).join('')}
    <label>${t('Note (optional)')}<input name="note" type="text" maxlength="500"></label>
    <div class="actions"><button type="submit" class="ybox small">${t('Start count')}</button>
      <button type="button" class="ybox small white" data-act="found">+ ${t('Add found stock')}</button></div>
    <p class="note">${t('Start count: what you count replaces the stock. Add found stock: what you type is added to the stock.')}</p></form>`;
  const f = formEl.querySelector('form');
  f.querySelector('[data-act=found]').onclick = () => {
    const ids = [...picked];
    const all = new Set([...ids, ...CATS.filter((c) => ids.includes(c.parent_id)).map((c) => c.id)]);
    saveSetting('stock-found-scope', ids.length ? JSON.stringify({ ids: [...all], text: ids.map((x) => catPath(x)).join(', ') }) : '');
    location.hash = '#/counts/add';
  };
  const sync = () => {
    f.querySelector('[data-all]').setAttribute('aria-pressed', String(!picked.size));
    f.querySelectorAll('[data-c]').forEach((b) => {
      const parentOn = b.dataset.parent && picked.has(b.dataset.parent);
      b.setAttribute('aria-pressed', String(picked.has(b.dataset.c) || !!parentOn));
    });
  };
  f.onclick = (ev) => {
    const b = ev.target.closest('[data-c],[data-all]'); if (!b) return;
    if (b.hasAttribute('data-all')) picked.clear();
    else if (b.dataset.parent && picked.has(b.dataset.parent)) return;
    else if (picked.has(b.dataset.c)) picked.delete(b.dataset.c);
    else { picked.add(b.dataset.c); if (!b.dataset.parent) subCats(b.dataset.c).forEach((s) => picked.delete(s.id)); }
    sync();
  };
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await api('counts', { method: 'POST', body: { category_ids: [...picked], note: f.elements.note.value } });
      location.hash = '#/counts/' + r.id;
    } catch (e) { toast(e.message); }
  };
  countList(listEl);
}
async function countList(listEl) {
  try {
    const list = await api('counts');
    const ST = { open: [t('In progress'), 'amber'], checking: [t('Checking'), 'amber'], done: [t('Confirmed'), 'ok'], cancelled: [t('Cancelled'), 'grey'] };
    listEl.innerHTML = list.length ? list.map((c) => `<li class="card"><a class="head" href="#/counts/${c.id}" style="text-decoration:none"><div>
      <div class="title">${countNo(c.count_no)} · ${esc(niceDateTime(c.started_at))}<span class="badge ${ST[c.status][1]}">${esc(ST[c.status][0])}</span></div>
      <div class="sub">${esc(c.scope_text === 'Whole warehouse' ? t('Whole warehouse') : c.scope_text)} · ${t('{d} of {n} counted', { d: c.done, n: c.lines })}${c.status === 'done' ? ' · ' + t('{n} differences', { n: c.diffs }) : ''}${c.status === 'checking' ? ' · <b class="neg">' + t('{n} to check', { n: c.to_check }) + '</b>' : ''}${c.note ? ' · ' + esc(c.note) : ''}</div>
      </div></a></li>`).join('') : `<li class="empty">${t('No counts yet.')}</li>`;
  } catch (e) { listEl.innerHTML = `<li class="empty">${esc(e.message)}</li>`; }
}

// A count difference is "big" when it is 10+ units, or 20%+ of what was expected
const isBig = (expected, counted) => { const d = Math.abs(counted - expected); return d >= 10 || (expected > 0 ? d / expected >= 0.2 : d > 0); };
function diffText(expected, counted) {
  if (counted === null || counted === undefined) return '';
  const d = counted - expected;
  return d === 0 ? '✓' : (isBig(expected, counted) ? '⚠ ' : '') + (d > 0 ? '+' + d : d);
}

// ===================== ADD FOUND STOCK (many parts at once; numbers are ADDED to stock) =====================
async function foundScreen() {
  app.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  try { await Promise.all([loadParts(), CATS.length ? null : loadCats()]); } catch (e) { app.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  let scope = null;
  try { scope = JSON.parse(localStorage.getItem('stock-found-scope') || 'null'); } catch (e) { scope = null; }
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem('stock-found-draft') || '{}'); } catch (e) { draft = {}; }
  const rows = allVersions().filter((v) => !scope || scope.ids.includes(v.part.category_id) || draft[v.id]);
  let q = '', onlyEntered = false;
  app.innerHTML = `<div class="page-head"><h1>${t('Add found stock')}</h1><a class="btn-plain" href="#/counts">← ${t('Back')}</a></div>
    <p class="note">${esc(scope ? scope.text : t('Whole warehouse'))} · ${t('Type how many you found. Blank = nothing to add. Your numbers are kept on this device until you confirm.')}</p>
    <div id="sum" class="info" style="margin:12px 0"></div>
    <input type="search" id="q" placeholder="${esc(t('Find a part'))}" style="margin-bottom:10px">
    <div class="chips"><button type="button" class="chip" data-x="entered" aria-pressed="false">${t('Only parts with a number')}</button></div>
    <table class="vt count-t"><thead><tr><th>${t('Part')}</th><th class="num">${t('In stock')}</th><th class="num">${t('Found')}</th><th class="num">${t('New stock')}</th></tr></thead><tbody></tbody></table>
    <label style="margin-top:14px">${t('Note (optional)')}<input name="note" type="text" maxlength="450" placeholder="${esc(t('e.g. found in the back store'))}"></label>
    <div id="review"></div>
    <div class="actions"><button type="button" class="ybox small" data-act="review">${t('Review and add')}</button>
      <button type="button" class="btn-plain btn-danger" data-act="clear">${t('Clear all numbers')}</button></div>`;
  const tbody = app.querySelector('tbody'), sum = app.querySelector('#sum'), review = app.querySelector('#review'), noteEl = app.querySelector('[name=note]');
  noteEl.value = draft._note || '';
  const entered = () => rows.filter((v) => draft[v.id] > 0);
  const keep = () => saveSetting('stock-found-draft', Object.keys(draft).length ? JSON.stringify(draft) : '');
  function summary() {
    const e = entered();
    sum.innerHTML = `<h3>${t('{n} parts, {u} units to add', { n: e.length, u: e.reduce((a, v) => a + draft[v.id], 0) })}</h3>`;
  }
  function draw() {
    const s = q.trim().toLowerCase();
    const list = rows.filter((v) => (!onlyEntered || draft[v.id] > 0) && (!s || [v.part.part_no, v.part.name, v.part.order_name, v.sku, v.colour].some((x) => String(x || '').toLowerCase().includes(s))));
    tbody.innerHTML = list.map((v) => `<tr><td>${esc(v.label)}<br><small class="note">${esc(v.sku)}</small></td><td class="num">${v.stock}</td>
      <td class="num"><input type="number" inputmode="numeric" min="0" step="1" value="${draft[v.id] || ''}" data-v="${v.id}" aria-label="${esc(t('Found'))}"></td>
      <td class="num new">${draft[v.id] ? v.stock + draft[v.id] : ''}</td></tr>`).join('') || `<tr><td colspan="4" class="note">${t('No parts match.')}</td></tr>`;
    summary();
  }
  draw();
  app.querySelector('#q').addEventListener('input', (ev) => { q = ev.target.value; draw(); });
  app.querySelector('.chips').onclick = (ev) => { const b = ev.target.closest('[data-x]'); if (!b) return; onlyEntered = !onlyEntered; b.setAttribute('aria-pressed', String(onlyEntered)); draw(); };
  noteEl.addEventListener('input', () => { if (noteEl.value) draft._note = noteEl.value; else delete draft._note; keep(); });
  tbody.addEventListener('input', (ev) => {
    const id = ev.target.dataset.v; if (!id) return;
    const n = Math.floor(Number(ev.target.value));
    if (ev.target.value !== '' && n > 0) draft[id] = n; else delete draft[id];
    const v = rows.find((x) => x.id === id);
    ev.target.closest('tr').querySelector('.new').textContent = draft[id] ? v.stock + draft[id] : '';
    keep(); summary(); review.innerHTML = '';
  });
  tbody.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !ev.target.dataset.v) return;
    ev.preventDefault();
    const inputs = [...tbody.querySelectorAll('[data-v]')]; const i = inputs.indexOf(ev.target);
    if (inputs[i + 1]) inputs[i + 1].focus(); else ev.target.blur();
  });
  app.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act; if (!act) return;
    if (act === 'clear') { for (const k of Object.keys(draft)) delete draft[k]; noteEl.value = ''; keep(); review.innerHTML = ''; draw(); }
    if (act === 'review') {
      const e = entered();
      if (!e.length) return toast(t('Nothing to add yet. Type a number next to the parts you found.'));
      review.innerHTML = `<div class="panel"><h2>${t('Add this stock?')}</h2>
        <table class="vt"><tbody>${e.map((v) => `<tr><td>${esc(v.label)}<br><small class="note">${esc(v.sku)}</small></td><td class="num">${v.stock} → ${v.stock + draft[v.id]}</td><td class="num ok-t">+${draft[v.id]}</td></tr>`).join('')}</tbody></table>
        <p class="note">${t('Saved as "Found" adjustments. Mistakes can be fixed later with Adjust stock.')}</p>
        <div class="actions"><button type="button" class="ybox small" data-act="do-add">${t('Yes, add to stock')}</button><button type="button" class="btn-plain" data-act="close-r">${t('Back')}</button></div></div>`;
      review.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (act === 'close-r') review.innerHTML = '';
    if (act === 'do-add') {
      const btn = ev.target.closest('button'); btn.disabled = true;
      try {
        const r = await api('moves/found', { method: 'POST', body: { note: noteEl.value, lines: entered().map((v) => ({ variant_id: v.id, qty: draft[v.id] })) } });
        saveSetting('stock-found-draft', ''); saveSetting('stock-found-scope', '');
        toast(t('Added {u} units across {n} parts', { u: r.units, n: r.lines }));
        location.hash = '#/counts';
      } catch (e) { toast(e.message); btn.disabled = false; }
    }
  });
}

async function countScreen(id) {
  app.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  let c;
  try { [c] = await Promise.all([api('counts/' + id), CATS.length ? null : loadCats()]); } catch (e) { app.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  const open = c.status === 'open' && !isViewer(), checking = c.status === 'checking';
  let showExp = true, q = '', onlyLeft = false;
  app.innerHTML = `<div class="page-head"><h1>${countNo(c.count_no)}</h1><a class="btn-plain" href="#/counts">← ${t('All counts')}</a></div>
    <p class="note">${esc(c.scope_text === 'Whole warehouse' ? t('Whole warehouse') : c.scope_text)} · ${t('started {d}', { d: niceDateTime(c.started_at) })}${c.note ? ' · ' + esc(c.note) : ''}</p>
    <div id="sum" class="info" style="margin:12px 0"></div>
    <div id="check"></div>
    <input type="search" id="q" placeholder="${esc(t('Find a part'))}" style="margin-bottom:10px">
    <div class="chips"><button type="button" class="chip" data-x="exp" aria-pressed="true">${t('Show expected')}</button>
      ${open ? `<button type="button" class="chip" data-x="left" aria-pressed="false">${t('Not counted yet')}</button>` : ''}
      <button type="button" class="chip" data-x="print">🖨 ${t('Print count sheet')}</button></div>
    <table class="vt count-t"><thead><tr><th>${t('Part')}</th><th class="num exp">${t('Expected')}</th><th class="num">${t('Counted')}</th><th class="num">${t('Difference')}</th></tr></thead><tbody></tbody></table>
    <div id="confirm"></div>
    ${open ? `<div class="actions"><button type="button" class="ybox small" data-act="confirm">${t('Review and confirm')}</button>
      <button type="button" class="btn-plain btn-danger" data-act="cancel">${t('Cancel count')}</button></div>` : ''}`;
  const tbody = app.querySelector('tbody'), sum = app.querySelector('#sum');
  const base = (l) => (c.status !== 'open' ? (l.stock_at_confirm ?? l.expected) : l.expected);
  const CHECK = { pending: ['To check', 'neg'], applied: ['Applied', 'ok-t'], matched: ['Recounted ✓', 'ok-t'], kept: ['Kept stock', 'note'] };
  const checkTag = (l) => (l.check_status && CHECK[l.check_status] ? `<br><small class="${CHECK[l.check_status][1]}">${t(CHECK[l.check_status][0])}</small>` : '');
  function summary() {
    const done = c.lines.filter((l) => l.counted !== null);
    const diffs = done.filter((l) => l.counted !== base(l));
    const big = diffs.filter((l) => isBig(base(l), l.counted)).length;
    const pendN = c.lines.filter((l) => l.check_status === 'pending').length;
    sum.innerHTML = `<h3>${t('{d} of {n} counted', { d: done.length, n: c.lines.length })}${checking ? ' · ' + t('{n} to check', { n: pendN }) : ''}</h3>${t('{n} differences so far', { n: diffs.length })}${big ? ` · <b class="neg">⚠ ${t('{n} big', { n: big })}</b>` : ''}${c.status !== 'open' && c.finished_at ? ' · ' + t('Confirmed {d}', { d: niceDateTime(c.finished_at) }) : ''}`;
    drawCheck();
  }
  // "To check": differences waiting for Apply / Recount / Keep stock
  const checkEl = app.querySelector('#check');
  function drawCheck() {
    const pend = c.lines.filter((l) => l.check_status === 'pending');
    if (!checking || !pend.length) { checkEl.innerHTML = ''; return; }
    pend.sort((a, b) => (isBig(b.stock_at_confirm, b.counted) - isBig(a.stock_at_confirm, a.counted)) || (Math.abs(b.counted - b.stock_at_confirm) - Math.abs(a.counted - a.stock_at_confirm)));
    checkEl.innerHTML = `<div class="panel check-panel"><h2>${t('To check: {n}', { n: pend.length })}</h2>
      <p class="note">${t('Stock is not changed until you press Apply. Apply changes stock by the difference, so anything sent or received since is still right.')}</p>
      ${pend.map((l) => { const d = l.counted - l.stock_at_confirm; return `<div class="chk-row${isBig(l.stock_at_confirm, l.counted) ? ' big' : ''}" data-l="${l.id}">
        <div><b>${isBig(l.stock_at_confirm, l.counted) ? '⚠ ' : ''}${esc(l.part_no)} · ${esc(PN(l))}${l.colour || l.used ? ' – ' + esc(versionName(l)) : ''}</b> <small class="note">${esc(l.sku)}</small><br>
          ${t('Stock {s}, counted {c}', { s: l.stock_at_confirm, c: l.counted })} · <b class="neg">${d > 0 ? '+' + d : d}</b></div>
        <div class="actions"><button type="button" class="ybox small" data-chk="apply">${t('Apply')}</button>
          <button type="button" class="btn-plain" data-chk="recount">${t('Recount')}</button><button type="button" class="btn-plain" data-chk="keep">${t('Keep stock')}</button></div>
        <div data-rc></div></div>`; }).join('')}
      ${pend.length > 1 ? `<div class="actions"><button type="button" class="ybox small white" data-chk="all">${t('Apply all {n}', { n: pend.length })}</button></div>` : ''}</div>`;
  }
  checkEl.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-chk]'); if (!b) return;
    const act = b.dataset.chk, rowEl = b.closest('[data-l]');
    try {
      if (act === 'all') {
        if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = t('Sure? Tap again to apply all'); return; }
        await api(`counts/${id}/apply-all`, { method: 'POST', body: {} }); toast(t('All differences applied'));
      } else if (act === 'recount') {
        const box = rowEl.querySelector('[data-rc]');
        box.innerHTML = `<div class="pinrow"><label>${t('New count')}<input type="number" inputmode="numeric" min="0" step="1" data-rcn></label>
          <button type="button" class="ybox small" data-chk="recount-save">${t('Save')}</button></div>`;
        box.querySelector('[data-rcn]').focus();
        return;
      } else if (act === 'recount-save') {
        const v = rowEl.querySelector('[data-rcn]').value;
        if (v === '') return toast(t('Type the new count'));
        const r = await api(`counts/${id}/lines/${rowEl.dataset.l}/recount`, { method: 'POST', body: { counted: Number(v) } });
        toast(r.match ? t('Recount matches the stock. Nothing to change.') : t('Recount saved. Still different, so it stays to check.'));
      } else {
        await api(`counts/${id}/lines/${rowEl.dataset.l}/${act}`, { method: 'POST', body: {} });
        toast(act === 'apply' ? t('Applied') : t('Kept stock as it is'));
      }
      countScreen(id); refreshBadge();
    } catch (e) { toast(e.message); }
  });
  function row(l) {
    const d = l.counted === null ? '' : l.counted - base(l);
    return `<tr data-id="${l.id}" class="${l.counted !== null && isBig(base(l), l.counted) ? 'big' : ''}"><td>${esc(l.part_no)} · ${esc(PN(l))}${l.colour || l.used ? ' – ' + esc(versionName(l)) : ''}<br><small class="note">${esc(l.sku)}</small></td>
      <td class="num exp">${base(l)}</td>
      <td class="num">${open ? `<input type="number" inputmode="numeric" min="0" step="1" value="${l.counted ?? ''}" data-line="${l.id}" aria-label="${esc(t('Counted'))}">` : (l.counted ?? '–')}</td>
      <td class="num diff ${d !== '' && d !== 0 ? 'neg' : ''}">${diffText(base(l), l.counted)}${checkTag(l)}</td></tr>`;
  }
  function draw() {
    const s = q.trim().toLowerCase();
    const rows = c.lines.filter((l) => (!onlyLeft || l.counted === null) && (!s || [l.part_no, l.name, PT_BY_NO.get(l.part_no), l.sku, l.colour].some((x) => String(x || '').toLowerCase().includes(s))));
    tbody.innerHTML = rows.map(row).join('') || `<tr><td colspan="4" class="note">${t('No parts match.')}</td></tr>`;
    app.querySelector('.count-t').classList.toggle('hide-exp', !showExp);
    summary();
  }
  draw();
  app.querySelector('#q').addEventListener('input', (ev) => { q = ev.target.value; draw(); });
  app.querySelector('.chips').onclick = (ev) => {
    const b = ev.target.closest('[data-x]'); if (!b) return;
    if (b.dataset.x === 'print') return printCountSheet(c, showExp);
    if (b.dataset.x === 'exp') showExp = !showExp;
    if (b.dataset.x === 'left') onlyLeft = !onlyLeft;
    b.setAttribute('aria-pressed', String(b.dataset.x === 'exp' ? showExp : onlyLeft));
    draw();
  };
  // Save each number as it's typed (a moment after you stop)
  const pending = new Map(); let timer;
  async function flush() {
    if (!pending.size) return;
    const lines = [...pending.entries()].map(([lid, counted]) => ({ id: lid, counted }));
    pending.clear();
    try { await api(`counts/${id}/lines`, { method: 'PUT', body: { lines } }); } catch (e) { toast(e.message); }
  }
  tbody.addEventListener('input', (ev) => {
    const lid = ev.target.dataset.line; if (!lid) return;
    const l = c.lines.find((x) => x.id === lid);
    l.counted = ev.target.value === '' ? null : Number(ev.target.value);
    pending.set(lid, ev.target.value === '' ? null : ev.target.value);
    const tr = ev.target.closest('tr'); const d = l.counted === null ? '' : l.counted - base(l);
    const cell = tr.querySelector('.diff'); cell.textContent = diffText(base(l), l.counted); cell.classList.toggle('neg', d !== '' && d !== 0);
    tr.classList.toggle('big', l.counted !== null && isBig(base(l), l.counted));
    summary();
    clearTimeout(timer); timer = setTimeout(flush, 700);
  });
  tbody.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !ev.target.dataset.line) return;
    ev.preventDefault();
    const inputs = [...tbody.querySelectorAll('[data-line]')]; const i = inputs.indexOf(ev.target);
    if (inputs[i + 1]) inputs[i + 1].focus(); else ev.target.blur();
  });
  window.addEventListener('hashchange', flush, { once: true });
  const confirmEl = app.querySelector('#confirm');
  app.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act; if (!act) return;
    if (act === 'cancel') {
      await flush();
      try { await api(`counts/${id}/cancel`, { method: 'POST', body: {} }); toast(t('Count cancelled. Stock not changed.')); location.hash = '#/counts'; } catch (e) { toast(e.message); }
    }
    if (act === 'confirm' || act === 'skip-left' || act === 'save-left') {
      if (act === 'save-left') {
        confirmEl.querySelectorAll('[data-left]').forEach((inp) => {
          if (inp.value === '') return;
          const l = c.lines.find((x) => x.id === inp.dataset.left);
          l.counted = Math.max(0, Math.floor(Number(inp.value)) || 0);
          pending.set(l.id, String(l.counted));
        });
        draw();
      }
      await flush();
      const notYet = c.lines.filter((l) => l.counted === null);
      // Reminder: give one more chance to fill in the lines left blank
      if (notYet.length && act === 'confirm') {
        confirmEl.innerHTML = `<div class="panel"><h2>${t('{n} lines not counted yet', { n: notYet.length })}</h2>
          <p>${t('Type a number for any you can count now. Leave blank to skip: skipped lines keep their stock and their last counted date.')}</p>
          <table class="vt count-t"><thead><tr><th>${t('Part')}</th><th class="num exp">${t('Expected')}</th><th class="num">${t('Counted')}</th></tr></thead><tbody>
          ${notYet.map((l) => `<tr><td>${esc(l.part_no)} · ${esc(PN(l))}${l.colour || l.used ? ' – ' + esc(versionName(l)) : ''}<br><small class="note">${esc(l.sku)}</small></td>
            <td class="num exp">${showExp ? l.expected : ''}</td><td class="num"><input type="number" inputmode="numeric" min="0" step="1" data-left="${l.id}" aria-label="${esc(t('Counted'))}"></td></tr>`).join('')}</tbody></table>
          <div class="actions"><button type="button" class="ybox small" data-act="save-left">${t('Save and continue')}</button>
            <button type="button" class="btn-plain" data-act="skip-left">${t('Skip them, continue')}</button><button type="button" class="btn-plain" data-act="close-c">${t('Back')}</button></div></div>`;
        confirmEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      const done = c.lines.filter((l) => l.counted !== null);
      const diffs = done.filter((l) => l.counted !== l.expected)
        .sort((a, b) => (isBig(b.expected, b.counted) - isBig(a.expected, a.counted)) || (Math.abs(b.counted - b.expected) - Math.abs(a.counted - a.expected)));
      const left = c.lines.length - done.length;
      confirmEl.innerHTML = `<div class="panel"><h2>${t('Confirm count')}</h2>
        <p>${t('{n} lines counted, {d} with a difference.', { n: done.length, d: diffs.length })}</p>
        ${diffs.some((l) => isBig(l.expected, l.counted)) ? `<p class="neg">⚠ ${t('Big differences (10+ units or 20%+) are listed first. Worth a second look before you confirm.')}</p>` : ''}
        ${left ? `<p class="check bad">${t('{n} lines not counted. Their stock stays as it is.', { n: left })}</p>` : ''}
        ${diffs.length ? `<table class="vt"><tbody>${diffs.map((l) => `<tr class="${isBig(l.expected, l.counted) ? 'big' : ''}"><td>${isBig(l.expected, l.counted) ? '⚠ ' : ''}${esc(l.sku)} ${esc(PN(l))}</td><td class="num">${l.expected} → ${l.counted}</td><td class="num neg">${l.counted - l.expected > 0 ? '+' : ''}${l.counted - l.expected}</td></tr>`).join('')}</tbody></table>` : ''}
        <p class="note">${t('Matching lines are confirmed now. Differences go to a "To check" list, where you apply them one by one (or all at once).')}</p>
        <div data-moved></div>
        <div class="actions"><button type="button" class="ybox small" data-act="do-confirm">${t('Confirm count')}</button><button type="button" class="btn-plain" data-act="close-c">${t('Back')}</button></div></div>`;
      confirmEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (act === 'close-c') confirmEl.innerHTML = '';
    if (act === 'do-confirm' || act === 'force-confirm') {
      try {
        const r = await api(`counts/${id}/confirm`, { method: 'POST', body: { confirm: act === 'force-confirm' } });
        toast(r.differences ? t('Count confirmed: {d} differences to check', { d: r.differences }) : t('Count confirmed: everything matched'));
        refreshBadge();
        countScreen(id);
      } catch (e) {
        if (e.status === 409) {
          confirmEl.querySelector('[data-moved]').innerHTML = `<div class="info"><h3>${t('Stock moved while this count was open')}</h3>
            <ul>${e.data.moved.map((m) => `<li>${esc(m.sku)} ${esc(m.name)}: ${t('expected {e} at the start, {s} now, you counted {c}', { e: m.expected, s: m.stock_now, c: m.counted })}</li>`).join('')}</ul>
            <p>${t('If you counted after those movements, confirm: stock will be set to what you counted.')}</p>
            <div class="actions"><button type="button" class="ybox small" data-act="force-confirm">${t('Yes, set stock to what I counted')}</button></div></div>`;
        } else toast(e.message);
      }
    }
  });
}

function printCountSheet(c, withExpected) {
  const w = window.open('', '_blank');
  if (!w) return toast(t('Allow pop-ups to print'));
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${countNo(c.count_no)}</title>
    <style>body{font:13px/1.35 system-ui,sans-serif;margin:20px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #888;padding:5px 6px;text-align:left}
    .n{text-align:right}.box{width:90px}h1{font-size:18px;margin:0 0 4px}p{margin:0 0 10px}tr{page-break-inside:avoid}</style></head><body>
    <h1>${t('Count sheet')} ${countNo(c.count_no)}</h1><p>${esc(c.scope_text === 'Whole warehouse' ? t('Whole warehouse') : c.scope_text)} · ${esc(niceDateTime(c.started_at))}</p>
    <table><thead><tr><th>${t('Part ID')}</th><th>${t('Name')}</th><th>${t('Type')}</th><th>SKU</th>${withExpected ? `<th class="n">${t('Expected')}</th>` : ''}<th class="box">${t('Counted')}</th></tr></thead>
    <tbody>${c.lines.map((l) => `<tr><td>${esc(l.part_no)}</td><td>${esc(PN(l))}</td><td>${esc(versionName(l))}</td><td>${esc(l.sku)}</td>${withExpected ? `<td class="n">${l.expected}</td>` : ''}<td></td></tr>`).join('')}</tbody></table>
    <script>print()<\/script></body></html>`);
  w.document.close();
}

// ===================== REPORTS =====================
// Every report = a title, filters, and a table (the same table is printed and downloaded for Excel). Values are at cost price.
const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
function periodDates(p, from, to) {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  const monday = (x) => { const y = new Date(x); y.setDate(y.getDate() - ((y.getDay() + 6) % 7)); return y; };
  if (p === 'today') return [ymd(d), ymd(d)];
  if (p === 'week') return [ymd(monday(d)), ymd(d)];
  if (p === 'lastweek') { const m = monday(d); m.setDate(m.getDate() - 7); const e = new Date(m); e.setDate(e.getDate() + 6); return [ymd(m), ymd(e)]; }
  if (p === 'month') return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(d)];
  if (p === 'lastmonth') return [ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1)), ymd(new Date(d.getFullYear(), d.getMonth(), 0))];
  if (p === 'year') return [ymd(new Date(d.getFullYear(), 0, 1)), ymd(d)];
  return [from || ymd(d), to || ymd(d)];
}
const PERIODS = [['today', 'Today'], ['week', 'This week'], ['lastweek', 'Last week'], ['month', 'This month'], ['lastmonth', 'Last month'], ['year', 'This year'], ['pick', 'Pick dates']];
const MOVE_TYPES_UI = [['', 'All types'], ['received', 'Received'], ['sent', 'Sent to shop'], ['adjust', 'Adjustment'], ['count', 'Count'], ['used_in', 'Used stock added'], ['opening', 'Opening stock']];
const R = { period: 'week', from: '', to: '', type: '', shop: '', top: '', sub: '', cond: 'all', q: '', group: 'part', showParts: false, ostate: 'done' };

function fileDownload(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function csvDownload(name, head, rows) {
  // money and quantities go out as plain numbers so Excel can add them up
  const plain = (v) => { const s = String(v ?? ''); const m = s.match(/^(-?)£(\d+\.\d\d)$/); return m ? m[1] + m[2] : /^\+\d+$/.test(s) ? s.slice(1) : s; };
  const q = (v0) => { const s = plain(v0).trim(); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const txt = '﻿' + [head, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' }));
  a.download = name + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const chipRow = (key, items, cur) => `<div class="chips no-print">${items.map(([v, l]) => `<button type="button" class="chip" data-r="${key}" data-v="${esc(v)}" aria-pressed="${String(cur) === String(v)}">${esc(t(l))}</button>`).join('')}</div>`;
function catChips() {
  const subs = R.top ? subCats(R.top) : [];
  return chipRow('top', [['', 'All bikes & groups'], ...mainCats().map((c) => [c.id, CN(c)])], R.top)
    + (subs.length ? chipRow('sub', [['', t('All in {x}', { x: CN(catById(R.top)) })], ...subs.map((c) => [c.id, CN(c)])], R.sub) : '');
}
const inCat = (catId) => (!R.top || topOf(catId) === R.top) && (!R.sub || catId === R.sub);
const condOk = (used) => R.cond === 'all' || (R.cond === 'used' ? !!used : !used);
const qtyCell = (n) => (n > 0 ? '+' + n : String(n));

async function pageReports(tab) {
  const tabs = [['moves', t('Movements')], ['sent', t('Sent to shops')], ['stock', t('Stock on hand')], ['orders', t('Order differences')]];
  const cur = tabs.some(([k]) => k === tab) ? tab : 'moves';
  app.innerHTML = `<h1>${t('Reports')}</h1><div class="no-print">${tabsHtml('reports', tabs, cur)}</div>
    <div id="rfilters"></div><div id="rbody"><p class="note">${t('Loading…')}</p></div>`;
  const fEl = document.getElementById('rfilters'), bEl = document.getElementById('rbody');
  try { await Promise.all([loadCats(), loadParts(), api('settings').then((s) => { SETTINGS = s; })]); } catch (e) { bEl.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  let moves = null, movesKey = '', orders = null;
  const dated = cur === 'moves' || cur === 'sent';

  function filtersHtml() {
    let h = '';
    if (dated) {
      h += chipRow('period', PERIODS, R.period);
      if (R.period === 'pick') {
        const [f, to] = periodDates('pick', R.from, R.to);
        h += `<div class="row2 no-print"><label>${t('From')}<input type="date" data-d="from" value="${f}"></label><label>${t('To')}<input type="date" data-d="to" value="${to}"></label></div>`;
      }
    }
    if (cur === 'moves') h += chipRow('type', MOVE_TYPES_UI, R.type);
    if (cur === 'moves' || cur === 'sent') h += chipRow('shop', [['', 'Both shops'], ...SETTINGS.shops.map((s) => [s, s])], R.shop);
    if (cur === 'sent') h += chipRow('group', [['part', 'By part'], ['cat', 'By category'], ['bike', 'By bike / group']], R.group);
    if (cur !== 'orders') h += catChips() + chipRow('cond', [['all', 'New & used'], ['new', 'New only'], ['used', 'Used only']], R.cond);
    if (cur === 'stock') h += chipRow('showParts', [[false, 'Totals only'], [true, 'Show every part']], R.showParts);
    if (cur === 'orders') h += chipRow('ostate', [['done', 'Received or closed'], ['all', 'All orders with deliveries']], R.ostate);
    if (cur === 'moves') h += `<input type="search" class="no-print" data-q placeholder="${esc(t('Part: name, Part ID or SKU'))}" value="${esc(R.q)}" style="margin-bottom:12px">`;
    return h;
  }
  fEl.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-r]'); if (!b) return;
    const k = b.dataset.r, v = b.dataset.v;
    R[k] = k === 'showParts' ? v === 'true' : v;
    if (k === 'top') R.sub = '';
    if (k === 'type' && v && v !== 'sent') R.shop = '';
    draw();
  });
  fEl.addEventListener('change', (ev) => { if (ev.target.dataset.d) { R[ev.target.dataset.d] = ev.target.value; draw(); } });
  let qt;
  fEl.addEventListener('input', (ev) => { if (ev.target.hasAttribute('data-q')) { clearTimeout(qt); qt = setTimeout(() => { R.q = ev.target.value; show(); }, 250); } });

  async function draw() {
    fEl.innerHTML = filtersHtml();
    await show();
  }
  async function show() {
    let rep;
    try {
      if (dated) {
        const [from, to] = periodDates(R.period, R.from, R.to);
        if (movesKey !== from + to) { bEl.innerHTML = `<p class="note">${t('Loading…')}</p>`; moves = await api(`reports/moves?from=${from}&to=${to}`); movesKey = from + to; }
        rep = cur === 'moves' ? repMoves(moves.rows, from, to) : repSent(moves.rows, from, to);
        if (moves.more) rep.sub += ' · ' + t('Only the newest 20,000 movements are shown. Pick fewer dates.');
      } else if (cur === 'stock') rep = repStock();
      else { if (!orders) orders = await api('orders'); rep = repOrders(orders); }
    } catch (e) { bEl.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
    const num = new Set(rep.num || []);
    bEl.innerHTML = `<div class="rep-head"><div><h2 class="hist-h">${esc(rep.title)}</h2><p class="note">${esc(rep.sub)}</p></div>
      <div class="actions no-print"><button type="button" class="btn-plain" data-act="csv">⬇ ${t('Download for Excel')}</button><button type="button" class="ybox small white" data-act="print">🖨 ${t('Print')}</button></div></div>
      ${rep.summary ? `<div class="info rep-sum">${rep.summary}</div>` : ''}
      <div class="rep-wrap"><table class="vt rep"><thead><tr>${rep.head.map((h, i) => `<th class="${num.has(i) ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rep.rows.length ? rep.rows.map((r) => `<tr class="${r._cls || ''}">${r.map((c, i) => `<td class="${num.has(i) ? 'num' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${rep.head.length}" class="note">${t('Nothing for these filters.')}</td></tr>`}</tbody>
      ${rep.total ? `<tfoot><tr>${rep.total.map((c, i) => `<td class="${num.has(i) ? 'num' : ''}"><strong>${esc(c)}</strong></td>`).join('')}</tr></tfoot>` : ''}</table></div>`;
    bEl.querySelector('[data-act=print]').onclick = () => window.print();
    bEl.querySelector('[data-act=csv]').onclick = () => csvDownload(rep.file, rep.head, [...rep.rows, ...(rep.total ? [rep.total] : [])]);
  }

  const periodText = (from, to) => (from === to ? niceDate(from) : `${niceDate(from)} – ${niceDate(to)}`);
  const filterText = () => [R.shop, R.top ? catPath(R.sub || R.top) : '', R.cond !== 'all' ? t(R.cond === 'used' ? 'Used only' : 'New only') : ''].filter(Boolean).join(' · ');

  function repMoves(rows, from, to) {
    const s = R.q.trim().toLowerCase();
    const list = rows.filter((m) => (!R.type || m.type === R.type) && (!R.shop || m.shop === R.shop) && inCat(m.category_id) && condOk(m.used)
      && (!s || [m.part_no, m.name, m.sku].some((x) => String(x || '').toLowerCase().includes(s))));
    let inQ = 0, outQ = 0, inV = 0, outV = 0;
    for (const m of list) { const v = m.qty * (m.cost_pence || 0); if (m.qty > 0) { inQ += m.qty; inV += v; } else { outQ += m.qty; outV += v; } }
    const why = (m) => [m.shop, m.reason ? t(REASONS.find(([k]) => k === m.reason)?.[1] || m.reason) : '', m.note].filter(Boolean).join(' · ');
    return {
      title: t('Movements') + (R.type ? ' – ' + t(MOVE_TYPES_UI.find(([k]) => k === R.type)[1]) : ''),
      sub: [periodText(from, to), filterText(), R.q ? `"${R.q}"` : ''].filter(Boolean).join(' · '),
      file: `movements-${from}-to-${to}`,
      summary: t('{n} movements · in {i} ({iv}) · out {o} ({ov}) · net {t}', { n: list.length, i: inQ, iv: money(inV), o: -outQ, ov: money(-outV), t: qtyCell(inQ + outQ) }),
      head: [t('Date'), t('Type'), t('Part ID'), t('Name'), t('Version'), 'SKU', t('Qty'), t('Value at cost'), t('Details'), t('Who')],
      num: [6, 7],
      rows: list.map((m) => [niceDateTime(m.at), t(MOVE_NAME[m.type] || m.type), m.part_no, m.name, versionName(m), m.sku, qtyCell(m.qty), money(m.qty * (m.cost_pence || 0)), why(m), m.who || '']),
      total: [t('Total'), '', '', '', '', '', qtyCell(inQ + outQ), money(inV + outV), '', ''],
    };
  }

  function repSent(rows, from, to) {
    const shops = R.shop ? [R.shop] : SETTINGS.shops;
    const list = rows.filter((m) => m.type === 'sent' && shops.includes(m.shop) && inCat(m.category_id) && condOk(m.used));
    const groups = new Map();
    const keyOf = (m) => R.group === 'part' ? [m.variant_id, `${m.part_no} · ${m.name}${m.colour || m.used ? ' – ' + versionName(m) : ''}`, m.sku]
      : R.group === 'cat' ? [m.category_id, catPath(m.category_id), ''] : [topOf(m.category_id), catById(topOf(m.category_id))?.name || t('No category'), ''];
    for (const m of list) {
      const [k, label, sku] = keyOf(m);
      const g = groups.get(k) || { label, sku, q: {}, v: {} };
      g.q[m.shop] = (g.q[m.shop] || 0) - m.qty; g.v[m.shop] = (g.v[m.shop] || 0) - m.qty * (m.cost_pence || 0);
      groups.set(k, g);
    }
    const gs = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    const head = [R.group === 'part' ? t('Part') : R.group === 'cat' ? t('Category') : t('Bike / group'), ...(R.group === 'part' ? ['SKU'] : [])];
    for (const s of shops) head.push(`${s} ${t('qty')}`, `${s} ${t('value')}`);
    if (shops.length > 1) head.push(t('Total qty'), t('Total value'));
    const off = R.group === 'part' ? 2 : 1;
    const num = Array.from({ length: head.length - off }, (_, i) => i + off);
    const sum = (g, f) => shops.reduce((a, s) => a + (g[f][s] || 0), 0);
    const rowsOut = gs.map((g) => {
      const r = [g.label, ...(R.group === 'part' ? [g.sku] : [])];
      for (const s of shops) r.push(String(g.q[s] || 0), money(g.v[s] || 0));
      if (shops.length > 1) r.push(String(sum(g, 'q')), money(sum(g, 'v')));
      return r;
    });
    const tot = [t('Total'), ...(R.group === 'part' ? [''] : [])];
    for (const s of shops) tot.push(String(gs.reduce((a, g) => a + (g.q[s] || 0), 0)), money(gs.reduce((a, g) => a + (g.v[s] || 0), 0)));
    if (shops.length > 1) tot.push(String(gs.reduce((a, g) => a + sum(g, 'q'), 0)), money(gs.reduce((a, g) => a + sum(g, 'v'), 0)));
    return { title: t('Sent to shops'), sub: [periodText(from, to), filterText()].filter(Boolean).join(' · '), file: `sent-to-shops-${from}-to-${to}`, head, num, rows: rowsOut, total: tot };
  }

  function repStock() {
    const lines = [];
    for (const p of PARTS) {
      if (p.deleted || !inCat(p.category_id)) continue;
      for (const v of liveVariants(p)) if (condOk(v.used)) lines.push({ p, v, cat: p.category_id, top: topOf(p.category_id), q: v.stock, val: v.stock * (costOf(p, v) || 0) });
    }
    const rows = []; let tq = 0, tv = 0;
    const tops = mainCats(true).filter((m) => lines.some((l) => l.top === m.id));
    for (const m of tops) {
      const mine = lines.filter((l) => l.top === m.id);
      const mq = mine.reduce((a, l) => a + l.q, 0), mv = mine.reduce((a, l) => a + l.val, 0);
      tq += mq; tv += mv;
      const r = [m.name, '', '', String(mq), money(mv)]; r._cls = 'rep-group'; rows.push(r);
      const cats = [...new Set(mine.map((l) => l.cat))].sort((a, b) => catPath(a).localeCompare(catPath(b)));
      for (const c of cats) {
        const cl = mine.filter((l) => l.cat === c);
        if (c !== m.id) { const cr = ['  › ' + catById(c).name, '', '', String(cl.reduce((a, l) => a + l.q, 0)), money(cl.reduce((a, l) => a + l.val, 0))]; cr._cls = 'rep-cat'; rows.push(cr); }
        if (R.showParts) for (const l of cl) rows.push([`      ${l.p.part_no} · ${PN(l.p)}${l.v.colour || l.v.used ? ' – ' + versionName(l.v) : ''}`, l.v.sku, money(costOf(l.p, l.v)), String(l.q), money(l.val)]);
      }
    }
    return { title: t('Stock on hand'), sub: [t('Now ({d})', { d: niceDateTime(new Date().toISOString()) }), filterText()].filter(Boolean).join(' · '), file: `stock-on-hand-${ymd(new Date())}`,
      head: [t('Bike / group › category / part'), 'SKU', t('Cost each'), t('Qty'), t('Value at cost')], num: [2, 3, 4], rows, total: [t('Total'), '', '', String(tq), money(tv)] };
  }

  function repOrders(list) {
    const rows = []; let to = 0, tr = 0;
    for (const o of list) {
      if (o.deleted || !o.deliveries.length) continue;
      if (R.ostate === 'done' && !['received', 'closed'].includes(o.status)) continue;
      for (const l of o.lines) {
        if (l.received === l.qty) continue;
        to += l.qty; tr += l.received;
        rows.push([ordNo(o.order_no), niceDate(o.ordered_on), `${lineName(l)}`, l.sku, String(l.qty), String(l.received), qtyCell(l.received - l.qty), t(ORDER_STATUS[o.status][0])]);
      }
    }
    return { title: t('Order differences'), sub: t('Lines where what arrived is different from what was ordered'), file: `order-differences-${ymd(new Date())}`,
      head: [t('Order'), t('Order date'), t('Part'), 'SKU', t('Ordered'), t('Received'), t('Difference'), t('Status')], num: [4, 5, 6], rows,
      total: [t('Total'), '', '', '', String(to), String(tr), qtyCell(tr - to), ''] };
  }
  draw();
}

// ===================== CATEGORIES =====================
async function pageCategories(host) {
  host.innerHTML = `
    <div class="page-head"><h2>${t('Categories')}</h2><button class="ybox small" id="add" type="button">+ ${t('Main category')}</button></div>
    <p class="note" style="margin-bottom:14px">${t('Main categories (e.g. Eskuta, Premium, Other Bikes, Accessories, Shared) with sub-categories inside. A number range (e.g. 1000–1999) lets the app suggest the next free Part ID.')}</p>
    <div id="form"></div>
    <div id="cats"><p class="note">${t('Loading…')}</p></div>
    <div class="archived"><button type="button" class="btn-plain" id="arch">${t('Show archived')}</button></div>`;
  const formEl = document.getElementById('form');
  const box = document.getElementById('cats');
  let showArch = false;
  async function render() {
    try { await Promise.all([loadCats(), loadParts()]); } catch (e) { box.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
    const mains = mainCats(true).filter((m) => showArch || !m.deleted);
    // a main category's count includes the parts in its sub-categories
    const count = (c) => c.part_count + (c.parent_id ? 0 : subCats(c.id, true).reduce((a, s) => a + s.part_count, 0));
    const line = (c) => `<span>${c.deleted ? '' : `<b class="cat-pos">${catPos(c)}.</b> `}${esc(c.name)}${LANG === 'pt' && c.name_pt ? ` <small class="note">(${esc(c.name_pt)})</small>` : ''}${rangeText(c) ? ` <small class="note">(${rangeText(c)})</small>` : ''}
      <small class="note"> · ${t('{n} parts', { n: count(c) })}</small>${c.deleted ? ` <span class="badge grey">${t('Archived')}</span>` : ''}</span>`;
    const btns = (c, main) => c.deleted
      ? `<button type="button" class="btn-plain" data-act="restore" data-id="${c.id}">${t('Restore')}</button><button type="button" class="btn-plain btn-danger" data-act="delete" data-id="${c.id}">🗑 ${t('Delete')}</button>`
      : `${main ? `<button type="button" class="btn-plain" data-act="add-sub" data-id="${c.id}">+ ${t('Sub-category')}</button>` : ''}
         <button type="button" class="ybox small white" data-act="edit" data-id="${c.id}">${t('Edit')}</button>`;
    box.innerHTML = mains.length ? mains.map((m) => `<div class="panel cat-panel">
        <div class="cat-line cat-main">${line(m)}<span class="cat-btns">${btns(m, true)}</span></div>
        ${subCats(m.id, true).filter((s) => showArch || !s.deleted).map((s) => `<div class="cat-line">${line(s)}<span class="cat-btns">${btns(s, false)}</span></div>`).join('')}
      </div>`).join('') : `<p class="note">${t('No categories yet. Add your first main category.')}</p>`;
  }
  function form(c, parentId) {
    const isNew = !c;
    const parent = parentId ? catById(parentId) : c?.parent_id ? catById(c.parent_id) : null;
    formEl.innerHTML = `<form class="panel" novalidate>
      <h2>${isNew ? (parent ? t('New sub-category in {x}', { x: parent.name }) : t('New main category')) : t('Edit category')}</h2>
      <label>${t('Name')} *<input name="name" type="text" maxlength="80" value="${esc(c?.name || '')}"></label>
      ${isNew ? '' : `<label>${t('Name in Portuguese')} <small class="note">(${t('blank = translate automatically')})</small><input name="name_pt" type="text" maxlength="80" value="${esc(c.name_pt || '')}"></label>`}
      <div class="row2">
        <label>${t('Part ID range from')}<input name="from" type="number" inputmode="numeric" min="0" value="${esc(c?.range_from ?? '')}" placeholder="1000"></label>
        <label>${t('to')}<input name="to" type="number" inputmode="numeric" min="0" value="${esc(c?.range_to ?? '')}" placeholder="1999"></label>
      </div>
      <p class="note">${t('Optional. A main category\'s range can include its sub-categories\' ranges; other ranges must not overlap.')}</p>
      ${isNew ? '' : `<label>${t('Order number')} <small class="note">(${c.parent_id ? t('1 = first inside its main category') : t('1 = first main category')})</small>
        <input name="position" type="number" inputmode="numeric" min="1" value="${catPos(c)}" style="max-width:120px"></label>`}
      <div class="actions">
        <button type="submit" class="ybox small">${t('Save')}</button>
        <button type="button" class="btn-plain" data-act="cancel">${t('Cancel')}</button>
        ${isNew ? '' : `<button type="button" class="btn-plain btn-danger" data-act="archive">${t('Archive')}</button>`}
      </div></form>`;
    const f = formEl.querySelector('form');
    deskFocus(f.elements.name);
    formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    f.onclick = async (ev) => {
      const act = ev.target.closest('[data-act]')?.dataset.act;
      if (act === 'cancel') formEl.innerHTML = '';
      if (act === 'archive') {
        try { await api(`categories/${c.id}/archive`, { method: 'POST', body: {} }); toast(t('Archived')); formEl.innerHTML = ''; render(); } catch (e) { toast(e.message); }
      }
    };
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const body = { name: f.elements.name.value, range_from: f.elements.from.value, range_to: f.elements.to.value, parent_id: parentId || null,
        ...(f.elements.position && f.elements.position.value !== f.elements.position.defaultValue ? { position: f.elements.position.value } : {}),
        ...(f.elements.name_pt && f.elements.name_pt.value.trim() !== (f.elements.name_pt.defaultValue || '') ? { name_pt: f.elements.name_pt.value.trim() } : {}) };
      try {
        if (isNew) await api('categories', { method: 'POST', body });
        else await api(`categories/${c.id}`, { method: 'PUT', body });
        toast(t('Saved'));
        formEl.innerHTML = '';
        render();
      } catch (e) { toast(e.message); }
    };
  }
  document.getElementById('add').onclick = () => form(null, null);
  document.getElementById('arch').onclick = (ev) => { showArch = !showArch; ev.target.textContent = showArch ? t('Hide archived') : t('Show archived'); render(); };
  box.onclick = async (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    const c = catById(b.dataset.id);
    if (b.dataset.act === 'edit') form(c, null);
    if (b.dataset.act === 'add-sub') form(null, c.id);
    if (b.dataset.act === 'restore') {
      try { await api(`categories/${c.id}/restore`, { method: 'POST', body: {} }); toast(t('Restored')); render(); } catch (e) { toast(e.message); }
    }
    if (b.dataset.act === 'delete') {
      if (!secondTap(b)) return;
      try { await api(`categories/${c.id}/delete`, { method: 'POST', body: {} }); toast(t('Deleted')); render(); } catch (e) { toast(e.message); }
    }
  };
  render();
}

// ===================== SETTINGS =====================
function tabsHtml(base, items, current) {
  return `<div class="tabs" role="tablist">${items.map(([key, label]) =>
    `<button class="tab" role="tab" aria-selected="${key === current}" onclick="location.hash='#/${base}/${key}'">${label}</button>`).join('')}</div>`;
}
async function pageSettings(tab) {
  const tabs = isViewer() ? [['categories', t('Categories')], ['account', t('My account')], ['log', t('Change log')]]
    : [['categories', t('Categories')], ['shops', t('Shops')], ['logins', t('Logins')], ['pt', t('Portuguese names')], ['gsheet', t('Google Sheet')], ['backups', t('Backups')], ['log', t('Change log')], ['account', t('My account')]];
  const cur = tabs.some(([k]) => k === tab) ? tab : tabs[0][0];
  app.innerHTML = `<h1>${t('Settings')}</h1>${tabsHtml('settings', tabs, cur)}<div id="set-body"></div>`;
  const el = document.getElementById('set-body');
  if (cur === 'categories') return pageCategories(el);
  if (cur === 'account') return accountSettings(el);
  if (cur === 'backups') return backupSettings(el);
  if (cur === 'log') return changeLog(el);
  if (cur === 'logins') return loginSettings(el);
  if (cur === 'pt') return ptSettings(el);
  if (cur === 'gsheet') return gsheetSettings(el);
  return shopSettings(el);
}

async function shopSettings(el) {
  try { SETTINGS = await api('settings'); } catch (e) { el.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  el.innerHTML = `<form class="panel" novalidate><h2>${t('Shops')}</h2>
    <p class="note">${t('The two shops you send stock to.')}</p>
    <div class="row2">
      <label>${t('Shop 1 name')}<input name="s1" type="text" maxlength="60" value="${esc(SETTINGS.shops[0])}"></label>
      <label>${t('Shop 2 name')}<input name="s2" type="text" maxlength="60" value="${esc(SETTINGS.shops[1])}"></label>
    </div>
    <div class="actions end"><button type="submit" class="ybox small">${t('Save')}</button></div></form>`;
  const f = el.querySelector('form');
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    try { SETTINGS = await api('settings', { method: 'PUT', body: { shops: [f.elements.s1.value, f.elements.s2.value] } }); toast(t('Saved')); } catch (e) { toast(e.message); }
  };
  shopPageSettings(el);
  pushSettings(el);
}

// Shop request page: the link (the shops sign in with their own login, see Settings › Logins)
function shopPageSettings(el) {
  const box = document.createElement('div');
  box.className = 'panel';
  el.appendChild(box);
  const link = new URL('shop', location.href.split('#')[0]).href;
  box.innerHTML = `<h2>${t('Shop request page')}</h2>
    <p class="note">${t('Send this link to the shops. Staff sign in with their shop login (made under Logins), then see parts and stock and send you requests.')}</p>
    <div class="linkrow"><input type="text" readonly value="${esc(link)}" data-link><button type="button" class="btn-plain" data-act="copy">${t('Copy link')}</button></div>
    <p><a href="#/settings/logins">${t('Go to Logins')}</a></p>`;
  box.querySelector('[data-act=copy]').onclick = async () => {
    try { await navigator.clipboard.writeText(link); toast(t('Link copied')); } catch (e) { box.querySelector('[data-link]').select(); }
  };
}

// Portuguese part names: translate what is missing, a batch at a time (Cloudflare's free daily allowance)
let TRANSLATING = false;
async function translateMissing(quiet, onStep, onDone) {
  if (TRANSLATING) return null;
  TRANSLATING = true;
  let r = { left: 0, done: 0 }, total = 0;
  try {
    for (;;) {
      r = await api('translate', { method: 'POST', body: {} });
      total += r.done;
      if (onStep) onStep(r, total);
      if (r.error || !r.left || !r.done) break;
    }
    if (r.error && !(quiet && total)) toast(t(r.error)); else if (!quiet || total) toast(t('{n} translated into Portuguese', { n: total }));
    await Promise.all([loadParts(), loadCats()]);
    if (onDone && total) onDone();
  } catch (e) { if (!quiet) toast(e.message); }
  finally { TRANSLATING = false; }
  return r;
}
async function gsheetSettings(el) {
  el.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  let st;
  try { st = await api('gsheet'); } catch (e) { el.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  const link = st.sheet_id ? `https://docs.google.com/spreadsheets/d/${st.sheet_id}/edit` : '';
  el.innerHTML = `<form class="panel" novalidate><h2>${t('Google Sheet')}</h2>
    <p class="note">${t('Link your parts sheet once. Then Parts › ⋯ › Check my Google Sheet shows what changed in the sheet, and you tick what to bring in. The app only reads the sheet and never changes stock.')}</p>
    ${st.email ? `<p>${t('1. In Google Sheets tap Share and add this email as Viewer:')}</p>
      <p class="copy-line"><code>${esc(st.email)}</code> <button type="button" class="btn-plain" data-act="copy">${t('Copy')}</button></p>`
      : `<p class="check bad">${t('The Google key is not set up yet (Cloudflare secret GOOGLE_SA_KEY). Follow the setup steps first.')}</p>`}
    <label>${t('2. Paste the link of the sheet (the address from your browser)')}<input name="url" type="url" inputmode="url" value="${esc(link)}" placeholder="https://docs.google.com/spreadsheets/d/…"></label>
    <div class="actions"><button type="submit" class="ybox small">${t('Save')}</button>${st.sheet_id ? `<button type="button" class="btn-plain" data-act="test">${t('Test the link')}</button>` : ''}</div>
    <p data-out></p></form>`;
  const f = el.querySelector('form'), out = el.querySelector('[data-out]');
  const cp = el.querySelector('[data-act=copy]');
  if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(st.email); toast(t('Copied')); } catch (e) { toast(st.email); } };
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    try { await api('gsheet', { method: 'PUT', body: { url: f.elements.url.value } }); toast(t('Saved')); await gsheetSettings(el); } catch (e) { out.className = 'check bad'; out.textContent = e.message; }
  };
  const tb = el.querySelector('[data-act=test]');
  if (tb) tb.onclick = async () => {
    tb.disabled = true; out.className = 'note'; out.textContent = t('Reading the sheet…');
    try {
      const r = await api('gsheet/read', { method: 'POST', body: {} });
      out.className = 'check good';
      out.textContent = t('Linked to "{s}". Tabs: {t}', { s: r.title, t: r.sheets.map((x) => x.name).join(', ') });
    } catch (e) { out.className = 'check bad'; out.textContent = e.message; }
    tb.disabled = false;
  };
}
// Parts › ⋯ › Check my Google Sheet: reads the linked sheet and runs the same check as importing the downloaded .xlsx
async function gsheetCheck(formEl, done) {
  formEl.innerHTML = `<div class="panel"><h2>🔄 ${t('Check my Google Sheet')}</h2>${importCurHtml()}<div data-out><p class="note">${t('Reading the sheet…')}</p></div>
    <div class="actions"><button type="button" class="btn-plain" data-act="x">${t('Close')}</button></div></div>`;
  formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  formEl.querySelector('[data-act=x]').onclick = () => { formEl.innerHTML = ''; };
  const out = formEl.querySelector('[data-out]');
  bindImportCur(formEl, () => gsheetCheck(formEl, done));
  try {
    const r = await api('gsheet/read', { method: 'POST', body: {} });
    if (!r.sheets.some((x) => x.rows.length)) throw new Error(t('The file has no rows under the column names'));
    await loadCats(); await loadParts();
    await getRates().catch(() => null);
    const input = { sheets: r.sheets };
    const res = buildImport(input); res.rerun = (o) => buildImport(input, '', o);
    if (res.fatal) { out.innerHTML = `<p class="check bad">${esc(res.fatal)}</p>`; return; }
    out.innerHTML = '';
    importCheck(res, done, out);
  } catch (e) {
    out.innerHTML = `<p class="check bad">${esc(e.message)}</p><p><a href="#/settings/gsheet">${t('Google Sheet settings')}</a></p>`;
  }
}
async function ptSettings(el) {
  el.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  let st;
  try { st = await api('translate'); } catch (e) { el.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  el.innerHTML = `<div class="panel"><h2>${t('Portuguese part names')}</h2>
    <p class="note">${t('Part names and notes are translated into Portuguese automatically when you save or import, using Cloudflare\'s free translation (a daily allowance). In PT-BR the app shows them, and search finds parts in either language. Fix any translation in the part\'s Edit form: your wording is kept.')}</p>
    <p class="check" data-left>${st.left ? t('{n} parts and categories still need a Portuguese name', { n: st.left }) : t('All parts and categories have a Portuguese name.')}</p>
    ${st.left ? `<div class="actions"><button type="button" class="ybox small" data-act="go">${t('Translate now')}</button></div>` : ''}</div>`;
  const b = el.querySelector('[data-act=go]');
  if (b) b.onclick = async () => {
    b.disabled = true;
    const leftEl = el.querySelector('[data-left]');
    const r = await translateMissing(false, (x, total) => { leftEl.textContent = t('{n} translated, {m} to go…', { n: total, m: x.left }); });
    await ptSettings(el);
    if (r && r.error) el.querySelector('.panel').insertAdjacentHTML('beforeend', `<p class="neg">${esc(t(r.error))}</p>`);
  };
}

// Other logins: one per shop (shop page only) and view-only logins for the main app
async function loginSettings(el) {
  el.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  let users;
  try { [users] = await Promise.all([api('users'), api('settings').then((s) => { SETTINGS = s; })]); } catch (e) { el.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  const roleText = (u) => (u.role === 'owner' ? t('Main login (can change everything)') : u.role === 'shop' ? t('Shop page: {s}', { s: SETTINGS.shops[u.shop_ix] || '?' }) : t('View only (main app)'));
  const others = users.filter((u) => u.role !== 'owner');
  const roleOpts = (u) => `${SETTINGS.shops.map((n, i) => `<option value="shop:${i}" ${u && u.role === 'shop' && u.shop_ix === i ? 'selected' : ''}>${esc(t('Shop page: {s}', { s: n }))}</option>`).join('')}
    <option value="viewer" ${u && u.role === 'viewer' ? 'selected' : ''}>${t('View only (main app)')}</option>`;
  el.innerHTML = `<div class="panel"><h2>${t('Logins')}</h2>
      <p class="note">${t('Only your main login can change stock and settings. A shop login works only on the shop page: it sees all stock and sends requests. A view-only login sees everything in the app, including reports, but cannot change anything.')}</p>
      <ul class="list">${others.length ? others.map((u) => `<li class="card" data-u="${u.id}"><div class="head"><div>
          <div class="title">${esc(u.name)} · <code>${esc(u.username || '')}</code>${u.active ? '' : ` <span class="tag grey">${t('Switched off')}</span>`}</div>
          <div class="sub">${esc(roleText(u))} · ${u.last_login ? t('last signed in {d}', { d: niceDateTime(u.last_login) }) : t('never signed in')}</div></div></div>
          <div class="actions"><button type="button" class="btn-plain" data-act="pw">${t('New password')}</button>
            <button type="button" class="btn-plain" data-act="edit">${t('Edit')}</button>
            <button type="button" class="btn-plain${u.active ? ' btn-danger' : ''}" data-act="onoff">${u.active ? t('Switch off') : t('Switch on')}</button></div>
          <div data-form></div></li>`).join('') : `<li class="empty">${t('No other logins yet.')}</li>`}</ul></div>
    <form class="panel" novalidate id="new-login"><h2>+ ${t('New login')}</h2>
      <div class="row2"><label>${t('Name')}<input name="name" type="text" maxlength="60" placeholder="${esc(t('e.g. Shop 1 staff'))}"></label>
        <label>${t('Username')}<input name="username" type="text" maxlength="30" autocapitalize="none" spellcheck="false" autocomplete="off"></label></div>
      <label>${t('Can do')}<select name="role">${roleOpts(null)}</select></label>
      <label>${t('Password (at least 10 characters)')}<input name="password" type="text" autocomplete="off" spellcheck="false"></label>
      <p class="note">${t('Write the username and password down for them: you cannot see the password again, only set a new one.')}</p>
      <div class="actions end"><button type="submit" class="ybox small">${t('Add login')}</button></div></form>`;
  const parseRole = (v) => (v === 'viewer' ? { role: 'viewer' } : { role: 'shop', shop_ix: Number(v.split(':')[1]) });
  const nf = el.querySelector('#new-login');
  nf.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await api('users', { method: 'POST', body: { name: nf.elements.name.value, username: nf.elements.username.value, password: nf.elements.password.value, ...parseRole(nf.elements.role.value) } });
      toast(t('Login added'));
      loginSettings(el);
    } catch (e) { toast(e.message); }
  };
  el.querySelectorAll('[data-u]').forEach((li) => {
    const u = others.find((x) => x.id === li.dataset.u);
    const box = li.querySelector('[data-form]');
    li.querySelector('.actions').onclick = async (ev) => {
      const act = ev.target.closest('[data-act]')?.dataset.act;
      if (act === 'onoff') {
        try { await api('users/' + u.id, { method: 'PUT', body: { active: !u.active } }); toast(u.active ? t('Switched off: signed out everywhere') : t('Switched on')); loginSettings(el); } catch (e) { toast(e.message); }
      } else if (act === 'pw') {
        box.innerHTML = `<form class="pinrow" novalidate><label>${t('New password (at least 10 characters)')}<input name="password" type="text" autocomplete="off" spellcheck="false"></label>
          <button type="submit" class="ybox small">${t('Save')}</button></form>`;
        const f = box.querySelector('form');
        f.elements.password.focus();
        f.onsubmit = async (e2) => {
          e2.preventDefault();
          try { await api(`users/${u.id}/password`, { method: 'POST', body: { password: f.elements.password.value } }); toast(t('Password changed: signed out everywhere')); box.innerHTML = ''; } catch (e) { toast(e.message); }
        };
      } else if (act === 'edit') {
        box.innerHTML = `<form novalidate><div class="row2"><label>${t('Name')}<input name="name" type="text" maxlength="60" value="${esc(u.name)}"></label>
          <label>${t('Username')}<input name="username" type="text" maxlength="30" autocapitalize="none" spellcheck="false" value="${esc(u.username || '')}"></label></div>
          ${u.role === 'shop' ? `<label>${t('Shop')}<select name="shop">${SETTINGS.shops.map((n, i) => `<option value="${i}" ${u.shop_ix === i ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>` : ''}
          <div class="actions end"><button type="submit" class="ybox small">${t('Save')}</button></div></form>`;
        const f = box.querySelector('form');
        f.onsubmit = async (e2) => {
          e2.preventDefault();
          try { await api('users/' + u.id, { method: 'PUT', body: { name: f.elements.name.value, username: f.elements.username.value, ...(f.elements.shop ? { shop_ix: Number(f.elements.shop.value) } : {}) } }); toast(t('Saved')); loginSettings(el); } catch (e) { toast(e.message); }
        };
      }
    };
  });
}

// Phone notifications for new shop requests (this device)
const b64ToBytes = (s) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
async function pushSettings(el) {
  const box = document.createElement('div');
  box.className = 'panel';
  box.dataset.push = '1';
  el.appendChild(box);
  const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let sub = null;
  if (ok) { try { const reg = await navigator.serviceWorker.ready; sub = await reg.pushManager.getSubscription(); } catch (e) { sub = null; } }
  const blocked = ok && Notification.permission === 'denied';
  box.innerHTML = `<h2>${t('Phone notifications')}</h2>
    <p class="note">${t('Get a notification on this device when a shop sends a request. Turn it on separately on each phone or PC you use.')}</p>
    ${!ok ? `<p class="note">${t("This browser can't show notifications. On Android, use Chrome.")}</p>`
      : blocked ? `<p class="note">${t('Notifications are blocked for this app. In Chrome: tap the icon left of the address › Permissions › Notifications › Allow. Then come back here.')}</p>`
      : `<p><b>${sub ? t('On for this device') : t('Off for this device')}</b></p>
        <div class="actions">${sub ? `<button type="button" class="ybox small" data-act="test">${t('Send a test')}</button><button type="button" class="btn-plain" data-act="off">${t('Turn off')}</button>`
          : `<button type="button" class="ybox small" data-act="on">${t('Turn on notifications')}</button>`}</div>`}`;
  box.onclick = async (ev) => {
    const act = ev.target.dataset.act;
    if (!act) return;
    try {
      const reg = await navigator.serviceWorker.ready;
      if (act === 'on') {
        if (await Notification.requestPermission() !== 'granted') { toast(t('Notifications were not allowed')); }
        else {
          const { key } = await api('push/key');
          const s2 = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
          await api('push/subscribe', { method: 'POST', body: { endpoint: s2.endpoint } });
          toast(t('Notifications on'));
        }
      } else if (act === 'off') {
        const s2 = await reg.pushManager.getSubscription();
        if (s2) { await api('push/unsubscribe', { method: 'POST', body: { endpoint: s2.endpoint } }).catch(() => {}); await s2.unsubscribe(); }
        toast(t('Notifications off'));
      } else if (act === 'test') {
        const r = await api('push/test', { method: 'POST', body: {} });
        toast(r.sent ? t('Test sent. It should arrive in a few seconds.') : t('The test could not be sent. Turn notifications off and on again.'));
        return;
      }
    } catch (e) { toast(e.message || t('Something went wrong')); }
    box.remove(); pushSettings(el);
  };
}

function backupSettings(el) {
  el.innerHTML = `<div class="panel"><h2>${t('Download a backup now')}</h2>
      <p class="note">${t('Saves everything (parts, categories, stock movements, settings, change log) as one file. Keep it somewhere safe, e.g. Google Drive.')}</p>
      <div class="actions end">
        <a class="ybox small white" href="api/backup?photos=1" download>${t('With photos')}</a>
        <a class="ybox small" href="api/backup" download>${t('Download backup')}</a>
      </div></div>
    <p class="note">${t('Extra safety: Cloudflare can also roll the database back to any minute in the last 7 days.')}</p>
    <div class="panel danger-panel" style="margin-top:18px"><h2>${t('Start fresh')}</h2>
      <p class="note">${t('Erases every part, photo, stock movement, stock count, order, sent-to-shop record and shop request, so you can import your parts list again. Categories, logins, settings and the change log stay.')}</p>
      <p class="note"><b>${t('Download a backup first.')}</b> ${t('This cannot be undone from the app.')}</p>
      <label>${t('Type DELETE to confirm')}<input name="confirm" type="text" autocomplete="off" autocapitalize="characters"></label>
      <div class="actions end"><button type="button" class="ybox small" data-act="fresh">🗑 ${t('Erase parts and stock')}</button></div>
      <p class="check" data-out></p></div>`;
  const box = el.querySelector('.danger-panel');
  box.querySelector('[data-act="fresh"]').onclick = async () => {
    const out = box.querySelector('[data-out]');
    if (box.querySelector('[name="confirm"]').value.trim().toUpperCase() !== 'DELETE') { out.className = 'check bad'; out.textContent = t('Type DELETE to confirm'); return; }
    try {
      const r = await api('start-fresh', { method: 'POST', body: { confirm: 'DELETE', scope: 'all' } });
      out.className = 'check good';
      out.textContent = t('Done: {n} parts erased. Categories kept. You can now import your parts list (Parts › ⋯).', { n: r.erased.parts });
      box.querySelector('[name="confirm"]').value = '';
      PARTS = []; await loadParts().catch(() => {});
    } catch (e) { out.className = 'check bad'; out.textContent = e.message; }
  };
}

async function changeLog(el) {
  el.innerHTML = `<div class="panel"><h2>${t('Change log')}</h2>
    <input type="search" name="q" placeholder="${esc(t('Search'))}" style="margin-bottom:12px">
    <ul class="hist-list" id="log"></ul>
    <div class="actions"><button type="button" class="btn-plain" id="more" hidden>${t('Show more')}</button></div></div>`;
  const list = el.querySelector('#log'), more = el.querySelector('#more'), q = el.querySelector('[name=q]');
  if (!CATS.length) { try { await loadCats(); } catch (e) { /* names only */ } }
  let next = null, timer;
  async function load(append) {
    try {
      const r = await api(`changelog?q=${encodeURIComponent(q.value)}${append && next ? '&before=' + encodeURIComponent(next) : ''}`);
      const html = r.rows.map((x) => `<li>${esc(logText(x))}<br><small>${esc(niceDateTime(x.at))} · ${esc(x.who || '')}</small></li>`).join('');
      list.innerHTML = append ? list.innerHTML + html : html || `<li>${t('Nothing found.')}</li>`;
      next = r.next; more.hidden = !next;
    } catch (e) { list.innerHTML = `<li>${esc(e.message)}</li>`; }
  }
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(false), 300); });
  more.onclick = () => load(true);
  load(false);
}

// ---------- sign-in ----------
function authScreen(html) {
  document.body.classList.add('signed-out');
  app.innerHTML = `<div class="auth-wrap"><div class="brandlogo big" aria-hidden="true"></div>${html}</div>`;
  const f = app.querySelector('form');
  deskFocus(f?.querySelector('input'));
  return f;
}
function showLogin(msg = '') {
  const f = authScreen(`<form class="panel auth" novalidate>
      <h2>${t('Sign in')}</h2>
      ${msg ? `<p class="check bad">${esc(msg)}</p>` : ''}
      <label>${t('Email or username')}<input name="email" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>${t('Password')}<input name="password" type="password" autocomplete="current-password" required></label>
      <div class="actions end"><button type="submit" class="ybox small">${t('Sign in')}</button></div>
    </form>`);
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api('auth/login', { method: 'POST', body: { email: f.elements.email.value, password: f.elements.password.value } });
      boot();
    } catch (e) { toast(e.message); f.elements.password.value = ''; f.elements.password.focus(); }
  });
}
function showSetup() {
  const f = authScreen(`<form class="panel auth" novalidate>
      <h2>${t('Create your account')}</h2>
      <p class="note">${t('First time only. You need the one-time setup code from Claude.')}</p>
      <label>${t('Setup code')}<input name="code" type="text" autocomplete="off" placeholder="XXXX-XXXX-XXXX" required></label>
      <label>${t('Your name')}<input name="name" type="text" autocomplete="name" required></label>
      <label>${t('Email (you sign in with this)')}<input name="email" type="email" autocomplete="username" required></label>
      <label>${t('Password (at least 10 characters)')}<input name="password" type="password" autocomplete="new-password" required></label>
      <label>${t('Password again')}<input name="password2" type="password" autocomplete="new-password" required></label>
      <div class="actions end"><button type="submit" class="ybox small">${t('Create account')}</button></div>
    </form>`);
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (f.elements.password.value !== f.elements.password2.value) return toast(t("The passwords don't match"));
    try {
      await api('auth/setup', { method: 'POST', body: { code: f.elements.code.value, name: f.elements.name.value, email: f.elements.email.value, password: f.elements.password.value } });
      toast(t('Account created'));
      boot();
    } catch (e) { toast(e.message); }
  });
}

// Installable app (Android: Chrome offers "Install app")
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (ev) => { ev.preventDefault(); installPrompt = ev; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

function accountSettings(el) {
  el.innerHTML = `<div class="panel"><h2>${t('My account')}</h2>
      <dl class="det"><dt>${t('Name')}</dt><dd>${esc(ME.name)}</dd>${ME.email ? `<dt>${t('Email')}</dt><dd>${esc(ME.email)}</dd>` : ''}${ME.username ? `<dt>${t('Username')}</dt><dd>${esc(ME.username)}</dd>` : ''}
        ${isViewer() ? `<dt>${t('Access')}</dt><dd>${t('View only')}</dd>` : ''}</dl>
      <div class="actions end">
        ${installPrompt ? `<button type="button" class="btn-plain" data-act="install">📲 ${t('Install app on this device')}</button>` : ''}
        <button type="button" class="btn-plain" data-act="out-all">${t('Sign out on all devices')}</button>
        <button type="button" class="ybox small white" data-act="out">${t('Sign out')}</button>
      </div></div>
    <form class="panel" novalidate id="pw"><h2>${t('Change password')}</h2>
      <label>${t('Current password')}<input name="current" type="password" autocomplete="current-password"></label>
      <label>${t('New password (at least 10 characters)')}<input name="password" type="password" autocomplete="new-password"></label>
      <label>${t('New password again')}<input name="password2" type="password" autocomplete="new-password"></label>
      <div class="actions end"><button type="submit" class="ybox small">${t('Change password')}</button></div></form>`;
  el.querySelector('.panel').onclick = async (ev) => {
    const act = ev.target.dataset.act;
    if (act === 'install' && installPrompt) { installPrompt.prompt(); installPrompt = null; return; }
    if (act !== 'out' && act !== 'out-all') return;
    try { await api(act === 'out' ? 'auth/logout' : 'auth/logout-all', { method: 'POST', body: {} }); } catch (e) { /* signed out anyway */ }
    ME = null;
    location.hash = '#/';
    boot();
  };
  const f = el.querySelector('#pw');
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    if (f.elements.password.value !== f.elements.password2.value) return toast(t("The new passwords don't match"));
    try {
      await api('auth/password', { method: 'POST', body: { current: f.elements.current.value, password: f.elements.password.value } });
      toast(t('Password changed. Other devices are signed out.'));
      f.reset();
    } catch (e) { toast(e.message); }
  };
}

// ---------- start-up, header, menu, router ----------
async function boot() {
  let st;
  try { st = await api('auth/state'); } catch (e) { app.innerHTML = `<p class="note">${t('Could not reach the app:')} ${esc(e.message)}</p>`; return; }
  if (st.needs_setup) return showSetup();
  if (!st.user) return showLogin();
  ME = st.user;
  document.body.classList.remove('signed-out');
  document.body.classList.toggle('viewer', isViewer());
  if (LANG === 'pt') await Promise.all([loadParts(), loadCats()]).catch(() => {}); // Portuguese names for every page
  route();
  // anything not yet in Portuguese is translated quietly in the background (main login only)
  if (ME.role === 'owner') setTimeout(() => api('translate').then((r) => { if (r.left) translateMissing(true, null, () => { if (LANG === 'pt') route(); }); }).catch(() => {}), 1500);
}

const nav = document.getElementById('mnav');
const mb = document.getElementById('mb');
const backdrop = document.getElementById('backdrop');
function setMenu(open) {
  nav.classList.toggle('open', open);
  mb.setAttribute('aria-expanded', String(open));
  backdrop.hidden = !open;
}
mb.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
backdrop.addEventListener('click', () => setMenu(false));
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') setMenu(false); });

function saveSetting(key, value) {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch (e) { /* not available */ }
}
document.getElementById('tm').addEventListener('click', () => {
  const root = document.documentElement;
  const nowDark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = nowDark ? 'light' : 'dark';
  saveSetting('stock-theme', root.dataset.theme);
  syncBars();
});
document.getElementById('wd')?.addEventListener('click', () => {
  const root = document.documentElement;
  if (root.dataset.wide === 'off') delete root.dataset.wide; else root.dataset.wide = 'off';
  saveSetting('stock-wide', root.dataset.wide || '');
});
function syncBars() {
  const th = document.documentElement.dataset.theme;
  const dark = th ? th === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#1d0f07' : '#f6efe3');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncBars);
syncBars();

// Language button: English ⇄ Português (Brasil)
const langBtn = document.getElementById('lang');
function showLang() {
  document.documentElement.lang = LANG === 'pt' ? 'pt-BR' : 'en-GB';
  langBtn.textContent = LANG === 'pt' ? 'EN' : 'PT-BR';
  langBtn.title = LANG === 'pt' ? 'Switch to English' : 'Mudar para português';
  nav.querySelectorAll('a[data-page]').forEach((a) => { a.textContent = t(a.dataset.label); });
  if (typeof BADGE !== 'undefined' && BADGE.n) nav.querySelector('a[data-page="turnover"]').insertAdjacentHTML('beforeend', ` <span class="nbadge">${BADGE.n}</span>`);
  if (typeof BADGE !== 'undefined' && BADGE.c) nav.querySelector('a[data-page="counts"]').insertAdjacentHTML('beforeend', ` <span class="nbadge">${BADGE.c}</span>`);
}
langBtn.addEventListener('click', () => {
  LANG = LANG === 'pt' ? 'en' : 'pt';
  saveSetting('stock-lang', LANG === 'pt' ? 'pt' : '');
  showLang();
  if (ME && LANG === 'pt') Promise.all([loadParts(), loadCats()]).catch(() => {}).then(route); else if (ME) route(); else boot();
});
showLang();

let PARTS_FRESH = false, LAST_PAGE = '';
function route() {
  const [, page, sub] = (location.hash || '#/').split('/');
  setMenu(false);
  nav.querySelectorAll('a[data-page]').forEach((a) => {
    if (a.dataset.page === page) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (!ME) return boot();
  PARTS_FRESH = page === 'parts' && LAST_PAGE !== 'parts';
  LAST_PAGE = page;
  if (page === 'parts') pageParts(sub);
  else if (page === 'low') { location.replace('#/parts/low'); return; }
  else if (page === 'categories') { location.replace('#/settings/categories'); return; }
  else if (page === 'turnover') pageTurnover(sub);
  else if (page === 'orders') { location.replace('#/turnover/orders'); return; }
  else if (page === 'send') { location.replace('#/turnover/' + (sub === 'requests' ? 'requests' : 'send')); return; }
  else if (page === 'counts') pageCounts(sub);
  else if (page === 'reports') pageReports(sub);
  else if (page === 'settings') pageSettings(sub);
  else pageMenu();
  refreshBadge();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
boot();

// Buttons get a slightly different tilt each, picked from their text so the same button always tilts the same way
(() => {
  const ANG = [-2.4, -1.1, 1.3, -1.8, 0.9, -0.6, 1.8, -2.9];
  const tilt = (b) => {
    if (b.dataset.tilt) return;
    let h = 0;
    for (const ch of (b.dataset.act || '') + b.textContent) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    b.dataset.tilt = '1';
    b.style.setProperty('--t', ANG[h % ANG.length] + 'deg');
  };
  const scan = (root) => { if (root.querySelectorAll) root.querySelectorAll('.ybox:not([data-tilt])').forEach(tilt); };
  scan(document);
  new MutationObserver((ms) => { for (const m of ms) m.addedNodes.forEach((n) => { if (n.nodeType === 1) { if (n.classList.contains('ybox')) tilt(n); scan(n); } }); })
    .observe(document.body, { childList: true, subtree: true });
})();
