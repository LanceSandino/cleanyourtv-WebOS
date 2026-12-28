// Add-ons (addons.js): the manifest check, the loader (bundled and installed folders, a broken one, one that is off, DISABLE-ADDONS),
// what an add-on's ctx holds, the old API paths of a bundled one, and the catalog install with a SHA-256 for every file.
const fs = require('fs'),
  path = require('path'),
  crypto = require('crypto');
const { ok, call, req, run, serve, sleep, tmp, root } = require('./lib');

// paths.js reads these when it first loads (with the loader below)
const ADDONS = path.join(tmp, 'addons'),
  BUNDLED = path.join(tmp, 'bundled'),
  DATA = path.join(tmp, 'addon-data');
process.env.CYTV_ADDONS = ADDONS;
process.env.CYTV_ADDONS_BUNDLED = BUNDLED;
process.env.CYTV_ADDON_DATA = DATA;

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const put = (dir, name, manifest, files) => {
  const d = path.join(dir, name);
  req('netcompat').mkdirp(d);
  fs.writeFileSync(path.join(d, 'addon.json'), JSON.stringify(manifest));
  for (const f of Object.keys(files || {})) fs.writeFileSync(path.join(d, f), files[f]);
  return d;
};
// an installed add-on as an install leaves it: the folder and its record (the SHA-256 of every file)
const inst = (name, manifest, files) => {
  const d = put(ADDONS, name, manifest, files);
  const all = {};
  const walk = (dir, base) =>
    fs.readdirSync(dir).forEach(n => {
      const p = path.join(dir, n);
      if (fs.statSync(p).isDirectory()) walk(p, base + n + '/');
      else all[base + n] = sha(fs.readFileSync(p));
    });
  walk(d, '');
  req('netcompat').mkdirp(path.join(ADDONS, '.installed'));
  fs.writeFileSync(path.join(ADDONS, '.installed', name + '.json'), JSON.stringify({ id: name, version: manifest.version, files: all }));
  return d;
};
const svc = (id, more) =>
  Object.assign({ id, name: id, version: '1.0.0', kind: 'service', entry: { service: 'service.js' }, permissions: [] }, more);

run(async () => {
  const addons = req('addons');

  // ---- the manifest ----
  const good = svc('demo', { permissions: ['net.fetch'] });
  ok(addons.check(good, '1.6.68').manifest.id === 'demo', 'a good manifest is accepted');
  const bad = (patch, re, name) => {
    const r = addons.check(Object.assign({}, good, patch), '1.6.68');
    ok(!!(r.error && re.test(r.error)), name + ': ' + (r.error || 'accepted'));
  };
  bad({ id: 'Bad Id' }, /id must/, 'an id with capitals or spaces is refused');
  bad({ id: 'catalog' }, /id must/, 'an id that is a path of the loader is refused');
  bad(
    { kind: 'page', entry: { page: 'index.html' } },
    /page add-ons are not supported/,
    'a page add-on is refused (no pages in this fork)'
  );
  bad({ kind: 'root' }, /kind/, 'an unknown kind is refused');
  bad({ entry: { service: '../x.js' } }, /entry\.service/, 'a service file outside the folder is refused');
  bad({ entry: { service: '/etc/x.js' } }, /entry\.service/, 'an absolute service path is refused');
  bad({ entry: {} }, /entry\.service/, 'a service add-on needs its file');
  bad({ permissions: ['exec'] }, /unknown permission/, 'a permission that does not exist is refused');
  bad({ minService: '9.0.0' }, /needs service 9\.0\.0/, 'a newer service is asked for');
  bad({ luna: [{ uri: 'luna://com.webos.audio/getVolume' }] }, /needs the permission/, 'luna calls need the permission luna');
  bad({ permissions: ['luna'], luna: [{ uri: 'http://x/y' }] }, /a luna call/, 'a luna call must be a luna:// address');
  bad({ permissions: ['luna'] }, /1 to 8/, 'the permission luna needs its list of calls');
  const ln = addons.check(
    svc('xx', { permissions: ['luna'], luna: [{ uri: 'luna://com.webos.audio/get', as: 'com.example.app' }] }),
    '1.6.68'
  );
  ok(ln.manifest && ln.manifest.luna[0].as === 'com.example.app', 'a listed luna call is kept with the app it is made as');
  ok(addons.check(null).error && addons.check([]).error, 'a manifest that is not an object is refused');

  // ---- the loader ----
  let lunaCalls = [];
  const lunaStub = (uri, payload, o) => {
    lunaCalls.push({ uri, o });
    return Promise.resolve({ returnValue: true });
  };
  const report =
    'exports.create = c => ({ handle: (req, res, p) => { res.writeHead(200); res.end(JSON.stringify({ p, id: c.id, ' +
    'hasExec: !!c.exec, hasFetch: !!c.fetch, hasLuna: !!c.luna, hasConfig: !!c.config, data: c.dataDir })); } });';
  inst('demo', svc('demo'), { 'service.js': report });
  inst(
    'fetcher',
    svc('fetcher', { permissions: ['net.fetch', 'luna'], luna: [{ uri: 'luna://com.webos.audio/getVolume', as: 'com.x.y' }] }),
    {
      'service.js':
        'exports.create = c => ({ handle: async (req, res) => { const a = await c.luna("luna://com.webos.audio/getVolume", {}); ' +
        'const b = await c.luna("luna://com.webos.applicationManager/launch", {}); res.writeHead(200); ' +
        'res.end(JSON.stringify({ hasFetch: !!c.fetch, a: a.returnValue, b: b.returnValue })); } });',
    }
  );
  inst('broken', svc('broken'), { 'service.js': "exports.create = () => { throw new Error('boom'); };" });
  inst('later', svc('later'), { 'service.js': "exports.create = () => ({ handle: (q, r) => r.end('{}') });" });
  inst('wrongname', svc('other'), {});
  inst('halfway', svc('halfway'), {
    'service.js':
      'let t = 0; exports.create = () => ({ start: () => { t = setInterval(() => {}, 1000); throw new Error("no port"); }, ' +
      'stop: () => { clearInterval(t); global.halfwayStopped = true; }, handle: (q, r) => r.end("{}") });',
  });
  inst('sneaky', svc('sneaky', { routes: ['/api/apps/'] }), { 'service.js': report });
  fs.writeFileSync(path.join(ADDONS, 'notes.txt'), 'x');
  // a bundled add-on that answers an old path and takes its switch from an option, and one installed with the same id (the bundled wins)
  put(BUNDLED, 'old', svc('old', { routes: ['/api/oldpath/'], enabledOption: 'tuner' }), {
    'service.js':
      'exports.create = c => ({ handle: (req, res, p) => { res.writeHead(200); res.end(JSON.stringify({ full: p, hasConfig: !!c.config })); } });',
  });
  inst('old', svc('old'), { 'service.js': "exports.create = () => { throw new Error('the installed copy must not load'); };" });

  const cfg = req('config').memory({ addons: { later: { enabled: false } }, options: { tuner: true } });
  let sources = null; // the sources part (sources.js), when a test has one
  const a = addons.create({ config: cfg, version: '1.6.68', feature: n => (n === 'sources' ? sources : null), luna: lunaStub });
  a.start();
  const by = id => a.list().filter(x => x.id === id)[0];
  ok(by('demo').status === 'running' && by('demo').enabled && !by('demo').bundled, 'a good installed add-on runs');
  ok(
    by('broken').status === 'failed' && /boom/.test(by('broken').error),
    'an add-on that throws is failed, the others still load: ' + by('broken').error
  );
  ok(
    by('halfway').status === 'failed' && /no port/.test(by('halfway').error) && global.halfwayStopped === true && !a.module('halfway'),
    'an add-on whose start fails is stopped (its timer cleared) and failed'
  );
  ok(by('later').status === 'off', 'an add-on switched off in config.json is not loaded');
  ok(by('wrongname').status === 'failed' && /folder name/.test(by('wrongname').error), 'the folder name must be the id');
  ok(!by('notes.txt'), 'a plain file in the folder is ignored');
  ok(
    by('old').bundled && by('old').status === 'running' && a.list().filter(x => x.id === 'old').length === 1,
    'a bundled add-on wins over an installed one with its id'
  );

  let r = await call(a, '/api/addons');
  ok(r.code === 200 && r.j.addons.length === 8 && r.j.paused === false, 'GET /api/addons lists them');
  r = await call(a, '/api/addons/demo/hello');
  ok(
    r.j.p === '/hello' &&
      r.j.id === 'demo' &&
      !r.j.hasExec &&
      !r.j.hasFetch &&
      !r.j.hasLuna &&
      !r.j.hasConfig &&
      r.j.data === path.join(DATA, 'demo'),
    'a request reaches the add-on; it gets its data folder, no exec, no config of the service, no fetch or luna without the permission'
  );
  ok(fs.statSync(path.join(DATA, 'demo')).isDirectory(), 'the data folder is made');
  r = await call(a, '/api/addons/fetcher/x');
  ok(r.j.hasFetch && r.j.a === true && r.j.b === false, 'with the permissions: fetch, and only the luna calls the manifest lists');
  ok(
    lunaCalls.length === 1 && lunaCalls[0].o.appId === 'com.x.y' && lunaCalls[0].o.wait <= 20000,
    'a listed call is made as the app it names, with a bounded wait'
  );
  r = await call(a, '/api/addons/broken/x');
  ok(r.code === 404, 'a failed add-on answers nothing');
  r = await call(a, '/api/addons/nope');
  ok(r.code === 404, 'an unknown add-on is not found');
  r = await call(a, '/api/oldpath/status');
  ok(
    r.j && r.j.full === '/api/oldpath/status' && r.j.hasConfig,
    'an old API path reaches the bundled add-on with the whole path; it has the service ctx'
  );
  ok(
    a.match('/api/oldpath/x') &&
      a.match('/api/addons') &&
      a.match('/api/addons/demo/x') &&
      !a.match('/api/apps/x') &&
      !a.match('/api/addonsx'),
    'match: the add-on paths and the old paths of bundled ones only'
  );
  ok(a.module('old') && !a.module('broken') && !a.module('later'), 'module(id): the service part of a running add-on only');
  r = await call(a, '/api/addons/later/enable', 'POST', { enabled: true });
  ok(r.j.restartNeeded === true && cfg.get().addons.later.enabled === true, 'switching on is stored and asks for a restart of the service');
  r = await call(a, '/api/addons/later/enable', 'POST', { enabled: 'yes' });
  ok(r.code === 400, 'enabled must be a boolean');
  r = await call(a, '/api/addons/old/enable', 'POST', { enabled: false });
  ok(cfg.options().tuner === false && r.j.restartNeeded === false, 'switching an add-on with an option writes the option, no restart');
  cfg.update('test', c => {
    c.options = { tuner: true };
  });
  ok(by('old').enabled === true, 'an add-on switched by an option follows the option when another screen changes it');
  r = await call(a, '/api/addons/old/enable', 'POST', { enabled: false });
  ok(cfg.options().tuner === false, 'and its own switch compares with that option');
  a.load();
  r = await call(a, '/api/oldpath/status');
  ok(r.code === 200 && !by('old').enabled, 'switched off by its option, it stays loaded and shows as not enabled');

  fs.writeFileSync(path.join(path.dirname(ADDONS), 'DISABLE-ADDONS'), '');
  a.load();
  ok(
    a.list().every(x => x.status === 'paused' || x.status === 'failed') && by('demo').status === 'paused' && by('old').status === 'paused',
    'DISABLE-ADDONS loads none, bundled ones neither'
  );
  r = await call(a, '/api/oldpath/status');
  ok(r.code === 404, 'a paused bundled add-on answers no old path');
  fs.unlinkSync(path.join(path.dirname(ADDONS), 'DISABLE-ADDONS'));

  // ---- the catalog: a stand-in for GitHub serving an index and the files ----
  const files = {
    hello: {
      'addon.json': JSON.stringify(svc('hello', { version: '1.1.0', description: 'Says hello.' })),
      'service.js': 'exports.create = c => ({ handle: (q, r) => { r.writeHead(200); r.end(\'{"hello":true}\'); } });',
      'lib/words.js': 'module.exports = 1;',
    },
    bad: { 'addon.json': JSON.stringify(svc('bad')), 'service.js': 'exports.create = () => ({});' },
    demo: { 'addon.json': JSON.stringify(svc('demo', { version: '9.9.9' })), 'service.js': 'exports.create = () => ({});' },
    greedy: { 'addon.json': JSON.stringify(svc('greedy', { permissions: ['net.fetch'] })), 'service.js': 'exports.create = () => ({});' },
    liar: { 'addon.json': JSON.stringify(svc('liar', { version: '2.0.0' })), 'service.js': 'exports.create = () => ({});' },
  };
  const entry = (id, version, over) => {
    const f = {};
    for (const n of Object.keys(files[id])) f[n] = sha(files[id][n]);
    return Object.assign({ id, name: id, version, kind: 'service', permissions: [], files: f }, over);
  };
  const index = {
    addons: [
      entry('hello', '1.1.0'),
      Object.assign(entry('bad', '1.0.0'), { files: { 'addon.json': sha(files.bad['addon.json']), 'service.js': sha('something else') } }),
      entry('liar', '1.0.0'),
      entry('greedy', '1.0.0'),
      Object.assign(entry('hello', '1.0.0'), { id: 'escape', files: { 'addon.json': sha('x'), '../../etc/x': sha('x') } }),
      entry('demo', '9.9.9'),
    ],
  };
  const gh = await serve((rq, rs) => {
    const u = rq.url;
    if (u === '/addons/index.json') return rs.end(JSON.stringify(index));
    const m = /^\/addons\/catalog\/([a-z-]+)\/(.+)$/.exec(u);
    if (m && files[m[1]] && files[m[1]][m[2]] !== undefined) return rs.end(files[m[1]][m[2]]);
    rs.writeHead(404);
    rs.end();
  });
  process.env.CYTV_ADDONS_URL = gh.url + '/addons';
  const cleaned = addons.cleanIndex(index);
  ok(cleaned.length === 5 && !cleaned.some(e => e.id === 'escape'), 'an index entry with a path out of its folder is dropped');
  ok(
    addons.cleanIndex({ addons: [Object.assign(entry('hello', '1.0.0'), { kind: 'page' })] }).length === 0,
    'a page add-on in the index is dropped'
  );
  r = await call(a, '/api/addons/catalog');
  const row = id => r.j.addons.filter(x => x.id === id)[0];
  ok(
    r.j.error === '' && row('hello') && !row('hello').installed && row('demo').update === true,
    'the catalog: what is offered, and an update for an installed add-on'
  );
  r = await call(a, '/api/addons/install', 'POST', { id: 'hello' });
  ok(
    r.code === 200 && r.j.version === '1.1.0' && r.j.restartNeeded === false,
    'install: every file matches its hash: installed and started'
  );
  ok(
    fs.readFileSync(path.join(ADDONS, 'hello', 'lib', 'words.js'), 'utf8') === files.hello['lib/words.js'],
    'files in folders are installed'
  );
  r = await call(a, '/api/addons/hello/x');
  ok(r.j && r.j.hello === true, 'the installed add-on answers at once');
  ok(fs.existsSync(path.join(ADDONS, '.installed', 'hello.json')), 'the install keeps a record of every file and its hash');
  // ---- an installed add-on loads only while its files are the ones the install checked ----
  a.load();
  ok(by('hello').status === 'running', 'after a restart the installed add-on loads: its files match its record');
  const words = path.join(ADDONS, 'hello', 'lib', 'words.js');
  fs.writeFileSync(words, 'require("child_process");');
  a.load();
  ok(
    by('hello').status === 'failed' && /lib\/words\.js changed/.test(by('hello').error) && !a.module('hello'),
    'a file changed after the install: the add-on does not load'
  );
  fs.writeFileSync(words, files.hello['lib/words.js']);
  fs.writeFileSync(path.join(ADDONS, 'hello', 'extra.js'), 'x');
  a.load();
  ok(
    by('hello').status === 'failed' && /extra\.js was not installed/.test(by('hello').error),
    'a file added after the install: the add-on does not load'
  );
  fs.unlinkSync(path.join(ADDONS, 'hello', 'extra.js'));
  fs.symlinkSync('/etc/hosts', path.join(ADDONS, 'hello', 'link.js'));
  a.load();
  ok(by('hello').status === 'failed' && /link\.js is a link/.test(by('hello').error), 'a link in the folder: the add-on does not load');
  fs.unlinkSync(path.join(ADDONS, 'hello', 'link.js'));
  fs.unlinkSync(words);
  a.load();
  ok(by('hello').status === 'failed' && /words\.js is missing/.test(by('hello').error), 'a file missing: the add-on does not load');
  fs.writeFileSync(words, files.hello['lib/words.js']);
  a.load();
  ok(by('hello').status === 'running', 'the files back as installed: it loads again');
  put(ADDONS, 'handmade', svc('handmade'), { 'service.js': 'global.handmadeRan = true; exports.create = () => ({});' });
  a.load();
  ok(
    by('handmade').status === 'failed' && /no install record/.test(by('handmade').error) && !global.handmadeRan,
    'a folder put there by hand: none of its code runs'
  );
  fs.renameSync(path.join(ADDONS, 'hello'), path.join(tmp, 'hello-real'));
  fs.symlinkSync(path.join(tmp, 'hello-real'), path.join(ADDONS, 'hello'));
  a.load();
  ok(!by('hello'), "an installed add-on's folder that is a link is not read");
  fs.unlinkSync(path.join(ADDONS, 'hello'));
  fs.renameSync(path.join(tmp, 'hello-real'), path.join(ADDONS, 'hello'));
  a.load();
  ok(by('hello').status === 'running', 'the folder back: it loads');
  r = await call(a, '/api/addons/handmade/enable', 'POST', { enabled: true });
  ok(r.code === 400, 'and it cannot be switched on');
  const two = await Promise.all([
    call(a, '/api/addons/install', 'POST', { id: 'liar' }),
    call(a, '/api/addons/install', 'POST', { id: 'bad' }),
  ]);
  ok(/another add-on is being installed/.test(two[1].j.error || ''), 'one install at a time');
  r = await call(a, '/api/addons/install', 'POST', { id: 'bad' });
  ok(
    r.code === 400 &&
      /does not match/.test(r.j.error) &&
      !fs.existsSync(path.join(ADDONS, 'bad')) &&
      !fs.existsSync(path.join(ADDONS, '.staging-bad')),
    'a file that does not match its hash: nothing is installed, nothing left behind'
  );
  r = await call(a, '/api/addons/install', 'POST', { id: 'liar' });
  ok(
    r.code === 400 && /does not match the catalog entry/.test(r.j.error) && !fs.existsSync(path.join(ADDONS, 'liar')),
    'an addon.json with another version than the index: refused'
  );
  r = await call(a, '/api/addons/install', 'POST', { id: 'greedy' });
  ok(
    r.code === 400 && /other permissions/.test(r.j.error) && !fs.existsSync(path.join(ADDONS, 'greedy')),
    'an addon.json that asks for more than the index shows: refused'
  );
  ok(
    addons.cleanIndex({ addons: [Object.assign(entry('hello', '1.0.0'), { luna: ['luna://com.webos.audio/x', 'http://x'] })] })[0].luna
      .length === 1,
    'the index lists the luna calls an add-on asks for'
  );
  r = await call(a, '/api/addons/install', 'POST', { id: 'old' });
  ok(r.code === 400 && /ships with/.test(r.j.error), 'a bundled add-on is not installed over');
  r = await call(a, '/api/addons/install', 'POST', { id: 'nothere' });
  ok(r.code === 400 && /not in the catalog/.test(r.j.error), 'an id the catalog does not have');
  r = await call(a, '/api/addons/install', 'POST', { id: '../x' });
  ok(r.code === 400, 'a bad id is refused');
  fs.writeFileSync(path.join(DATA, 'hello', 'kept.txt'), 'x');
  r = await call(a, '/api/addons/remove', 'POST', { id: 'hello' });
  ok(!fs.existsSync(path.join(ADDONS, '.installed', 'hello.json')), 'remove drops the record');
  ok(
    r.code === 200 &&
      r.j.restartNeeded === false &&
      !fs.existsSync(path.join(ADDONS, 'hello')) &&
      fs.existsSync(path.join(DATA, 'hello', 'kept.txt')),
    'remove: the folder goes, the data stays, no restart needed'
  );
  r = await call(a, '/api/addons/hello/x');
  ok(r.code === 404, 'a removed add-on answers nothing any more');

  // ---- a new version takes over without a restart; one that does not start is replaced by the version before ----
  const V = (n, body) => {
    files.hello = {
      'addon.json': JSON.stringify(svc('hello', { version: n })),
      'service.js':
        body ||
        "const w = require('./w'); global.hs = global.hs || []; exports.create = () => ({ start: () => global.hs.push('start ' + w), stop: () => global.hs.push('stop ' + w), handle: (q, r) => { r.writeHead(200); r.end(JSON.stringify({ v: w })); } });",
      'w.js': "module.exports = '" + n + "';",
    };
    index.addons[0] = entry('hello', n);
  };
  V('2.0.0');
  await call(a, '/api/addons/install', 'POST', { id: 'hello' });
  V('2.1.0');
  r = await call(a, '/api/addons/install', 'POST', { id: 'hello' });
  const v2 = await call(a, '/api/addons/hello/x');
  ok(
    r.j.restartNeeded === false &&
      v2.j.v === '2.1.0' &&
      global.hs.join() === 'start 2.0.0,stop 2.0.0,start 2.1.0' &&
      by('hello').version === '2.1.0',
    'an update stops the old version and runs the new code at once: ' + global.hs.join()
  );
  V('2.2.0', "exports.create = () => { throw new Error('no such thing'); };");
  r = await call(a, '/api/addons/install', 'POST', { id: 'hello' });
  const v3 = await call(a, '/api/addons/hello/x');
  ok(
    r.code === 400 && r.j.rolledBack === true && /2\.2\.0 did not start \(no such thing\)/.test(r.j.error) && v3.j.v === '2.1.0',
    'an update that does not start: the version before is back and running (' + r.j.error + ')'
  );
  a.load();
  ok(by('hello').status === 'running' && by('hello').version === '2.1.0', 'also after a restart: its record was put back with it');

  // ---- an update that did not finish (the power off, a full disk): the version before comes back ----
  const dest = path.join(ADDONS, 'hello'),
    old = path.join(ADDONS, '.old-hello'),
    record = path.join(ADDONS, '.installed', 'hello.json');
  const whole = () => by('hello') && by('hello').status === 'running' && by('hello').version === '2.1.0';
  const tidy = () => !fs.existsSync(old) && !fs.existsSync(record + '.old');
  // the disk as an update leaves it when it stops between moving the old version aside and moving the new one in
  const halfDone = () => {
    fs.copyFileSync(record, record + '.old');
    fs.renameSync(dest, old);
    fs.writeFileSync(record, JSON.stringify({ id: 'hello', version: '2.3.0', files: { 'addon.json': sha('new') } }));
  };
  halfDone();
  a.load();
  ok(whole() && tidy(), 'stopped before the new folder was in place: the version before is back at the next start, with its record');
  halfDone();
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, 'addon.json'), 'ne');
  a.load();
  ok(whole() && tidy(), 'a new folder that was not written whole: the version before is back');
  fs.copyFileSync(record, record + '.old');
  fs.mkdirSync(old);
  a.load();
  ok(whole() && tidy(), 'a new version that verifies: what is left of the one before goes');
  halfDone();
  const served = files.hello;
  files.hello = {};
  r = await call(a, '/api/addons/install', 'POST', { id: 'hello' });
  files.hello = served;
  a.load();
  ok(r.code === 400 && whole() && tidy(), 'the next install does not delete the only copy of the version before');
  V('2.3.0');
  const rename = fs.renameSync;
  for (const [what, target] of [
    ['the new record', record],
    ['the new folder', dest],
  ]) {
    let full = true;
    fs.renameSync = (from, to) => {
      if (full && to === target) {
        full = false;
        throw new Error('ENOSPC: no space left on device');
      }
      return rename(from, to);
    };
    try {
      r = await call(a, '/api/addons/install', 'POST', { id: 'hello' });
    } catch (e) {
      r = { code: 0, j: { error: e.message } };
    }
    fs.renameSync = rename;
    ok(
      r.code === 400 && /ENOSPC/.test(r.j.error) && whole() && tidy(),
      'a full disk while writing ' + what + ': the version before is back and running'
    );
    a.load();
    ok(whole(), 'and it is there after a restart');
  }
  const sync = fs.fsyncSync;
  let synced = 0;
  fs.fsyncSync = fd => {
    synced++;
    return sync(fd);
  };
  r = await call(a, '/api/addons/install', 'POST', { id: 'hello' });
  fs.fsyncSync = sync;
  ok(
    r.code === 200 && synced >= Object.keys(files.hello).length + 1 && tidy(),
    'every file and the record are on the disk before the version before is deleted (' + synced + ' flushed)'
  );

  // ---- remove during an install ----
  let hold = null,
    go = null;
  const gate = () => (hold = new Promise(res => (go = res)));
  sources = {
    all: () => [
      {
        key: 'slow',
        name: 'Slow',
        read: async p => {
          if (p === 'index.json') return Buffer.from(JSON.stringify({ addons: [entry('slow', files.slow.v)] }));
          await hold;
          return Buffer.from(files.slow[p.slice('catalog/slow/'.length)]);
        },
      },
    ],
  };
  const slow = v => {
    files.slow = { 'addon.json': JSON.stringify(svc('slow', { version: v })), 'service.js': 'exports.create = () => ({});' };
    Object.defineProperty(files.slow, 'v', { value: v });
  };
  const get = { id: 'slow', source: 'slow' };
  slow('1.0.0');
  await call(a, '/api/addons/install', 'POST', get);
  slow('1.1.0');
  gate();
  let update = call(a, '/api/addons/install', 'POST', get);
  await sleep(20); // the download waits at the gate
  r = await call(a, '/api/addons/remove', 'POST', { id: 'slow' });
  go();
  ok(r.code === 400 && /being installed/.test(r.j.error), 'an add-on is not removed while it is being installed');
  r = await update;
  ok(r.code === 200 && by('slow').version === '1.1.0', 'and that install finishes');
  slow('1.2.0');
  gate();
  update = call(a, '/api/addons/install', 'POST', get);
  await sleep(20);
  fs.renameSync(path.join(ADDONS, 'slow'), path.join(tmp, 'slow-taken'));
  go();
  r = await update;
  ok(
    r.code === 400 && /was removed while/.test(r.j.error) && !fs.existsSync(path.join(ADDONS, 'slow')),
    'an install that finds its add-on removed meanwhile stops'
  );
  r = await call(a, '/api/addons/remove', 'POST', { id: 'slow' });
  ok(r.code === 200 && !by('slow'), 'after the install it is removed');
  sources = null;
  V('2.1.0');
  await call(a, '/api/addons/remove', 'POST', { id: 'hello' });
  V('2.1.0');

  // ---- sources the owner added (sources.js): the same catalog format from another place ----
  let away = false;
  const theirs = {
    'index.json': () => JSON.stringify({ addons: [entry('hello', '3.0.0'), entry('mine', '1.0.0')] }),
    'catalog/mine/addon.json': () => files.mine['addon.json'],
    'catalog/mine/service.js': () => files.mine['service.js'],
  };
  files.mine = { 'addon.json': JSON.stringify(svc('mine')), 'service.js': 'exports.create = () => ({});' };
  sources = {
    all: () => [
      {
        key: 'home',
        name: 'Home',
        read: async p => {
          if (away || !theirs[p]) throw new Error('did not answer');
          return Buffer.from(theirs[p]());
        },
      },
    ],
  };
  r = await call(a, '/api/addons/catalog');
  ok(
    r.j.addons.filter(x => x.id === 'hello').length === 2 && r.j.addons.filter(x => x.id === 'mine')[0].sourceName === 'Home',
    'the catalog lists what every source offers, each with its source'
  );
  r = await call(a, '/api/addons/install', 'POST', { id: 'mine' });
  ok(r.code === 400 && /not in the catalog/.test(r.j.error), "without its source, only the fork's own catalog is looked in");
  r = await call(a, '/api/addons/install', 'POST', { id: 'mine', source: 'home' });
  ok(r.code === 200 && by('mine').source === 'home' && by('mine').status === 'running', 'an add-on installed from a source remembers it');
  await call(a, '/api/addons/install', 'POST', { id: 'hello' });
  r = await call(a, '/api/addons/install', 'POST', { id: 'hello', source: 'home' });
  ok(
    r.code === 400 && /another source/.test(r.j.error) && by('hello').version === '2.1.0',
    'one source cannot replace what another installed'
  );
  r = await call(a, '/api/addons/catalog');
  const both = r.j.addons.filter(x => x.id === 'hello');
  ok(
    both[0].installed === '2.1.0' && !both[0].taken && !both[1].update && both[1].taken,
    'and its newer version is not offered as an update'
  );
  // an add-on of a source that no longer loads is still that source's
  fs.writeFileSync(path.join(ADDONS, 'mine', 'service.js'), 'changed');
  a.load();
  ok(
    by('mine').status === 'failed' &&
      by('mine').source === 'home' &&
      a.restate({ id: 'mine', version: '2.0.0', source: 'cleanyourtv' }).taken &&
      a.restate({ id: 'mine', version: '1.0.0', source: 'home' }).update,
    'one that no longer loads keeps its source: another cannot take it, its own offers it again'
  );
  r = await call(a, '/api/addons/install', 'POST', { id: 'mine' });
  ok(r.code === 400 && /another source/.test(r.j.error), "the fork's catalog does not replace it");
  r = await call(a, '/api/addons/install', 'POST', { id: 'mine', source: 'home' });
  ok(r.code === 200 && by('mine').status === 'running', 'its own source repairs it');
  away = true;
  r = await call(a, '/api/addons/catalog');
  ok(
    r.j.error === '' && r.j.errors.length === 1 && r.j.errors[0].source === 'home' && r.j.addons.length > 0,
    'a source that does not answer is named; the others are still listed'
  );
  sources = null;
  await call(a, '/api/addons/remove', 'POST', { id: 'hello' });
  await call(a, '/api/addons/remove', 'POST', { id: 'mine' });

  // ---- programs on the TV: only the ports the manifest lists, and only with the permission ----
  const local = await serve((rq, rs) => rs.end('here'));
  const port = +/:(\d+)$/.exec(local.url)[1];
  const L = o => addons.check(svc('loc', o), '1.6.0');
  ok(
    /permission net\.local/.test(L({ local: [8080] }).error) &&
      /1 to 4 ports/.test(L({ permissions: ['net.local'] }).error) &&
      /not allowed/.test(L({ permissions: ['net.local'], local: [8765] }).error) &&
      /not allowed/.test(L({ permissions: ['net.local'], local: [22] }).error) &&
      L({ permissions: ['net.local'], local: [8080] }).manifest.local[0] === 8080,
    "net.local: a list of ports, never the service's own or the system's"
  );
  const asks = "exports.create = c => ({ ask: u => c.fetch.read(u).then(r => String(r.body), e => 'no: ' + e.message) });";
  files.near = { 'addon.json': JSON.stringify(svc('near', { permissions: ['net.local'], local: [port] })), 'service.js': asks };
  files.far = { 'addon.json': JSON.stringify(svc('far', { permissions: ['net.fetch'] })), 'service.js': asks };
  index.addons.push(
    entry('near', '1.0.0', { permissions: ['net.local'], local: [port] }),
    entry('far', '1.0.0', { permissions: ['net.fetch'] })
  );
  await call(a, '/api/addons/install', 'POST', { id: 'near' });
  await call(a, '/api/addons/install', 'POST', { id: 'far' });
  const near = a.module('near'),
    far = a.module('far');
  ok((await near.ask(local.url + '/x')) === 'here', 'an add-on asks the program on the port it lists');
  ok(
    /may only ask/.test(await near.ask('http://127.0.0.1:' + (port + 1) + '/')) &&
      /may only ask/.test(await near.ask('http://example.invalid/')) &&
      /may only ask/.test(await near.ask('http://127.0.0.1:' + port + '@example.invalid/')),
    'and nothing else, on the TV or elsewhere'
  );
  ok(/TV itself/.test(await far.ask(local.url + '/x')), 'net.fetch alone never reaches the TV itself');
  index.addons[index.addons.length - 2].local = [port, 9000];
  index.addons[index.addons.length - 2].version = '1.0.0';
  await call(a, '/api/addons/remove', 'POST', { id: 'near' });
  r = await call(a, '/api/addons/install', 'POST', { id: 'near' });
  ok(r.code === 400 && /other permissions/.test(r.j.error), 'the ports must be the ones the index shows');
  local.server.close();

  // ---- what an add-on gives the core ----
  const Pv = o => addons.check(svc('pv', o), '1.6.0');
  ok(
    /unknown/.test(Pv({ provides: ['root'], apps: ['com.x.y'] }).error) &&
      /needs apps/.test(Pv({ provides: ['watch'] }).error) &&
      /app ids/.test(Pv({ provides: ['watch'], apps: ['../x'] }).error),
    'provides: known contracts only, with the apps they are for'
  );
  put(
    BUNDLED,
    'cards',
    svc('cards', { name: 'Cards', provides: ['watch', 'where'], apps: ['com.x.y'], tint: '1,2,3', process: 'cardsd' }),
    {
      'service.js': 'exports.create = () => ({ watch: { items: () => [] } });',
    }
  );
  a.load();
  const pv = a.providers('watch');
  ok(
    pv.length === 1 &&
      pv[0].id === 'cards' &&
      pv[0].title === 'Cards' &&
      pv[0].apps[0] === 'com.x.y' &&
      pv[0].tint === '1,2,3' &&
      !!pv[0].part.items,
    'providers(watch): the running add-ons with that part'
  );
  ok(a.providers('where').length === 0, 'one that promises a part it does not have is not listed');
  ok(
    a.programs().some(x => x.id === 'cards' && x.process === 'cardsd'),
    'programs(): the program an add-on belongs to'
  );
  r = await call(a, '/api/addons/remove', 'POST', { id: 'old' });
  ok(r.code === 400 && /switch it off/.test(r.j.error), 'a bundled add-on cannot be removed');
  gh.server.close();
  r = await call(a, '/api/addons/catalog');
  ok(r.code === 200 && r.j.addons.length === 0 && !!r.j.error, 'a catalog that cannot be read says so');
  delete process.env.CYTV_ADDONS_URL;

  // ---- the add-ons that ship with the package: valid manifests that keep their old paths ----
  const shipped = path.join(root, 'helper', 'addons-bundled');
  for (const [id, route] of [
    ['photofeed', '/api/photofeed/'],
    ['sonos', '/api/sonos/'],
  ]) {
    const m = addons.check(JSON.parse(fs.readFileSync(path.join(shipped, id, 'addon.json'), 'utf8')), '1.6.78');
    ok(
      !m.error &&
        m.manifest.id === id &&
        m.manifest.routes.join() === route &&
        !m.manifest.permissions.length &&
        fs.existsSync(path.join(shipped, id, m.manifest.entry.service)),
      'the shipped add-on ' + id + ' is valid and answers ' + route + (m.error ? ': ' + m.error : '')
    );
  }

  // a bundled add-on that is not running may tidy up what an earlier run left; a running or installed one is not asked
  {
    put(BUNDLED, 'tidier', svc('tidier'), {
      'service.js': 'exports.create = () => ({}); exports.tidy = c => { global.tidied = (global.tidied || []).concat(!!c.config); };',
    });
    const off = req('config').memory({ addons: { tidier: { enabled: false } } });
    addons.create({ config: off, version: '1.6.78', feature: () => null }).start();
    const offRuns = (global.tidied || []).join();
    delete global.tidied;
    addons.create({ config: req('config').memory({}), version: '1.6.78', feature: () => null }).start();
    ok(offRuns === 'true' && !global.tidied, 'a bundled add-on that is off is asked to tidy up, a running one is not');
  }

  // ---- the repository ----
  const idx = JSON.parse(fs.readFileSync(path.join(root, 'addons', 'index.json'), 'utf8'));
  ok(
    require(path.join(root, 'tools', 'addon-index.js')).build() === JSON.stringify(idx, null, 2) + '\n',
    'addons/index.json matches addons/catalog (run node tools/addon-index.js)'
  );
  ok(addons.cleanIndex(idx).length === idx.addons.length, 'every entry of the catalog is clean: id, version and a hash per file');
  const cat = put(path.join(tmp, 'repo', 'catalog'), 'hi', svc('hi'), { 'service.js': 'x' });
  ok(
    JSON.parse(require(path.join(root, 'tools', 'addon-index.js')).build(path.join(tmp, 'repo'))).addons[0].files['service.js'] ===
      sha('x') && !!cat,
    'tools/addon-index.js: a hash for every file'
  );
  const boot = fs.readFileSync(path.join(root, 'scripts', 'bootstrap.sh'), 'utf8');
  ok(
    /cp -r \$S\/helper\/addons-bundled \$D\//.test(boot) && /service-prev\.tgz [^\n]*addons-bundled/.test(boot),
    'the setup copies the bundled add-ons and keeps them for a rollback'
  );
});
