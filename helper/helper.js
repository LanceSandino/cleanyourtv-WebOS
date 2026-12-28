// Root service of CleanYourTV: the launcher's bridge to the TV (apps, inputs, launching), Live TV, picture notifications, voice,
// themes, the Input key and the manager's API (updates, options). Listens on 127.0.0.1:8765 only.
// This file only wires the parts together. Each part is a feature module with create(ctx) -> { name, paths/prefix, handle, start };
// ctx carries what they share (config, the TV profile, luna). A part that fails to load is left out and reported at /api/service;
// the rest keeps working. AGENTS.md has the map of the files.
const VERSION = '1.6.78';
const fs = require('fs');
const P = require('./paths'),
  diag = require('./diag');
diag.start();
// A promise that fails without a handler ends the process on Node 15 and newer (webOS 24 and later ship Node 16; the Node 12 of webOS
// 22 and 23 only warns): log it and keep the service running; the launcher depends on it.
process.on('unhandledRejection', (/** @type {any} */ e) => console.error('unhandled: ' + ((e && e.stack) || e)));
const luna = require('./luna'),
  web = require('./web'),
  config = require('./config').main(),
  tvprofile = require('./tvprofile');

const PORT = Number(process.env.CYTV_PORT) || 8765; // CYTV_PORT only for the API test on a computer; never set on the TV
// the API token our apps send (apitoken.js); without it the service still runs, as before
let apiToken = null;
try {
  apiToken = require('./apitoken').create();
} catch (e) {
  console.error('api token module failed: ' + ((e && e.stack) || e));
}
const loaded = [],
  failed = {};
const ctx = {
  version: VERSION,
  config,
  luna,
  profile: tvprofile.create({ luna }),
  // a part of the service, or the running add-on of that id (addons.js); null when there is none, or it is switched off
  feature: name => {
    const part = loaded.filter(f => f.name === name)[0];
    if (part) return part;
    const addons = loaded.filter(f => f.name === 'addons')[0];
    return (addons && addons.module && addons.module(name)) || null;
  },
  // which parts run and which failed to load (TV health)
  parts: () => ({ running: loaded.map(f => f.name), failed: Object.keys(failed) }),
  apiToken,
};
function load(name, make) {
  try {
    const f = make();
    if (f) loaded.push(f);
    return f;
  } catch (e) {
    failed[name] = 'did not start (the service log says why)';
    console.error(name + ' module failed: ' + ((e && e.stack) || e));
    return null;
  }
}

// the service itself: its version, the TV profile and which parts are running
const core = {
  name: 'core',
  paths: ['/api/version', '/api/tv', '/api/service'],
  handle(req, res, u) {
    if (u === '/api/version') return web.json(res, { version: VERSION });
    if (u === '/api/tv') return web.json(res, ctx.profile.get());
    web.json(res, { version: VERSION, node: process.version, features: loaded.map(f => f.name), failed });
  },
};
loaded.push(core);

// the order matters where one part uses another: voice and the notification port show cards through notify
const notify = load('notify', () => require('./notify').create(ctx));
if (notify) load('voice', () => require('./voice').create(ctx));
load('live', () => require('./live').create(ctx));
load('theme', () => require('./theme').create(ctx));
load('wallpapers', () => require('./wallpapers').create(ctx));
load('watch', () => require('./watch').create(ctx));
load('search', () => require('./search').create(ctx));
load('cards', () => require('./cards').create(ctx));
load('remote', () => require('./remote').create(ctx));
const inputkey = load('inputkey', () => require('./inputkey').create(ctx));
load('homekey', () => require('./homekey').create(ctx)); // the Home key while Home is in front, where LG does nothing then (webOS 25)
if (notify) load('notifyapi', () => require('./notifyapi').create(ctx));
load('lgpreload', () => require('./lgpreload').create(ctx));
load('lgsettings', () => require('./lgsettings').create(ctx));
load('lgscreensaver', () => require('./lgscreensaver').create(ctx)); // answers LG's screensaver question at once (a late answer is a fault)
load('debloatcheck', () => require('./debloatcheck').create(ctx));
load('picturediag', () => require('./picturediag').create(ctx)); // LG's logs kept at a start and on Fix the picture (a black picture)
load('appupdates', () => require('./appupdates').create(ctx)); // LG's app updates, started as LG's store starts them
const manager = load('manager', () => require('./manager').create(ctx));
load('apps', () => require('./apps').create(ctx));
load('running', () => require('./running').create(ctx));
load('metrics', () => require('./metrics').create(ctx));
// lists of add-ons and programs the owner added (sources.js); addons.js reads their add-ons through it
load('sources', () => require('./sources').create(ctx));
// add-ons (addons.js: bundled with the package or installed from the catalog), loaded last: a part of the core reaches one through
// ctx.feature('addons').module(id), and the paths of the core win over the old paths a bundled add-on keeps
load('addons', () => require('./addons').create(ctx));

require('./server')
  .create({
    features: () => loaded,
    guard: apiToken,
    // a bare "file://" origin is our apps only on webOS 4 (Chromium 53); also while the version is not known yet
    bareFile: () => {
      const m = ctx.profile.get().sdkMajor;
      return !m || m < 5;
    },
  })
  .listen(PORT, '127.0.0.1', () => {
    // the files that hold addresses and keys are for root only
    /** @type {Array<[string, number]>} */
    const secret = [
      [P.LIVE, 0o700],
      [P.CONF, 0o600],
      [P.USAGE, 0o600],
    ];
    for (const [f, mode] of secret) {
      try {
        fs.chmodSync(f, mode);
      } catch (_) {}
    }
    if (apiToken) apiToken.writeAll(); // into the launcher, the manager, the picker and the notify app
    for (const f of loaded) {
      try {
        if (f.start) f.start();
      } catch (e) {
        console.error(f.name + ' failed to start: ' + e.message);
      }
    }
    // what this TV is (webOS version, firmware): the Input key's default follows it
    ctx.profile.refresh().then(() => inputkey && inputkey.syncMode());
    if (manager) setTimeout(() => manager.check(), 60000);
  });
