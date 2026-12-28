// Where to watch (search.js, GET /api/search/where?q=): where any film or show can be watched, also one that is not on Home, asked of
// the services the owner uses (D-20261029-9). On unless Customize > Search > "Ask services where a title is" is off (search.where
// false); then nothing is asked and the search stays on the TV. The words typed go to:
// - the running add-ons that answer such questions (addons.js providers('where')): Plex (its catalogue says which services have a title
//   in this TV's country, and the linked server's own library), and what the owner installed. An installed add-on is asked only while
//   one of its apps is on the TV. Links from a catalogue are never opened, only read (deeplinks.js);
// - Disney+'s own search, when Disney+ is linked (disney.js search), for the exact Disney+ page;
// - Stremio's public catalogue (Cinemeta, no account), when Stremio is installed.
// No device id is sent, and no address is followed. Each title then lists its services: the apps on this TV first (they open at the
// title where a link format is known, else as they are: deeplinks.js), subscription and free before rent and buy; services that are not
// installed are named with their offer. What the services answered is kept 10 minutes in memory per words and country.
//   find(words, installed)  {titles: [{key, title, year, kind, offers: [{key, provider, name, offer, price, currency, app?, appTitle?,
//                           launch?: {id, params}, exact?}]}]}
const deeplinks = require('./deeplinks'),
  { norm, match } = require('./titles');

const STREMIO_APP = 'io.strem.tv',
  CACHE_MS = 10 * 60 * 1000,
  CACHE_MAX = 40,
  COUNTRY_MS = 60 * 60 * 1000,
  MAX_TITLES = 6,
  MAX_OFFERS = 8,
  SOURCE_MS = 10 * 1000, // an add-on that takes longer is left out
  MIN_SCORE = 65; // a title that matches the words at least this well (titles.js)
// how an offer ranks after "installed first": a subscription or free before your own library and a catalogue, before rent and buy
const RANK = { subscription: 0, free: 1, library: 2, catalogue: 3, rent: 4, buy: 5, other: 6 };

const sameTitle = (a, b) =>
  norm(a.title) === norm(b.title) && (!a.year || !b.year || Math.abs(a.year - b.year) <= 1) && (!a.kind || !b.kind || a.kind === b.kind);

function create(ctx) {
  const cache = new Map();
  let country = '',
    countryAt = 0;
  // LG's service country of this TV (the same setting the debloat reads), two letters; '' when the TV does not say
  async function countryCode() {
    if (countryAt && Date.now() - countryAt < COUNTRY_MS) return country;
    const r = await Promise.resolve(
      ctx.luna('luna://com.webos.settingsservice/getSystemSettings', { category: 'option', keys: ['smartServiceCountryCode2'] })
    ).catch(() => null);
    const cc = String((r && r.settings && r.settings.smartServiceCountryCode2) || '').toUpperCase();
    country = /^[A-Z]{2}$/.test(cc) ? cc : '';
    countryAt = Date.now();
    return country;
  }
  // the add-ons that answer (installed ones first), and what one said, checked: titles, each with its offers
  const providers = () => {
    const a = ctx.feature && ctx.feature('addons');
    return a && a.providers ? a.providers('where') : [];
  };
  const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  function offerOf(o, p) {
    if (!o || !/^[a-z0-9-]{1,60}$/.test(o.provider || '') || RANK[o.offer] === undefined || !str(o.name, 60)) return null;
    const apps = (Array.isArray(o.apps) ? o.apps : []).filter(id => p.apps.indexOf(id) >= 0),
      l = o.launch && typeof o.launch === 'object' && o.launch.params && JSON.stringify(o.launch.params).length < 4096 ? o.launch : null;
    return {
      provider: o.provider,
      name: str(o.name, 60),
      offer: o.offer,
      price: typeof o.price === 'number' && o.price >= 0 ? o.price : null,
      currency: /^[A-Z]{3}$/.test(o.currency || '') ? o.currency : '',
      link: str(o.link, 2048),
      apps: apps.length ? apps : null, // the add-on's own apps (a library, a catalogue); none: the service's app is looked up
      launch: apps.length && l ? { params: l.params, exact: l.exact === true } : null,
    };
  }
  function titleOf(t, p) {
    if (!t || !str(t.title, 200)) return null;
    const open = t.open && typeof t.open === 'object' && JSON.stringify(t.open).length < 4096 ? t.open.params : null;
    return {
      title: str(t.title, 200),
      year: Number.isInteger(t.year) && t.year >= 1870 && t.year <= 2100 ? t.year : null,
      kind: t.kind === 'movie' || t.kind === 'series' ? t.kind : '',
      // it comes from a catalogue of where things are, so it goes before a title only a library names
      main: t.main === true,
      open: open && typeof open === 'object' ? { apps: p.apps, params: open } : null, // the title's page in the add-on's own apps
      offers: (Array.isArray(t.offers) ? t.offers : [])
        .slice(0, 20)
        .map(o => offerOf(o, p))
        .filter(Boolean),
    };
  }
  async function askAddon(p, words, has) {
    let timer = null;
    const late = new Promise(resolve => {
      timer = setTimeout(() => resolve([]), SOURCE_MS);
    });
    const said = Promise.resolve().then(() => p.part.search(words, { country: countryCode, installed: has }));
    const list = await Promise.race([said, late]).catch(() => []);
    clearTimeout(timer);
    return (Array.isArray(list) ? list : [])
      .slice(0, 24)
      .map(t => titleOf(t, p))
      .filter(Boolean);
  }

  // what the services say for these words, as titles with offers (not yet the apps of this TV); each source on its own: one that
  // fails or is slow leaves the others
  async function ask(words, q, use, from, has) {
    const svc = (ctx.feature('watch') || {}).services || {};
    const none = () => [];
    const [said, dn, cm] = await Promise.all([
      Promise.all(from.map(p => askAddon(p, words, has))),
      use.disney ? svc.disney.search(words).catch(none) : [],
      use.stremio ? svc.stremio.catalog(words).catch(none) : [],
    ]);
    const theirs = /** @type {any[]} */ ([]).concat(...said);
    const titles = [];
    const add = (t, order) => {
      const s = match(t.title, q);
      if (s < MIN_SCORE) return null;
      // a title from a catalogue of where things are (Plex's, Disney+'s) before one only a library or Stremio's catalogue names
      const x = { title: t.title, year: t.year || null, kind: t.kind || '', score: s, order, rank: order <= 1 ? 0 : 1, offers: [] };
      titles.push(x);
      return x;
    };
    // the titles of a catalogue of where things are, with their offers
    for (const t of theirs.filter(x => x.main)) {
      const x = add(t, 0);
      if (!x) continue;
      x.open = t.open;
      x.offers = t.offers.slice();
    }
    // the others join the same title (or bring their own)
    const join = (t, order, offer) => {
      const x = titles.filter(y => sameTitle(y, t))[0] || add(t, order);
      if (!x) return;
      if (!x.year && t.year) x.year = t.year;
      if (!x.kind && t.kind) x.kind = t.kind;
      if (!x.open && t.open) x.open = t.open;
      for (const o of [].concat(offer)) x.offers.push(o);
    };
    for (const d of dn) {
      const page = 'https://www.disneyplus.com/browse/entity-' + d.id;
      // a catalogue's Disney+ link names the same page: that title; else the title of the same name
      const byId = titles.filter(y => y.offers.some(o => o.provider === 'disney-plus' && o.link.indexOf(d.id) >= 0))[0];
      const x = byId || titles.filter(y => sameTitle(y, d))[0];
      if (x) {
        const o = x.offers.filter(z => z.provider === 'disney-plus')[0];
        if (o) o.link = o.link.indexOf('entity-') >= 0 ? o.link : page;
        else x.offers.push({ provider: 'disney-plus', name: 'Disney+', offer: 'subscription', price: null, currency: '', link: page });
      } else join(d, 1, { provider: 'disney-plus', name: 'Disney+', offer: 'subscription', price: null, currency: '', link: page });
    }
    for (const t of theirs.filter(x => !x.main && x.offers.length)) join(t, 2, t.offers);
    for (const t of cm) join(t, 4, { provider: 'stremio', name: 'Stremio', offer: 'catalogue' });
    return titles
      .filter(t => t.offers.length)
      .sort((a, b) => a.rank - b.rank || b.score - a.score || a.order - b.order)
      .slice(0, MAX_TITLES);
  }

  // an offer as this TV can take it up: the installed app it is in, and how that app opens the title
  function offersOf(t, installed, byId) {
    const best = {};
    for (const o of t.offers) {
      const ids = o.apps || (o.provider === 'stremio' ? [STREMIO_APP] : deeplinks.appsOf(o.provider, o.name, installed));
      const app = ids.filter(id => byId[id])[0] || '';
      // a library or a catalogue of an app that is not on this TV says nothing about where to watch
      if (!app && (o.offer === 'library' || o.offer === 'catalogue')) continue;
      const out = /** @type {any} */ ({
        key: 'where-' + o.provider + '-' + o.offer,
        provider: o.provider,
        name: app && !o.apps ? byId[app].title : o.name,
        offer: o.offer,
        price: o.price === undefined ? null : o.price,
        currency: o.currency || '',
      });
      if (app) {
        let l = { params: {}, exact: false };
        if (o.launch) l = o.launch;
        // the title's page in that app, as the add-on opens it; the app may ask whose profile first, so the hint still says to find it
        else if (t.open && t.open.apps.indexOf(app) >= 0) l = { params: t.open.params, exact: false };
        else if (!o.apps && o.provider !== 'stremio') l = deeplinks.launch(app, o.link, t.kind);
        out.app = app;
        out.appTitle = byId[app].title;
        out.launch = { id: app, params: l.params };
        out.exact = l.exact;
      }
      // one offer per service and kind of offer: the cheapest
      const was = best[out.key];
      if (!was || (out.price !== null && (was.price === null || out.price < was.price))) best[out.key] = out;
    }
    return (
      Object.keys(best)
        .map(k => best[k])
        // a catalogue's own order (and whether a service paid to come first) is not used: then by name
        .sort(
          (a, b) =>
            (b.app ? 1 : 0) - (a.app ? 1 : 0) ||
            RANK[a.offer] - RANK[b.offer] ||
            (a.price || 0) - (b.price || 0) ||
            a.name.toLowerCase().localeCompare(b.name.toLowerCase())
        )
        .slice(0, MAX_OFFERS)
    );
  }

  async function find(words, installed) {
    const q = norm(words);
    if (q.length < 2) return { titles: [] };
    const byId = {};
    for (const a of installed) byId[a.id] = a;
    const svc = (ctx.feature('watch') || {}).services || {};
    const linked = s => !!(svc[s] && svc[s].status && svc[s].status().linked);
    const use = {
      disney: linked('disney') && !!svc.disney.search,
      stremio: !!byId[STREMIO_APP] && !!(svc.stremio && svc.stremio.catalog),
    };
    const has = id => !!byId[id];
    const from = providers().filter(p => typeof p.part.search === 'function' && (p.bundled || p.apps.some(has)));
    // key(): an add-on's own state that changes its answers (an account linked or not)
    const state = p => p.id + (typeof p.part.key === 'function' ? ':' + p.part.key(has) : '');
    const key = q + '|' + Object.keys(use).filter(k => use[k]) + '|' + from.map(state);
    let hit = cache.get(key);
    if (!hit || Date.now() - hit.at > CACHE_MS) {
      hit = { at: Date.now(), p: ask(words, q, use, from, has) };
      cache.set(key, hit);
      hit.p.catch(() => cache.delete(key));
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    }
    const titles = await hit.p;
    return {
      titles: titles
        .map((t, i) => ({
          key: 'where-' + i + '-' + q.slice(0, 40),
          title: t.title,
          year: t.year,
          kind: t.kind,
          offers: offersOf(t, installed, byId),
        }))
        .filter(t => t.offers.length),
    };
  }
  return { find };
}

module.exports = { create };
