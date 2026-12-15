'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createLimiter } = require('../ratelimit');

const SEARCH_RULES = '5:10:60,15:60:300,30:300:1800';
const headers = (state) =>
  new Map([
    ['x-rate-limit-policy', 'trade-search-request-limit'],
    ['x-rate-limit-rules', 'Ip'],
    ['x-rate-limit-ip', SEARCH_RULES],
    ['x-rate-limit-ip-state', state],
  ]);

test('waits before exceeding the short window', () => {
  let now = 1_000_000;
  const l = createLimiter(() => now);
  l.recordHeaders('search', headers('1:10:0,1:60:0,1:300:0'));
  for (let i = 0; i < 3; i++) { l.noteRequest('search'); now += 100; }
  // 4 in the 10s window = the limit minus the margin (5 - 1)
  assert.ok(l.waitTimeFor('search') > 9000);
  now += 10_500;
  assert.strictEqual(l.waitTimeFor('search'), 0);
});

test('uses the site counts after a restart', () => {
  let now = 5_000_000;
  const l = createLimiter(() => now);
  // the site already counted 14 in the 60s window (made before the restart)
  l.recordHeaders('search', headers('1:10:0,14:60:0,14:300:0'));
  const w = l.waitTimeFor('search');
  assert.ok(w > 40_000 && w <= 60_500, `wait ${w}`);
});

test('respects a block reported by the site', () => {
  let now = 0;
  const l = createLimiter(() => now);
  l.recordHeaders('search', headers('6:10:60,6:60:0,6:300:0'));
  assert.ok(l.waitTimeFor('search') >= 60_000);
});

test('does not wait without a known policy', () => {
  const l = createLimiter(() => 0);
  assert.strictEqual(l.waitTimeFor('fetch'), 0);
});
