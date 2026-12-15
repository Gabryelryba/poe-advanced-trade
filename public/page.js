'use strict';
// Search page. Same flow as the site, with two additions:
//   - "+ Add Item": every item gets the full form (one tab per item);
//   - with 2+ items the "Total Stat Filters" show up.
// One item = regular search (result list, like the site).
// Two or more = combination search (/api/multi).
(() => {
  const LEGACY_STORE = 'searchPage.v2'; // where earlier versions saved the form
  const PAGE = 10;
  const editors = [];
  let active = 0;
  let single = null; // { id, league, ids, total, shown }

  // ------------------------------------------------------------ tabs
  function renderTabs() {
    const nav = $('#itemTabs');
    nav.innerHTML = '';
    editors.forEach((ed, i) => {
      const tab = document.createElement('div');
      tab.className = `item-tab${i === active ? ' active' : ''}`;
      tab.setAttribute('role', 'tab');
      tab.innerHTML = `<button type="button" class="tab-label">${esc(ed.label() || `Item ${i + 1}`)}</button>${
        editors.length > 1 ? '<button type="button" class="x" title="Remove this item">×</button>' : ''
      }`;
      $('.tab-label', tab).onclick = () => select(i);
      const x = $('.x', tab);
      if (x) x.onclick = () => removeItem(i);
      nav.append(tab);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'add-item';
    add.textContent = '+ Add Item';
    add.onclick = () => { addItem(); select(editors.length - 1); save(); };
    nav.append(add);
    $('#sumBox').hidden = editors.length < 2;
    $('#searchBtn').textContent = editors.length < 2 ? 'Search' : `Find Combinations (${editors.length} items)`;
  }

  // before removing an item, take the shared league/status out of its search bar
  const parkGlobals = () => $('#barGlobals').append($('.bar-league'), $('.bar-status'));

  function select(i) {
    active = i;
    editors.forEach((ed, j) => (ed.root.hidden = j !== i));
    // league and status are shared: they move into the visible item's search bar
    const slot = $('.bar-slot', editors[i].root);
    slot.append($('.bar-league'), $('.bar-status'));
    renderTabs();
  }

  function addItem(query) {
    const ed = new ItemEditor({ onChange: () => { renderTabsSoon(); saveSoon(); } });
    if (query) ed.setQuery(query);
    editors.push(ed);
    $('#editors').append(ed.root);
    return ed;
  }

  function removeItem(i) {
    parkGlobals();
    editors[i].root.remove();
    editors.splice(i, 1);
    select(Math.min(active, editors.length - 1));
    save();
  }

  let tabTimer;
  const renderTabsSoon = () => { clearTimeout(tabTimer); tabTimer = setTimeout(renderTabs, 150); };

  // ------------------------------------------------ total stat filters
  function addSumRow(f) {
    $('#sumRows').append(statRow(f, { onChange: saveSoon }));
  }

  function readSums() {
    return [...$('#sumRows').children].map(readStatRow).filter((f) => !f.disabled && f.value && (f.value.min != null || f.value.max != null))
      .map((f) => ({ id: f.id, min: f.value.min ?? null, max: f.value.max ?? null, text: state.statById.get(f.id)?.text }));
  }

  // ------------------------------------------------------- saved search
  // Only the form is saved (in the app's state file, through /api/state):
  // results are not, because prices and listings change. When you come back
  // logged in and a search was saved, it runs again (see rerunSavedSearch).
  let loaded = false; // don't save the empty default form over the saved one while starting
  function snapshot() {
    return {
      league: $('#league').value,
      status: $('#status').value,
      sort: $('#sort').value,
      items: editors.map((ed) => ed.getQuery()),
      sums: [...$('#sumRows').children].map(readStatRow),
      depth: $('#mDepth').value,
      budget: $('#mBudget').value,
      divRate: $('#mDivRate').value,
      active,
    };
  }
  function save() {
    if (!loaded) return;
    fetch('/api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ form: snapshot() }) }).catch(() => {});
  }
  let saveTimer;
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); };

  // a saved form only counts as a search if it filters something
  function hasSearch(s) {
    const itemSet = (q) => Boolean(q && (q.name || q.type || q.term
      || (q.stats || []).some((g) => (g.filters || []).length)
      || Object.values(q.filters || {}).some((g) => Object.keys(g.filters || {}).length)));
    return Boolean(s && ((s.items || []).some(itemSet) || (s.sums || []).length));
  }

  function restore(s) {
    parkGlobals();
    editors.splice(0).forEach((ed) => ed.root.remove());
    $('#sumRows').innerHTML = '';
    for (const q of s?.items?.length ? s.items : [null]) addItem(q);
    for (const f of s?.sums || []) addSumRow(f);
    if (s?.league && state.leagues.some((l) => l.id === s.league)) setSelectValue($('#league'), s.league);
    if (s?.status) setSelectValue($('#status'), s.status);
    if (s?.sort) $('#sort').value = s.sort;
    if (s?.depth) $('#mDepth').value = s.depth;
    $('#mBudget').value = s?.budget ?? '';
    $('#mDivRate').value = s?.divRate ?? '';
    select(Math.min(s?.active || 0, editors.length - 1));
  }

  // -------------------------------------------------------------- import
  async function doImport() {
    try {
      const r = await api('/api/import', { method: 'POST', body: { text: $('#importText').value } });
      if (r.league && state.leagues.some((l) => l.id === r.league)) setSelectValue($('#league'), r.league);
      if (r.query.status?.option) setSelectValue($('#status'), r.query.status.option);
      editors[active].setQuery(r.query);
      $('#importText').value = '';
      renderTabs();
      save();
      setSummary('muted', `Search imported into "${editors[active].label() || `Item ${active + 1}`}".`);
    } catch (err) {
      setSummary('error', err.message);
    }
  }

  // -------------------------------------------------------------- search
  const setSummary = (cls, html) => { const s = $('#summary'); s.className = cls; s.innerHTML = html; };
  const sortValue = () => { const [k, dir] = $('#sort').value.split(':'); return { [k]: dir }; };
  const withStatus = (q) => ({ ...q, status: { option: $('#status').value } });

  // ------------------------------------------- saved search from last time
  // Logged in with a saved search: say so, run it again and show fresh results.
  let rerunPending = false;
  function rerunSavedSearch() {
    if (!rerunPending || !loaded || document.body.dataset.session !== 'on') return;
    rerunPending = false;
    const note = $('#savedNotice');
    note.hidden = false;
    note.textContent = 'You have a saved search from your last session. Searching again with current listings…';
    search({ fromSaved: true });
  }

  async function search({ fromSaved = false } = {}) {
    if (!fromSaved) $('#savedNotice').hidden = true;
    save();
    $('#list').innerHTML = '';
    $('#more').hidden = true;
    const btn = $('#searchBtn');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Searching…';
    try {
      if (editors.length < 2) await searchSingle();
      else await searchMulti();
      if (fromSaved) $('#savedNotice').textContent = 'This is your saved search from your last session, with current listings.';
    } catch (err) {
      setSummary('error', esc(err.message));
      if (fromSaved) $('#savedNotice').textContent = 'You have a saved search from your last session, but it could not run now. Press Search to try again.';
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  // one item: same as the site
  async function searchSingle() {
    setSummary('progress', 'Searching…');
    const league = $('#league').value;
    const r = await api('/api/search', { method: 'POST', body: { league, query: withStatus(editors[0].getQuery()), sort: sortValue() } });
    single = { id: r.id, league, ids: r.result || [], total: r.total || 0, shown: 0, entries: [] };
    if (!single.ids.length) return setSummary('muted', 'No results found.');
    await loadMore();
  }

  async function loadMore() {
    const s = single;
    const batch = s.ids.slice(s.shown, s.shown + PAGE);
    if (!batch.length) return;
    $('#more').disabled = true;
    try {
      const r = await api(`/api/fetch?ids=${batch.join(',')}&query=${encodeURIComponent(s.id)}`);
      for (const entry of r.result || []) {
        if (!entry) continue;
        s.entries.push(entry);
        $('#list').append(renderItem(entry));
      }
      s.shown += batch.length;
    } finally {
      $('#more').disabled = false;
    }
    singleSummary();
  }

  function singleSummary() {
    const s = single;
    const siteUrl = `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(s.league)}/${s.id}`;
    setSummary('muted', `Showing ${s.shown} of ${s.ids.length} results (${s.total} matched) · <a href="${siteUrl}" target="_blank" rel="noopener">Open on pathofexile.com</a>`);
    $('#more').hidden = s.shown >= s.ids.length;
  }

  // several items: combinations
  async function searchMulti() {
    const totals = readSums();
    const divRate = $('#mDivRate').value;
    const payload = {
      league: $('#league').value,
      status: $('#status').value,
      depth: $('#mDepth').value,
      budget: $('#mBudget').value === '' ? null : Number($('#mBudget').value),
      rates: divRate ? { divine: Number(divRate) } : {},
      slots: editors.map((ed, i) => ({ label: ed.label() || `Item ${i + 1}`, query: ed.getQuery() })),
      totals,
    };
    setSummary('progress', 'Starting…');
    const res = await fetch('/api/multi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      if (res.status === 401 && json.loginRequired) document.dispatchEvent(new Event('login-required'));
      throw new Error(json.error?.message || `Error ${res.status}`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'progress') setSummary('progress', esc(msg.msg));
        else if (msg.type === 'error') throw new Error(msg.message);
        else if (msg.type === 'result') renderCombos(msg, payload);
      }
    }
  }

  // ------------------------------------------------ combination results
  const shortName = (t) => {
    const s = state.statById.get(t.id);
    const base = clean(s?.text || t.text || t.id).replace(/^[+#%\s]+/, '').replace(/^total (to )?/i, '').replace(/#%?\s*/g, '').trim();
    return base.charAt(0).toUpperCase() + base.slice(1);
  };
  const fmt = (x) => (Math.abs(x) >= 100 ? Math.round(x).toString() : (Math.round(x * 10) / 10).toString());
  const kindOf = (id) => id.split('.')[0];

  function renderCombos(r, payload) {
    const list = $('#list');
    const rateTxt = r.rates.divine ? ` · 1 ${esc(currencyName('divine'))} ≈ ${fmt(r.rates.divine)} ${esc(currencyName('exalted'))}` : '';
    setSummary('muted',
      `${r.combos.length ? `${r.combos.length} cheapest combination${r.combos.length === 1 ? '' : 's'}` : 'No combination meets the totals'}` +
      ` · ${r.counters.searches} searches and ${r.counters.fetches} item fetches on the site${rateTxt}<br>` +
      r.slots.map((s) => `<span class="chip">${esc(s.label)}: ${s.candidates} candidates <span class="muted">(${s.found} matched)</span></span>`).join(' '));
    for (const w of r.warnings) list.insertAdjacentHTML('beforeend', `<div class="warn">${esc(w)}</div>`);
    if (!r.combos.length) {
      list.insertAdjacentHTML('beforeend', `<div class="warn">No combination of the candidates found reaches every minimum.${
        r.closest.length ? ' Below are the closest ones (what is missing is in red).' : ''
      } Try the Deep depth or loosen some item filters.</div>`);
    }
    (r.combos.length ? r.combos : r.closest).forEach((c, i) => list.append(renderCombo(c, i, r, payload)));
  }

  function renderCombo(c, idx, r, payload) {
    const el = document.createElement('article');
    el.className = 'combo';
    const div = r.rates.divine ? ` <span class="muted">≈ ${fmt(c.price / r.rates.divine)}× ${esc(currencyName('divine'))}</span>` : '';
    const sums = r.totals.map((t, i) => {
      const v = c.sums[i];
      const ok = (t.min == null || v >= t.min - 1e-9) && (t.max == null || v <= t.max + 1e-9);
      const goal = [t.min != null ? fmt(t.min) : '', t.max != null ? `max ${fmt(t.max)}` : ''].filter(Boolean).join(' / ');
      return `<span class="sum ${ok ? 'ok' : 'bad'}" title="${esc(clean(state.statById.get(t.id)?.text || t.id))}"><span class="k-${esc(kindOf(t.id))}">${esc(TYPE_LABEL[kindOf(t.id)] || kindOf(t.id))}</span> ${esc(shortName(t))} <b>${fmt(v)}</b> / ${goal}</span>`;
    }).join('');
    el.innerHTML = `
      <header><span class="rank">#${idx + 1}</span><span class="price">${fmt(c.price)}× ${esc(currencyName('exalted'))}</span>${div}</header>
      ${sums ? `<div class="sums">${sums}</div>` : ''}
      <div class="combo-items"></div>`;
    for (const pick of c.items) {
      const data = r.items[pick.id];
      if (data) $('.combo-items', el).append(renderPick(data, payload.slots[pick.slot].label, r));
    }
    return el;
  }

  function renderPick({ listing, item, vals }, slotLabel, r) {
    const el = document.createElement('div');
    el.className = `pick ${item.rarity || ''}`;
    const contrib = r.totals.map((t, i) => (vals[i] ? `<span class="chip">${esc(shortName(t))} ${vals[i] > 0 ? '+' : ''}${fmt(vals[i])}</span>` : '')).join('');
    const props = (item.properties || [])
      .filter((p) => p.values?.length && /Armour|Evasion|Energy Shield/.test(p.name))
      .map((p) => `${esc(clean(p.name))} <b>${esc(p.values.map((v) => v[0]).join(', '))}</b>`).join(' · ');
    const price = listing.price ? priceText(listing.price) : '';
    el.innerHTML = `
      <div class="pick-head">
        <img src="${esc(item.icon)}" alt="" loading="lazy">
        <div>
          <div class="slot-label">${esc(slotLabel)}</div>
          <div class="name">${esc(item.name || item.typeLine)}</div>
          ${item.name ? `<div class="base">${esc(item.typeLine)}</div>` : ''}
        </div>
        <div class="pick-price">${price}</div>
      </div>
      ${props ? `<div class="props">${props}</div>` : ''}
      <div class="contrib">${contrib || '<span class="muted">adds nothing to the total stat filters</span>'}</div>
      <details><summary>Mods and requirements</summary>${requirementsHtml(item)}<ul class="mods">${modList(item)}</ul></details>
      <div class="pick-foot">
        <span class="muted">${esc(listing.account?.lastCharacterName || listing.account?.name || '')} · Listed ${timeAgo(listing.indexed)}</span>
        <span class="item-actions">
          ${tradeLinkHtml}
          ${listing.whisper ? '<button type="button" class="whisper">Whisper</button>' : ''}
        </span>
      </div>`;
    whisperButton(el, listing);
    tradeLinkButton(el, { listing, item });
    return el;
  }

  // ------------------------------------------------------ saved searches
  // Searches saved with a title (on this computer, through /api/saved).
  // Loading one fills the form; it runs only when you press Search.
  let loadedTitle = ''; // title of the saved search last loaded, offered again when saving

  const savedMsg = (cls, text) => { const m = $('#savedMsg'); m.className = cls; m.textContent = text; };

  // default title: the item names of the current search ("Gloves + Belt + Body Armour")
  const suggestTitle = () => loadedTitle || editors.map((ed, i) => ed.label() || `Item ${i + 1}`).join(' + ');

  function savedSummary(form) {
    const items = (form.items || []).length;
    const totals = (form.sums || []).length;
    return `${items} item${items === 1 ? '' : 's'}${totals ? ` · ${totals} total stat filter${totals === 1 ? '' : 's'}` : ''}${form.league ? ` · ${form.league}` : ''}`;
  }

  async function renderSavedList() {
    const list = $('#savedList');
    let searches = [];
    try { searches = (await api('/api/saved')).searches; } catch (err) { savedMsg('error', err.message); }
    list.innerHTML = searches.length ? '' : '<li class="empty">No saved searches yet.</li>';
    for (const s of searches) {
      const li = document.createElement('li');
      const when = new Date(s.updatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      li.innerHTML = `
        <div class="saved-info">
          <div class="saved-title">${esc(s.title)}</div>
          <div class="muted">${esc(savedSummary(s.form))} · saved ${esc(when)}</div>
        </div>
        <button type="button" class="ghost load">Load</button>
        <button type="button" class="ghost del">Delete</button>`;
      $('.load', li).onclick = () => loadSaved(s);
      // delete asks once more on the same button, without a pop-up
      $('.del', li).onclick = async (e) => {
        const b = e.currentTarget;
        if (!b.classList.contains('confirm')) {
          b.classList.add('confirm');
          b.textContent = 'Confirm delete';
          setTimeout(() => { b.classList.remove('confirm'); b.textContent = 'Delete'; }, 4000);
          return;
        }
        try {
          await api(`/api/saved/${s.id}`, { method: 'DELETE' });
          if (loadedTitle === s.title) loadedTitle = '';
          savedMsg('muted', `Deleted "${s.title}".`);
        } catch (err) {
          savedMsg('error', err.message);
        }
        renderSavedList();
      };
      list.append(li);
    }
  }

  function loadSaved(s) {
    restore(s.form);
    save(); // it also becomes the last search, so it comes back on the next start
    loadedTitle = s.title;
    $('#savedDlg').close();
    $('#savedNotice').hidden = true;
    $('#list').innerHTML = '';
    $('#more').hidden = true;
    setSummary('muted', `Loaded "${esc(s.title)}". Press ${esc($('#searchBtn').textContent)} to run it.`);
  }

  async function saveCurrent() {
    const title = $('#saveTitle').value.trim();
    if (!title) { savedMsg('error', 'Give the search a title.'); $('#saveTitle').focus(); return; }
    try {
      const r = await api('/api/saved', { method: 'POST', body: { title, form: snapshot() } });
      loadedTitle = r.title;
      savedMsg('ok', r.updated ? `Updated "${r.title}".` : `Saved "${r.title}".`);
      renderSavedList();
    } catch (err) {
      savedMsg('error', err.message);
    }
  }

  $('#savedBtn').onclick = () => {
    savedMsg('', '');
    $('#saveTitle').value = suggestTitle();
    $('#savedDlg').showModal();
    $('#saveTitle').select();
    renderSavedList();
  };
  $('#saveSearchBtn').onclick = saveCurrent;
  $('#saveTitle').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveCurrent(); } });

  // ---------------------------------------------------------------- init
  async function init() {
    setSummary('muted', 'Loading trade data…');
    try {
      await loadData();
    } catch (err) {
      return setSummary('error', `Failed to load trade data: ${esc(err.message)}`);
    }
    fillSelect($('#league'), state.leagues);
    $('#league').onchange = saveSoon;
    searchSelect($('#league'));

    const statusOpts = state.filterGroups.find((g) => g.id === 'status_filters')?.filters[0]?.option?.options || [];
    fillSelect($('#status'), statusOpts);
    $('#status').value = 'securable';
    searchSelect($('#status'));

    $('#sumAdd').append(addStatInput('+ Add Total Stat Filter', (id) => { addSumRow({ id }); saveSoon(); }));

    let saved = null;
    try { saved = (await api('/api/state')).form || null; } catch {}
    // earlier versions kept the form in the page's own storage: move it to the state file once
    if (!saved) {
      try { saved = JSON.parse(localStorage.getItem(LEGACY_STORE)); } catch {}
      if (saved && !saved.league) saved.league = localStorage.getItem('league');
    }
    for (const k of [LEGACY_STORE, 'searchPage.results', 'league']) localStorage.removeItem(k);
    restore(saved);
    loaded = true;
    save();
    setSummary('muted', 'Build the search and press Search. To combine items, use “+ Add Item”.');
    rerunPending = hasSearch(saved);
    rerunSavedSearch();
  }

  // the login screen went away (logged in now, or already logged in at start)
  document.addEventListener('session-changed', rerunSavedSearch);

  $('#searchBtn').onclick = () => search();
  $('#more').onclick = () => loadMore().catch((err) => setSummary('error', esc(err.message)));
  $('#importBtn').onclick = doImport;
  $('#importText').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doImport(); } });
  // Clear: like the site, empties the form of the item being edited
  $('#clearItem').onclick = () => {
    editors[active].setQuery({});
    renderTabs();
    save();
  };
  // Hide/Show Filters: like the site, leaves only the search bar
  $('#toggleFilters').onclick = () => {
    const hidden = document.body.classList.toggle('filters-hidden');
    $('#toggleFilters').innerHTML = hidden ? 'Show Filters <span class="chev">▼</span>' : 'Hide Filters <span class="chev">▲</span>';
  };
  for (const id of ['status', 'sort', 'mDepth', 'mBudget', 'mDivRate']) $('#' + id).addEventListener('change', saveSoon);
  $('#sumBox').addEventListener('input', saveSoon);
  $('#sumBox').addEventListener('change', saveSoon);
  init();
})();
