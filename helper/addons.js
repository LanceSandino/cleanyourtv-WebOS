// Add-ons (docs/development/addons.md): a folder with an addon.json, loaded by the service at start. Two places hold them:
//   addons-bundled/<id>   ships with the package; cannot be removed; may answer old API paths (manifest "routes") and take its switch
//                         from an existing option (manifest "enabledOption")
//   P.ADDONS/<id>         installed from this fork's catalog (addons/ in the repository the updates come from) or from a source the
//                         owner added on this TV (sources.js); loaded only while its files are the ones the install checked
//                         (P.ADDONS/.installed/<id>.json, which also names the source it is updated from)
// Requests:
//   GET  /api/addons                       {addons: [{id, name, version, kind, description, permissions, luna, enabled, status, error,
//                                          bundled}], paused}
//   GET  /api/addons/catalog               what the catalog offers: {addons: [...], error}
//   POST /api/addons/install {id, source}  download from that source (none: the fork's catalog), check every file against its SHA-256,
//                                          then install; a new version that does not start is replaced by the one before, and so is one
//                                          that was not written whole (a full disk, or the power off: put back at the next start)
//   POST /api/addons/remove {id}           delete an installed add-on (its data stays in P.ADDON_DATA/<id>); not while it installs
//   GET  /api/addons/<id>                  one add-on
//   POST /api/addons/<id>/enable {enabled} stored in config.json (or in the add-on's option); takes effect at the next start
//   ANY  /api/addons/<id>/<path>           answered by the add-on's own service.js (path = what follows the id)
// An add-on is Node code that runs as root in this process: it gets a small ctx (its folders, its settings, and only with a permission
// fetch, notify or the calls to LG's services its manifest lists) and one that fails is switched off without touching the rest.
// DISABLE-ADDONS in the CleanYourTV folder (or ADDONS/DISABLE) loads none. Pages of add-ons (upstream's "book") are not in this fork.
const fs = require('fs'),
  path = require('path'),
  crypto = require('crypto');
const P = require('./paths'),
  nc = require('./netcompat'),
  web = require('./web'),
  fetch = require('./fetch'),
  version = require('./version');

const KINDS = ['service'];
// luna: calls to LG's own services, only the ones the manifest lists ("luna": [{uri, as}]); see addonCtx
// net.fetch: other machines, never the TV itself; net.local: programs on the TV, only on the ports the manifest lists ("local": [8080])
const PERMISSIONS = ['net.fetch', 'net.local', 'config.own', 'notify', 'luna'];
// what an add-on can give the core (docs/development/addons.md): cards for Continue watching (mod.watch) and titles for Where to watch
// (mod.where); both only for the apps its manifest lists ("apps")
const PROVIDES = ['watch', 'where'];
// ports of the TV an add-on is never given: the service's own API, and the system's
const CLOSED_PORTS = p => p < 1024 || p === 8765;
const APP_ID = /^[A-Za-z0-9][\w.-]{1,79}$/;
const ID = /^[a-z][a-z0-9-]{1,31}$/;
const LUNA_URI = /^luna:\/\/[a-z][\w.-]{2,80}\/[\w/.-]{0,60}$/;
// ids that are paths of the loader itself
const RESERVED = ['catalog', 'install', 'remove', 'update', 'sdk', 'book', 'preview', 'repos'];
const MAX_FILE = 2 << 20,
  MAX_FILES = 60,
  MAX_INDEX = 256 * 1024;
const safeRel = f => typeof f === 'string' && f.length > 0 && f.length < 120 && !/^[\\/]|\.\.|[\0\\]/.test(f);

// The manifest as the loader will use it, or {error}. serviceVersion: the running service's version, for minService.
function check(m, serviceVersion) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { error: 'addon.json is not an object' };
  if (!ID.test(m.id || '') || RESERVED.indexOf(m.id) >= 0)
    return { error: 'id must be lower-case letters, digits and hyphens (2 to 32), starting with a letter' };
  if (typeof m.name !== 'string' || !m.name || m.name.length > 60) return { error: 'name is missing or too long' };
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) return { error: 'version must look like 1.0.0' };
  if (m.kind === 'page') return { error: 'page add-ons are not supported in this fork (the launcher has no pages for them)' };
  if (KINDS.indexOf(m.kind) < 0) return { error: 'kind must be "service"' };
  const entry = m.entry && typeof m.entry === 'object' ? m.entry : {};
  if (!safeRel(entry.service)) return { error: 'a service add-on needs entry.service (a file in its folder)' };
  const perms = Array.isArray(m.permissions) ? m.permissions : [];
  const bad = perms.filter(p => PERMISSIONS.indexOf(p) < 0);
  if (bad.length) return { error: 'unknown permission: ' + String(bad[0]).slice(0, 40) };
  if (m.minService && serviceVersion && version.cmp(serviceVersion, m.minService) < 0)
    return { error: 'needs service ' + m.minService + ' or newer (this is ' + serviceVersion + ')' };
  // old API paths: "/api/sonos/" (everything below it) or "/api/sonos" (that path and everything below it); bundled add-ons only
  const routes = (Array.isArray(m.routes) ? m.routes : []).filter(
    r => typeof r === 'string' && /^\/api\/[a-z][a-z0-9-]*\/?$/.test(r) && !/^\/api\/addons\/?$/.test(r)
  );
  // the calls to LG's services this add-on may make (permission "luna"): [{uri: 'luna://<service>/<method or prefix>', as: <app id to call as>}]
  const luna = [];
  if (m.luna !== undefined || perms.indexOf('luna') >= 0) {
    if (perms.indexOf('luna') < 0) return { error: 'luna needs the permission luna' };
    if (!Array.isArray(m.luna) || !m.luna.length || m.luna.length > 8) return { error: 'luna is a list of 1 to 8 calls' };
    for (const l of m.luna) {
      if (!l || typeof l.uri !== 'string' || !LUNA_URI.test(l.uri) || (l.as !== undefined && !/^[\w.-]{3,80}$/.test(String(l.as))))
        return { error: 'a luna call is {uri: "luna://service/method", as: "app id"}' };
      luna.push({ uri: l.uri, as: l.as === undefined ? '' : String(l.as) });
    }
  }
  // the programs on the TV it may ask (permission net.local), by port
  const local = Array.isArray(m.local) ? m.local : [];
  if (m.local !== undefined && perms.indexOf('net.local') < 0) return { error: 'local needs the permission net.local' };
  if (perms.indexOf('net.local') >= 0 && (!local.length || local.length > 4)) return { error: 'local is a list of 1 to 4 ports' };
  if (local.some(p => typeof p !== 'number' || p % 1 !== 0 || p > 65535 || CLOSED_PORTS(p)))
    return { error: 'local has a port that is not allowed' };
  const provides = Array.isArray(m.provides) ? m.provides : [];
  const odd = provides.filter(p => PROVIDES.indexOf(p) < 0);
  if (odd.length) return { error: 'provides something unknown: ' + String(odd[0]).slice(0, 40) };
  const apps = Array.isArray(m.apps) ? m.apps : [];
  if (apps.length > 6 || apps.some(a => typeof a !== 'string' || !APP_ID.test(a))) return { error: 'apps is a list of at most 6 app ids' };
  if (provides.length && !apps.length) return { error: 'provides needs apps (the app ids its cards open in)' };
  return {
    manifest: {
      id: m.id,
      name: m.name,
      version: m.version,
      kind: m.kind,
      description: typeof m.description === 'string' ? m.description.slice(0, 200) : '',
      entry: { service: entry.service },
      permissions: perms,
      luna,
      local,
      provides,
      apps,
      // the colour of its cards on Home ("120,150,255"), and the program on the TV it belongs to (its process name, for TV health)
      tint: /^\d{1,3},\d{1,3},\d{1,3}$/.test(m.tint || '') ? m.tint : '',
      process: /^[\w.-]{2,40}$/.test(m.process || '') ? m.process : '',
      routes,
      enabledOption: /^[A-Za-z]{2,24}$/.test(m.enabledOption || '') ? m.enabledOption : '',
    },
  };
}

// the catalog index: entries with a clean id, version and a hash for every file; anything else is dropped
function cleanIndex(raw) {
  const out = [];
  for (const e of raw && Array.isArray(raw.addons) ? raw.addons : []) {
    if (!e || !ID.test(e.id || '') || RESERVED.indexOf(e.id) >= 0 || !/^\d+\.\d+\.\d+$/.test(e.version || '')) continue;
    if (KINDS.indexOf(e.kind) < 0) continue;
    const files = {};
    let n = 0,
      good = !!(e.files && typeof e.files === 'object');
    for (const f of good ? Object.keys(e.files) : []) {
      if (!safeRel(f) || !/^[0-9a-f]{64}$/.test(e.files[f]) || ++n > MAX_FILES) good = false;
      else files[f] = e.files[f];
    }
    if (!good || !files['addon.json']) continue;
    out.push({
      id: e.id,
      name: String(e.name || e.id).slice(0, 60),
      version: e.version,
      description: String(e.description || '').slice(0, 200),
      kind: e.kind,
      permissions: (Array.isArray(e.permissions) ? e.permissions : []).filter(p => PERMISSIONS.indexOf(p) >= 0),
      // the calls to LG's services it asks for (the uris of luna in its addon.json), so the person can be told before installing
      luna: (Array.isArray(e.luna) ? e.luna : []).filter(u => typeof u === 'string' && LUNA_URI.test(u)).slice(0, 8),
      local: (Array.isArray(e.local) ? e.local : [])
        .filter(p => typeof p === 'number' && p % 1 === 0 && p <= 65535 && !CLOSED_PORTS(p))
        .slice(0, 4),
      files,
    });
  }
  return out;
}

const rmrf = d => {
  try {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.lstatSync(p).isDirectory()) rmrf(p);
      else fs.unlinkSync(p);
    }
    fs.rmdirSync(d);
  } catch (_) {}
};
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
// the record of an installed add-on: the version and the SHA-256 of every file as the catalog's index listed them at the install
const recordFile = id => path.join(P.ADDONS, '.installed', id + '.json');
// written and flushed: the version before is deleted as soon as the new one verifies, so the new one must be on the disk by then
const writeSynced = (file, data) => {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};
// a record, whole or not at all
const writeRecord = (file, text) => {
  nc.mkdirp(path.dirname(file));
  writeSynced(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
};
const unlink = f => {
  try {
    fs.unlinkSync(f);
  } catch (_) {}
};
// while an add-on is updated, the version before is P.ADDONS/.old-<id> and its record is kept beside the new one
const oldDir = id => path.join(P.ADDONS, '.old-' + id);
const oldRecord = id => recordFile(id) + '.old';
const forgetOld = id => {
  rmrf(oldDir(id));
  unlink(oldRecord(id));
};
// only renames: this also works on a full disk
const putBack = id => {
  const dest = path.join(P.ADDONS, id);
  rmrf(dest);
  fs.renameSync(oldDir(id), dest);
  if (fs.existsSync(oldRecord(id))) fs.renameSync(oldRecord(id), recordFile(id));
};

// where an installed add-on came from: a source's key (sources.js), '' for the fork's own catalog (and for records from before sources)
const sourceOf = id => {
  try {
    const k = JSON.parse(fs.readFileSync(recordFile(id), 'utf8')).source;
    return typeof k === 'string' && k !== 'cleanyourtv' ? k : '';
  } catch (_) {
    return '';
  }
};

// Does an installed add-on's folder hold exactly the files that were installed, each with its hash? '' when it does, else what is
// wrong. Checked at every start before any of its code is loaded: a file changed, added or linked after the install (by hand, by a
// half-finished update, or by anything else that writes there) keeps the whole add-on from loading.
function verify(dir, id) {
  let rec = null;
  try {
    rec = JSON.parse(fs.readFileSync(recordFile(id), 'utf8'));
  } catch (_) {}
  if (!rec || !rec.files || typeof rec.files !== 'object') return 'not installed from the catalog (no install record)';
  const want = rec.files,
    seen = {};
  let bad = '';
  const walk = (d, base) => {
    let names = [];
    try {
      names = fs.readdirSync(d).sort();
    } catch (e) {
      bad = bad || 'its folder cannot be read';
      return;
    }
    for (const n of names) {
      const p = path.join(d, n),
        rel = base + n,
        st = fs.lstatSync(p);
      if (st.isSymbolicLink()) bad = bad || rel + ' is a link';
      else if (st.isDirectory()) walk(p, rel + '/');
      else if (!Object.prototype.hasOwnProperty.call(want, rel)) bad = bad || rel + ' was not installed';
      else if (st.size > MAX_FILE || sha256(fs.readFileSync(p)) !== want[rel]) bad = bad || rel + ' changed since the install';
      else seen[rel] = true;
      if (bad) return;
    }
  };
  try {
    walk(dir, '');
  } catch (e) {
    bad = bad || 'its files cannot be read: ' + String((e && e.code) || e).slice(0, 40);
  }
  if (!bad)
    bad =
      Object.keys(want)
        .filter(f => !seen[f])
        .map(f => f + ' is missing')[0] || '';
  return bad;
}

// What an update that did not finish left behind: the version before comes back, record and all, when the add-on is missing or does
// not verify; the leftovers go only once what is there verifies
function settle(id) {
  try {
    const dest = path.join(P.ADDONS, id);
    if (fs.existsSync(dest) && !verify(dest, id)) forgetOld(id);
    else if (fs.existsSync(oldDir(id))) putBack(id);
    // the folder never moved, or is back already: only the record is left to put back
    else if (fs.existsSync(oldRecord(id))) fs.renameSync(oldRecord(id), recordFile(id));
  } catch (e) {
    console.error('addon ' + id + ': the version before could not be put back: ' + ((e && e.message) || e));
  }
}
// the add-ons an update left something of
function unfinished() {
  const names = d => {
    try {
      return fs.readdirSync(d);
    } catch (_) {
      return [];
    }
  };
  const ids = names(P.ADDONS)
    .filter(n => n.indexOf('.old-') === 0)
    .map(n => n.slice(5))
    .concat(
      names(path.join(P.ADDONS, '.installed'))
        .filter(n => n.slice(-9) === '.json.old')
        .map(n => n.slice(0, -9))
    );
  return Array.from(new Set(ids)).filter(id => ID.test(id));
}

function create(ctx) {
  const { config } = ctx;
  const list = []; // {id, dir, bundled, manifest, enabled, status, error, mod}
  const readJson = f => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (_) {
      return null;
    }
  };
  const addonsCfg = id => (config.get().addons || {})[id] || {};
  const settingsOf = id => addonsCfg(id).settings || {};
  const enabledOf = a =>
    a.manifest.enabledOption ? config.options()[a.manifest.enabledOption] !== false : addonsCfg(a.id).enabled !== false;
  // whether an add-on is on now: one whose switch is an option follows that option, also when another screen changes it; the others
  // keep what was read at start or set with /enable
  const isOn = a => (a.manifest && a.manifest.enabledOption ? enabledOf(a) : a.enabled);
  const find = id => list.filter(x => x.id === id)[0];
  const paused = () => fs.existsSync(path.join(path.dirname(P.ADDONS), 'DISABLE-ADDONS')) || fs.existsSync(path.join(P.ADDONS, 'DISABLE'));

  // the ctx an add-on gets: its folders, its settings and a log line; fetch, notify and LG's services only with the permission; never
  // exec or the other parts of the service (a bundled add-on is part of the package and gets the service's own ctx as well)
  function addonCtx(a) {
    const dataDir = path.join(P.ADDON_DATA, a.id);
    nc.mkdirp(dataDir);
    const perms = a.manifest.permissions;
    const c = {
      id: a.id,
      dir: a.dir,
      dataDir,
      proc: P.PROC, // the TV's /proc, for add-ons that read system counters (the tests move it)
      util: { lanIp: web.lanIp, randomInt: nc.randomInt, mkdirp: nc.mkdirp },
      log: m => console.log('addon ' + a.id + ': ' + String(m).slice(0, 300)),
      settings: {
        get: () => Object.assign({}, settingsOf(a.id)),
        set: obj =>
          config.update('addon:' + a.id, cfg => {
            cfg.addons = cfg.addons || {};
            cfg.addons[a.id] = Object.assign({}, cfg.addons[a.id], { settings: Object.assign({}, (cfg.addons[a.id] || {}).settings, obj) });
          }),
      },
    };
    // its cards on Home have changed: they are read again at the next look
    if (a.manifest.provides.indexOf('watch') >= 0)
      c.changed = () => {
        const w = ctx.feature && ctx.feature('watch');
        if (w && w.changed) w.changed();
      };
    if (a.bundled) return Object.assign({}, ctx, c);
    if (perms.indexOf('net.fetch') >= 0 || perms.indexOf('net.local') >= 0) c.fetch = fetchFor(a.manifest);
    // LG's services, only the calls the manifest lists (a prefix of the uri), and as the app it names: nothing else of the TV
    if (perms.indexOf('luna') >= 0 && ctx.luna) {
      const allowed = a.manifest.luna;
      c.luna = (uri, payload, o) => {
        const e = allowed.filter(x => String(uri).indexOf(x.uri) === 0)[0];
        if (!e) return Promise.resolve({ returnValue: false, errorText: 'this add-on may not call ' + String(uri).slice(0, 80) });
        return ctx.luna(uri, payload, Object.assign({ wait: Math.min(+(o && o.wait) || 5000, 20000) }, e.as ? { appId: e.as } : {}));
      };
    }
    if (perms.indexOf('notify') >= 0 && ctx.feature('notify')) c.notify = body => ctx.feature('notify').show(body);
    return c;
  }

  // the service's fetch.js as an add-on gets it: the TV's own programs only on the ports its manifest lists (no redirects there), and
  // with net.fetch every other machine, never the TV under another name
  function fetchFor(m) {
    const net = m.permissions.indexOf('net.fetch') >= 0;
    const opts = (url, o) => {
      const port = /^http:\/\/127\.0\.0\.1:(\d{1,5})(?:[/?]|$)/.exec(String(url));
      if (port && m.local.indexOf(+port[1]) >= 0) return Object.assign({}, o, { redirects: 0, refuseLocal: false });
      if (!net) throw new Error('this add-on may only ask ' + m.local.map(p => '127.0.0.1:' + p).join(', '));
      return Object.assign({}, o, { refuseLocal: true });
    };
    return {
      read: async (url, o) => fetch.read(url, opts(url, o)),
      open: async (url, o) => fetch.open(url, opts(url, o)),
      toFile: async (url, file, o) => fetch.toFile(url, file, opts(url, o)),
    };
  }

  // read one folder into the list (not started); a bundled add-on wins over an installed one with the same id
  function scanOne(dir, name, bundled) {
    if (!bundled && find(name)) return null;
    // where it came from is its record's, also when it does not load: only that source may repair or replace it
    const a = {
      id: name,
      dir,
      bundled,
      source: bundled ? '' : sourceOf(name),
      manifest: null,
      enabled: false,
      status: 'failed',
      error: '',
      mod: null,
    };
    // an installed add-on is read only when its files are the ones its install checked (a bundled one is part of the package)
    const wrong = bundled ? '' : verify(dir, name);
    const r = wrong ? { error: 'not loaded: ' + wrong } : check(readJson(path.join(dir, 'addon.json')), ctx.version);
    if (r.error) a.error = r.error;
    else if (r.manifest.id !== name) a.error = 'the folder name must be the id (' + r.manifest.id + ')';
    else if (find(name)) return null;
    else {
      a.manifest = r.manifest;
      if (!bundled) a.manifest.routes = []; // old API paths and option switches are for the package's own add-ons
      if (!bundled) a.manifest.enabledOption = '';
      a.enabled = enabledOf(a);
      // an add-on whose switch is an option stays loaded: the pages read the option and the manager's screen needs the service
      a.status = paused() ? 'paused' : a.enabled || a.manifest.enabledOption ? 'ready' : 'off';
      if (a.status === 'paused') a.error = 'DISABLE-ADDONS is present';
    }
    list.push(a);
    return a;
  }

  // create the service part of a ready add-on
  function activate(a) {
    if (a.status !== 'ready') return;
    try {
      a.mod = require(path.join(a.dir, a.manifest.entry.service)).create(addonCtx(a));
      a.status = 'running';
    } catch (e) {
      a.status = 'failed';
      a.error = String((e && e.message) || e).slice(0, 200);
      console.error('addon ' + a.id + ' failed to load: ' + ((e && e.stack) || e));
    }
  }
  function startOne(a) {
    if (a.status !== 'running' || !a.mod || typeof a.mod.start !== 'function') return;
    try {
      a.mod.start();
    } catch (e) {
      a.status = 'failed';
      a.error = String((e && e.message) || e).slice(0, 200);
      console.error('addon ' + a.id + ' failed to start: ' + ((e && e.stack) || e));
      // whatever start() set up before it failed (a listener, a timer) is stopped here
      try {
        if (typeof a.mod.stop === 'function') a.mod.stop();
      } catch (e2) {
        console.error('addon ' + a.id + ' failed to stop after a failed start: ' + ((e2 && e2.stack) || e2));
      }
      a.mod = null;
    }
  }

  function load() {
    list.length = 0;
    unfinished()
      .filter(id => id !== installing)
      .forEach(settle);
    for (const where of [
      { root: P.ADDONS_BUNDLED, bundled: true },
      { root: P.ADDONS, bundled: false },
    ]) {
      let names = [];
      try {
        names = fs.readdirSync(where.root).sort();
      } catch (_) {}
      for (const n of names) {
        if (n.charAt(0) === '.') continue; // staging folders and the install records
        const dir = path.join(where.root, n);
        let isDir = false;
        try {
          // an installed add-on's folder itself must not be a link (its record only covers what is inside it)
          isDir = (where.bundled ? fs.statSync(dir) : fs.lstatSync(dir)).isDirectory();
        } catch (_) {}
        if (isDir) scanOne(dir, n, where.bundled);
      }
    }
    list.forEach(activate);
  }

  const info = a => ({
    id: a.id,
    name: a.manifest ? a.manifest.name : a.id,
    version: a.manifest ? a.manifest.version : '',
    kind: a.manifest ? a.manifest.kind : '',
    description: a.manifest ? a.manifest.description : '',
    permissions: a.manifest ? a.manifest.permissions : [],
    luna: a.manifest ? a.manifest.luna.map(l => l.uri) : [],
    local: a.manifest ? a.manifest.local : [],
    source: a.source || '',
    enabled: isOn(a),
    status: a.status,
    error: a.error,
    bundled: a.bundled,
  });

  // ---- the catalog ----
  // addons/ of the repository the updates come from (updates.repo(): this fork, or the one D/source names), on its main branch or the
  // branch D/source names, as the themes are read
  const catalogUrl = () => {
    if (process.env.CYTV_ADDONS_URL) return process.env.CYTV_ADDONS_URL;
    let ref = '';
    try {
      ref = fs.readFileSync(P.SOURCE, 'utf8').trim().split(/\s+/)[1];
    } catch (_) {}
    return (
      'https://raw.githubusercontent.com/' +
      require('./updates').repo() +
      '/' +
      (/^[\w./-]{1,60}$/.test(ref || '') ? ref : 'main') +
      '/addons'
    );
  };
  const get = (url, max) =>
    fetch
      .read(url, {
        headers: { 'User-Agent': 'cleanyourtv-addons' },
        maxBytes: max,
        totalMs: 30000,
        idleMs: 10000,
        redirects: 3,
        allowHttp: () => !!process.env.CYTV_ADDONS_URL, // plain http only for the tests' stand-in server
        statusText: st => (st === 404 ? 'not found on GitHub' : 'GitHub answered ' + st),
      })
      .then(r => r.body);
  const errText = e => String((e && e.message) || e).slice(0, 160);
  // where add-ons come from: this fork's catalog, and the sources the owner added on this TV (sources.js), each read its own way
  const OWN = 'cleanyourtv';
  const places = () => {
    const s = ctx.feature('sources');
    return [{ key: OWN, name: 'CleanYourTV', read: (p, max) => get(catalogUrl() + '/' + p, max) }].concat(s && s.all ? s.all() : []);
  };
  const place = key => places().filter(p => p.key === (key || OWN))[0];
  const index = async p => cleanIndex(JSON.parse((await p.read('index.json', MAX_INDEX)).toString('utf8')));

  // what every place offers. An add-on that is installed is only updated from the place it came from: the same id elsewhere is
  // another add-on (taken: true), so one list can never replace what another installed
  async function catalog() {
    const all = await Promise.all(
      places().map(p =>
        index(p).then(
          entries => ({ p, entries, error: '' }),
          e => ({ p, entries: [], error: errText(e) })
        )
      )
    );
    return {
      addons: all.reduce((out, x) => out.concat(x.entries.map(e => offer(e, x.p))), /** @type {any[]} */ ([])),
      error: all.filter(x => x.p.key === OWN)[0].error,
      errors: all.filter(x => x.error).map(x => ({ source: x.p.key, name: x.p.name, error: x.error })),
    };
  }
  function offer(e, p) {
    const a = find(e.id),
      mine = !!a && !a.bundled && (a.source || OWN) === p.key;
    return {
      id: e.id,
      name: e.name,
      version: e.version,
      description: e.description,
      kind: e.kind,
      permissions: e.permissions,
      luna: e.luna,
      local: e.local,
      source: p.key,
      sourceName: p.name,
      installed: mine && a && a.manifest ? a.manifest.version : '',
      bundled: !!(a && a.bundled),
      taken: !!a && !mine,
      // one that no longer loads (its files changed) can be installed again
      update: mine && !!a && (a.manifest ? version.cmp(e.version, a.manifest.version) > 0 : true),
    };
  }

  let installing = '';
  async function install(id, from) {
    if (installing) return { error: 'another add-on is being installed (' + installing + ')' };
    installing = id;
    try {
      return await installNow(id, from || OWN);
    } finally {
      installing = '';
    }
  }
  async function installNow(id, from) {
    const a0 = find(id),
      p = place(from);
    if (a0 && a0.bundled) return { error: 'this add-on ships with CleanYourTV' };
    if (!p) return { error: 'there is no such source' };
    if (a0 && (a0.source || OWN) !== p.key) return { error: 'an add-on with this id is installed from another source; remove it first' };
    const dest = path.join(P.ADDONS, id),
      was = fs.existsSync(dest);
    let e = null;
    try {
      e = (await index(p)).filter(x => x.id === id)[0];
    } catch (err) {
      return { error: errText(err) };
    }
    if (!e) return { error: 'not in the catalog' };
    const stage = path.join(P.ADDONS, '.staging-' + id);
    rmrf(stage);
    settle(id); // an earlier update that did not finish: its version before is not lost to this one
    try {
      for (const f of Object.keys(e.files)) {
        const buf = await p.read('catalog/' + id + '/' + f, MAX_FILE);
        if (sha256(buf) !== e.files[f]) throw new Error(f + ' does not match the catalog (nothing was installed)');
        nc.mkdirp(path.dirname(path.join(stage, f)));
        writeSynced(path.join(stage, f), buf);
      }
      const r = check(readJson(path.join(stage, 'addon.json')), ctx.version);
      if (r.error) throw new Error(r.error);
      if (r.manifest.id !== id || r.manifest.version !== e.version) throw new Error('addon.json does not match the catalog entry');
      // what the person was shown (the index) must be what the add-on asks for
      const same = (x, y) => JSON.stringify(x.slice().sort()) === JSON.stringify(y.slice().sort());
      if (
        r.manifest.kind !== e.kind ||
        !same(r.manifest.permissions, e.permissions) ||
        !same(
          r.manifest.luna.map(l => l.uri),
          e.luna
        ) ||
        !same(r.manifest.local, e.local)
      )
        throw new Error('addon.json asks for other permissions than the catalog entry lists (nothing was installed)');
      if (!fs.existsSync(path.join(stage, r.manifest.entry.service))) throw new Error('the service file is missing');
      // remove() refuses while this runs; this is a folder taken away in any other way
      if (was && !fs.existsSync(dest)) throw new Error('the add-on was removed while it was being installed');
    } catch (err) {
      rmrf(stage);
      return { error: errText(err) };
    }
    // the version before is kept until the new one runs: one that does not start is put back, record and all
    const had = fs.existsSync(dest),
      rec = JSON.stringify({ id, version: e.version, source: p.key, files: e.files });
    let recBefore = '';
    try {
      recBefore = fs.readFileSync(recordFile(id), 'utf8');
    } catch (_) {}
    const ran = !!a0 && a0.status === 'running';
    if (a0) unload(a0);
    try {
      if (had) {
        if (recBefore) writeRecord(oldRecord(id), recBefore);
        fs.renameSync(dest, oldDir(id));
      }
      writeRecord(recordFile(id), rec);
      fs.renameSync(stage, dest);
    } catch (err) {
      settle(id);
      if (!had) unlink(recordFile(id));
      rmrf(stage);
      if (a0 && fs.existsSync(dest)) bring(dest, id);
      return { error: errText(err) };
    }
    const n = bring(dest, id);
    if (n && n.status === 'failed' && ran && recBefore) {
      const why = n.error;
      unload(n);
      putBack(id);
      bring(dest, id);
      return { error: e.version + ' did not start (' + why + '); the version before is back', rolledBack: true };
    }
    if (!verify(dest, id)) forgetOld(id);
    return { id, version: e.version, restartNeeded: false };
  }
  // load and start an installed add-on's folder now
  function bring(dir, id) {
    const n = scanOne(dir, id, false);
    if (n) {
      activate(n);
      startOne(n);
    }
    return n;
  }
  // stop an installed add-on and forget its code, so another version can be loaded without restarting the service
  function unload(a) {
    if (a.mod && typeof a.mod.stop === 'function') {
      try {
        a.mod.stop();
      } catch (e) {
        console.error('addon ' + a.id + ' failed to stop: ' + ((e && e.stack) || e));
      }
    }
    a.mod = null;
    let real = a.dir;
    try {
      real = fs.realpathSync(a.dir); // require() keeps modules by their real path
    } catch (_) {}
    for (const k of Object.keys(require.cache))
      if (k.indexOf(real + path.sep) === 0 || k.indexOf(a.dir + path.sep) === 0) delete require.cache[k];
    if (list.indexOf(a) >= 0) list.splice(list.indexOf(a), 1);
  }

  function remove(id) {
    if (installing === id) return { error: 'this add-on is being installed; remove it when that has finished' };
    const a = find(id);
    if (!a) return { error: 'not installed' };
    if (a.bundled) return { error: 'this add-on ships with CleanYourTV; switch it off instead' };
    unload(a); // its port and timers end now (stop)
    forgetOld(id); // first: a version before must not bring a removed add-on back
    rmrf(a.dir);
    unlink(recordFile(id));
    return { id, restartNeeded: false };
  }

  // the old API paths a bundled add-on still answers (manifest "routes"); only while it runs
  const under = (r, u) => (r.charAt(r.length - 1) === '/' ? u.indexOf(r) === 0 : u === r || u.indexOf(r + '/') === 0);
  const legacy = u => list.filter(a => a.bundled && a.status === 'running' && a.mod && a.manifest.routes.some(r => under(r, u)))[0];
  const match = u => u === '/api/addons' || u.indexOf('/api/addons/') === 0 || !!legacy(u);

  async function viaAddon(a, req, res, sub, body) {
    if (typeof a.mod.handle !== 'function') return web.notFound(res);
    try {
      return await a.mod.handle(req, res, sub, body);
    } catch (e) {
      console.error('addon ' + a.id + ': ' + sub + ': ' + ((e && e.stack) || e));
      if (!res.headersSent) web.json(res, { error: 'the add-on failed: ' + String((e && e.message) || e).slice(0, 200) }, 500);
      else res.end();
    }
  }

  async function handle(req, res, u, body) {
    const old = legacy(u);
    if (old) return viaAddon(old, req, res, u, body); // an old path: the add-on sees the whole path
    if (u === '/api/addons' && req.method === 'GET') return web.json(res, { addons: list.map(info), paused: paused() });
    if (u === '/api/addons/catalog' && req.method === 'GET') return web.json(res, await catalog());
    if ((u === '/api/addons/install' || u === '/api/addons/remove') && req.method === 'POST') {
      const b = await body(req);
      if (!ID.test(b.id || '')) return web.json(res, { error: 'bad id' }, 400);
      const r = u === '/api/addons/install' ? await install(b.id, typeof b.source === 'string' ? b.source : '') : remove(b.id);
      return web.json(res, r, r.error ? 400 : 200);
    }
    const m = /^\/api\/addons\/([a-z][a-z0-9-]*)(\/.*)?$/.exec(u);
    const a = m && find(m[1]);
    if (!a) return web.notFound(res);
    if (!m[2]) return web.json(res, info(a));
    if (m[2] === '/enable' && req.method === 'POST') {
      const b = await body(req);
      if (typeof b.enabled !== 'boolean') return web.json(res, { error: 'enabled must be true or false' }, 400);
      if (!a.manifest) return web.json(res, { error: 'this add-on cannot be switched on: ' + a.error }, 400);
      const opt = a.manifest.enabledOption,
        changed = b.enabled !== isOn(a);
      config.update('addon:' + a.id, cfg => {
        if (opt) cfg.options = Object.assign({}, cfg.options, { [opt]: b.enabled });
        else {
          cfg.addons = cfg.addons || {};
          cfg.addons[a.id] = Object.assign({}, cfg.addons[a.id], { enabled: b.enabled });
        }
      });
      a.enabled = b.enabled;
      // an add-on switched by an option stays loaded and the pages read the option: no restart for it
      return web.json(res, { id: a.id, enabled: b.enabled, restartNeeded: changed && !opt });
    }
    if (a.status !== 'running' || !a.mod) return web.notFound(res);
    return viaAddon(a, req, res, m[2], body);
  }

  function start() {
    load();
    list.forEach(startOne);
    // a bundled add-on that is not running may have left something on the TV from an earlier run (Sonos: LG's volume bar hidden)
    for (const a of list.filter(x => x.bundled && x.manifest && x.status !== 'running')) {
      try {
        const m = require(path.join(a.dir, a.manifest.entry.service));
        if (m.tidy) Promise.resolve(m.tidy(ctx)).catch(e => console.error('addon ' + a.id + ': tidy: ' + e.message));
      } catch (e) {
        console.error('addon ' + a.id + ': tidy: ' + e.message);
      }
    }
  }

  // the service part of a running add-on: how a part of the core reaches an add-on (a hook), never the other way round
  const module = id => {
    const a = find(id);
    return a && a.status === 'running' && a.mod ? a.mod : null;
  };

  // the running add-ons that give the core something: [{id, title, apps, tint, bundled, part}] with part the add-on's mod.watch or
  // mod.where. The core asks for them each time, so one switched on, off, installed or removed is noticed at once
  const providers = what =>
    list
      .slice()
      .sort((x, y) => (x.bundled ? 1 : 0) - (y.bundled ? 1 : 0)) // what the owner installed goes first
      .filter(a => a.status === 'running' && a.mod && isOn(a) && a.manifest.provides.indexOf(what) >= 0 && a.mod[what])
      .map(a => ({
        id: a.id,
        title: a.manifest.name,
        apps: a.manifest.apps,
        tint: a.manifest.tint,
        local: a.manifest.local,
        bundled: a.bundled,
        part: a.mod[what],
      }));
  // the programs on the TV that add-ons belong to, for TV health and the list of open ports: [{id, title, process, ports}]
  const programs = () =>
    list
      .filter(a => a.manifest && (a.manifest.process || a.manifest.local.length))
      .map(a => ({ id: a.id, title: a.manifest.name, process: a.manifest.process, ports: a.manifest.local }));

  return {
    name: 'addons',
    prefix: '/api/addons',
    match,
    module,
    providers,
    programs,
    handle,
    start,
    load,
    catalog,
    // an entry of an earlier catalog() as things stand now: installed, update and taken (sources.js keeps the last read)
    restate: x => offer(x, { key: x.source, name: x.sourceName }),
    install,
    remove,
    list: () => list.map(info),
  };
}

module.exports = { create, check, cleanIndex, KINDS, PERMISSIONS, PROVIDES };
