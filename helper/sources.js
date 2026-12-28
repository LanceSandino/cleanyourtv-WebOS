// Sources: lists of add-ons and programs the owner of this TV adds (like taps in Homebrew; docs/sources.md). A source is a folder on
// an https server that holds index.json {name?, addons: [...as addons.js reads them], programs: [...]}. Add-ons from it are installed
// by addons.js (which reads the sources through all()), programs by programs.js. The sources are in config.json under `sources`
// ({key, name, url, token, ca, auto}): a secret, never sent to the launcher, in a reply or to a log (status gives the host and the
// token's last four characters). No source can be named like CleanYourTV: the install question says "from <name>".
//   GET  /api/sources                        {sources, items, working, last, catalogError, checking, addedAt}; never asks the network
//   POST /api/sources/add {code}             an https address, a github.com repository or a setup code "cysrc1.…" (setupcode.js)
//   POST /api/sources/remove {key}           what it installed stays, and is no longer updated
//   POST /api/sources/auto {key, on}         install new versions of what came from it, by itself (off until switched on)
//   POST /api/sources/check                  read every source now (and then the automatic updates, not waited for)
//   POST /api/sources/install {type, id, source}, /uninstall {type, id}   answers at once; `working` and `last` tell how it goes
//   POST /api/sources/pair {stop?}           the phone page to paste an address or a setup code, while the TV's screen is open
// Nothing is installed or removed while CleanYourTV is updating itself, and the other way round (installing(), updates.js).
const http = require('http'),
  fs = require('fs'),
  crypto = require('crypto');
const P = require('./paths'),
  web = require('./web'),
  fetch = require('./fetch'),
  nc = require('./netcompat'),
  { URL } = nc,
  version = require('./version'),
  setupcode = require('./setupcode');

const PREFIX = 'cysrc1.',
  OWN = 'cleanyourtv',
  MAX_SOURCES = 8,
  MAX_INDEX = 256 * 1024,
  MAX_ARCHIVE = 200 * 1024 * 1024,
  FIRST_MS = 2 * 60 * 1000,
  EVERY_MS = 6 * 3600 * 1000,
  JITTER_MS = 20 * 60 * 1000;
const KEY = /^[a-z][a-z0-9-]{1,31}$/,
  ID = /^[a-z][a-z0-9-]{1,31}$/,
  APP_ID = /^[A-Za-z0-9][\w.-]{1,79}$/,
  ARCHIVE = /^programs\/[A-Za-z0-9][\w.-]{0,100}\.tgz$/;
const PAIR_PORT = +process.env.CYTV_SOURCES_PORT || 8793, // after the Cards page (8792); another port only in the tests
  PAIR_MS = 10 * 60 * 1000;

const clip = (s, n) =>
  String(s || '')
    .replace(/[\u0000-\u001f]+/g, ' ')
    .trim()
    .slice(0, n);

// a source's own name, or '' for one that reads as CleanYourTV's (whatever its case, spacing, width or accents)
const sourceName = s => {
  const n = clip(s, 40);
  return n
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '') === OWN
    ? ''
    : n;
};

// the programs of an index, each with everything an install checks; anything else is dropped
function cleanPrograms(raw) {
  const out = [],
    seen = {};
  for (const e of raw && Array.isArray(raw.programs) ? raw.programs : []) {
    if (!e || !ID.test(e.id || '') || seen[e.id] || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(e.version || '')) continue;
    if (typeof e.archive !== 'string' || !ARCHIVE.test(e.archive) || e.archive.indexOf('..') >= 0) continue;
    if (!/^[0-9a-f]{64}$/.test(e.sha256 || '') || typeof e.size !== 'number' || e.size % 1 !== 0) continue;
    if (e.size < 1 || e.size > MAX_ARCHIVE) continue;
    seen[e.id] = true;
    out.push({
      id: e.id,
      name: clip(e.name || e.id, 60),
      version: e.version,
      description: clip(e.description, 200),
      apps: (Array.isArray(e.apps) ? e.apps : []).filter(a => typeof a === 'string' && APP_ID.test(a)).slice(0, 6),
      archive: e.archive,
      sha256: e.sha256,
      size: e.size,
    });
  }
  return out;
}

// what a person gave: an https address of the folder with index.json, a github.com repository (its addons folder) or a setup code
// -> {url, token, ca} or {error}. allowLocal: the tests' stand-in server is on this computer.
function parse(input, allowLocal) {
  const s = String(input || '').trim();
  let u,
    token = '',
    ca = '';
  if (s.replace(/\s+/g, '').indexOf('cysrc') === 0) {
    const c = setupcode.decode(s, PREFIX, 'source');
    if (c.error) return { error: c.error };
    ({ url: u, token, ca } = c);
  } else {
    try {
      u = new URL(s);
    } catch (_) {
      return { error: 'Type an https:// address, or paste a setup code.' };
    }
    if (u.protocol !== 'https:') return { error: 'The source must use https.' };
  }
  if (u.username || u.password || u.search || u.hash) return { error: 'The address may not hold a name, a password, a ? or a #.' };
  if (!allowLocal && (/^localhost$|\.localhost$/i.test(u.hostname) || fetch.localAddress(u.hostname)))
    return { error: 'The address must not point at the TV itself.' };
  let p = u.pathname.replace(/\/index\.json$/, '').replace(/\/+$/, '');
  const gh = u.host === 'github.com' && /^\/([\w.-]+)\/([\w.-]+?)(\.git)?$/.exec(p);
  if (gh) return { url: 'https://raw.githubusercontent.com/' + gh[1] + '/' + gh[2] + '/HEAD/addons', token, ca };
  return { url: 'https://' + u.host + p, token, ca };
}
// the same address is the same source, so what it installed is updated again after it was removed and added back
const keyOf = url => 's-' + crypto.createHash('sha256').update(url).digest('hex').slice(0, 12);

// opts, for the tests: allowLocal (a stand-in server on this computer), programs (programs.js's options)
function create(ctx, opts) {
  const o = opts || {};
  const { config } = ctx;
  const programs = require('./programs').create(o.programs);
  const STATE = P.D + '/sources-state.json';

  const all_ = () => {
    const l = config.get().sources;
    return (Array.isArray(l) ? l : [])
      .filter(s => s && KEY.test(s.key || '') && s.key !== OWN && typeof s.url === 'string' && /^https:\/\//.test(s.url))
      .slice(0, MAX_SOURCES);
  };
  const sourceOf = key => all_().filter(s => s.key === key)[0];
  const request = (s, max) => ({
    headers: Object.assign({ 'User-Agent': 'cleanyourtv-sources' }, s.token ? { Authorization: 'Bearer ' + s.token } : {}),
    ca: s.ca || undefined,
    refuseLocal: !o.allowLocal,
    // a token or a certificate of its own is for one server only
    redirects: s.token || s.ca ? 0 : 3,
    allowHttp: false,
    maxBytes: max,
    idleMs: 30000,
  });
  const address = (s, rel) => s.url + '/' + rel.split('/').map(encodeURIComponent).join('/');
  const read = (s, rel, max) =>
    fetch.read(address(s, rel), Object.assign(request(s, max), { totalMs: 30000, idleMs: 10000 })).then(r => r.body);
  const download = (s, rel, file, max) => fetch.toFile(address(s, rel), file, Object.assign(request(s, max), { totalMs: 30 * 60 * 1000 }));
  async function readIndex(s) {
    let j = null;
    const body = await read(s, 'index.json', MAX_INDEX);
    try {
      j = JSON.parse(body.toString('utf8'));
    } catch (_) {}
    if (!j || typeof j !== 'object' || (!Array.isArray(j.addons) && !Array.isArray(j.programs))) throw new Error('not a source');
    return { name: sourceName(j.name), programs: cleanPrograms(j) };
  }
  const why = e => {
    if (e && e.message === 'not a source') return 'That address has no list of plugins (index.json).';
    if (e && e.status === 404) return 'There is no index.json at that address.';
    return setupcode.plain(e, 'source') || web.fail(e, 'sources', 'The source could not be read.');
  };

  // ---- what each place offers: read by check(), kept in memory ----
  let catalog = null, // addons.js's catalog(): what the project's catalog and every source offer
    checking = null,
    addedAt = 0;
  const seen = {}; // key -> {checkedAt, error, programs}
  const addons = () => ctx.feature('addons');

  async function readAll() {
    const list = all_();
    await Promise.all(
      list.map(s =>
        readIndex(s).then(
          x => (seen[s.key] = { checkedAt: Date.now(), error: '', programs: x.programs }),
          e => (seen[s.key] = { checkedAt: Date.now(), error: why(e), programs: [] })
        )
      )
    );
    if (addons()) catalog = await addons().catalog();
  }
  function check() {
    if (!checking)
      checking = readAll()
        .catch(e => console.log('sources: the check failed: ' + ((e && e.message) || e)))
        .then(() => (checking = null));
    return checking;
  }

  // ---- add-on versions that did not start, so an automatic update leaves them ----
  let state = null;
  function failedAddons() {
    if (!state) {
      try {
        state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
      } catch (_) {}
      if (!state || !state.failedAddons) state = { failedAddons: {} };
    }
    return state.failedAddons;
  }
  function addonFailed(id, v) {
    if (v) failedAddons()[id] = v;
    else delete failedAddons()[id];
    try {
      nc.mkdirp(P.D);
      fs.writeFileSync(STATE + '.tmp', JSON.stringify(state));
      fs.renameSync(STATE + '.tmp', STATE);
    } catch (_) {}
  }

  // ---- one list of everything: the add-ons on offer, the programs on offer and the ones installed ----
  const busy = {}; // id -> true: it was in use at the last try
  function items() {
    const sources = all_(),
      nameOf = key => (key === OWN ? 'CleanYourTV' : ((sources.filter(s => s.key === key)[0] || {}).name || '').toString());
    const out = [];
    for (const x of (catalog && addons() && catalog.addons) || []) {
      if (x.source !== OWN && !sources.some(s => s.key === x.source)) continue;
      const e = addons().restate(x);
      out.push(Object.assign({ type: 'addon', failed: e.update && failedAddons()[e.id] === e.version, busy: false }, e));
    }
    const listed = {};
    for (const s of sources)
      for (const e of (seen[s.key] && seen[s.key].programs) || []) {
        const rec = programs.record(e.id),
          mine = !!rec && rec.source === s.key,
          bad = programs.failed(e.id);
        if (mine) listed[e.id] = true;
        out.push({
          type: 'program',
          id: e.id,
          name: e.name,
          version: e.version,
          installed: mine ? rec.version : '',
          update: mine && version.cmp(e.version, rec.version) > 0,
          taken: !!rec && !mine,
          source: s.key,
          sourceName: s.name,
          permissions: [],
          luna: [],
          local: [],
          description: e.description,
          failed: !!bad && bad.source === s.key && bad.version === e.version,
          busy: !!busy[e.id],
        });
      }
    // installed ones their source no longer offers (removed, away): still listed, so they can be taken off
    for (const rec of programs.installed())
      if (!listed[rec.id])
        out.push({
          type: 'program',
          id: rec.id,
          name: rec.name || rec.id,
          version: rec.version,
          installed: rec.version,
          update: false,
          taken: false,
          source: rec.source,
          sourceName: nameOf(rec.source),
          permissions: [],
          luna: [],
          local: [],
          description: '',
          failed: false,
          busy: !!busy[rec.id],
        });
    return out;
  }

  // ---- installing and removing, one at a time ----
  let working = null,
    job = null,
    last = null;
  function begin(action, type, id, run) {
    if (working) return { error: 'Something else is being installed. Try again in a moment.' };
    const manager = ctx.feature('manager');
    if (manager && manager.updating && manager.updating()) return { error: 'CleanYourTV is being updated. Try again in a few minutes.' };
    working = { id, step: action === 'install' ? 'installing' : 'removing' };
    const step = s => (working = { id, step: s });
    job = Promise.resolve()
      .then(() => run(step))
      .catch(e => ({ error: web.fail(e, 'sources: ' + id, 'it did not work; the service log says why') }))
      .then(r => {
        busy[id] = !!r.busy;
        last = {
          action,
          type,
          id,
          ok: !r.error,
          error: r.error || '',
          busy: !!r.busy,
          rolledBack: !!r.rolledBack,
          restartNeeded: !!r.restartNeeded,
          at: Date.now(),
        };
        working = null;
      });
    return { started: true };
  }
  function install(type, id, source) {
    if (!ID.test(id)) return { error: 'bad id' };
    if (type === 'addon') {
      if (!addons()) return { error: 'add-ons are not running' };
      return begin('install', type, id, async () => {
        const offered = ((catalog && catalog.addons) || []).filter(x => x.id === id && x.source === (source || OWN))[0];
        const r = await addons().install(id, source);
        if (r.rolledBack && offered) addonFailed(id, offered.version);
        else if (!r.error) addonFailed(id, '');
        return r;
      });
    }
    const s = sourceOf(source);
    if (type !== 'program' || !s) return { error: 'there is no such source' };
    return begin('install', type, id, async step => {
      let e;
      try {
        e = (await readIndex(s)).programs.filter(x => x.id === id)[0];
      } catch (err) {
        return { error: why(err) };
      }
      if (!e) return { error: 'the source no longer offers it' };
      return programs.install(e, { key: s.key, download: (rel, file, max) => download(s, rel, file, max) }, step);
    });
  }
  function uninstall(type, id) {
    if (!ID.test(id)) return { error: 'bad id' };
    if (type === 'program') return begin('uninstall', type, id, step => programs.remove(id, step));
    if (type !== 'addon' || !addons()) return { error: 'bad type' };
    return begin('uninstall', type, id, async () => addons().remove(id));
  }

  // only what is already installed from a source with automatic updates on; never anything new
  async function auto() {
    for (const s of all_().filter(x => x.auto)) {
      for (const it of items().filter(x => x.source === s.key && x.installed && x.update && !x.failed)) {
        if (working || !(sourceOf(s.key) || {}).auto) return;
        if (it.type === 'program') {
          const apps = ctx.feature('apps'),
            front = apps && apps.current && apps.current(),
            e = seen[s.key].programs.filter(x => x.id === it.id)[0],
            rec = programs.record(it.id);
          if (front && e.apps.concat(rec.apps || []).indexOf(front.id) >= 0) continue;
        }
        console.log('sources: updating ' + it.id + ' to ' + it.version + ' from ' + s.name);
        if (install(it.type, it.id, s.key).started) await job;
      }
    }
  }
  const cycle = () => check().then(auto);

  // ---- the schedule: nothing runs while there are no sources ----
  let timer = /** @type {any} */ (null);
  function schedule(ms) {
    clearTimeout(timer);
    timer = null;
    if (!all_().length) return;
    timer = setTimeout(() => {
      cycle().catch(e => console.log('sources: ' + ((e && e.message) || e)));
      schedule(EVERY_MS + nc.randomInt(0, JITTER_MS));
    }, ms);
    if (timer.unref) timer.unref();
  }

  async function add(input) {
    const f = parse(input, o.allowLocal);
    if (f.error) return { error: f.error };
    const key = keyOf(f.url),
      known = sourceOf(key);
    if (!known && all_().length >= MAX_SOURCES) return { error: 'There are 8 sources already. Remove one first.' };
    let got;
    try {
      got = await readIndex(f);
    } catch (e) {
      return { error: why(e) };
    }
    const name = got.name || sourceName(new URL(f.url).host) || 'Source';
    config.update('sources', c => {
      const list = Array.isArray(c.sources) ? c.sources : [];
      const rest = list.filter(s => s && s.key !== key);
      rest.push({ key, name, url: f.url, token: f.token, ca: f.ca, auto: !!(known && known.auto) });
      c.sources = rest.slice(0, MAX_SOURCES);
    });
    seen[key] = { checkedAt: Date.now(), error: '', programs: got.programs };
    addedAt = Date.now();
    if (!timer) schedule(EVERY_MS);
    // its add-ons too (one that is being read may not have this source yet, so another read follows it)
    (checking || Promise.resolve()).then(check);
    return { ok: true, key, name };
  }
  function change(key, fn) {
    if (!sourceOf(key)) return { error: 'there is no such source' };
    config.update('sources', c => {
      c.sources = fn(c.sources);
      if (!c.sources.length) delete c.sources;
    });
    return { ok: true };
  }
  function remove(key) {
    const r = change(key, l => l.filter(s => s.key !== key));
    delete seen[key];
    if (!all_().length) schedule(0);
    return r;
  }
  const setAuto = (key, on) => change(key, l => l.map(s => (s.key === key ? Object.assign({}, s, { auto: on }) : s)));

  function status() {
    return {
      sources: all_().map(s => ({
        key: s.key,
        name: s.name,
        host: new URL(s.url).host,
        tokenHint: s.token ? '…' + s.token.slice(-4) : '',
        pinned: !!s.ca,
        auto: s.auto === true,
        checkedAt: (seen[s.key] || {}).checkedAt || 0,
        error: (seen[s.key] || {}).error || '',
      })),
      items: items(),
      working,
      last,
      catalogError: (catalog && catalog.error) || '',
      checking: !!checking,
      addedAt,
    };
  }

  // ---- the phone page: LAN, only while the TV shows its address, the code on the TV in every request (header x-code). A pairing
  // ends with the screen, after ten minutes or after the 8th wrong code, for connections that are already open too ----
  let pair = null;
  // keep: the connection that is being answered; it closes after its reply
  function stopPair(keep) {
    if (!pair) return;
    const p = pair;
    pair = null;
    clearTimeout(p.timer);
    try {
      p.srv.close();
    } catch (_) {}
    for (const s of p.sockets) if (s !== keep) s.destroy();
  }
  function startPair() {
    stopPair();
    const code = String(nc.randomInt(100000, 1000000));
    const p = { srv: null, timer: null, code: Buffer.from(code), wrong: 0, sockets: new Set() };
    const srv = (p.srv = http.createServer((req, res) => phone(req, res, p)));
    srv.on('connection', s => {
      p.sockets.add(s);
      s.on('close', () => p.sockets.delete(s));
    });
    pair = p;
    p.timer = setTimeout(stopPair, PAIR_MS);
    if (p.timer.unref) p.timer.unref();
    const url = 'http://' + web.lanIp() + ':' + PAIR_PORT;
    return new Promise(resolve => {
      srv.on('error', e => {
        if (pair === p) stopPair();
        resolve({ error: 'the phone page could not start: ' + e.message });
      });
      srv.listen(PAIR_PORT, '0.0.0.0', () => resolve({ url, code, qr: url + '/#' + code, seconds: PAIR_MS / 1000 }));
    });
  }
  async function phone(req, res, p) {
    if (pair !== p) return req.socket.destroy();
    const u = req.url.split('?')[0],
      head = type => ({ 'content-type': type, 'cache-control': 'no-store', connection: 'close' }),
      json = (x, c) => {
        res.writeHead(c || 200, head('application/json'));
        res.end(JSON.stringify(x));
      };
    if (req.method === 'GET' && u === '/') {
      res.writeHead(200, head('text/html; charset=utf-8'));
      return res.end(require('./sourcespage').page(require('./i18n').lang(req, config.get().lang)));
    }
    if (u.indexOf('/api/') !== 0) {
      res.shouldKeepAlive = false;
      return web.notFound(res);
    }
    const given = Buffer.from(String(req.headers['x-code'] || ''));
    if (given.length !== p.code.length || !crypto.timingSafeEqual(given, p.code)) {
      if (++p.wrong >= 8) stopPair(req.socket);
      return json({ error: 'wrong code' }, 403);
    }
    if (u === '/api/state') return json({ sources: status().sources.map(s => ({ name: s.name, host: s.host })) });
    if (u === '/api/add' && req.method === 'POST') {
      const b = await web.body(req, 16384);
      if (pair !== p) return req.socket.destroy(); // it ended while the body was on its way
      return json(await add(b.code));
    }
    json({ error: 'not found' }, 404);
  }

  async function handle(req, res, u, body) {
    const reply = r => web.json(res, r, r.error ? 400 : 200);
    if (u === '/api/sources' && req.method === 'GET') return web.json(res, status());
    if (req.method !== 'POST') return web.notFound(res);
    const b = await body(req, 16384);
    if (u === '/api/sources/add') return reply(await add(b.code));
    if (u === '/api/sources/remove') return reply(remove(String(b.key || '')));
    if (u === '/api/sources/auto') {
      if (typeof b.on !== 'boolean') return reply({ error: 'on must be true or false' });
      return reply(setAuto(String(b.key || ''), b.on));
    }
    if (u === '/api/sources/check') {
      await check();
      auto().catch(e => console.log('sources: ' + ((e && e.message) || e)));
      return web.json(res, status());
    }
    if (u === '/api/sources/install')
      return reply(install(String(b.type || ''), String(b.id || ''), typeof b.source === 'string' ? b.source : ''));
    if (u === '/api/sources/uninstall') return reply(uninstall(String(b.type || ''), String(b.id || '')));
    if (u === '/api/sources/pair') return reply(b.stop ? (stopPair(), {}) : await startPair());
    web.notFound(res);
  }

  function start() {
    // an install cut off by a restart is rolled back first; nothing else is installed meanwhile
    working = { id: '', step: 'starting' };
    job = programs
      .recover()
      .catch(e => console.log('sources: ' + ((e && e.message) || e)))
      .then(failures => {
        // told like an install that failed while the service ran
        for (const r of failures || [])
          last = {
            action: 'install',
            type: 'program',
            id: r.id,
            ok: false,
            error: r.error,
            busy: false,
            rolledBack: r.rolledBack,
            restartNeeded: false,
            at: Date.now(),
          };
        working = null;
      });
    schedule(FIRST_MS);
  }
  function stop() {
    clearTimeout(timer);
    timer = null;
    stopPair();
  }
  // until nothing is being read or installed (tests)
  async function idle() {
    while (checking || working) await (checking || job);
  }

  return {
    name: 'sources',
    prefix: '/api/sources',
    handle,
    start,
    stop,
    // for addons.js: how to read each source
    all: () => all_().map(s => ({ key: s.key, name: s.name, read: (rel, max) => read(s, rel, max) })),
    status,
    // for updates.js: a restart now would cut it off
    installing: () => !!working,
    cycle,
    idle,
  };
}

module.exports = { create, parse, cleanPrograms, keyOf, PREFIX, PAIR_PORT, MAX_SOURCES };
