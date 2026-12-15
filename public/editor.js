'use strict';
// One item's editor, with the same structure as the site's search form:
//   1. item search bar (name or base type, with suggestions);
//   2. stat filters in groups (And, Not, If, Count, Weighted Sum), each group
//      with "+ Add Stat Filter";
//   3. filter groups from the site's catalog (Type, Equipment, Requirements,
//      Endgame, Miscellaneous, Trade), built from /api/trade2/data/filters.
// getQuery()/setQuery() use the same search JSON as the site, so an imported
// site link shows up here exactly as it does there.
// Uses the globals from app.js ($, esc, clean, state, autocomplete).

const STAT_GROUP_TYPES = [
  { id: 'and', text: 'And', tip: 'the item must have all of these' },
  { id: 'not', text: 'Not', tip: 'the item must have none of these' },
  { id: 'if', text: 'If', tip: 'if the item has the stat, it must be in range' },
  { id: 'count', text: 'Count', tip: 'the item must have at least N of these' },
  { id: 'weight', text: 'Weighted Sum', tip: 'sum of values × weight; requires being logged in' },
];
const GROUP_HAS_RANGE = new Set(['count', 'weight']);

const numOrNull = (v) => (v === '' || v == null ? null : Number(v));
const rangeOf = (minEl, maxEl) => {
  const r = {};
  if (minEl.value !== '') r.min = Number(minEl.value);
  if (maxEl.value !== '') r.max = Number(maxEl.value);
  return r;
};

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// Stat row: [enabled] text (type) [min] [max] ([weight]) [×]
function statRow({ id, value = {}, disabled = false }, { weight = false, onChange }) {
  const s = state.statById.get(id);
  const row = el(`
    <div class="srow${disabled ? ' off' : ''}" data-id="${esc(id)}">
      <input type="checkbox" class="s-on" title="Enable/disable" ${disabled ? '' : 'checked'}>
      <span class="s-text" title="${esc(id)}"><span class="badge k-${esc(s?.kind || id.split('.')[0])}">${esc(TYPE_LABEL[s?.kind] || s?.kind || id.split('.')[0])}</span>${esc(s ? s.text : id)}</span>
      <input type="number" step="any" class="s-min" placeholder="min" value="${value.min ?? ''}">
      <input type="number" step="any" class="s-max" placeholder="max" value="${value.max ?? ''}">
      ${weight ? `<input type="number" step="any" class="s-weight" placeholder="weight" value="${value.weight ?? ''}">` : ''}
      <button type="button" class="x" title="Remove">×</button>
    </div>`);
  $('.s-on', row).onchange = (e) => { row.classList.toggle('off', !e.target.checked); onChange?.(); };
  $('.x', row).onclick = () => { row.remove(); onChange?.(); };
  return row;
}

function readStatRow(row) {
  const f = { id: row.dataset.id };
  const v = rangeOf($('.s-min', row), $('.s-max', row));
  const w = $('.s-weight', row);
  if (w && w.value !== '') v.weight = Number(w.value);
  if (Object.keys(v).length) f.value = v;
  if (!$('.s-on', row).checked) f.disabled = true;
  return f;
}

// "+ Add Stat Filter" input (same component as the site)
function addStatInput(placeholder, onPick) {
  const box = el(`<div class="ac add-stat"><input placeholder="${esc(placeholder)}"><ul class="ac-list" hidden></ul></div>`);
  const input = $('input', box);
  autocomplete(input, () => state.stats, (m) => {
    if (!m) return;
    onPick(m.id);
    input.value = '';
    input.focus();
  });
  return box;
}

class ItemEditor {
  constructor({ onChange } = {}) {
    this.onChange = onChange || (() => {});
    this.picked = null; // { name, type } picked from the suggestions
    this.root = el(`
      <div class="editor">
        <div class="searchbar">
          <div class="ac grow"><input class="item-search" placeholder="Search Items..."><ul class="ac-list" hidden></ul></div>
          <button type="button" class="ghost clear-item">Clear</button>
        </div>
        <section class="stat-filters">
          <h3>Stat Filters</h3>
          <div class="sgroups"></div>
          <select class="add-group"><option value="">+ Add Stat Group</option>${STAT_GROUP_TYPES.map((t) => `<option value="${t.id}">${t.text}: ${t.tip}</option>`).join('')}</select>
        </section>
        <div class="fgroups"></div>
      </div>`);
    this.searchInput = $('.item-search', this.root);
    autocomplete(this.searchInput, () => state.items, (m) => {
      this.picked = m ? { name: m.name, type: m.type } : null;
      this.onChange();
    });
    this.searchInput.addEventListener('change', () => this.onChange());
    $('.clear-item', this.root).onclick = () => { this.setQuery({}); this.onChange(); };
    $('.add-group', this.root).onchange = (e) => {
      if (!e.target.value) return;
      this.addStatGroup({ type: e.target.value, filters: [] });
      e.target.value = '';
      this.onChange();
    };
    this.renderFilterGroups();
    this.addStatGroup({ type: 'and', filters: [] });
    this.root.addEventListener('input', () => this.onChange());
    this.root.addEventListener('change', () => this.onChange());
  }

  // ------------------------------------------------------- stat groups
  addStatGroup(g) {
    const range = GROUP_HAS_RANGE.has(g.type);
    const box = el(`
      <div class="sgroup${g.disabled ? ' off' : ''}">
        <div class="sg-head">
          <input type="checkbox" class="g-on" title="Enable/disable group" ${g.disabled ? '' : 'checked'}>
          <select class="g-type">${STAT_GROUP_TYPES.map((t) => `<option value="${t.id}" ${t.id === g.type ? 'selected' : ''}>${t.text}</option>`).join('')}</select>
          <span class="g-range" ${range ? '' : 'hidden'}>
            <input type="number" step="any" class="g-min" placeholder="min" value="${g.value?.min ?? ''}">
            <input type="number" step="any" class="g-max" placeholder="max" value="${g.value?.max ?? ''}">
          </span>
          <span class="g-tip muted"></span>
          <button type="button" class="x" title="Remove group">×</button>
        </div>
        <div class="sg-rows"></div>
      </div>`);
    const rows = $('.sg-rows', box);
    const typeSel = $('.g-type', box);
    const tip = () => ($('.g-tip', box).textContent = STAT_GROUP_TYPES.find((t) => t.id === typeSel.value)?.tip || '');
    const addRow = (f) => rows.append(statRow(f, { weight: typeSel.value === 'weight', onChange: () => this.onChange() }));
    for (const f of g.filters || []) addRow(f);
    box.append(addStatInput('+ Add Stat Filter', (id) => { addRow({ id }); this.onChange(); }));
    typeSel.onchange = () => {
      $('.g-range', box).hidden = !GROUP_HAS_RANGE.has(typeSel.value);
      // weight only exists in Weighted Sum: rebuild the rows with/without it
      const current = [...rows.children].map(readStatRow);
      rows.innerHTML = '';
      current.forEach(addRow);
      tip();
    };
    tip();
    $('.g-on', box).onchange = (e) => box.classList.toggle('off', !e.target.checked);
    $('.sg-head .x', box).onclick = () => { box.remove(); this.onChange(); };
    $('.sgroups', this.root).append(box);
    return box;
  }

  // ------------------------------------------ catalog filter groups
  renderFilterGroups() {
    const wrap = $('.fgroups', this.root);
    for (const g of state.filterGroups) {
      if (g.id === 'status_filters') continue; // status is global, shown at the top
      const card = el(`
        <section class="fgroup${g.hidden ? ' collapsed' : ''}" data-group="${esc(g.id)}">
          <header>
            <input type="checkbox" class="fg-on" title="Enable/disable group" checked>
            <button type="button" class="fg-title">${esc(g.title || g.id)}</button>
            <span class="fg-count muted"></span>
          </header>
          <div class="fg-body"></div>
        </section>`);
      const body = $('.fg-body', card);
      for (const f of g.filters) body.append(this.filterField(f));
      $('.fg-title', card).onclick = () => card.classList.toggle('collapsed');
      $('.fg-on', card).onchange = (e) => card.classList.toggle('off', !e.target.checked);
      wrap.append(card);
    }
  }

  filterField(f) {
    const opts = f.option?.options;
    const wide = f.fullSpan ? ' full' : '';
    // div, not label: a label would forward the list click to the field and reopen it
    const field = el(`<div class="ff${wide}" data-id="${esc(f.id)}" ${f.tip ? `title="${esc(f.tip)}"` : ''}><span class="ff-label">${esc(f.text)}</span><span class="ff-in"></span></div>`);
    const box = $('.ff-in', field);
    if (opts) {
      // the site's default is the option without an id (not always the first:
      // in Sale Type the first is "Any" and the default is "Buyout or Fixed Price")
      box.insertAdjacentHTML('beforeend', `<select class="f-opt">${opts.map((o) => `<option value="${o.id == null ? '' : esc(o.id)}"${o.id == null ? ' selected' : ''}>${esc(o.text)}</option>`).join('')}</select>`);
      searchSelect($('.f-opt', box));
    }
    if (f.input) box.insertAdjacentHTML('beforeend', `<input class="f-text" placeholder="${esc(f.input.placeholder || '')}">`);
    if (f.minMax) {
      box.insertAdjacentHTML('beforeend', '<input type="number" step="any" class="f-min" placeholder="min"><input type="number" step="any" class="f-max" placeholder="max">');
    }
    return field;
  }

  updateCounts() {
    for (const card of this.root.querySelectorAll('.fgroup')) {
      const n = [...card.querySelectorAll('.ff')].filter((f) => this.fieldValue(f)).length;
      $('.fg-count', card).textContent = n ? `${n} active` : '';
    }
  }

  fieldValue(field) {
    const v = {};
    const opt = $('.f-opt', field);
    const txt = $('.f-text', field);
    const min = $('.f-min', field);
    const max = $('.f-max', field);
    if (opt && opt.value !== '') v.option = opt.value;
    if (txt && txt.value.trim()) v.input = txt.value.trim();
    if (min && min.value !== '') v.min = Number(min.value);
    if (max && max.value !== '') v.max = Number(max.value);
    return Object.keys(v).length ? v : null;
  }

  // ----------------------------------------------------- search JSON
  getQuery() {
    const q = {};
    const text = this.searchInput.value.trim();
    if (this.picked) {
      if (this.picked.name) q.name = this.picked.name;
      if (this.picked.type) q.type = this.picked.type;
    } else if (text) {
      const hit = state.items.find((i) => i.text.toLowerCase() === text.toLowerCase());
      if (hit) {
        if (hit.name) q.name = hit.name;
        q.type = hit.type;
      } else q.term = text; // free text, like the site
    }
    q.stats = [...this.root.querySelectorAll('.sgroup')].map((box) => {
      const type = $('.g-type', box).value;
      const g = { type, filters: [...$('.sg-rows', box).children].map(readStatRow) };
      if (GROUP_HAS_RANGE.has(type)) {
        const r = rangeOf($('.g-min', box), $('.g-max', box));
        if (Object.keys(r).length) g.value = r;
      }
      if (!$('.g-on', box).checked) g.disabled = true;
      return g;
    });
    if (!q.stats.length) q.stats = [{ type: 'and', filters: [] }];
    q.filters = {};
    for (const card of this.root.querySelectorAll('.fgroup')) {
      const filters = {};
      for (const field of card.querySelectorAll('.ff')) {
        const v = this.fieldValue(field);
        if (v) filters[field.dataset.id] = v;
      }
      if (!Object.keys(filters).length) continue;
      q.filters[card.dataset.group] = { filters, ...(!$('.fg-on', card).checked && { disabled: true }) };
    }
    this.updateCounts();
    return q;
  }

  setQuery(q = {}) {
    this.picked = q.name || q.type ? { name: q.name, type: q.type } : null;
    this.searchInput.value = q.term || [q.name, q.type].filter(Boolean).join(' ');
    $('.sgroups', this.root).innerHTML = '';
    const groups = q.stats?.length ? q.stats : [{ type: 'and', filters: [] }];
    for (const g of groups) this.addStatGroup({ ...g, type: STAT_GROUP_TYPES.some((t) => t.id === g.type) ? g.type : 'and' });
    for (const card of this.root.querySelectorAll('.fgroup')) {
      const data = q.filters?.[card.dataset.group];
      $('.fg-on', card).checked = !data?.disabled;
      card.classList.toggle('off', Boolean(data?.disabled));
      for (const field of card.querySelectorAll('.ff')) {
        const v = data?.filters?.[field.dataset.id] || {};
        const opt = $('.f-opt', field);
        if (opt) setSelectValue(opt, v.option == null ? '' : String(v.option));
        const txt = $('.f-text', field);
        if (txt) txt.value = v.input ?? '';
        const min = $('.f-min', field);
        if (min) min.value = v.min ?? '';
        const max = $('.f-max', field);
        if (max) max.value = v.max ?? '';
      }
      if (data?.filters && Object.keys(data.filters).length) card.classList.remove('collapsed');
    }
    this.updateCounts();
  }

  // short tab name: the picked item, else the category, else nothing
  label() {
    if (this.picked) return this.picked.name || this.picked.type;
    const text = this.searchInput.value.trim();
    if (text) return text;
    const cat = this.root.querySelector('.ff[data-id="category"] .f-opt');
    if (cat && cat.value) return cat.selectedOptions[0].textContent;
    return null;
  }
}

window.ItemEditor = ItemEditor;
window.statRow = statRow;
window.readStatRow = readStatRow;
window.addStatInput = addStatInput;
