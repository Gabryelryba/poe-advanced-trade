'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { optimize, statValue, modNumber, buildSlotQuery } = require('../multi');

test('buildSlotQuery keeps the site query and adds the totals', () => {
  const site = {
    type: 'Tournament Mail',
    stats: [{ type: 'and', filters: [{ id: 'pseudo.pseudo_total_life', value: { min: 100 } }] }, { type: 'and', filters: [] }],
    filters: { equipment_filters: { filters: { ev: { min: 1000 } } }, trade_filters: { filters: { price: { max: 5 } } } },
  };
  const q = buildSlotQuery(site, { status: 'online', totalIds: ['pseudo.pseudo_total_dexterity'] });
  assert.strictEqual(q.type, 'Tournament Mail');
  assert.deepStrictEqual(q.status, { option: 'online' });
  assert.strictEqual(q.stats.length, 2); // empty "and" group removed + count
  assert.strictEqual(q.stats[1].type, 'count');
  assert.deepStrictEqual(q.filters.equipment_filters.filters.ev, { min: 1000 });
  assert.deepStrictEqual(q.filters.trade_filters.filters.price, { max: 5, option: 'exalted_divine' });
  assert.strictEqual(site.stats.length, 2, 'does not mutate the original query');
});

test('buildSlotQuery respects the chosen currency and a disabled price group', () => {
  const chosen = buildSlotQuery({ filters: { trade_filters: { filters: { price: { option: 'divine', max: 1 } } } } }, { count: false });
  assert.deepStrictEqual(chosen.filters.trade_filters.filters.price, { option: 'divine', max: 1 });
  const off = buildSlotQuery({ filters: { trade_filters: { disabled: true, filters: { price: { max: 1 } } } } }, { count: false });
  assert.deepStrictEqual(off.filters.trade_filters, { filters: { price: { option: 'exalted_divine' } } });
  assert.deepStrictEqual(buildSlotQuery({}, { count: false }).stats, [{ type: 'and', filters: [] }]);
});

test('modNumber reads signs, ranges and "reduced"', () => {
  assert.strictEqual(modNumber('+24% to [Resistances|Fire Resistance]'), 24);
  assert.strictEqual(modNumber('Adds 5 to 10 Fire Damage'), 7.5);
  assert.strictEqual(modNumber('10% reduced Attribute Requirements'), -10);
  assert.strictEqual(modNumber('-7% to Chaos Resistance'), -7);
});

test('statValue sums by hash and reads pseudo mods', () => {
  const item = {
    explicitMods: [
      { description: '+10 to [Dexterity]', hash: 'stat.explicit.stat_3261801346' },
      { description: '+5 to [Dexterity]', hash: 'stat.explicit.stat_3261801346' },
    ],
    pseudoMods: [{ description: '+31 total to Dexterity', hash: 'stat.pseudo.pseudo_total_dexterity' }],
  };
  assert.strictEqual(statValue(item, 'explicit.stat_3261801346'), 15);
  assert.strictEqual(statValue(item, 'pseudo.pseudo_total_dexterity'), 31);
  assert.strictEqual(statValue(item, 'pseudo.pseudo_total_life'), 0);
});

test('optimize finds the cheapest combination that meets the totals', () => {
  const c = (id, slot, price, ...vals) => ({ id, slot, price, vals });
  const cands = [
    [c('a1', 0, 1, 10, 0), c('a2', 0, 5, 30, 0)],
    [c('b1', 1, 1, 0, 5), c('b2', 1, 3, 10, 20)],
  ];
  const targets = [{ min: 20, max: null }, { min: 10, max: null }];
  const { combos } = optimize(cands, targets, { top: 10, budget: null });
  assert.strictEqual(combos[0].price, 4); // a1 + b2 = 20 / 20
  assert.deepStrictEqual(combos[0].items.map((i) => i.id), ['a1', 'b2']);
  assert.strictEqual(combos.length, 2); // a2+b1 misses the second total; a2+b2 meets it
});

test('optimize does not reuse an item in identical slots (rings)', () => {
  const r = [{ id: 'r1', slot: 0, price: 1, vals: [10] }, { id: 'r2', slot: 0, price: 2, vals: [10] }];
  const cands = [r, r.map((x) => ({ ...x, slot: 1 }))];
  const { combos } = optimize(cands, [{ min: 20, max: null }], { top: 10, budget: null });
  assert.strictEqual(combos.length, 1);
  assert.strictEqual(combos[0].price, 3);
});

test('optimize respects the budget', () => {
  const cands = [[{ id: 'x', slot: 0, price: 10, vals: [1] }]];
  assert.strictEqual(optimize(cands, [{ min: 1, max: null }], { top: 10, budget: 5 }).combos.length, 0);
});
