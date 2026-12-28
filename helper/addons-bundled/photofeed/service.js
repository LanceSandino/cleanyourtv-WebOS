// Photo feed for the screensaver: photos from any server that offers the read-only photo feed (docs/screensaver.md has the
// contract): GET /api/feed/photos gives the photo ids with an ETag, GET /api/feed/photos/<id>?w=1920
// one photo as JPEG, both with Authorization: Bearer <token>. It is set up with the server's setup code, "cyfp1." + base64url JSON
// {u: the https address, t: the token, ca: the server's root certificate as base64 DER}; with ca, that certificate is the only one
// trusted for the server.
// The TV never holds the library: the ids are read every hour, and a photo is fetched when it is about to be shown (and the one after
// it). Photos are kept in memory (MEM_FILES) to be shown; only a small offline set goes to the TV's flash storage (DISK_FILES,
// DISK_BYTES), filled slowly (the first DISK_WARM at once, then at most one new photo every DISK_EVERY_MS) and only while the storage
// has MIN_FREE_KB free, so a screensaver changing photos all evening does not wear the flash. A photo chosen as the wallpaper
// (cfg.wall.pick 'f/<id>') is always kept on disk. A photo hidden or removed on the server leaves memory and disk at the next read. The shuffled order is saved with the ids, so a restart goes on
// where it was instead of starting a new round. The token stays in config.json (root only), never returned.
//   GET  /api/photofeed/status        {configured, host, tokenHint, pinned, photos, cached, lastSync, tried, error}
//   GET  /api/photofeed/next          {id, date, caption, width, height, color}: the photo to show next, already in the cache, with what
//                                     the feed says of it (all but id optional); {id: null, reason} when there is none
//   GET  /api/photofeed/photo/<id>    the photo (JPEG)
//   POST /api/photofeed/setup {code}  POST /api/photofeed/refresh  POST /api/photofeed/disconnect
// The wallpapers phone page calls setup() too: a setup code is too long to type with a remote.
const fs = require('fs'),
  path = require('path');
const P = require('../../paths'),
  web = require('../../web'),
  fetch = require('../../fetch'),
  nc = require('../../netcompat'),
  { URL } = nc;
const { imageType } = require('../../imagetype');
const diag = require('../../diag');

const DIR = P.D + '/photofeed',
  CACHE = DIR + '/cache',
  STATE = DIR + '/list.json',
  META_V = 2; // 2: a day the photos were added that many share is left out (metaOf)
const MEM_FILES = 8,
  DISK_FILES = 20,
  DISK_BYTES = 24 * 1024 * 1024,
  DISK_WARM = 5,
  DISK_EVERY_MS = 30 * 60 * 1000,
  MIN_FREE_KB = 300 * 1024,
  PHOTO_MAX = 8 * 1024 * 1024,
  WIDTH = 1920,
  LIST_MS = 3600 * 1000;
const ID = /^[A-Za-z0-9_-]{1,64}$/,
  PREFIX = 'cyfp1.';

const b64 = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
// a certificate (DER, base64 or base64url) as PEM; '' when it does not look like one
function pem(s) {
  const der = b64(s);
  if (der.length < 100 || der[0] !== 0x30) return '';
  const lines = der.toString('base64').match(/.{1,64}/g) || [];
  return '-----BEGIN CERTIFICATE-----\n' + lines.join('\n') + '\n-----END CERTIFICATE-----\n';
}
// the setup code -> {url, token, ca} or {error}
function parseCode(code) {
  const s = String(code || '').replace(/\s+/g, '');
  if (s.indexOf(PREFIX) !== 0) return { error: 'This is not a photo feed setup code.' };
  let j = null;
  try {
    j = JSON.parse(b64(s.slice(PREFIX.length)).toString('utf8'));
  } catch (_) {}
  if (!j || typeof j !== 'object' || typeof j.u !== 'string' || typeof j.t !== 'string')
    return { error: 'The setup code is damaged. Copy it again.' };
  let u;
  try {
    u = new URL(j.u);
  } catch (_) {
    return { error: 'The setup code has no valid address.' };
  }
  if (u.protocol !== 'https:') return { error: 'The photo feed must use https.' };
  if (!/^[\x21-\x7e]{20,200}$/.test(j.t)) return { error: 'The setup code has no valid token.' };
  let ca = '';
  if (j.ca !== undefined) {
    ca = typeof j.ca === 'string' && /^[A-Za-z0-9+/=_-]{100,8000}$/.test(j.ca) ? pem(j.ca) : '';
    if (!ca) return { error: 'The certificate in the setup code is damaged.' };
  }
  return { url: u.protocol + '//' + u.host, token: j.t, ca };
}
// our own sentences, told as they are; any other message stays in the log
const OWN_ERRORS = ['the photo feed sent something that is not a JPEG', 'the address must not point at the TV itself'];
// a TLS or connection error in words a person can act on
function plain(e) {
  const m = String((e && e.message) || e);
  if (e && e.status === 401) return 'The photo feed refused the token. Set it up again with a new setup code.';
  if (e && e.status === 403) return 'The photo feed refused the token. Set it up again with a new setup code.';
  if (/certificate|self.signed|altnames|issuer|CERT_|SSL|TLS/i.test(m))
    return "The photo feed's certificate does not match the setup code.";
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|timed out/i.test(m)) return 'The photo feed did not answer.';
  if (e && e.status) return 'The photo feed answered with an error.';
  return web.fail(e, 'photofeed', 'The photo feed could not be read.', OWN_ERRORS);
}
// Fisher-Yates with an unbiased random index
function shuffled(ids) {
  const a = ids.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = nc.randomInt(0, i + 1),
      t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

// what the screensaver's frame shows and lays out by, per photo of the feed's list (see the comment inside)
function metaOf(list) {
  // what the screensaver's frame shows and lays out by: the day it was taken (else added), a caption, the size; all optional.
  // A day it was added that many photos share is the day they were brought in together (a server may send only createdAt,
  // and then a whole import has one day): not a day to show, so only a takenAt, or an added day
  // shared by few, is kept
  const meta = {};
  const dayOf = v => (/^\d{4}-\d{2}-\d{2}/.exec(String(v || '')) || [])[0] || '';
  const added = {};
  for (const p of list) if (!dayOf(p.takenAt) && dayOf(p.createdAt)) added[dayOf(p.createdAt)] = (added[dayOf(p.createdAt)] || 0) + 1;
  const bulk = Math.max(10, Math.ceil(list.length * 0.2));
  for (const p of list) {
    const m = {},
      day = dayOf(p.takenAt) || (dayOf(p.createdAt) && added[dayOf(p.createdAt)] < bulk ? dayOf(p.createdAt) : '');
    if (day) m.d = day;
    if (typeof p.caption === 'string' && p.caption.trim())
      m.c = p.caption
        .replace(/[\u0000-\u001f\s]+/g, ' ')
        .trim()
        .slice(0, 80);
    if (p.width > 0 && p.height > 0 && p.width < 100000 && p.height < 100000) {
      m.w = Math.round(p.width);
      m.h = Math.round(p.height);
    }
    if (typeof p.color === 'string' && /^#[0-9a-f]{6}$/i.test(p.color)) m.k = p.color.toLowerCase();
    if (Object.keys(m).length) meta[String(p.id)] = m;
  }
  return meta;
}

function create(ctx) {
  const config = ctx.config;
  const feedCfg = () => {
    const f = config.get().photoFeed;
    return f && typeof f.url === 'string' && typeof f.token === 'string' ? f : null;
  };
  // the photo ids and how they were read: kept on disk so the screensaver also starts with the server away
  let st = null;
  function state() {
    if (st) return st;
    try {
      st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    } catch (_) {
      st = {};
    }
    st.ids = Array.isArray(st.ids) ? st.ids.filter(id => ID.test(id)) : [];
    st.meta = st.meta && typeof st.meta === 'object' ? st.meta : {};
    // a list saved before import days were left out (META_V): its days are thinned the same way now (a day many share goes), and
    // the list is read whole at the next look (no ETag), which gives back the days the photos were taken
    if (st.metaV !== META_V) {
      const ms = Object.keys(st.meta).map(k => st.meta[k]),
        count = {};
      for (const m of ms) if (m && m.d) count[m.d] = (count[m.d] || 0) + 1;
      const bulk = Math.max(10, Math.ceil(ms.length * 0.2));
      for (const m of ms) if (m && m.d && count[m.d] >= bulk) delete m.d;
      st.etag = '';
      st.metaV = META_V;
    }
    return st;
  }
  // the round so far is saved with the ids: at once when a new round starts or the list changes, otherwise at most every SAVE_MS,
  // so the TV's flash is not written for every photo (a restart may show a few photos of the round again)
  const SAVE_MS = ctx.saveMs !== undefined ? ctx.saveMs : 10 * 60 * 1000;
  let savedAt = 0;
  function save() {
    if (restored) {
      state().queue = queue;
      state().last = last;
    }
    savedAt = Date.now();
    nc.mkdirp(DIR);
    const tmp = STATE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state()));
    fs.renameSync(tmp, STATE);
  }
  const fileOf = id => path.join(CACHE, id + '.jpg');
  function cached() {
    let names = [];
    try {
      names = fs.readdirSync(CACHE);
    } catch (_) {}
    const out = [];
    for (const n of names) {
      const m = /^([A-Za-z0-9_-]{1,64})\.jpg$/.exec(n);
      if (!m) continue;
      try {
        const s = fs.statSync(path.join(CACHE, n));
        out.push({ id: m[1], at: s.mtime.getTime(), size: s.size });
      } catch (_) {}
    }
    return out.sort((a, b) => b.at - a.at); // the most recently shown first
  }
  const unlink = f => {
    try {
      fs.unlinkSync(f);
    } catch (_) {}
  };
  // the offline set within its limits: the oldest written leave first, never the chosen wallpaper
  function trim() {
    let n = 0,
      bytes = 0;
    const pin = pinned();
    for (const c of cached()) {
      if (c.id === pin) continue;
      n++;
      bytes += c.size;
      if (n > DISK_FILES || bytes > DISK_BYTES) unlink(fileOf(c.id));
    }
  }
  // photos that are no longer in the list (hidden or removed on the server) leave the TV
  function purge() {
    const ids = {};
    for (const id of state().ids) ids[id] = 1;
    for (const c of cached()) if (!ids[c.id]) unlink(fileOf(c.id));
    mem = mem.filter(x => ids[x.id]);
  }

  const headers = (f, extra) =>
    Object.assign(
      { authorization: 'Bearer ' + f.token, 'user-agent': 'cleanyourtv-photofeed', accept: 'application/json, image/jpeg' },
      extra
    );
  // https only, no redirects (the token must not follow one to another host), and with a ca only that certificate is trusted
  const opts = (f, extra) => Object.assign({ allowHttp: false, redirects: 0, ca: f.ca || undefined, idleMs: 20000 }, extra);

  async function readIds(f, etag) {
    const r = await fetch.read(
      f.url + '/api/feed/photos',
      opts(f, { anyStatus: true, totalMs: 45000, maxBytes: 4 * 1024 * 1024, headers: headers(f, etag ? { 'if-none-match': etag } : {}) })
    );
    if (r.status === 304) return null;
    if (r.status !== 200) throw fetch.fail('HTTP ' + r.status, 'status', r.status);
    const j = JSON.parse(r.body.toString('utf8'));
    const list = (Array.isArray(j && j.photos) ? j.photos : []).filter(p => p && ID.test(String(p.id || ''))).slice(0, 20000);
    const meta = metaOf(list);
    return { ids: list.map(p => String(p.id)), meta, etag: String(r.headers.etag || '') };
  }
  // read the ids again (every hour, and when the screensaver asks after an hour); a 304 keeps what is there
  let reading = null;
  function refresh() {
    const f = feedCfg();
    if (!f) return Promise.resolve(status());
    if (reading) return reading;
    const s = state();
    reading = readIds(f, s.ids.length ? s.etag : '')
      .then(
        got => {
          if (got) {
            // the round goes on: photos gone from the list leave it, new ones join it
            restore();
            const was = {},
              now = {};
            for (const id of s.ids) was[id] = 1;
            for (const id of got.ids) now[id] = 1;
            // (no round going yet: the next one takes every photo)
            queue = queue.length ? queue.filter(id => now[id]).concat(shuffled(got.ids.filter(id => !was[id]))) : [];
            s.ids = got.ids;
            s.meta = got.meta;
            s.metaV = META_V;
            s.etag = got.etag;
            purge();
          }
          s.ok = s.tried = Date.now();
          s.error = '';
        },
        e => {
          s.tried = Date.now();
          s.error = plain(e);
        }
      )
      .then(() => {
        reading = null;
        save();
        return status();
      });
    return reading;
  }

  // ---- the order: shuffled, every photo once before any comes back, and never the same one twice in a row ----
  let queue = [],
    last = '',
    restored = false;
  // the round where it was before a restart (only ids still in the list)
  function restore() {
    if (restored) return;
    restored = true;
    const s = state(),
      valid = {};
    for (const id of s.ids) valid[id] = 1;
    queue = (Array.isArray(s.queue) ? s.queue : []).filter(id => typeof id === 'string' && valid[id]);
    last = typeof s.last === 'string' ? s.last : '';
  }
  function fill() {
    restore();
    queue = shuffled(state().ids);
    if (queue.length > 1 && queue[0] === last) queue.push(queue.shift());
    save();
  }
  function pick() {
    restore();
    // the photo on the screen comes back later, not now
    if (!queue.length || (queue[0] === last && queue.length === 1)) fill();
    else if (queue[0] === last) queue.push(queue.shift());
    last = queue.shift() || '';
    if (Date.now() - savedAt >= SAVE_MS) save();
    return last;
  }
  function peek() {
    restore();
    if (!queue.length) fill();
    return queue[0] || '';
  }

  // ---- where a photo is kept: memory to show it, the flash storage only for a small offline set ----
  let mem = [], // [{id, buf}], the most recently used first
    lastDiskWrite = 0,
    freeKb = -1, // free space of the storage, -1 while unknown
    freeAt = 0;
  const memFiles = ctx.memFiles !== undefined ? ctx.memFiles : MEM_FILES,
    diskEvery = ctx.diskEveryMs !== undefined ? ctx.diskEveryMs : DISK_EVERY_MS;
  // the photo chosen as the wallpaper, if it is one of the feed's: kept on disk so it shows after a restart with the server away
  const pinned = () => {
    const w = config.get().wall,
      m = /^f\/([A-Za-z0-9_-]{1,64})$/.exec((w && w.pick) || '');
    return m ? m[1] : '';
  };
  function memGet(id) {
    for (let k = 0; k < mem.length; k++)
      if (mem[k].id === id) {
        const e = mem.splice(k, 1)[0];
        mem.unshift(e);
        return e.buf;
      }
    return null;
  }
  function memPut(id, buf) {
    mem = [{ id, buf }].concat(mem.filter(x => x.id !== id)).slice(0, memFiles);
  }
  // free space of the storage, looked at now and then (df; the Node of webOS 5 to 25 has no statfs)
  function checkFree() {
    if (ctx.freeKb) return (freeKb = ctx.freeKb());
    if (Date.now() - freeAt < 3600 * 1000) return freeKb;
    freeAt = Date.now();
    diag.execFile('df', ['-k', P.D], { timeout: 5000 }, (e, out) => {
      const row =
        String(out || '')
          .trim()
          .split('\n')
          .pop() || '';
      const avail = +row.split(/\s+/)[3];
      freeKb = !e && avail >= 0 ? avail : -1;
    });
    return freeKb;
  }
  // onto the storage only the first few, then one now and then, the chosen wallpaper always, and never with the storage nearly full
  function maybeDisk(id, buf) {
    const pin = id === pinned();
    if (!pin && cached().length >= DISK_WARM && Date.now() - lastDiskWrite < diskEvery) return;
    const free = checkFree();
    if (free >= 0 && free < MIN_FREE_KB) return;
    try {
      nc.mkdirp(CACHE);
      fs.writeFileSync(fileOf(id) + '.part', buf);
      fs.renameSync(fileOf(id) + '.part', fileOf(id));
      if (!pin) lastDiskWrite = Date.now();
      trim();
    } catch (e) {
      console.error('photo feed: could not keep a photo on disk: ' + e.message);
    }
  }
  // a photo to show: from memory, from the offline set, or downloaded at WIDTH (one download at a time for each photo)
  const inflight = {};
  function ensure(id) {
    const m = memGet(id);
    if (m) return Promise.resolve(m);
    try {
      const b = fs.readFileSync(fileOf(id));
      memPut(id, b);
      return Promise.resolve(b);
    } catch (_) {}
    if (inflight[id]) return inflight[id];
    const f = feedCfg();
    if (!f) return Promise.reject(new Error('not set up'));
    const p = fetch
      .read(
        f.url + '/api/feed/photos/' + encodeURIComponent(id) + '?w=' + WIDTH,
        opts(f, { totalMs: 30000, maxBytes: PHOTO_MAX, bigText: 'the photo is too large', headers: headers(f) })
      )
      .then(r => {
        if (imageType(r.body) !== 'jpg') throw new Error('the photo feed sent something that is not a JPEG');
        memPut(id, r.body);
        maybeDisk(id, r.body);
        return r.body;
      });
    inflight[id] = p.then(
      x => {
        delete inflight[id];
        return x;
      },
      e => {
        delete inflight[id];
        throw e;
      }
    );
    return inflight[id];
  }

  // the next photo for the screensaver, in the cache before it is named; the one after it is fetched meanwhile
  // a photo with what is known of it: {id, date (YYYY-MM-DD), caption, width, height, color (#rrggbb, for the mat)}
  function info(id) {
    const m = (state().meta || {})[id] || {},
      o = { id };
    if (m.d) o.date = m.d;
    if (m.c) o.caption = m.c;
    if (m.w && m.h) {
      o.width = m.w;
      o.height = m.h;
    }
    if (m.k) o.color = m.k;
    return o;
  }
  async function next() {
    if (!feedCfg()) return { id: null, reason: 'not set up' };
    if (Date.now() - (state().tried || 0) > LIST_MS) await refresh();
    restore();
    const shown = last; // what is on the screen now: a photo that could not be fetched does not replace it
    for (let i = 0; i < 3; i++) {
      const id = pick();
      if (!id) break;
      try {
        await ensure(id);
        const n = peek();
        if (n && n !== id) ensure(n).catch(() => {});
        return info(id);
      } catch (e) {
        last = shown;
        if (e && (e.status === 404 || e.status === 422)) {
          state().ids = state().ids.filter(x => x !== id); // gone on the server since the last read, or one it cannot convert
          continue;
        }
        state().error = plain(e);
        break;
      }
    }
    // the server away: what is in the cache keeps the screensaver going, and the order does not bring that photo straight back
    const c = mem
      .map(x => x.id)
      .concat(cached().map(x => x.id))
      .filter((x, k, a) => x !== shown && a.indexOf(x) === k);
    if (c.length) {
      last = c[nc.randomInt(0, c.length)];
      if (queue[0] === last) {
        if (queue.length > 1) queue.push(queue.shift());
        else fill();
      }
      return Object.assign(info(last), { offline: true });
    }
    return { id: null, reason: state().error || 'no photos' };
  }

  function status() {
    const f = feedCfg(),
      s = state();
    let host = '';
    try {
      host = f ? new URL(f.url).host : '';
    } catch (_) {}
    return {
      configured: !!f,
      host,
      tokenHint: f ? '…' + f.token.slice(-4) : '',
      pinned: !!(f && f.ca),
      photos: f ? s.ids.length : 0,
      cached: f ? cached().length : 0, // on the storage (the offline set)
      inMemory: f ? mem.length : 0,
      lastSync: s.ok || 0,
      tried: s.tried || 0,
      error: s.error || '',
    };
  }
  // whether the screensaver has feed photos to show (the launcher gets only this, never the address or the token)
  const count = () => (feedCfg() ? state().ids.length || cached().length : 0);

  // a new setup code: tried before it is saved, so a wrong one changes nothing
  async function setup(code) {
    const f = parseCode(code);
    if (f.error) return { error: f.error };
    let got;
    try {
      got = await readIds(f, '');
    } catch (e) {
      return { error: plain(e) };
    }
    config.update('photofeed', c => {
      c.photoFeed = { url: f.url, token: f.token, ca: f.ca };
    });
    for (const x of cached()) unlink(fileOf(x.id));
    mem = [];
    st = { ids: got.ids, meta: got.meta, metaV: META_V, etag: got.etag, ok: Date.now(), tried: Date.now(), error: '' };
    queue = [];
    last = '';
    restored = true;
    save();
    timer();
    return status();
  }
  function disconnect() {
    config.update('photofeed', c => {
      delete c.photoFeed;
    });
    for (const x of cached()) unlink(fileOf(x.id));
    mem = [];
    unlink(STATE);
    st = null;
    queue = [];
    last = '';
    restored = false;
    timer();
    return status();
  }

  function send(res, id) {
    return ensure(id).then(
      buf => {
        res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': buf.length, 'cache-control': 'private, max-age=86400' });
        res.end(buf);
      },
      () => web.notFound(res)
    );
  }

  async function handle(req, res, u, body) {
    const json = o => web.json(res, o);
    if (u === '/api/photofeed/status') return json(status());
    if (u === '/api/photofeed/next') return json(await next());
    const m = /^\/api\/photofeed\/photo\/([A-Za-z0-9_-]{1,64})$/.exec(u);
    if (m) return send(res, m[1]);
    if (req.method !== 'POST') return web.notFound(res);
    if (u === '/api/photofeed/setup') return json(await setup(String((await body(req, 16384)).code || '')));
    if (u === '/api/photofeed/refresh') return json(await refresh());
    if (u === '/api/photofeed/disconnect') return json(disconnect());
    return web.notFound(res);
  }

  // the hourly read of the ids runs only while a feed is set up: started by start() and setup(), stopped by disconnect() (and by the
  // timer itself when the feed was removed some other way)
  let hourly = /** @type {any} */ (null),
    /** @type {any} */ first = null, // the first read after a start
    stopped = false;
  function timer() {
    if (feedCfg() && !hourly && !stopped) {
      hourly = setInterval(() => (feedCfg() ? refresh() : timer()), LIST_MS);
      if (hourly.unref) hourly.unref();
    } else if ((stopped || !feedCfg()) && hourly) {
      clearInterval(hourly);
      hourly = null;
    }
  }
  function start() {
    stopped = false;
    timer();
    if (feedCfg() && Date.now() - (state().tried || 0) > LIST_MS) {
      first = setTimeout(refresh, 20000);
      if (first.unref) first.unref();
    }
  }
  // the add-on is taken down: its timers end; the setup code, the list and the cached photos stay
  function stop() {
    stopped = true;
    clearTimeout(first);
    timer();
    mem = [];
  }

  // the feed's photos are Wallpapers photos too (wallpapers.js lists them as f/<id> and serves them through send)
  const ids = () => (feedCfg() ? state().ids.slice() : []);
  return { name: 'photofeed', prefix: '/api/photofeed/', handle, start, stop, status, count, setup, disconnect, refresh, next, ids, send };
}

module.exports = { metaOf, create, parseCode, MEM_FILES, DISK_FILES, DISK_BYTES, DISK_WARM, MIN_FREE_KB };
