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
  { id: 'weight', text: 'Weighted Sum', tip: 'sum of the stat values × their weight must be in range' },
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
    <div class="srow${disabled ? ' off' : ''}${weight ? ' has-weight' : ''}" data-id="${esc(id)}">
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
  const box = el(`<div class="ac add-stat"><input placeholder="${esc(placeholder)}"><span class="caret" aria-hidden="true"></span><ul class="ac-list" hidden></ul></div>`);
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
    // Same layout as the site: search bar (item search + league + status),
    // then two columns: catalog filter groups on the left, Stat Filters on the right.
    this.root = el(`
      <div class="editor">
        <div class="searchbar">
          <div class="ac item-search-box"><input class="item-search" placeholder="Search Items..."><span class="caret" aria-hidden="true"></span><ul class="ac-list" hidden></ul></div>
          <div class="bar-slot"></div>
        </div>
        <div class="filters">
          <div class="col-left fgroups"></div>
          <div class="col-right stat-panel">
            <div class="panel-head">
              <input type="checkbox" class="stats-on" title="Enable/disable stat filters" checked>
              <span class="panel-title">Stat Filters</span>
              <button type="button" class="x clear-stats" title="Clear stat filters">×</button>
            </div>
            <div class="sgroups"></div>
            <div class="add-group-row">
              <select class="add-group"><option value="">+ Add Stat Group</option>${STAT_GROUP_TYPES.map((t) => `<option value="${t.id}">${t.text}</option>`).join('')}</select>
            </div>
          </div>
        </div>
      </div>`);
    this.searchInput = $('.item-search', this.root);
    autocomplete(this.searchInput, () => state.items, (m) => {
      this.picked = m ? { name: m.name, type: m.type } : null;
      this.onChange();
    });
    this.searchInput.addEventListener('change', () => this.onChange());
    $('.stats-on', this.root).onchange = (e) => $('.stat-panel', this.root).classList.toggle('off', !e.target.checked);
    $('.clear-stats', this.root).onclick = () => {
      $('.sgroups', this.root).innerHTML = '';
      this.addStatGroup({ type: 'and', filters: [] });
      this.onChange();
    };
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
    // like the site, the first "And" group has no header: just its rows and "+ Add Stat Filter"
    const first = !$('.sgroups', this.root).children.length;
    const box = el(`
      <div class="sgroup${g.disabled ? ' off' : ''}${first && g.type === 'and' ? ' base' : ''}">
        <div class="sg-head">
          <input type="checkbox" class="g-on" title="Enable/disable group" ${g.disabled ? '' : 'checked'}>
          <select class="g-type" title="${esc(STAT_GROUP_TYPES.find((t) => t.id === g.type)?.tip || '')}">${STAT_GROUP_TYPES.map((t) => `<option value="${t.id}" ${t.id === g.type ? 'selected' : ''}>${t.text}</option>`).join('')}</select>
          <input type="number" step="any" class="g-min" placeholder="min" value="${g.value?.min ?? ''}" ${range ? '' : 'hidden'}>
          <input type="number" step="any" class="g-max" placeholder="max" value="${g.value?.max ?? ''}" ${range ? '' : 'hidden'}>
          <button type="button" class="x" title="Remove group">×</button>
        </div>
        <div class="sg-rows"></div>
      </div>`);
    const rows = $('.sg-rows', box);
    const typeSel = $('.g-type', box);
    const addRow = (f) => rows.append(statRow(f, { weight: typeSel.value === 'weight', onChange: () => this.onChange() }));
    for (const f of g.filters || []) addRow(f);
    box.append(addStatInput('+ Add Stat Filter', (id) => { addRow({ id }); this.onChange(); }));
    typeSel.onchange = () => {
      const range = GROUP_HAS_RANGE.has(typeSel.value);
      $('.g-min', box).hidden = !range;
      $('.g-max', box).hidden = !range;
      typeSel.title = STAT_GROUP_TYPES.find((t) => t.id === typeSel.value)?.tip || '';
      // weight only exists in Weighted Sum: rebuild the rows with/without it
      const current = [...rows.children].map(readStatRow);
      rows.innerHTML = '';
      current.forEach(addRow);
    };
    $('.g-on', box).onchange = (e) => box.classList.toggle('off', !e.target.checked);
    $('.sg-head .x', box).onclick = () => { box.remove(); this.onChange(); };
    $('.sgroups', this.root).append(box);
    return box;
  }

  // ------------------------------------------ catalog filter groups
  // Like the site, the checkbox in a group header both opens the group and
  // turns its filters on; a closed group keeps its values but they don't apply.
  renderFilterGroups() {
    const wrap = $('.fgroups', this.root);
    for (const g of state.filterGroups) {
      if (g.id === 'status_filters') continue; // status is global, in the search bar
      const card = el(`
        <section class="fgroup${g.hidden ? ' collapsed' : ''}" data-group="${esc(g.id)}" data-default-open="${g.hidden ? '0' : '1'}">
          <header>
            <input type="checkbox" class="fg-on" title="Show and apply these filters" ${g.hidden ? '' : 'checked'}>
            <button type="button" class="fg-title">${esc(g.title || g.id)}</button>
            <span class="fg-count"></span>
          </header>
          <div class="fg-body"></div>
        </section>`);
      const body = $('.fg-body', card);
      for (const f of g.filters) {
        body.append(this.filterField(f));
        // "halfSpan" in the catalog: half width, with nothing beside it (e.g. Reload Time)
        if (f.halfSpan) body.append(el('<div class="ff-spacer"></div>'));
      }
      const setOpen = (open) => {
        card.classList.toggle('collapsed', !open);
        $('.fg-on', card).checked = open;
        this.onChange();
      };
      $('.fg-title', card).onclick = () => setOpen(card.classList.contains('collapsed'));
      $('.fg-on', card).onchange = (e) => setOpen(e.target.checked);
      wrap.append(card);
    }
  }

  // Each field is one row like on the site: the label block on the left and
  // the controls on the right (min/max boxes, a select, a text box, or a
  // select plus min/max as in Buyout Price). Half-width fields sit two per row.
  filterField(f) {
    const opts = f.option?.options;
    const kind = opts && f.minMax ? 'k-selmm' : opts ? 'k-sel' : f.input ? 'k-txt' : 'k-mm';
    const wide = f.fullSpan ? ' full' : '';
    // div, not label: a label would forward the list click to the field and reopen it
    const field = el(`<div class="ff ${kind}${wide}" data-id="${esc(f.id)}"><span class="ff-label" title="${esc(f.tip || f.text)}">${esc(f.text)}${f.tip ? ' <span class="tip">(?)</span>' : ''}</span></div>`);
    const box = field;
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

  // a closed group that still holds values shows how many, so they aren't forgotten
  updateCounts() {
    for (const card of this.root.querySelectorAll('.fgroup')) {
      const n = card.classList.contains('collapsed') ? [...card.querySelectorAll('.ff')].filter((f) => this.fieldValue(f)).length : 0;
      $('.fg-count', card).textContent = n ? `${n} set, not applied` : '';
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
      if (!$('.g-on', box).checked || !$('.stats-on', this.root).checked) g.disabled = true;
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
    $('.stats-on', this.root).checked = true;
    $('.stat-panel', this.root).classList.remove('off');
    for (const card of this.root.querySelectorAll('.fgroup')) {
      const data = q.filters?.[card.dataset.group];
      const hasValues = Boolean(data?.filters && Object.keys(data.filters).length);
      const open = hasValues ? !data.disabled : card.dataset.defaultOpen === '1';
      card.classList.toggle('collapsed', !open);
      $('.fg-on', card).checked = open;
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
