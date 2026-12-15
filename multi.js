// Multi-item search: a set of slots with their own requirements plus
// total requirements (e.g. 36 Dexterity across the 3 items).
//
// The trade site only searches one item at a time, so:
//   1. for each slot, fetch cheap candidates that meet the slot and give
//      at least one of the total stats ("count" group);
//   2. if no combination meets the totals, search again sorted by the
//      missing stats (the items that give the most of them);
//   3. convert prices to Exalted Orbs with the site's own currency exchange;
//   4. combine the candidates (one per slot) and return the cheapest
//      combinations that meet the totals.
// "pseudo" stats come computed by the trade site itself (the fetch pseudos[]
// parameter); explicit/implicit stats are summed mod by mod via their hash.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEPTH = {
  fast: { pool: 20, plainPool: 0, statPool: 0, maxStats: 0 },
  normal: { pool: 30, plainPool: 0, statPool: 10, maxStats: 3 },
  deep: { pool: 50, plainPool: 10, statPool: 20, maxStats: 5 },
};
const RATE_TTL_MS = 30 * 60 * 1000;
const NODE_LIMIT = 3_000_000;
const rateCache = new Map(); // "league|currency" -> { at, rate } (rate = exalted per unit)

const MOD_KEYS = ['implicitMods', 'explicitMods', 'craftedMods', 'fracturedMods', 'enchantMods', 'runeMods', 'desecratedMods', 'pseudoMods'];

const cleanText = (s) => String(s ?? '').replace(/\[([^\]|]+)\|([^\]]+)\]/g, '$2').replace(/\[([^\]]+)\]/g, '$1');

// Numeric value of a mod: the average of its numbers ("Adds 5 to 10" -> 7.5);
// unsigned "reduced"/"less" becomes negative.
function modNumber(desc) {
  const s = cleanText(desc);
  const nums = (s.match(/[+-]?\d+(?:\.\d+)?/g) || []).map(Number);
  if (!nums.length) return 1; // mods without a number ("Has Onslaught") count as 1
  let v = nums.reduce((a, b) => a + b, 0) / nums.length;
  if (v > 0 && /\b(reduced|less)\b/i.test(s) && !/[+-]\d/.test(s)) v = -v;
  return v;
}

function statValue(item, id) {
  const hash = `stat.${id}`;
  let v = 0;
  for (const key of MOD_KEYS) {
    for (const m of item[key] || []) {
      if (m && typeof m === 'object' && m.hash === hash) v += modNumber(m.description);
    }
  }
  return Math.round(v * 100) / 100;
}

const range = (s) => {
  const r = {};
  if (s.min != null && s.min !== '') r.min = Number(s.min);
  if (s.max != null && s.max !== '') r.max = Number(s.max);
  return Object.keys(r).length ? r : null;
};

const median = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
};

// Each item arrives with the full query in the site's format (the same JSON
// the site's form builds). Here we only add what the totals need:
// the global status, a "count" group with the total stats, a required stat
// (when looking for the items that give the most of it) and the price currency.
function buildSlotQuery(query, { status = 'securable', totalIds = [], count = true, requireStat = null } = {}) {
  const q = structuredClone(query || {});
  q.status = { option: status };
  const stats = Array.isArray(q.stats) ? q.stats.filter((g) => g && (g.filters?.length || g.type !== 'and')) : [];
  if (requireStat) stats.push({ type: 'and', filters: [{ id: requireStat }] });
  if (count && totalIds.length) stats.push({ type: 'count', filters: totalIds.map((id) => ({ id })), value: { min: 1 } });
  q.stats = stats.length ? stats : [{ type: 'and', filters: [] }];
  q.filters = q.filters && typeof q.filters === 'object' ? q.filters : {};
  // Price: with no currency chosen (or "Exalted Orb Equivalent"), ask only for
  // Exalted or Divine Orbs; then a single exchange rate (divine -> exalted) is enough.
  let trade = q.filters.trade_filters;
  if (!trade || trade.disabled) trade = { filters: {} };
  trade.filters = { ...(trade.filters || {}) };
  const price = { ...(trade.filters.price || {}) };
  if (price.option == null || price.option === '') price.option = 'exalted_divine';
  trade.filters.price = price;
  q.filters.trade_filters = trade;
  return q;
}

function readRateFile(cacheDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(cacheDir, 'rates.json'), 'utf8'));
  } catch {
    return {};
  }
}

function writeRate(cacheDir, key, rate) {
  try {
    const all = readRateFile(cacheDir);
    all[key] = { at: Date.now(), rate };
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'rates.json'), JSON.stringify(all));
  } catch {}
}

async function multiSearch(body, { upstream, realm, emit, cacheDir, loggedIn = false }) {
  const { league, status = 'securable', slots = [], totals = [], depth = 'normal', budget = null, rates: overrides = {} } = body || {};
  if (!league) throw new Error('League is required.');
  if (!slots.length) throw new Error('Add at least one item.');
  if (slots.length > 10) throw new Error('At most 10 items.');
  const cfg = DEPTH[depth] || DEPTH.normal;
  const totalsList = totals.filter((t) => t.id && range(t));
  const totalIds = [...new Set(totalsList.map((t) => t.id))];
  const pseudoIds = totalIds.filter((id) => id.startsWith('pseudo.'));
  const warnings = [];
  const counters = { searches: 0, fetches: 0 };
  const progress = (msg) => emit({ type: 'progress', msg });
  const onWait = (ms, kind) => {
    const what = { search: 'search', fetch: 'item fetch', exchange: 'currency exchange' }[kind] || kind;
    progress(`Waiting ${Math.ceil(ms / 1000)}s for the site's ${what} rate limit…`);
  };
  const labelOf = (i) => slots[i].label || `Item ${i + 1}`;

  // -------------------------------------------------------------- queries
  const slotQuery = (slot, opts) => buildSlotQuery(slot.query, { status, totalIds, ...opts });

  async function search(query, sort, what) {
    progress(`Searching ${what}…`);
    counters.searches++;
    const { status: code, json } = await upstream('search', `/api/trade2/search/${realm}/${encodeURIComponent(league)}`, {
      method: 'POST',
      body: { query, sort },
      onWait,
    });
    return { code, json };
  }

  async function fetchInto(pool, json, n, what) {
    const ids = (json.result || []).filter((id) => !pool.has(id)).slice(0, n);
    for (let i = 0; i < ids.length; i += 10) {
      const batch = ids.slice(i, i + 10);
      const qs = new URLSearchParams({ query: json.id, realm });
      for (const p of pseudoIds) qs.append('pseudos[]', p);
      progress(`Fetching ${what} (${Math.min(i + 10, ids.length)}/${ids.length})…`);
      counters.fetches++;
      const { status: code, json: f } = await upstream('fetch', `/api/trade2/fetch/${batch.join(',')}?${qs}`, { onWait });
      if (code !== 200) throw new Error(`Fetching ${what}: ${f?.error?.message || `error ${code}`}`);
      for (const e of f.result || []) if (e) pool.set(e.id, e);
    }
  }

  // ----------------------------------------------------- phase 1: cheapest
  const pools = slots.map(() => new Map());
  const searchInfo = slots.map(() => ({ total: 0 }));
  for (let i = 0; i < slots.length; i++) {
    let { code, json } = await search(slotQuery(slots[i]), { price: 'asc' }, `${labelOf(i)} (cheapest)`);
    if (code === 400 && json?.error?.code === 2 && totalIds.length) {
      warnings.push(`${labelOf(i)}: the site found the query too complex with the total stat filters; searched with the item's own filters only.`);
      ({ code, json } = await search(slotQuery(slots[i], { count: false }), { price: 'asc' }, `${labelOf(i)} (without total stat filters)`));
    }
    if (code !== 200) throw new Error(`${labelOf(i)}: ${json?.error?.message || `error ${code}`}`);
    searchInfo[i].total = json.total || 0;
    await fetchInto(pools[i], json, cfg.pool, labelOf(i));

    if (cfg.plainPool && totalIds.length) {
      const r = await search(slotQuery(slots[i], { count: false }), { price: 'asc' }, `${labelOf(i)} (cheapest, ignoring totals)`);
      if (r.code === 200) await fetchInto(pools[i], r.json, cfg.plainPool, labelOf(i));
    }
  }

  // --------------------------- phase 1b (logged in): weighted sum ranking
  // Logged in, the site accepts the "weight" group: it ranks items by the sum
  // of the requested stats, each weighted by 1/minimum (so 50% fire and 36
  // dexterity weigh the same when they meet their target). One search per slot.
  let weightedDone = false;
  const weighted = totalsList.filter((t) => t.min != null && t.min !== '' && Number(t.min) > 0);
  if (loggedIn && weighted.length) {
    weightedDone = true;
    for (let i = 0; i < slots.length; i++) {
      const q = slotQuery(slots[i], { count: false });
      q.stats.push({
        type: 'weight',
        filters: weighted.map((t) => ({ id: t.id, value: { weight: Math.round((100 / Number(t.min)) * 1000) / 1000 } })),
        value: { min: 1 },
      });
      const { code, json } = await search(q, { [`statgroup.${q.stats.length - 1}`]: 'desc' }, `${labelOf(i)} (highest weighted sum)`);
      if (code === 200) {
        await fetchInto(pools[i], json, Math.max(cfg.statPool * 2, 20), labelOf(i));
      } else {
        weightedDone = false;
        warnings.push(`${labelOf(i)}: the weighted sum search failed (${json?.error?.message || `error ${code}`}); used per-stat searches instead.`);
        break;
      }
    }
  }

  // ---------------------------------------------------- currency exchange
  const rates = { exalted: 1 };
  const rateTried = new Set();
  async function ensureRates() {
    for (const pool of pools) {
      for (const e of pool.values()) {
        const cur = e.listing?.price?.currency;
        if (!cur || rates[cur] || rateTried.has(cur)) continue;
        rateTried.add(cur);
        const o = Number(overrides[cur]);
        if (o > 0) { rates[cur] = o; continue; }
        const r = await rateOf(cur);
        if (r) rates[cur] = r;
        else warnings.push(`No exchange rate for ${cur}: items priced in it were left out.`);
      }
    }
  }

  // ------------------------------------------------------------ combining
  const targets = totalsList.map((t) => ({ min: t.min === '' || t.min == null ? null : Number(t.min), max: t.max === '' || t.max == null ? null : Number(t.max) }));
  const budgetN = budget === '' || budget == null ? null : Number(budget);
  function solve() {
    progress('Combining items…');
    const cands = pools.map((pool, slot) => {
      const out = [];
      for (const e of pool.values()) {
        const p = e.listing?.price;
        if (!p || !rates[p.currency]) continue;
        out.push({ id: e.id, slot, price: p.amount * rates[p.currency], vals: totalsList.map((t) => statValue(e.item, t.id)) });
      }
      return out;
    });
    const r = optimize(cands, targets, { top: 10, budget: budgetN });
    const closest = !r.combos.length && cands.every((c) => c.length) ? nearest(cands, targets, 5) : [];
    return { cands, ...r, closest };
  }

  await ensureRates();
  let sol = solve();

  // ------------------ phase 2: nothing meets the totals -> search what's missing
  // Look at the closest combination and, for every stat that stayed below its
  // target (the one missing the most first), search each slot for the items
  // that give the most of that stat.
  if (!sol.combos.length && cfg.statPool && totalsList.length) {
    const ref = sol.closest[0];
    const short = totalsList
      .map((t, i) => {
        const min = targets[i].min;
        if (!min) return { t, gap: 0 };
        return { t, gap: ref ? Math.max(0, min - ref.sums[i]) / min : 1 };
      })
      .filter((x) => x.gap > 0)
      .sort((a, b) => b.gap - a.gap)
      .slice(0, cfg.maxStats);
    for (const { t } of short) {
      for (let i = 0; i < slots.length; i++) {
        const { code, json } = await search(
          slotQuery(slots[i], { count: false, requireStat: t.id }),
          { [`stat.${t.id}`]: 'desc' },
          `${labelOf(i)} with the most "${t.text || t.id}"`,
        );
        if (code === 200 && json.result?.length) await fetchInto(pools[i], json, cfg.statPool, labelOf(i));
        else if (code !== 200) warnings.push(`${labelOf(i)}: ${json?.error?.message || `error ${code}`}`);
      }
    }
    if (short.length) {
      await ensureRates();
      sol = solve();
    }
  }

  // Exchange rate from the site's own currency exchange. The site rate limits
  // that route heavily, so: 30 min cache, at most a 20s wait and, when
  // blocked, the last rate saved on disk.
  async function rateOf(cur) {
    const key = `${league}|${cur}`;
    const hit = rateCache.get(key) || readRateFile(cacheDir)[key];
    if (hit && Date.now() - hit.at < RATE_TTL_MS) return hit.rate;
    progress(`Checking the ${cur} exchange rate…`);
    const url = `/api/trade2/exchange/${realm}/${encodeURIComponent(league)}`;
    let blocked = false;
    const ask = async (have, want) => {
      try {
        const { status: code, json } = await upstream('exchange', url, {
          method: 'POST',
          body: { query: { status: { option: 'online' }, have: [have], want: [want] }, sort: { have: 'asc' }, engine: 'new' },
          onWait,
          maxWait: 20_000,
        });
        if (code === 429) blocked = true;
        if (code !== 200) return [];
        return Object.values(json.result || {}).flatMap((r) => r.listing?.offers || []).slice(0, 15);
      } catch (err) {
        if (err.code !== 'RATE_WAIT') throw err;
        blocked = true;
        return [];
      }
    };
    // paying exalted to receive the currency: exalted per unit
    let ratios = (await ask('exalted', cur))
      .filter((o) => o.exchange?.currency === 'exalted' && o.item?.currency === cur && o.item.amount > 0)
      .map((o) => o.exchange.amount / o.item.amount);
    if (!ratios.length && !blocked) {
      ratios = (await ask(cur, 'exalted'))
        .filter((o) => o.exchange?.currency === cur && o.item?.currency === 'exalted' && o.exchange.amount > 0)
        .map((o) => o.item.amount / o.exchange.amount);
    }
    const rate = median(ratios);
    if (rate) {
      rateCache.set(key, { at: Date.now(), rate });
      writeRate(cacheDir, key, rate);
      return rate;
    }
    if (hit) {
      const hours = Math.round((Date.now() - hit.at) / 36e5);
      warnings.push(`The ${cur} exchange rate is unavailable right now${blocked ? ' (rate limited by the site)' : ''}; used the last saved rate (${Math.round(hit.rate * 10) / 10} exalted, from ${hours}h ago).`);
      return hit.rate;
    }
    if (blocked) warnings.push(`The site rate limited the currency exchange. Fill in "1 Divine Orb = ? Exalted Orb" to include items priced in ${cur}.`);
    return null;
  }

  const { cands, combos, truncated, closest } = sol;
  if (truncated) warnings.push('Too many possible combinations: stopped before testing them all. Narrow the item filters for an exact result.');

  // only the items that appear in combinations are sent to the browser
  const items = {};
  const byId = new Map();
  pools.forEach((pool) => pool.forEach((e, id) => byId.set(id, e)));
  for (const c of [...combos, ...closest]) {
    for (const pick of c.items) {
      const e = byId.get(pick.id);
      if (e) items[pick.id] = { listing: e.listing, item: e.item, vals: totalsList.map((t) => statValue(e.item, t.id)) };
    }
  }

  return {
    combos,
    closest,
    items,
    rates,
    warnings,
    totals: totalsList,
    slots: slots.map((s, i) => ({ label: labelOf(i), found: searchInfo[i].total, candidates: cands[i].length })),
    counters,
  };
}

// ---------------------------------------------------------- optimization
// Depth-first search, slot by slot, with two prunings:
//  - price: if what was spent + the cheapest possible remaining slots
//    exceeds the 10th best combination (or the budget), drop the branch;
//  - totals: if even the best of every remaining slot can't meet a stat,
//    drop the branch.
function optimize(cands, targets, { top, budget }) {
  const n = cands.length;
  const T = targets.length;
  if (cands.some((c) => !c.length)) return { combos: [], truncated: false };
  const order = cands.map((_, i) => i).sort((a, b) => cands[a].length - cands[b].length);
  const lists = order.map((i) => [...cands[i]].sort((a, b) => a.price - b.price));

  const sufMax = Array.from({ length: n + 1 }, () => new Array(T).fill(0));
  const sufMin = new Array(n + 1).fill(0);
  for (let k = n - 1; k >= 0; k--) {
    sufMin[k] = sufMin[k + 1] + lists[k][0].price;
    for (let t = 0; t < T; t++) sufMax[k][t] = sufMax[k + 1][t] + Math.max(...lists[k].map((c) => c.vals[t]));
  }

  const best = [];
  const seen = new Set();
  const cur = new Array(T).fill(0);
  const chosen = [];
  const used = new Set();
  let nodes = 0;
  let truncated = false;
  const worst = () => (best.length >= top ? best[best.length - 1].price : Infinity);

  function dfs(k, price) {
    if (++nodes > NODE_LIMIT) { truncated = true; return; }
    if (budget != null && price + sufMin[k] > budget + 1e-9) return;
    if (price + sufMin[k] >= worst()) return;
    for (let t = 0; t < T; t++) if (targets[t].min != null && cur[t] + sufMax[k][t] < targets[t].min - 1e-9) return;
    if (k === n) {
      for (let t = 0; t < T; t++) if (targets[t].max != null && cur[t] > targets[t].max + 1e-9) return;
      const key = chosen.map((c) => c.id).sort().join(',');
      if (seen.has(key)) return;
      seen.add(key);
      best.push({ price, sums: [...cur], items: chosen.map((c) => ({ slot: c.slot, id: c.id, price: c.price })).sort((a, b) => a.slot - b.slot) });
      best.sort((a, b) => a.price - b.price);
      if (best.length > top) best.pop();
      return;
    }
    for (const c of lists[k]) {
      if (price + c.price + sufMin[k + 1] >= worst()) break;
      if (used.has(c.id)) continue;
      for (let t = 0; t < T; t++) cur[t] += c.vals[t];
      used.add(c.id);
      chosen.push(c);
      dfs(k + 1, price + c.price);
      chosen.pop();
      used.delete(c.id);
      for (let t = 0; t < T; t++) cur[t] -= c.vals[t];
      if (truncated) return;
    }
  }
  dfs(0, 0);
  for (const b of best) b.sums = b.sums.map((v) => Math.round(v * 100) / 100);
  return { combos: best, truncated };
}

// When nothing meets the totals: the closest combinations (smallest summed
// relative shortfall), ties broken by price. Uses only the best of each slot.
function nearest(cands, targets, top) {
  const n = cands.length;
  const per = Math.max(3, Math.min(25, Math.floor(Math.pow(1_000_000, 1 / n))));
  const useful = (c) => targets.reduce((a, t, i) => a + (t.min ? Math.min(Math.max(c.vals[i], 0) / t.min, 1) : 0), 0);
  const lists = cands.map((list) => {
    const byUse = [...list].sort((a, b) => useful(b) - useful(a) || a.price - b.price).slice(0, per - 2);
    const cheap = [...list].sort((a, b) => a.price - b.price).slice(0, 2);
    return [...new Map([...byUse, ...cheap].map((c) => [c.id, c])).values()];
  });
  const T = targets.length;
  const cur = new Array(T).fill(0);
  const chosen = [];
  const used = new Set();
  const out = [];
  const seen = new Set();
  const score = () => targets.reduce((a, t, i) => a + (t.min ? Math.max(0, t.min - cur[i]) / t.min : 0), 0);
  (function dfs(k, price) {
    if (k === n) {
      const key = chosen.map((c) => c.id).sort().join(',');
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ score: score(), price, sums: cur.map((v) => Math.round(v * 100) / 100), items: chosen.map((c) => ({ slot: c.slot, id: c.id, price: c.price })) });
      if (out.length > top * 50) {
        out.sort((a, b) => a.score - b.score || a.price - b.price);
        out.length = top;
      }
      return;
    }
    for (const c of lists[k]) {
      if (used.has(c.id)) continue;
      for (let t = 0; t < T; t++) cur[t] += c.vals[t];
      used.add(c.id);
      chosen.push(c);
      dfs(k + 1, price + c.price);
      chosen.pop();
      used.delete(c.id);
      for (let t = 0; t < T; t++) cur[t] -= c.vals[t];
    }
  })(0, 0);
  out.sort((a, b) => a.score - b.score || a.price - b.price);
  return out.slice(0, top);
}

module.exports = { multiSearch, optimize, statValue, modNumber, buildSlotQuery };
