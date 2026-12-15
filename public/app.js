'use strict';
// Shared base: trade data, helpers, autocomplete and the result item card.
// The page itself lives in page.js; the item editor in editor.js.

const $ = (s, el = document) => el.querySelector(s);

const state = {
  ready: false,
  stats: [], // [{id, text, kind, hint, search}]
  statById: new Map(),
  items: [], // [{text, name, type, hint, search}]
  filterGroups: [], // the site's filter catalog (/data/filters)
  leagues: [],
};

// ---------------------------------------------------------------- helpers
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && json.loginRequired) document.dispatchEvent(new Event('login-required'));
  if (!res.ok || json.error) throw new Error(json.error?.message || `Error ${res.status}`);
  return json;
}

// "[Evasion|Evasion Rating]" -> "Evasion Rating", "[Armour]" -> "Armour"
const clean = (s) => String(s ?? '').replace(/\[([^\]|]+)\|([^\]]+)\]/g, '$2').replace(/\[([^\]]+)\]/g, '$1');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fillSelect(sel, options, { anyLabel } = {}) {
  sel.innerHTML = '';
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.id ?? '';
    opt.textContent = o.id == null && anyLabel ? anyLabel : o.text;
    sel.append(opt);
  }
}

// "just now", "5 minutes ago", "2 hours ago", "3 days ago"
function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  const ago = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (s < 60) return 'just now';
  if (s < 3600) return ago(Math.floor(s / 60), 'minute');
  if (s < 86400) return ago(Math.floor(s / 3600), 'hour');
  return ago(Math.floor(s / 86400), 'day');
}

// Labels come from the trade site's own data (filled in loadData):
//   stat type -> group label from /data/stats ("Pseudo", "Explicit", "Augment"...)
//   currency id -> option text from the Buyout Price filter ("divine" -> "Divine Orb")
const TYPE_LABEL = {};
const CURRENCY_LABEL = {};
const currencyName = (id) => CURRENCY_LABEL[id] || id;

// ---------------------------------------------------------- autocomplete
// source() returns [{text, hint?, kind?, search}]; onPick(m | null)
function autocomplete(input, source, onPick) {
  const list = input.parentElement.querySelector('.ac-list');
  let matches = [];
  let active = -1;

  const render = () => {
    list.innerHTML = matches
      .map((m, i) => `<li data-i="${i}" class="${i === active ? 'active' : ''}">${esc(m.text)}${m.hint ? `<small class="k-${esc(m.kind || '')}">${esc(m.hint)}</small>` : ''}</li>`)
      .join('');
    list.hidden = !matches.length;
  };
  const pick = (m) => {
    input.value = m.text;
    list.hidden = true;
    onPick(m);
  };

  input.addEventListener('input', () => {
    onPick(null);
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) { matches = []; return render(); }
    matches = [];
    for (const it of source()) {
      if (words.every((w) => it.search.includes(w))) {
        matches.push(it);
        if (matches.length >= 40) break;
      }
    }
    active = matches.length ? 0 : -1;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { active = Math.min(matches.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0) { pick(matches[active]); e.preventDefault(); }
    else if (e.key === 'Escape') list.hidden = true;
  });
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li');
    if (li) { e.preventDefault(); pick(matches[Number(li.dataset.i)]); }
  });
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 100));
}

// --------------------------------------------------- searchable select
// Works like the site's selects: closed it shows the current value; open, the
// field itself becomes a search box (current value as placeholder), the list
// filters while typing and highlights the match.
// The original <select> stays in the DOM (hidden) holding the value, so code
// reading .value or listening to 'change' keeps working. When changing the
// value from code, call setSelectValue() to refresh the displayed text.
function searchSelect(select) {
  if (select._ss) return select._ss;
  const box = document.createElement('div');
  box.className = 'ss';
  box.innerHTML = `
    <button type="button" class="ss-display"><span class="ss-text"></span><span class="ss-caret" aria-hidden="true"></span></button>
    <input class="ss-input" type="text" autocomplete="off" spellcheck="false" hidden>
    <ul class="ss-list" role="listbox" hidden></ul>`;
  select.after(box);
  select.hidden = true;
  select.classList.add('ss-native');
  const display = $('.ss-display', box);
  const input = $('.ss-input', box);
  const list = $('.ss-list', box);
  let shown = [];
  let active = -1;

  const options = () => [...select.options].map((o, i) => ({ i, value: o.value, text: o.textContent }));
  const sync = () => { $('.ss-text', box).textContent = select.selectedOptions[0]?.textContent ?? ''; };

  function highlight(text, q) {
    if (!q) return esc(text);
    const at = text.toLowerCase().indexOf(q);
    if (at < 0) return esc(text);
    return `${esc(text.slice(0, at))}<mark>${esc(text.slice(at, at + q.length))}</mark>${esc(text.slice(at + q.length))}`;
  }

  function render() {
    const q = input.value.trim().toLowerCase();
    shown = options().filter((o) => !q || o.text.toLowerCase().includes(q));
    if (active < 0 || active >= shown.length) active = shown.length ? 0 : -1;
    list.innerHTML = shown.length
      ? shown.map((o, k) => `<li role="option" data-k="${k}" class="${k === active ? 'active' : ''}${o.i === select.selectedIndex ? ' selected' : ''}">${highlight(o.text, q)}</li>`).join('')
      : '<li class="empty">No results</li>';
    list.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
  }

  function open() {
    if (box.classList.contains('open')) return;
    box.classList.add('open');
    input.value = '';
    input.placeholder = select.selectedOptions[0]?.textContent || '';
    display.hidden = true;
    input.hidden = false;
    list.hidden = false;
    active = shown.length ? 0 : -1;
    render();
    // start with the current option highlighted, like the site
    const cur = shown.findIndex((o) => o.i === select.selectedIndex);
    if (cur >= 0) { active = cur; render(); }
    input.focus();
  }

  function close() {
    box.classList.remove('open');
    input.hidden = true;
    list.hidden = true;
    display.hidden = false;
  }

  function pick(o) {
    if (o && select.selectedIndex !== o.i) {
      select.selectedIndex = o.i;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sync();
    close();
    display.focus();
  }

  display.addEventListener('click', open);
  display.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ' || (e.key.length === 1 && !e.ctrlKey && !e.metaKey)) {
      e.preventDefault();
      open();
      if (e.key.length === 1 && e.key !== ' ') { input.value = e.key; active = 0; render(); }
    }
  });
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(shown.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) pick(shown[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); display.focus(); }
    else if (e.key === 'Tab') close();
  });
  input.addEventListener('blur', () => setTimeout(() => { if (!box.contains(document.activeElement)) close(); }, 120));
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-k]');
    e.preventDefault();
    if (li) pick(shown[Number(li.dataset.k)]);
  });
  list.addEventListener('mousemove', (e) => {
    const li = e.target.closest('li[data-k]');
    if (!li || Number(li.dataset.k) === active) return;
    list.querySelector('li.active')?.classList.remove('active');
    li.classList.add('active');
    active = Number(li.dataset.k);
  });

  sync();
  select._ss = { sync, open, close, box };
  return select._ss;
}

function setSelectValue(select, value) {
  select.value = value ?? '';
  if (select.selectedIndex < 0) select.selectedIndex = 0;
  select._ss?.sync();
}

// ---------------------------------------------------------- result card
function modList(item) {
  const groups = [
    ['enchantMods', 'implicit'],
    ['runeMods', 'rune'],
    ['implicitMods', 'implicit'],
    ['fracturedMods', ''],
    ['explicitMods', ''],
    ['desecratedMods', ''],
    ['craftedMods', ''],
  ];
  const out = [];
  for (const [key, cls] of groups) {
    const mods = item[key];
    if (!mods?.length) continue;
    if (out.length) out.push('<li class="sep"></li>');
    for (const m of mods) {
      const text = typeof m === 'string' ? m : m.description;
      const tier = typeof m === 'object' ? m.mods?.map((x) => x.tier).filter(Boolean).join('+') : '';
      out.push(`<li class="${cls}">${esc(clean(text))}${tier ? `<small>${esc(tier)}</small>` : ''}</li>`);
    }
  }
  return out.join('');
}

// Requirements as the game shows them: "Requires: Level 67, 67 Str, 67 Dex".
// displayMode 1 = value before the name ("67 Str"); 0 = name first ("Level 67").
function requirementsHtml(item) {
  const reqs = (item.requirements || []).filter((r) => r.values?.length);
  if (!reqs.length) return '';
  const parts = reqs.map((r) => {
    const name = esc(clean(r.name));
    const value = `<b>${esc(r.values.map((v) => v[0]).join(', '))}</b>`;
    return r.displayMode === 1 ? `${value} ${name}` : `${name} ${value}`;
  });
  return `<div class="reqs">Requires: ${parts.join(', ')}</div>`;
}

const priceText = (p) => (p ? `${p.amount}× ${esc(currencyName(p.currency))}` : 'No listed price');

// ----------------------------------------- link to the same item on the site
// The site has no URL for one listing, but its search URLs carry the query
// itself (gzip JSON in base64url, the "H4sI..." part). So the link is a search
// narrowed to this listing: seller account, base type (name + base for
// uniques), exact item level and exact price. Built locally: no search is
// spent until the site page is opened.
async function encodeTradeQuery(query) {
  const gz = new Blob([JSON.stringify(query)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(gz).arrayBuffer());
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function itemTradeQuery({ listing, item }) {
  const type = item.baseType || item.typeLine;
  const q = { status: { option: 'any' }, stats: [{ type: 'and', filters: [] }], filters: {} };
  if (item.rarity === 'Unique' && item.name) q.name = item.name;
  if (type) q.type = type;
  if (item.ilvl) q.filters.type_filters = { filters: { ilvl: { min: item.ilvl, max: item.ilvl } } };
  const trade = {};
  if (listing.account?.name) trade.account = { input: listing.account.name };
  const p = listing.price;
  if (p && CURRENCY_LABEL[p.currency]) trade.price = { min: p.amount, max: p.amount, option: p.currency };
  if (Object.keys(trade).length) q.filters.trade_filters = { filters: trade };
  return q;
}

async function itemTradeUrl(entry) {
  const league = entry.item.league || '';
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}/${await encodeTradeQuery(itemTradeQuery(entry))}`;
}

const tradeLinkHtml = '<a class="trade-link" target="_blank" rel="noopener" title="Open this listing on the trade site">Open on pathofexile.com</a>';

// fills in the link of a card's "Open on pathofexile.com" button
function tradeLinkButton(el, entry) {
  const a = $('.trade-link', el);
  if (!a) return;
  itemTradeUrl(entry).then((url) => (a.href = url)).catch(() => a.remove());
}

function whisperButton(el, listing) {
  const wb = $('.whisper', el);
  if (!wb) return;
  wb.onclick = async () => {
    await navigator.clipboard.writeText(listing.whisper);
    wb.textContent = 'Copied!';
    setTimeout(() => (wb.textContent = 'Whisper'), 1500);
  };
}

function renderItem({ listing, item }) {
  const el = document.createElement('article');
  el.className = `item ${item.rarity || ''}`;
  const props = (item.properties || [])
    .filter((p) => p.values?.length)
    .map((p) => `${esc(clean(p.name))}: <b>${esc(p.values.map((v) => v[0]).join(', '))}</b>`)
    .join(' · ');
  const tags = [];
  if (item.ilvl) tags.push(`<span class="tag">Item Level: ${item.ilvl}</span>`);
  if (item.corrupted) tags.push('<span class="tag bad">Corrupted</span>');
  if (!item.identified) tags.push('<span class="tag bad">Unidentified</span>');
  if (item.mirrored) tags.push('<span class="tag">Mirrored</span>');
  const price = priceText(listing.price);
  const acc = listing.account || {};
  el.innerHTML = `
    <img class="icon" src="${esc(item.icon)}" alt="" loading="lazy">
    <div>
      <div class="name">${esc(item.name || item.typeLine)}</div>
      ${item.name ? `<div class="base">${esc(item.typeLine)}</div>` : ''}
      ${props ? `<div class="props">${props}</div>` : ''}
      ${requirementsHtml(item)}
      <ul class="mods">${modList(item)}</ul>
      <div class="tags">${tags.join('')}</div>
    </div>
    <div class="side">
      <div class="price">${price}</div>
      <div class="muted">${esc(listing.price?.type || '')}</div>
      <div class="muted">${esc(acc.lastCharacterName || acc.name || '')}${acc.online ? ' <span class="online">● online</span>' : ''}</div>
      <div class="muted">Listed ${timeAgo(listing.indexed)}</div>
      <div class="item-actions">
        ${tradeLinkHtml}
        ${listing.whisper ? '<button type="button" class="whisper">Whisper</button>' : ''}
      </div>
    </div>`;
  whisperButton(el, listing);
  tradeLinkButton(el, { listing, item });
  return el;
}

// ------------------------------------------------------- trade site data
async function loadData() {
  const [leagues, filters, stats, items] = await Promise.all([
    api('/api/data/leagues'), api('/api/data/filters'), api('/api/data/stats'), api('/api/data/items'),
  ]);
  state.leagues = leagues.result.filter((l) => l.realm === 'poe2');
  state.filterGroups = filters.result;

  const filterOptions = (group, id) => filters.result.find((g) => g.id === group)?.filters.find((f) => f.id === id)?.option?.options || [];
  for (const o of filterOptions('trade_filters', 'price')) if (o.id) CURRENCY_LABEL[o.id] = o.text;
  const uniqueLabel = filterOptions('type_filters', 'rarity').find((o) => o.id === 'unique')?.text || 'Unique';

  for (const g of stats.result) {
    TYPE_LABEL[g.id] = g.label;
    for (const e of g.entries) {
      const s = { id: e.id, text: e.text, kind: e.type, hint: g.label, search: `${e.text} ${g.label}`.toLowerCase() };
      state.stats.push(s);
      state.statById.set(e.id, s);
    }
  }
  // pseudo stats first: usually what you want (total resistances etc.)
  state.stats.sort((a, b) => (a.kind === 'pseudo' ? 0 : 1) - (b.kind === 'pseudo' ? 0 : 1));

  const seen = new Set();
  for (const g of items.result) {
    for (const e of g.entries) {
      const text = e.name ? `${e.name} ${e.type}` : e.type;
      if (seen.has(text)) continue;
      seen.add(text);
      state.items.push({ text, name: e.name, type: e.type, kind: e.name ? 'unique' : '', hint: e.name ? uniqueLabel : g.label || g.id, search: text.toLowerCase() });
    }
  }
  state.ready = true;
}
