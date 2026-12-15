// pathofexile.com rate limit handling.
// Each policy (trade-search-request-limit, trade-fetch-request-limit...) reports
// rules as "max:window:penalty" and state as "hits:window:penalty-remaining".
// We keep the times of our requests and wait before going over the limit
// of any window, leaving a margin of 1.
'use strict';

function createLimiter(clock = () => Date.now()) {
  const policies = new Map(); // name -> { rules: [{max, window}], history: [ms], blockedUntil }
  const policyOfKind = new Map(); // 'search' | 'fetch' | 'exchange' | 'data' -> name

  function policyFor(kind) {
    const name = policyOfKind.get(kind);
    return name ? policies.get(name) : null;
  }

  function waitTimeFor(kind) {
    const p = policyFor(kind);
    if (!p) return 0;
    const now = clock();
    let wait = Math.max(0, p.blockedUntil - now);
    for (const { max, window } of p.rules) {
      const winMs = window * 1000;
      const allowed = Math.max(1, max - 1);
      const recent = p.history.filter((t) => now - t < winMs);
      if (recent.length >= allowed) {
        const mustExpire = recent[recent.length - allowed];
        wait = Math.max(wait, mustExpire + winMs - now + 250);
      }
    }
    return wait;
  }

  // called right before sending a request
  function noteRequest(kind) {
    const p = policyFor(kind);
    if (p) p.history.push(clock());
  }

  function block(kind, seconds) {
    const p = policyFor(kind);
    if (p) p.blockedUntil = Math.max(p.blockedUntil, clock() + seconds * 1000);
  }

  // headers: object with get(name) (fetch Headers or a Map)
  function recordHeaders(kind, headers) {
    const name = headers.get('x-rate-limit-policy');
    if (!name) return;
    policyOfKind.set(kind, name);
    let p = policies.get(name);
    if (!p) {
      p = { rules: [], history: [], blockedUntil: 0 };
      policies.set(name, p);
    }
    const now = clock();
    const ruleNames = (headers.get('x-rate-limit-rules') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const rules = [];
    for (const r of ruleNames) {
      const limits = headers.get(`x-rate-limit-${r.toLowerCase()}`);
      const states = headers.get(`x-rate-limit-${r.toLowerCase()}-state`);
      if (!limits) continue;
      const lim = limits.split(',').map((x) => x.split(':').map(Number));
      const st = (states || '').split(',').map((x) => x.split(':').map(Number));
      lim.forEach(([max, window], i) => {
        const [hits = 0, , blocked = 0] = st[i] || [];
        rules.push({ max, window, hits });
        if (blocked > 0) p.blockedUntil = Math.max(p.blockedUntil, now + blocked * 1000);
      });
    }
    if (rules.length) p.rules = rules.map(({ max, window }) => ({ max, window }));

    // The site also counts requests made before the server restarted or by
    // other programs. If it saw more than we did, pad the history with entries
    // at the latest time that does not fall into the previous, smaller window.
    let prevWindowMs = 0;
    for (const { window, hits } of [...rules].sort((a, b) => a.window - b.window)) {
      const winMs = window * 1000;
      const known = p.history.filter((t) => now - t < winMs).length;
      for (let k = known; k < hits; k++) p.history.push(now - prevWindowMs - 1);
      prevWindowMs = winMs;
    }
    p.history.sort((a, b) => a - b);
    const longest = Math.max(60, ...p.rules.map((r) => r.window));
    p.history = p.history.filter((t) => now - t < longest * 1000);
  }

  return { policyFor, waitTimeFor, noteRequest, block, recordHeaders, policyOfKind };
}

module.exports = { createLimiter };
