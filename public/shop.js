// Shop request page – shop staff sign in with their shop's username and password, look at parts and stock, and send a request to the warehouse.
'use strict';

const app = document.getElementById('app');
const bar = document.getElementById('bar');
const who = document.getElementById('who');

// ---------- language (same words and button as the warehouse app) ----------
let LANG = (() => { try { return localStorage.getItem('stock-lang') === 'pt' ? 'pt' : 'en'; } catch (e) { return 'en'; } })();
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
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function save(key, value) { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch (e) { /* not available */ } }
function load(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3500);
}
class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
async function api(path, options = {}) {
  const res = await fetch('api/shop/' + path, {
    ...options,
    headers: { 'content-type': 'application/json', 'x-stock-app': '1' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== 'login') { STATE.shop = null; showLogin(t('Please sign in')); }
    throw new ApiError(t(data.error || 'Something went wrong'), res.status);
  }
  return data;
}
function niceDateTime(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit' });
}
const reqNo = (n) => 'REQ-' + String(n).padStart(4, '0');
const versionName = (v) => [v.colour || (v.used ? '' : ''), v.used ? t('Used') : ''].filter(Boolean).join(' · ');
// part names in Portuguese when the page is in PT-BR (if the warehouse has one)
const PN = (x) => { if (LANG !== 'pt' || !x) return x ? x.name : ''; const p = x.name_pt ? x : STATE.parts.find((y) => y.part_no === x.part_no); return (p && p.name_pt) || x.name; };
const lineName = (l) => `${l.part_no} · ${PN(l)}${l.colour || l.used ? ' – ' + versionName(l) : ''}`;

// ---------- state ----------
const STATE = { shops: [], shop: null, cats: [], parts: [], q: '', top: '', subs: [], stock: false, view: 'parts' };
let BASKET = {}; // variant_id -> qty
const basketKey = () => `shop-basket-${STATE.shop}`;
function loadBasket() { try { BASKET = JSON.parse(load(basketKey()) || '{}'); } catch (e) { BASKET = {}; } }
function saveBasket() { save(basketKey(), Object.keys(BASKET).length ? JSON.stringify(BASKET) : ''); drawBar(); }
const variantById = (id) => { for (const p of STATE.parts) for (const v of p.variants) if (v.id === id) return { ...v, part: p }; return null; };
const catById = (id) => STATE.cats.find((c) => c.id === id);
const topOf = (id) => { const c = catById(id); return c ? (c.parent_id || c.id) : null; };

// ---------- sign in ----------
function showWho() {
  who.innerHTML = STATE.shop === null ? `<b>${t('Shop requests')}</b>`
    : `<b>${esc(STATE.shops[STATE.shop])}</b> <button type="button" class="btn-plain" id="out">${t('Sign out')}</button>`;
  const out = document.getElementById('out');
  if (out) out.onclick = async () => { try { await api('logout', { method: 'POST', body: {} }); } catch (e) { /* signed out anyway */ } STATE.shop = null; showLogin(); };
}
function showLogin(msg = '') {
  bar.hidden = true;
  showWho();
  app.innerHTML = `<div class="auth-wrap"><form class="panel" novalidate><h1>${t('Shop requests')}</h1>
    <p class="note">${t('Ask the warehouse for parts. Sign in with your shop\'s username and password. You stay signed in on this phone.')}</p>
    ${msg ? `<p class="neg">${esc(msg)}</p>` : ''}
    <label>${t('Username')}<input name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(load('shop-user') || '')}"></label>
    <label>${t('Password')}<input name="password" type="password" autocomplete="current-password"></label>
    <div class="actions end"><button type="submit" class="ybox small">${t('Sign in')}</button></div></form></div>`;
  const f = app.querySelector('form');
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await api('login', { method: 'POST', body: { username: f.elements.username.value, password: f.elements.password.value } });
      save('shop-user', f.elements.username.value.trim().toLowerCase());
      STATE.shop = r.shop;
      start();
    } catch (e) { toast(e.message); f.elements.password.value = ''; }
  };
}

// ---------- parts list ----------
async function start() {
  showWho();
  loadBasket();
  app.innerHTML = `<p class="note">${t('Loading…')}</p>`;
  try { const d = await api('parts'); STATE.cats = d.categories; STATE.parts = d.parts; } catch (e) { if (e.status !== 401) app.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  // drop basket lines for parts that are gone
  for (const id of Object.keys(BASKET)) if (!variantById(id)) delete BASKET[id];
  saveBasket();
  render();
}
function render() {
  if (STATE.view === 'basket') return showBasket();
  if (STATE.view === 'mine') return showMine();
  showParts();
}
function tabs() {
  return `<div class="tabs" role="tablist">
    <button class="tab" role="tab" aria-selected="${STATE.view === 'parts'}" data-view="parts">${t('Parts')}</button>
    <button class="tab" role="tab" aria-selected="${STATE.view === 'basket'}" data-view="basket">${t('Basket')}${basketCount() ? ` <span class="nbadge">${basketCount()}</span>` : ''}</button>
    <button class="tab" role="tab" aria-selected="${STATE.view === 'mine'}" data-view="mine">${t('My requests')}</button></div>`;
}
function wireTabs() {
  app.querySelector('.tabs').onclick = (ev) => { const b = ev.target.closest('[data-view]'); if (b) { STATE.view = b.dataset.view; render(); window.scrollTo(0, 0); } };
}
const basketCount = () => Object.keys(BASKET).length;
function drawBar() {
  const n = basketCount();
  bar.hidden = !n || STATE.view === 'basket' || STATE.shop === null;
  const units = Object.values(BASKET).reduce((a, b) => a + b, 0);
  // Build the button once: rebuilding it while it is being tapped would swallow the tap
  if (!bar.firstChild || bar.dataset.lang !== LANG) {
    bar.dataset.lang = LANG;
    bar.innerHTML = `<span></span><button type="button" class="ybox small">${t('View & send')}</button>`;
    bar.querySelector('button').onclick = () => { STATE.view = 'basket'; render(); window.scrollTo(0, 0); };
  }
  bar.querySelector('span').textContent = t('Basket: {n} parts, {u} items', { n, u: units });
  const tb = app.querySelector('[data-view="basket"]');
  if (tb) tb.innerHTML = t('Basket') + (n ? ` <span class="nbadge">${n}</span>` : '');
}
function stockText(n) { return n > 0 ? t('{n} in stock', { n }) : t('Out of stock'); }
const money = (p) => (p === null || p === undefined ? '–' : '£' + (Number(p) / 100).toFixed(2));
const CN = (c) => (c ? (LANG === 'pt' && c.name_pt ? c.name_pt : c.name) : '');
const mains = () => STATE.cats.filter((c) => !c.parent_id);
const subsOf = (id) => STATE.cats.filter((c) => c.parent_id === id);
function catPath(id) { const c = catById(id); if (!c) return ''; const m = c.parent_id ? catById(c.parent_id) : null; return m ? `${CN(m)} › ${CN(c)}` : CN(c); }
function catRank(id) {
  const c = catById(id); if (!c) return [9999, 0];
  const m = c.parent_id ? catById(c.parent_id) : c;
  return [mains().indexOf(m), c.parent_id ? subsOf(m.id).indexOf(c) + 1 : 0];
}
const sellOf = (p, v) => (v.sell_pence ?? p.sell_pence);
function priceSpan(p) {
  const xs = p.variants.filter((v) => !v.used).map((v) => sellOf(p, v)).filter((x) => x !== null && x !== undefined);
  if (!xs.length) return money(p.sell_pence);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`;
}
const newVs = (p) => p.variants.filter((v) => !v.used);
const isLow = (p) => p.track && newVs(p).some((v) => v.stock <= (p.low_at ?? 1));
const OPEN = new Set();
let FIRST_VIEW = true;
function showParts() {
  // opening the shop page shows the first main category (tap it again for everything)
  if (FIRST_VIEW) { FIRST_VIEW = false; if (!STATE.q) STATE.top = mains()[0]?.id || ''; }
  STATE.subs ||= [];
  const subs = STATE.top ? subsOf(STATE.top) : [];
  app.innerHTML = `${tabs()}
    <input type="search" id="q" placeholder="${esc(t('Search: name, Part ID or SKU'))}" value="${esc(STATE.q)}" style="margin-bottom:14px">
    <div class="chips" data-mains>${mains().map((c) => `<button type="button" class="chip" data-top="${c.id}" aria-pressed="${STATE.top === c.id}">${esc(CN(c))}</button>`).join('')}</div>
    ${subs.length ? `<div class="chips sub-chips" data-subs>${subs.map((c) => `<button type="button" class="chip" data-sub="${c.id}" aria-pressed="${STATE.subs.includes(c.id)}">${esc(CN(c))}</button>`).join('')}</div>` : ''}
    <div class="chips"><button type="button" class="chip stock-tgl" data-stock aria-pressed="${!!STATE.stock}">📦 ${t('In stock only')}<b>${STATE.stock ? t('On') : t('Off')}</b></button></div>
    <div id="totals" class="note" style="margin-bottom:8px"></div>
    <ul class="list shop-list" id="list"></ul>`;
  wireTabs();
  const listEl = app.querySelector('#list');
  const byName = (a, b) => PN(a).localeCompare(PN(b), LOCALE(), { sensitivity: 'base', numeric: true });
  function card(p) {
    const vs = newVs(p), used = p.variants.filter((v) => v.used);
    const n = vs.reduce((a, v) => a + v.stock, 0), u = used.reduce((a, v) => a + v.stock, 0);
    const due = vs.reduce((a, v) => a + (v.on_order || 0), 0);
    const tags = (vs.length && n <= 0 ? `<span class="badge out-tag">${t('Out of stock')}</span>` : isLow(p) ? `<span class="badge low-tag">${t('Low')}</span>` : '')
      + (due ? `<span class="badge amber">${t('On order')}</span>` : '') + (used.length ? `<span class="badge used-tag">${t('Used: {n}', { n: u })}</span>` : '');
    const open = OPEN.has(p.id) || p.variants.some((v) => BASKET[v.id]);
    const notes = LANG === 'pt' && p.notes_pt ? p.notes_pt : p.notes;
    const diffSell = new Set(vs.map((v) => sellOf(p, v))).size > 1;
    return `<li class="card shop-part" data-pid="${p.id}">
      <div class="head has-thumb" tabindex="0" role="button" aria-expanded="${open}">${p.photo_id ? `<a href="api/shop/photos/${p.photo_id}" target="_blank" rel="noopener" data-photo><img class="thumb" loading="lazy" alt="" src="api/shop/photos/${p.photo_id}?size=thumb"></a>` : '<div class="thumb none"></div>'}
        <div><div class="title">${esc(PN(p))}</div>
          <div class="alt">ID: ${esc(p.part_no)} · ${t('Sell')}: ${priceSpan(p)}</div>
          <div class="sub row3"><span>${esc(catPath(p.category_id))} · ${t('Stock: {n}', { n })}${vs.length > 1 ? ' · ' + t('{n} types', { n: vs.length }) : ''}</span><span class="tags">${tags}</span></div></div></div>
      <div class="details" ${open ? '' : 'hidden'}>${notes ? `<p class="note shop-notes">${esc(notes)}</p>` : ''}${p.variants.map((v) => `<div class="shop-v">
        <div><b>${esc(versionName(v) || t('Standard'))}</b> <small class="note">${esc(v.sku)}</small><br><span class="${v.stock > 0 ? '' : 'neg'}">${esc(stockText(v.stock))}</span>${v.on_order ? ` <span class="badge amber">${t('On order: {n}', { n: v.on_order })}</span>` : ''}${diffSell && !v.used ? ` <small class="note">· ${money(sellOf(p, v))}</small>` : ''}</div>
        <div class="qty" data-vid="${v.id}"><button type="button" class="x" data-d="-1" aria-label="${esc(t('Less'))}">−</button>
          <input type="number" inputmode="numeric" min="0" max="1000" step="1" value="${BASKET[v.id] || ''}" placeholder="0" aria-label="${esc(t('Quantity'))}">
          <button type="button" class="x" data-d="1" aria-label="${esc(t('More'))}">+</button></div></div>`).join('')}</div></li>`;
  }
  function draw() {
    const q = STATE.q.trim().toLowerCase();
    const hits = STATE.parts.filter((p) => {
      if (STATE.stock && !newVs(p).some((v) => v.stock > 0)) return false;
      if (q) return [p.part_no, p.name, p.name_pt, ...p.variants.map((v) => v.sku), ...p.variants.map((v) => v.colour)].some((x) => String(x || '').toLowerCase().includes(q));
      if (STATE.top && topOf(p.category_id) !== STATE.top) return false;
      if (STATE.subs.length && !STATE.subs.includes(p.category_id)) return false;
      return true;
    });
    const rank = new Map(hits.map((p) => [p.id, catRank(p.category_id)]));
    hits.sort((a, b) => { const x = rank.get(a.id), y = rank.get(b.id); return x[0] - y[0] || x[1] - y[1] || byName(a, b); });
    let last = null;
    const shown = hits.slice(0, 300);
    listEl.innerHTML = shown.length ? shown.map((p) => (p.category_id !== last ? `<li class="grp-h">${esc(catPath((last = p.category_id)))}</li>` : '') + card(p)).join('')
      + (hits.length > 300 ? `<li class="empty">${t('Showing the first 300. Search to find more.')}</li>` : '')
      : `<li class="empty">${t('No parts match.')}</li>`;
    app.querySelector('#totals').textContent = t('{n} parts', { n: hits.length }) + (q && (STATE.top || STATE.subs.length) ? ' · ' + t('searching all categories') : '');
  }
  draw();
  drawBar();
  app.querySelector('#q').addEventListener('input', (ev) => { STATE.q = ev.target.value; draw(); });
  app.querySelectorAll('.chips').forEach((c) => c.onclick = (ev) => {
    const b = ev.target.closest('.chip'); if (!b) return;
    if (b.dataset.top !== undefined) { STATE.top = STATE.top === b.dataset.top ? '' : b.dataset.top; STATE.subs = []; }
    else if (b.dataset.sub !== undefined) STATE.subs = STATE.subs.includes(b.dataset.sub) ? STATE.subs.filter((x) => x !== b.dataset.sub) : [...STATE.subs, b.dataset.sub];
    else if (b.hasAttribute('data-stock')) STATE.stock = !STATE.stock;
    showParts();
  });
  function setQty(box, n) {
    n = Math.max(0, Math.min(1000, Math.floor(Number(n) || 0)));
    if (n) BASKET[box.dataset.vid] = n; else delete BASKET[box.dataset.vid];
    box.querySelector('input').value = n || '';
    saveBasket();
  }
  const toggle = (head) => {
    const li = head.closest('.card'), det = li.querySelector('.details');
    det.hidden = !det.hidden; head.setAttribute('aria-expanded', String(!det.hidden));
    if (det.hidden) OPEN.delete(li.dataset.pid); else OPEN.add(li.dataset.pid);
  };
  listEl.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-photo]')) return;
    const b = ev.target.closest('[data-d]');
    if (b) { const box = b.closest('.qty'); setQty(box, (BASKET[box.dataset.vid] || 0) + Number(b.dataset.d)); return; }
    const head = ev.target.closest('.head'); if (head) toggle(head);
  });
  listEl.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('head')) { ev.preventDefault(); toggle(ev.target); } });
  listEl.addEventListener('change', (ev) => { const box = ev.target.closest('.qty'); if (box) setQty(box, ev.target.value); });
}

// ---------- basket ----------
function showBasket() {
  bar.hidden = true;
  const ids = Object.keys(BASKET);
  app.innerHTML = `${tabs()}<form class="panel" novalidate><h2>${t('Basket')}</h2>
    ${ids.length ? `<table class="vt"><thead><tr><th>${t('Part')}</th><th class="num">${t('In stock')}</th><th class="num">${t('Quantity')}</th><th></th></tr></thead><tbody>
      ${ids.map((id) => { const v = variantById(id); return `<tr><td>${esc(lineName({ ...v, part_no: v.part.part_no, name: v.part.name, name_pt: v.part.name_pt }))}<br><small class="note">${esc(v.sku)}</small></td>
        <td class="num${v.stock < BASKET[id] ? ' neg' : ''}">${v.stock}</td>
        <td class="num"><input type="number" inputmode="numeric" min="1" max="1000" step="1" value="${BASKET[id]}" data-vid="${id}" aria-label="${esc(t('Quantity'))}"></td>
        <td><button type="button" class="x" data-del="${id}" aria-label="${esc(t('Remove'))}">×</button></td></tr>`; }).join('')}</tbody></table>
      <div class="row2"><label>${t('Your name')}<input name="staff" type="text" maxlength="60" value="${esc(load('shop-staff') || '')}" autocomplete="name"></label>
        <label>${t('Note (optional)')}<input name="note" type="text" maxlength="500"></label></div>
      <div class="actions"><button type="submit" class="ybox small">${t('Send request')}</button><button type="button" class="btn-plain" data-act="clear">${t('Empty basket')}</button></div>`
      : `<p class="note">${t('Your basket is empty. Go to Parts and add what you need.')}</p>`}</form>`;
  wireTabs();
  const f = app.querySelector('form');
  f.addEventListener('change', (ev) => {
    const id = ev.target.dataset.vid; if (!id) return;
    const n = Math.max(0, Math.min(1000, Math.floor(Number(ev.target.value) || 0)));
    if (n) BASKET[id] = n; else delete BASKET[id];
    saveBasket(); showBasket();
  });
  f.addEventListener('click', (ev) => {
    const d = ev.target.closest('[data-del]');
    if (d) { delete BASKET[d.dataset.del]; saveBasket(); showBasket(); }
    if (ev.target.dataset.act === 'clear') { BASKET = {}; saveBasket(); showBasket(); }
  });
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      save('shop-staff', f.elements.staff.value.trim());
      const r = await api('requests', { method: 'POST', body: { staff_name: f.elements.staff.value, note: f.elements.note.value,
        lines: Object.entries(BASKET).map(([variant_id, qty]) => ({ variant_id, qty })) } });
      BASKET = {}; saveBasket();
      toast(t('Request {n} sent to the warehouse', { n: reqNo(r.req_no) }));
      STATE.view = 'mine'; render();
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
}

// ---------- my requests ----------
const STATUS = { new: ['Waiting', ''], sent: ['Sent', 'ok-t'], declined: ['Declined', 'neg'] };
async function showMine() {
  drawBar();
  app.innerHTML = `${tabs()}<ul class="list" id="list"><li class="empty">${t('Loading…')}</li></ul>`;
  wireTabs();
  const listEl = app.querySelector('#list');
  let list;
  try { list = await api('requests'); } catch (e) { listEl.innerHTML = `<li class="empty">${esc(e.message)}</li>`; return; }
  listEl.innerHTML = list.length ? list.map((r) => {
    const sent = r.sent ? Object.fromEntries(r.sent.map((l) => [l.variant_id, l.qty])) : null;
    const extra = r.sent ? r.sent.filter((l) => !r.lines.some((x) => x.variant_id === l.variant_id)) : [];
    const [st, cls] = STATUS[r.status] || [r.status, ''];
    return `<li class="card"><div class="head" tabindex="0" role="button" aria-expanded="false"><div>
      <div class="title">${reqNo(r.req_no)} · ${esc(niceDateTime(r.created_at))}${r.staff_name ? ' · ' + esc(r.staff_name) : ''}</div>
      <div class="sub"><span class="${cls}">${t(st)}</span>${r.reply ? ' · ' + esc(r.reply) : ''}</div></div></div>
      <div class="details" hidden>${r.note ? `<p>${esc(r.note)}</p>` : ''}<table class="vt"><thead><tr><th>${t('Part')}</th><th class="num">${t('Asked')}</th>${sent ? `<th class="num">${t('Sent')}</th>` : ''}</tr></thead><tbody>
        ${r.lines.map((l) => `<tr><td>${esc(lineName(l))}</td><td class="num">${l.qty}</td>${sent ? `<td class="num${(sent[l.variant_id] || 0) !== l.qty ? ' neg' : ''}">${sent[l.variant_id] || 0}</td>` : ''}</tr>`).join('')}
        ${extra.map((l) => `<tr><td>${esc(lineName(l))}</td><td class="num">0</td><td class="num neg">${l.qty}</td></tr>`).join('')}</tbody></table></div></li>`;
  }).join('') : `<li class="empty">${t('No requests yet.')}</li>`;
  listEl.onclick = (ev) => { const h = ev.target.closest('.head'); if (!h) return; const d = h.nextElementSibling; d.hidden = !d.hidden; h.setAttribute('aria-expanded', String(!d.hidden)); };
}

// ---------- language button, start ----------
const langBtn = document.getElementById('lang');
function showLang() {
  document.documentElement.lang = LANG === 'pt' ? 'pt-BR' : 'en-GB';
  langBtn.textContent = LANG === 'pt' ? 'EN' : 'PT-BR';
}
langBtn.addEventListener('click', () => {
  LANG = LANG === 'pt' ? 'en' : 'pt';
  save('stock-lang', LANG === 'pt' ? 'pt' : '');
  showLang();
  if (STATE.shop === null) showLogin(); else { showWho(); render(); drawBar(); }
});
showLang();

(async function boot() {
  try {
    const st = await api('state');
    STATE.shops = st.shops;
    STATE.shop = st.shop;
  } catch (e) { app.innerHTML = `<p class="note">${esc(e.message)}</p>`; return; }
  if (STATE.shop === null) showLogin(); else start();
})();
