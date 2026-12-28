// Continue watching: the episodes and films a highlighted app on Home shows in a row under it (app/src/js/watch.js), things started
// and not finished, never app shortcuts. From the running add-ons that have such cards (addons.js providers('watch'): Plex, and what the
// owner installed), Stremio and Disney+ once linked (stremio.js, disney.js: what is partly watched), and for the other apps the row
// LG's own Home shows under them (lgrows.js, without LG's advertisements; not Disney+'s once it is linked; with LG's picks switched
// off, watch.lgPicks false, only the rows the apps wrote themselves, and LG's content miner is not read).
// Read here, by the root service; the pictures are fetched here and served from memory, so the Home page never contacts another site.
// An add-on's cards are checked before Home gets them (cardOf) and one that is slow or fails leaves the others.
//   GET /api/watch/rows        {items: [{key, group, title, sub, img, progress, next, whole, launch: {id, params}, source, pick}],
//                              sources: [{name, title, apps, tint, account}]} (sources: the add-ons that give cards, also one that is
//                              switched off in watch.off; account: it is linked with a code; whole: Remove takes the whole show)
//                              (pick: on LG's rows, true for what LG's servers chose, false for a row the app wrote itself)
//                              (group: what Remove on Home takes away, a whole show or a film; the launcher keeps that list)
//   GET /api/watch/img/<id>    a picture named in items, from memory
//   known()                    the items of the last read, without reading (search.js looks titles up in them)
//   GET /api/watch/accounts    {plex: {linked, server, state, code, url, error}, stremio: {...}, disney: {...}} (never a key)
//   POST /api/watch/link {service: 'plex'|'stremio'|'disney'}  -> {code, url}    POST /api/watch/unlink {service}
const crypto = require('crypto');
const web = require('./web'),
  fetch = require('./fetch'),
  DISNEY_APP = require('./disney').APP;

const ROWS_MS = 20 * 1000,
  SOURCE_MS = 9 * 1000, // an add-on that takes longer is left out of this read
  IMG_MAX = 200, // pictures named (an address each)
  IMG_BYTES = 1024 * 1024, // one picture at most
  IMG_TOTAL = 12 * 1024 * 1024; // the pictures kept in memory at most (the oldest are dropped, fetched again when shown)
// pictures only from the services' own image hosts
const METAHUB = /^https:\/\/images\.metahub\.space\/[a-z]+\/[a-z]+\/tt\d+\/img$/,
  DISNEY_IMG =
    /^https:\/\/disney\.images\.edge\.bamgrid\.com\/ripcut-delivery\/v2\/variant\/disney\/[0-9a-f-]{36}\/scale\?width=\d+&aspectRatio=1\.78&format=jpeg$/,
  LG_IMG = /^https?:\/\/(aic\.imagesvc\.lgtvcommon\.com|ngfts\.lge\.com)\//;

// an add-on's card as Home gets it: texts of a sane length, a launch only into the add-on's own apps; null when it is not one
const text = (v, n) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, n);
function cardOf(it, p, pic) {
  if (!it || typeof it !== 'object' || !text(it.title, 200).trim() || !it.launch || p.apps.indexOf(it.launch.id) < 0) return null;
  const key = text(it.key, 200),
    group = text(it.group, 170),
    params = it.launch.params && typeof it.launch.params === 'object' ? it.launch.params : {};
  if (!key || !/^[a-z]+:./.test(group) || JSON.stringify(params).length > 4096) return null;
  const n = Number(it.progress),
    out = /** @type {any} */ ({
      key: key.indexOf(p.id + '-') === 0 ? key : p.id + '-' + key,
      group,
      source: p.id,
      title: text(it.title, 200),
      sub: text(it.sub, 300),
      img: pic(it.img),
      progress: n > 0 ? Math.min(1, n) : null,
      launch: { id: it.launch.id, params },
    });
  if (text(it.who, 40)) out.who = text(it.who, 40); // whose card it is, on an account with several people
  if (it.next === true) out.next = true;
  if (it.whole === true) out.whole = true;
  return out;
}
// what p gives within ms, else (or when it fails) nothing
function within(p, ms) {
  let timer = null;
  const late = new Promise(resolve => {
    timer = setTimeout(() => resolve([]), ms);
  });
  return Promise.race([Promise.resolve(p).then(x => (Array.isArray(x) ? x : [])), late])
    .catch(() => [])
    .then(x => {
      clearTimeout(timer);
      return x;
    });
}

function create(ctx) {
  const imgs = {}, // id -> {url, buf, type, at}
    imgOrder = [];
  let cache = /** @type {any} */ (null),
    cacheAt = 0,
    last = /** @type {any[]} */ ([]); // the cards of the last read, kept for search.js (it never reads them itself)
  // a picture's id for the page; the address (with a Plex server's key in it) stays here
  function remember(u, away) {
    const id = crypto.createHash('sha1').update(u).digest('hex').slice(0, 16);
    if (!imgs[id]) {
      imgs[id] = { url: u, buf: null, type: '', at: 0, away: !!away };
      imgOrder.push(id);
      while (imgOrder.length > IMG_MAX) delete imgs[imgOrder.shift()];
    }
    return '/api/watch/img/' + id;
  }
  // Stremio's and Disney+'s image hosts
  const metahubPic = url => (typeof url === 'string' && METAHUB.test(url) ? remember(url) : '');
  // LG's rows: the app's own picture (HTTPS), else LG's copy from its image servers
  const lgPic = (url, url4k) =>
    typeof url === 'string' && /^https:\/\/[A-Za-z0-9.-]+\//.test(url) && url.length < 2048
      ? remember(url)
      : typeof url4k === 'string' && LG_IMG.test(url4k) && url4k.length < 2048
        ? remember(url4k)
        : '';
  // an add-on's pictures: one that ships with CleanYourTV gives any address (a server on the network); an installed one https
  // addresses, or the programs on the TV its manifest lists, and its pictures never reach another address of the TV itself
  const addonPic = p => url => {
    if (typeof url !== 'string' || url.length > 2048) return '';
    if (p.bundled) return /^https?:\/\//.test(url) ? remember(url) : '';
    const port = /^http:\/\/127\.0\.0\.1:(\d{1,5})\//.exec(url);
    if (port) return p.local.indexOf(+port[1]) >= 0 ? remember(url) : '';
    return /^https:\/\//.test(url) ? remember(url, true) : '';
  };
  const disneyPic = url => (typeof url === 'string' && DISNEY_IMG.test(url) ? remember(url) : '');
  // a newly linked account shows on the next read, not after the 20 s cache
  const sub = Object.assign({}, ctx, {
    changed: () => {
      cache = null;
    },
  });
  const stremio = require('./stremio').create(sub),
    disney = require('./disney').create(sub),
    lg = require('./lgrows').create(sub);
  async function sendImg(res, id) {
    const im = imgs[id];
    if (!im) return web.notFound(res);
    if (!im.buf) {
      try {
        const r = await fetch.read(im.url, {
          allowHttp: !/^https:/.test(im.url),
          refuseLocal: im.away,
          totalMs: 20000,
          maxBytes: IMG_BYTES,
          redirects: 0,
        });
        const type = String(r.headers['content-type'] || 'image/jpeg');
        if (!/^image\/(jpeg|png|webp|gif)/.test(type)) return web.notFound(res); // pictures only
        im.buf = r.body;
        im.type = type;
        let total = 0;
        for (let i = imgOrder.length - 1; i >= 0; i--) {
          const x = imgs[imgOrder[i]];
          if (!x || !x.buf) continue;
          total += x.buf.length;
          if (total > IMG_TOTAL && x !== im) x.buf = null;
        }
      } catch (e) {
        return web.notFound(res);
      }
    }
    res.writeHead(200, { 'content-type': im.type, 'content-length': im.buf.length, 'cache-control': 'private, max-age=86400' });
    res.end(im.buf);
  }

  // the add-ons with cards, the installed ones before those that ship with CleanYourTV
  const providers = () => {
    const a = ctx.feature && ctx.feature('addons');
    return a && a.providers ? a.providers('watch') : [];
  };
  const offNow = () => (ctx.config.get().watch || {}).off || [];

  async function rows() {
    if (cache && Date.now() - cacheAt < ROWS_MS) return cache;
    const wc = ctx.config.get().watch || {},
      lgOn = wc.lg !== false,
      from = providers(),
      off = offNow();
    const [own, st, dn, l] = await Promise.all([
      Promise.all(
        from.map(async p => {
          if (off.indexOf(p.id) >= 0 || typeof p.part.items !== 'function') return []; // switched off: not asked at all
          const pic = addonPic(p);
          const list = await within(
            Promise.resolve().then(() => p.part.items()),
            ctx.sourceMs || SOURCE_MS // shorter only in the tests
          );
          return list
            .slice(0, 20)
            .map(it => cardOf(it, p, pic))
            .filter(Boolean);
        })
      ),
      stremio.items(metahubPic).catch(() => []),
      disney.items(disneyPic).catch(() => []),
      lgOn ? lg.items(lgPic, { picks: wc.lgPicks !== false }).catch(() => []) : [],
    ]);
    // a linked Disney+ replaces LG's row for it (LG's picks of the season, nothing of the account's)
    const lgRows = disney.status().linked ? l.filter(i => i.app !== DISNEY_APP) : l,
      cards = /** @type {any[]} */ ([]).concat(...own);
    // what the add-ons, Stremio and Disney+ have partly watched, what the add-ons play next, then LG's rows of the other apps
    cache = {
      items: /** @type {any[]} */ ([]).concat(
        cards.filter(i => !i.next),
        st,
        dn,
        cards.filter(i => i.next),
        lgRows
      ),
      sources: from.map(p => ({ name: p.id, title: p.title, apps: p.apps, tint: p.tint, account: typeof p.part.link === 'function' })),
    };
    cacheAt = Date.now();
    last = cache.items;
    return cache;
  }

  // the accounts linked with a code: the add-ons' that have one, and the two built in
  const accounts = () => {
    const out = {};
    for (const p of providers()) if (typeof p.part.link === 'function') out[p.id] = p.part;
    return Object.assign(out, { stremio, disney });
  };
  async function handle(req, res, u, body) {
    if (u === '/api/watch/rows') return web.json(res, await rows());
    if (u === '/api/watch/accounts') {
      const all = accounts(),
        out = {};
      for (const k of Object.keys(all)) out[k] = all[k].status();
      return web.json(res, out);
    }
    if ((u === '/api/watch/link' || u === '/api/watch/unlink') && req.method === 'POST') {
      const name = String((await body(req)).service || ''),
        all = accounts(),
        sv = Object.prototype.hasOwnProperty.call(all, name) ? all[name] : null;
      if (!sv) return web.json(res, { error: 'unknown service' }, 400);
      cache = null;
      if (u === '/api/watch/unlink') {
        sv.unlink();
        last = last.filter(i => i.source !== name); // its cards are not found by a search any more either
        return web.json(res, { ok: true });
      }
      return web.json(res, await sv.link());
    }
    const m = /^\/api\/watch\/img\/([0-9a-f]{16})$/.exec(u);
    if (m) return sendImg(res, m[1]);
    web.notFound(res);
  }
  // the cards of the last read (Home reads them when it is shown and every minute), without reading anything
  const known = () => last.slice();
  // services: the accounts built in, for where.js (Where to watch asks them with the same keys, one copy of each)
  // changed(): the next read is a new one (an account was linked, an add-on has news)
  return { name: 'watch', prefix: '/api/watch/', handle, rows, known, services: { stremio, disney }, changed: sub.changed };
}

module.exports = { create };
