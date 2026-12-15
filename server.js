// PoE Advanced Trade - dependency-free server (Node 18+).
// Serves the UI from public/ and forwards searches to the trade2 API,
// honoring the rate limits the site reports in its headers.
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { multiSearch } = require('./multi');
const { createLimiter } = require('./ratelimit');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const BASE = 'https://www.pathofexile.com';
const REALM = 'poe2';
// GGG asks tools for an identifiable User-Agent. Put your contact in POE_CONTACT if you like.
const UA = `poe-advanced-trade/0.3${process.env.POE_CONTACT ? ` (contact: ${process.env.POE_CONTACT})` : ''}`;

const PUBLIC_DIR = path.join(__dirname, 'public');
const CACHE_DIR = path.join(__dirname, '.cache');
const DATA_TTL_MS = 6 * 60 * 60 * 1000;

// ------------------------------------------------------------- session
// The account's POESESSID cookie (site login, Steam included). Kept outside
// the project folder (which may be on OneDrive and get synced), in
// ~/.config/poe2-trade/session.json readable only by the user, and only sent
// to pathofexile.com. Never sent to the browser nor written to the log.
const SESSION_DIR = path.join(os.homedir(), '.config', 'poe2-trade');
const SESSION_FILE = path.join(SESSION_DIR, 'session.json');
const OLD_SESSION_FILE = path.join(CACHE_DIR, 'session.json');
let session = { poesessid: process.env.POESESSID || '', account: null, checkedAt: 0 };
try {
  if (!session.poesessid) session = { ...session, ...JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')) };
} catch {}
// the previous version stored it in the project folder: migrate and delete it there
try {
  const old = JSON.parse(fs.readFileSync(OLD_SESSION_FILE, 'utf8'));
  if (!session.poesessid && old.poesessid) { session = { ...session, ...old }; saveSession(); }
  fs.unlinkSync(OLD_SESSION_FILE);
} catch {}

function saveSession() {
  fs.mkdirSync(SESSION_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(SESSION_FILE, JSON.stringify(session), { mode: 0o600 });
  fs.chmodSync(SESSION_FILE, 0o600);
}

// POESESSID is the whole login: the site has no refresh token. Measured on
// the site: the cookie lasts 30 days from login and is not rotated or extended
// by later requests, so the only renewal is logging in again. The desktop app
// passes the cookie's real expiry; a pasted session gets the 30-day estimate.
const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

function sessionValid() {
  if (!session.poesessid) return false;
  if (session.expiresAt && Date.now() >= session.expiresAt) {
    log('session expired');
    clearSession();
    return false;
  }
  return true;
}

function sessionInfo() {
  const connected = sessionValid();
  return {
    connected,
    account: connected ? session.account : null,
    expiresAt: connected ? session.expiresAt || null : null,
    expiresEstimated: connected ? Boolean(session.expiresEstimated) : false,
  };
}

// ---------------------------------------------------------------- app state
// The last search form (item tabs, filters, total stat filters, league...),
// saved in a file next to the session so it survives restarts and doesn't
// depend on the port the app happened to use (the page's own storage is per
// port). Results are not saved: prices and listings change, so the app runs
// the saved search again when you come back.
const STATE_FILE = path.join(SESSION_DIR, 'state.json');

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeJsonFile(file, data) {
  fs.mkdirSync(SESSION_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file); // atomic: a crash mid-write never leaves a broken file
}

function writeState(state) {
  writeJsonFile(STATE_FILE, state);
}

// ----------------------------------------------------------- saved searches
// Searches the user saved with a title. Only the form is kept (like the
// last-search state); loading one fills the form, it doesn't run it.
const SAVED_FILE = path.join(SESSION_DIR, 'saved-searches.json');
const MAX_TITLE = 80;

function readSaved() {
  try {
    const list = JSON.parse(fs.readFileSync(SAVED_FILE, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// Saving under a title that already exists (case-insensitive) updates it.
function saveSearch({ title, form }) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
  if (!clean) throw Object.assign(new Error('Give the search a title.'), { status: 400 });
  if (!form || typeof form !== 'object' || !Array.isArray(form.items)) throw Object.assign(new Error('Nothing to save.'), { status: 400 });
  const list = readSaved();
  const now = Date.now();
  let entry = list.find((s) => s.title.toLowerCase() === clean.toLowerCase());
  const updated = Boolean(entry);
  if (entry) Object.assign(entry, { title: clean, form, updatedAt: now });
  else {
    entry = { id: crypto.randomUUID(), title: clean, form, createdAt: now, updatedAt: now };
    list.push(entry);
  }
  writeJsonFile(SAVED_FILE, list);
  return { ...entry, updated };
}

function deleteSearch(id) {
  const list = readSaved();
  const next = list.filter((s) => s.id !== id);
  if (next.length === list.length) return false;
  writeJsonFile(SAVED_FILE, next);
  return true;
}

// Checks the session without using trade quota: /my-account returns the
// account page when logged in and redirects to the login page otherwise.
async function checkSession(poesessid) {
  const res = await fetch(`${BASE}/my-account`, {
    headers: { 'User-Agent': UA, Cookie: `POESESSID=${poesessid}`, Accept: 'text/html' },
    redirect: 'manual',
  });
  // 403 = Cloudflare's verification page: cannot check from here
  if (res.status === 403) return { ok: true, unverified: true, account: null };
  if (res.status !== 200) return { ok: false };
  const html = await res.text();
  const m = html.match(/\/account\/view-profile\/([^"'/?#<>\s]+)/);
  return { ok: true, account: m ? decodeURIComponent(m[1]) : null };
}

// ---------------------------------------------------------------- rate limit
const limiter = createLimiter();
const { waitTimeFor, recordHeaders, policyOfKind } = limiter;

const queues = new Map(); // kind -> Promise chain (one request at a time per kind)

function enqueue(kind, fn, onWait, maxWait = Infinity) {
  const prev = queues.get(kind) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const wait = waitTimeFor(kind);
    if (wait > maxWait) {
      const err = new Error(`The site is rate limiting ${kind} requests for another ${Math.ceil(wait / 1000)}s.`);
      err.code = 'RATE_WAIT';
      err.waitMs = wait;
      throw err;
    }
    if (wait > 0) {
      log(`waiting ${(wait / 1000).toFixed(1)}s for the ${kind} rate limit`);
      onWait?.(wait, kind);
      await sleep(wait);
    }
    limiter.noteRequest(kind);
    return fn();
  });
  queues.set(kind, next);
  return next;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function upstream(kind, urlPath, { method = 'GET', body, onWait, maxWait } = {}) {
  return enqueue(kind, async () => {
    const headers = {
      'User-Agent': UA,
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (body) headers['Content-Type'] = 'application/json';
    if (session.poesessid) headers.Cookie = `POESESSID=${session.poesessid}`;
    const res = await fetch(BASE + urlPath, { method, headers, body: body ? JSON.stringify(body) : undefined });
    // the request was already noted in the history by enqueue() when the policy
    // was known; on the first one, the headers carry the site's count
    recordHeaders(kind, res.headers);
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: { message: `Unexpected response (${res.status}): ${text.slice(0, 200)}` } };
    }
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after') || 60);
      const rules = (res.headers.get('x-rate-limit-rules') || '').split(',').filter(Boolean);
      const detail = rules.map((r) => `${r}=${res.headers.get(`x-rate-limit-${r.toLowerCase()}-state`)} (limits ${res.headers.get(`x-rate-limit-${r.toLowerCase()}`)})`).join('; ');
      log(`429 em ${kind} [${res.headers.get('x-rate-limit-policy') || '?'}] retry ${retry}s ${detail}`);
      limiter.block(kind, retry);
      json = { error: { message: `Rate limit exceeded on the trade site. Try again in ${retry}s.` }, retryAfter: retry };
    }
    return { status: res.status, json };
  }, onWait, maxWait);
}

// ------------------------------------------------------------ static data
const memCache = new Map();

async function staticData(name) {
  const hit = memCache.get(name);
  if (hit && Date.now() - hit.at < DATA_TTL_MS) return hit.json;
  const file = path.join(CACHE_DIR, `${name}.json`);
  try {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < DATA_TTL_MS) {
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      memCache.set(name, { at: st.mtimeMs, json });
      return json;
    }
  } catch {}
  const { status, json } = await upstream('data', `/api/trade2/data/${name}`);
  if (status !== 200) {
    // offline: use the stale cache if there is one
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error(json?.error?.message || `Failed to download ${name} (${status})`);
    }
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(json));
  memCache.set(name, { at: Date.now(), json });
  return json;
}

// ----------------------------------------------------------- link import
// The site keeps the search in the URL as gzip JSON in base64url (starts with H4sI).
function decodeQueryBlob(blob) {
  const b64 = blob.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8'));
}

function parseImport(input) {
  const text = String(input || '').trim();
  if (!text) throw new Error('Nada para importar.');
  if (text.startsWith('{')) {
    const obj = JSON.parse(text);
    return obj.query ? obj : { query: obj };
  }
  let league = null;
  let blob = null;
  const m = text.match(/trade2\/search\/poe2\/([^/?#]+)\/([^/?#]+)/);
  if (m) {
    league = decodeURIComponent(m[1]);
    blob = m[2];
  } else {
    const q = text.match(/[?&]query=([^&#]+)/);
    blob = q ? decodeURIComponent(q[1]) : text;
  }
  if (!blob.startsWith('H4sI')) {
    throw new Error('This link uses an old short search id; only links with the encoded search (H4sI...) can be imported.');
  }
  return { league, query: decodeQueryBlob(blob) };
}

// ------------------------------------------------------------------ HTTP
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, maxBytes = 1e6) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const s = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (req.method === 'GET' && /^\/api\/data\/(leagues|stats|items|filters)$/.test(p)) {
      return send(res, 200, await staticData(p.split('/').pop()));
    }

    // The app only works logged in: every route that talks to the trade
    // search needs the account session.
    if (['/api/search', '/api/fetch', '/api/multi'].includes(p) && !sessionValid()) {
      return send(res, 401, { error: { message: 'Log in to Path of Exile to search.' }, loginRequired: true });
    }

    if (p === '/api/saved') {
      if (req.method === 'GET') {
        const searches = readSaved().sort((a, b) => b.updatedAt - a.updatedAt);
        return send(res, 200, { searches });
      }
      if (req.method === 'POST') {
        try {
          return send(res, 200, saveSearch(await readBody(req)));
        } catch (err) {
          return send(res, err.status || 500, { error: { message: err.message } });
        }
      }
    }
    const savedMatch = p.match(/^\/api\/saved\/([0-9a-f-]{36})$/);
    if (savedMatch && req.method === 'DELETE') {
      return deleteSearch(savedMatch[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: { message: 'Saved search not found.' } });
    }

    if (p === '/api/state') {
      if (req.method === 'GET') return send(res, 200, readState());
      if (req.method === 'PUT') {
        writeState(await readBody(req)); // only the form: results go stale, so they are fetched again
        return send(res, 200, { ok: true });
      }
    }

    if (req.method === 'POST' && p === '/api/search') {
      const { league, query, sort } = await readBody(req);
      if (!league || !query) return send(res, 400, { error: { message: 'league and query are required.' } });
      log(`search in ${league}`);
      const { status, json } = await upstream('search', `/api/trade2/search/${REALM}/${encodeURIComponent(league)}`, {
        method: 'POST',
        body: { query, sort: sort || { price: 'asc' } },
      });
      return send(res, status, json);
    }

    if (req.method === 'GET' && p === '/api/fetch') {
      const ids = (url.searchParams.get('ids') || '').split(',').filter((x) => /^[0-9a-f]{64}$/.test(x)).slice(0, 10);
      const query = url.searchParams.get('query') || '';
      if (!ids.length) return send(res, 400, { error: { message: 'No valid item ids.' } });
      const qs = new URLSearchParams({ query, realm: REALM });
      const { status, json } = await upstream('fetch', `/api/trade2/fetch/${ids.join(',')}?${qs}`);
      return send(res, status, json);
    }

    if (req.method === 'POST' && p === '/api/multi') {
      const body = await readBody(req);
      // NDJSON response: progress lines and, at the end, the result
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
      const emit = (obj) => res.write(JSON.stringify(obj) + '\n');
      try {
        const result = await multiSearch(body, { upstream, realm: REALM, emit, cacheDir: CACHE_DIR });
        emit({ type: 'result', ...result });
      } catch (err) {
        log('multi search error:', err.message);
        emit({ type: 'error', message: err.message });
      }
      return res.end();
    }

    if (req.method === 'POST' && p === '/api/import') {
      const { text } = await readBody(req);
      return send(res, 200, parseImport(text));
    }

    if (p === '/api/session') {
      if (req.method === 'GET') {
        return send(res, 200, sessionInfo());
      }
      if (req.method === 'POST') {
        const { poesessid } = await readBody(req);
        const value = String(poesessid || '').trim().replace(/^POESESSID=/i, '');
        if (!/^[0-9a-f]{32}$/i.test(value)) {
          return send(res, 400, { error: { message: 'POESESSID is 32 characters (0-9, a-f). Check that you copied the whole value.' } });
        }
        const r = await checkSession(value);
        if (!r.ok) return send(res, 400, { error: { message: 'The site did not accept this session. Log in again on pathofexile.com and copy the new POESESSID.' } });
        setSession({ poesessid: value, account: r.account });
        return send(res, 200, { connected: true, account: r.account, unverified: Boolean(r.unverified) });
      }
      if (req.method === 'DELETE') {
        clearSession();
        return send(res, 200, { connected: false });
      }
    }

    if (req.method === 'GET' && p === '/api/status') {
      const out = {};
      for (const [kind, name] of policyOfKind) out[kind] = { policy: name, waitMs: waitTimeFor(kind) };
      return send(res, 200, out);
    }

    if (req.method === 'GET' && !p.startsWith('/api/')) return serveStatic(req, res, p);
    send(res, 404, { error: { message: 'Route not found.' } });
  } catch (err) {
    log('error:', err.message);
    send(res, 500, { error: { message: err.message } });
  }
});

// Used by the desktop window (desktop/main.js): after the site login it hands
// the session over directly, without going through the browser.
// expiresAt: the cookie's real expiry in ms (desktop login); without it, the
// 30-day lifetime measured on the site is used as an estimate.
function setSession({ poesessid, account = null, expiresAt = null }) {
  const estimated = !expiresAt;
  session = { poesessid, account, checkedAt: Date.now(), expiresAt: expiresAt || Date.now() + SESSION_LIFETIME_MS, expiresEstimated: estimated };
  saveSession();
  log(`logged in${account ? ` as ${account}` : ''}, session valid until ${new Date(session.expiresAt).toISOString().slice(0, 10)}`);
}

function clearSession() {
  session = { poesessid: '', account: null, checkedAt: 0 };
  try { fs.unlinkSync(SESSION_FILE); } catch {}
  log('logged out');
}

// Listens on PORT; if it is taken (another program, or the app opened twice),
// tries the next ports so the app still starts.
function start(port = PORT, attempts = 10) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      if (err.code === 'EADDRINUSE' && attempts > 1) {
        log(`port ${port} is in use, trying ${port + 1}`);
        resolve(start(port + 1, attempts - 1));
      } else reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      log(`PoE Advanced Trade running at http://localhost:${port}`);
      resolve(port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

module.exports = { start, setSession, clearSession, PORT };

if (require.main === module) start();
