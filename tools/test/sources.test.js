// Sources and programs (sources.js, programs.js, untar.js, setupcode.js) against a stand-in source over HTTPS with a certificate
// authority made for this test: the setup code and the address, the token never in a reply or a log, the index, programs installed
// with real control scripts (busy, a failed check rolled back, a cut-off install), archives that are refused, and automatic updates.
const fs = require('fs'),
  path = require('path'),
  https = require('https'),
  http = require('http'),
  zlib = require('zlib'),
  crypto = require('crypto'),
  cp = require('child_process');
const { ok, req, run, tmp, call, serve, sleep, memoryConfig } = require('./lib');

// paths.js reads these when it first loads
process.env.CYTV_ADDONS = path.join(tmp, 'addons');
process.env.CYTV_ADDONS_BUNDLED = path.join(tmp, 'bundled');
process.env.CYTV_ADDON_DATA = path.join(tmp, 'addon-data');
process.env.CYTV_PROC = '/proc'; // the real one: a cut-off install's script is found by it

function pki() {
  const d = path.join(tmp, 'pki');
  fs.mkdirSync(d);
  const ssl = args => {
    const r = cp.spawnSync('openssl', args, { cwd: d, encoding: 'utf8' });
    if (r.status !== 0) throw new Error('openssl ' + args[0] + ': ' + r.stderr);
  };
  for (const ca of ['ca', 'other'])
    ssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', ca + '.key', '-out', ca + '.pem', '-days', '2', '-subj', '/CN=Test ' + ca,
      '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']); // prettier-ignore
  ssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=127.0.0.1']);
  fs.writeFileSync(path.join(d, 'ext.cnf'), 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
  ssl(['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'leaf.pem', '-days', '2', '-extfile', 'ext.cnf']); // prettier-ignore
  const der = f =>
    fs
      .readFileSync(path.join(d, f), 'utf8')
      .replace(/-----[^-]+-----/g, '')
      .replace(/\s+/g, '');
  return {
    key: fs.readFileSync(path.join(d, 'leaf.key')),
    cert: fs.readFileSync(path.join(d, 'leaf.pem')),
    ca: der('ca.pem'),
    other: der('other.pem'),
  };
}
const TOKEN = 'source-token-0123456789abcdefSECRET';
const code = o => 'cysrc1.' + Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// a program's control script: it keeps what is "running" in its data folder; a payload of "broken" does not pass the check
const CONTROL = `#!/bin/sh
D="$CYTV_PROGRAM_DATA"
echo "$1 $CYTV_PROGRAM_VERSION" >> "$D/log"
case "$1" in
  busy) [ -f "$D/busy" ] ;;
  install) env > "$D/env"; if grep -q slow payload; then sleep 60; echo late >> "$D/log"; fi; if [ -f "$D/running" ]; then cp "$D/running" "$D/before"; fi; cp payload "$D/running" ;;
  check) ! grep -q broken "$D/running" ;;
  rollback) [ -f "$D/norollback" ] && exit 1; if [ -f "$D/before" ]; then cp "$D/before" "$D/running"; else rm -f "$D/running"; fi ;;
  remove) rm -f "$D/running" ;;
esac
`;
let made = 0;
// a .tgz made with the computer's tar from {name: content}; links: {name: target}
function tgz(files, links) {
  const d = path.join(tmp, 'make', String(++made));
  req('netcompat').mkdirp(path.join(d, 'in'));
  for (const n of Object.keys(files)) {
    req('netcompat').mkdirp(path.dirname(path.join(d, 'in', n)));
    fs.writeFileSync(path.join(d, 'in', n), files[n]);
  }
  for (const n of Object.keys(links || {})) fs.symlinkSync(links[n], path.join(d, 'in', n));
  const r = cp.spawnSync('tar', ['-czf', path.join(d, 'a.tgz'), '-C', path.join(d, 'in'), '.'], {
    env: Object.assign({}, process.env, { COPYFILE_DISABLE: '1' }),
  });
  if (r.status !== 0) throw new Error('tar ' + r.stderr);
  return fs.readFileSync(path.join(d, 'a.tgz'));
}
// one tar entry written by hand, for names and headers tar itself would not write
function tarEntry(name, content, type) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write('0000644\0', 100);
  h.write(content.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write(type || '0', 156);
  h.write('ustar\0' + '00', 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const data = Buffer.alloc(Math.ceil(content.length / 512) * 512);
  data.write(content);
  return Buffer.concat([h, data]);
}
const rawTgz = (name, content) => zlib.gzipSync(Buffer.concat([tarEntry(name, content), Buffer.alloc(1024)]));

run(async () => {
  const k = pki();
  const sources = req('sources'),
    setupcode = req('setupcode');

  // ---- addresses and setup codes ----
  const P = s => sources.parse(s);
  ok(P('hello').error && P('cysrc1.abc').error && P('cysrc9.abc').error, 'what is no address and no setup code is refused');
  ok(/https/.test(P('http://example.com/x').error), 'plain http is refused');
  ok(/https/.test(P(code({ u: 'http://example.com', t: TOKEN })).error), 'also in a setup code');
  ok(!!P(code({ u: 'https://example.com', t: 'short' })).error, 'a token that is too short is refused');
  ok(!!P(code({ u: 'https://example.com', t: TOKEN, ca: 'AAAA' })).error, 'a damaged certificate is refused');
  ok(
    /TV itself/.test(P('https://127.0.0.1:8443/x').error) &&
      /TV itself/.test(P('https://localhost/x').error) &&
      /TV itself/.test(P(code({ u: 'https://[::1]/x', t: TOKEN })).error),
    'an address of the TV itself is refused'
  );
  ok(!!P('https://user:pw@example.com/x').error && !!P('https://example.com/x?key=1').error, 'no password or query in an address');
  ok(
    P('https://github.com/example-owner/plugins').url === 'https://raw.githubusercontent.com/example-owner/plugins/HEAD/addons' &&
      P('https://example.com/tv/index.json').url === 'https://example.com/tv' &&
      P('https://example.com/tv/').url === 'https://example.com/tv',
    'a repository on GitHub becomes its addons folder; index.json and a last / are dropped'
  );
  const full = P(' ' + code({ u: 'https://example.com/tv/', t: TOKEN, ca: k.ca }) + '\n');
  ok(
    full.url === 'https://example.com/tv' && full.token === TOKEN && /BEGIN CERTIFICATE/.test(full.ca),
    'a setup code gives the address with its path, the token and the certificate'
  );
  ok(setupcode.plain({ status: 401 }, 'source').indexOf('refused the token') > 0, 'a refused token is told in words');

  // ---- the index ----
  const good = {
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    archive: 'programs/demo.tgz',
    sha256: sha('x'),
    size: 10,
    apps: ['com.example.app', '../x', 5],
  };
  const clean = sources.cleanPrograms({
    programs: [
      good,
      Object.assign({}, good, { id: 'up', archive: '../demo.tgz' }),
      Object.assign({}, good, { id: 'deep', archive: 'programs/../../x.tgz' }),
      Object.assign({}, good, { id: 'abs', archive: '/programs/x.tgz' }),
      Object.assign({}, good, { id: 'far', archive: 'https://example.com/x.tgz' }),
      Object.assign({}, good, { id: 'big', size: 201 * 1024 * 1024 }),
      Object.assign({}, good, { id: 'hash', sha256: 'nope' }),
      Object.assign({}, good, { id: 'ver', version: '1.0' }),
      Object.assign({}, good, { id: 'Bad Id' }),
      good,
    ],
  });
  ok(
    clean.length === 1 && clean[0].id === 'demo' && JSON.stringify(clean[0].apps) === '["com.example.app"]',
    'paths that leave the folder, too large archives, bad hashes, versions, ids and doubles are dropped: ' + clean.map(x => x.id)
  );

  // ---- the unpacker: nothing after the end block is read, and the headers about headers are limited ----
  const { unpack } = req('untar');
  const unpacked = (bytes, o) => {
    const d = path.join(tmp, 'untar', String(++made));
    req('netcompat').mkdirp(d);
    fs.writeFileSync(d + '.tgz', bytes);
    return unpack(d + '.tgz', d, o).then(
      () => '',
      e => e.message
    );
  };
  // cut off far behind the end block: whoever reads on finds a broken stream
  const tail = zlib.gzipSync(Buffer.concat([tarEntry('a', 'x'), Buffer.alloc(1024), crypto.randomBytes(4 << 20)]));
  let said = await unpacked(tail.slice(0, tail.length - 1024));
  ok(said === '', 'reading stops at the end block: ' + said);
  const pax = tarEntry('h', '12 comment=a\n', 'x'),
    metas = n =>
      zlib.gzipSync(
        Buffer.concat(
          Array(n)
            .fill(pax)
            .concat([tarEntry('a', 'x'), Buffer.alloc(1024)])
        )
      );
  ok((await unpacked(metas(4), { maxFiles: 2 })) === '', 'two PAX headers for each file are fine');
  said = await unpacked(metas(5), { maxFiles: 2 });
  ok(/extended headers/.test(said), 'too many PAX headers are refused: ' + said);
  said = await unpacked(metas(5), { maxMetaBytes: 40 });
  ok(/extended headers/.test(said), 'and so is too much in them: ' + said);

  // ---- a source folder made with tools/addon-index.js is read as written ----
  const folder = path.join(tmp, 'folder');
  req('netcompat').mkdirp(path.join(folder, 'programs'));
  const made1 = tgz({ control: CONTROL, payload: '1' });
  fs.writeFileSync(path.join(folder, 'programs', 'demo-1.0.0.tgz'), made1);
  const listed = {
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    description: 'A demo',
    apps: ['com.example.app'],
    archive: 'programs/demo-1.0.0.tgz',
  };
  fs.writeFileSync(path.join(folder, 'programs.json'), JSON.stringify({ name: 'Example', programs: [listed] }));
  const built = JSON.parse(require(path.join(__dirname, '..', 'addon-index.js')).build(folder));
  ok(
    built.name === 'Example' &&
      built.addons.length === 0 &&
      sources.cleanPrograms(built)[0].sha256 === sha(made1) &&
      sources.cleanPrograms(built)[0].size === made1.length,
    'tools/addon-index.js lists programs with their size and SHA-256'
  );

  // ---- the stand-in source ----
  const files = {},
    asked = [];
  let index = { name: 'Example', addons: [], programs: [] };
  const srv = https.createServer({ key: k.key, cert: k.cert }, (q, r) => {
    const u = q.url.split('?')[0];
    asked.push(u);
    if (q.headers.authorization !== 'Bearer ' + TOKEN) {
      r.writeHead(401);
      return r.end();
    }
    if (u === '/moved/index.json') {
      r.writeHead(302, { location: '/tv/index.json' });
      return r.end();
    }
    if (u === '/plain/index.json') return r.end('<html>a web page</html>');
    if (u === '/tv/index.json' || /^\/more\d\/index\.json$/.test(u)) return r.end(JSON.stringify(index));
    const f = files[u.replace(/^\/tv\//, '')];
    if (!f) {
      r.writeHead(404);
      return r.end();
    }
    r.end(f);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const url = 'https://127.0.0.1:' + srv.address().port;
  const setup = p => code({ u: url + p, t: TOKEN, ca: k.ca });

  // a program as the source offers it
  const offer = (id, v, payload, extra) => {
    const archive = (extra && extra.archive) || tgz({ control: CONTROL, payload: payload || v });
    files['programs/' + id + '-' + v + '.tgz'] = archive;
    const e = {
      id,
      name: id,
      version: v,
      apps: ['com.example.app'],
      archive: 'programs/' + id + '-' + v + '.tgz',
      sha256: sha(archive),
      size: archive.length,
    };
    index.programs = index.programs.filter(x => x.id !== id).concat([Object.assign(e, extra && extra.entry)]);
  };

  // the project's own catalog: a stand-in too, with nothing in it
  const own = await serve((q, r) => r.end('{"addons": []}'));
  process.env.CYTV_ADDONS_URL = own.url;

  const lines = [];
  const log = console.log,
    err = console.error;
  console.log = (...a) => (/^(ok {3}|FAIL )/.test(a[0]) ? log(...a) : lines.push(a.join(' ')));
  console.error = (...a) => lines.push(a.join(' '));

  const config = memoryConfig({});
  const features = {};
  let front = null;
  const ctx = { config, version: '1.6.78', feature: n => features[n] || null };
  const opts = { allowLocal: true, programs: { checkEveryMs: 50, checkForMs: 300 } };
  const part = (features.sources = sources.create(ctx, opts));
  features.addons = req('addons').create(ctx);
  features.addons.start();
  features.apps = { current: () => front };

  const replies = [];
  const api = async (p, body) => {
    const r = await call(part, p, body === undefined ? 'GET' : 'POST', body);
    replies.push(r.out);
    return r;
  };
  const post = async (p, body) => {
    const r = await api(p, body);
    await part.idle();
    return r;
  };
  const status = async () => (await api('/api/sources')).j;
  const item = async id => (await status()).items.filter(x => x.id === id)[0];
  const data = (id, f) => {
    try {
      return fs.readFileSync(path.join(tmp, 'cytv', 'programs', id, 'data', f), 'utf8');
    } catch (_) {
      return '';
    }
  };
  const dir = (id, f) => path.join(tmp, 'cytv', 'programs', id, f || '');

  // ---- adding ----
  let r = await post('/api/sources/add', { code: code({ u: url + '/tv', t: TOKEN, ca: k.other }) });
  ok(r.code === 400 && /certificate does not match/.test(r.j.error), 'only the certificate of the code is trusted: ' + r.j.error);
  r = await post('/api/sources/add', { code: code({ u: url + '/tv', t: TOKEN.replace('a', 'b'), ca: k.ca }) });
  ok(r.code === 400 && /refused the token/.test(r.j.error), 'a wrong token is told');
  asked.length = 0;
  r = await post('/api/sources/add', { code: setup('/moved') });
  ok(r.code === 400 && asked.join() === '/moved/index.json', 'a redirect is not followed with a token: ' + r.j.error);
  r = await post('/api/sources/add', { code: setup('/plain') });
  ok(r.code === 400 && /no list of plugins/.test(r.j.error), 'what is not a source is refused');
  r = await post('/api/sources/add', { code: setup('/none') });
  ok(r.code === 400 && /no index\.json/.test(r.j.error) && !config.get().sources, 'and nothing was saved');

  offer('demo', '1.0.0');
  r = await post('/api/sources/add', { code: setup('/tv') });
  const key = r.j.key;
  ok(r.code === 200 && /^s-[0-9a-f]{12}$/.test(key) && r.j.name === 'Example', 'a source is added with a key of its own');
  let s = await status();
  ok(
    s.sources[0].host === url.slice(8) && s.sources[0].tokenHint === '…CRET' && s.sources[0].pinned && s.sources[0].auto === false,
    'the status gives the host, the end of the token, and automatic updates are off'
  );
  let it = await item('demo');
  ok(it.type === 'program' && it.installed === '' && it.source === key && it.sourceName === 'Example', 'what it offers is listed');

  // ---- installing ----
  await post('/api/sources/check', {});
  await post('/api/sources/auto', { key, on: true });
  await part.cycle();
  ok(!data('demo', 'log'), 'automatic updates never install something new');
  await post('/api/sources/auto', { key, on: false });
  r = await post('/api/sources/install', { type: 'program', id: 'demo', source: key });
  s = await status();
  ok(r.j.started && s.last.ok && !s.working, 'the install answers at once and ends well: ' + (s.last && s.last.error));
  ok(
    data('demo', 'running') === '1.0.0' && data('demo', 'log') === 'busy 1.0.0\ninstall 1.0.0\ncheck 1.0.0\n',
    'its control did it: ' + data('demo', 'log')
  );
  const env = data('demo', 'env');
  ok(
    /CYTV_PROGRAM_ID=demo/.test(env) && /CYTV_PROGRAM_VERSION=1\.0\.0/.test(env) && !/CYTV_DIR|CYTV_SERVICE/.test(env),
    'with a clean environment'
  );
  const rec = JSON.parse(fs.readFileSync(dir('demo', 'installed.json'), 'utf8'));
  ok(rec.version === '1.0.0' && rec.source === key && /^[0-9a-f]{64}$/.test(rec.sha256) && rec.at > 0, 'the record');
  ok(
    fs.readdirSync(dir('demo', 'current')).join() === 'control' &&
      !fs.readdirSync(path.join(tmp, 'cytv', 'programs')).some(n => n.charAt(0) === '.'),
    'only control is kept; the archive and the staging folder are gone'
  );

  // ---- newer versions, automatic updates off and on ----
  offer('demo', '1.1.0');
  await post('/api/sources/check', {});
  it = await item('demo');
  ok(it.installed === '1.0.0' && it.version === '1.1.0' && it.update, 'a newer version is offered as an update');
  await part.cycle();
  ok(data('demo', 'running') === '1.0.0', 'and left alone while automatic updates are off');
  await post('/api/sources/auto', { key, on: true });
  front = { id: 'com.example.app' };
  await part.cycle();
  ok(data('demo', 'running') === '1.0.0', 'not while its app is in front');
  front = null;
  fs.writeFileSync(dir('demo', 'data/busy'), '');
  await part.cycle();
  it = await item('demo');
  ok(data('demo', 'running') === '1.0.0' && it.busy && it.update && !it.failed, 'not while it is busy: left for later');
  fs.unlinkSync(dir('demo', 'data/busy'));
  await part.cycle();
  ok(data('demo', 'running') === '1.1.0' && !(await item('demo')).update, 'then it is updated by itself');

  // ---- one that does not start ----
  offer('demo', '1.2.0', 'broken');
  await part.cycle();
  s = await status();
  it = await item('demo');
  ok(!s.last.ok && s.last.rolledBack && /did not start/.test(s.last.error), 'a failed check is told: ' + s.last.error);
  ok(data('demo', 'running') === '1.1.0' && it.installed === '1.1.0' && it.failed, 'rolled back, the record kept');
  const before = data('demo', 'log');
  await part.cycle();
  ok(data('demo', 'log') === before, 'the automatic update does not try that version again');
  await post('/api/sources/install', { type: 'program', id: 'demo', source: key });
  ok(data('demo', 'log') !== before && /rollback 1\.2\.0\n$/.test(data('demo', 'log')), 'a person can');

  // ---- what is refused before anything runs ----
  const refused = async (v, extra, re, name) => {
    const had = data('demo', 'log');
    offer('demo', v, v, extra);
    await post('/api/sources/install', { type: 'program', id: 'demo', source: key });
    const l = (await status()).last;
    ok(!l.ok && re.test(l.error) && data('demo', 'log') === had && data('demo', 'running') === '1.1.0', name + ': ' + l.error);
  };
  await refused('1.3.0', { entry: { sha256: sha('something else') } }, /does not match/, 'a wrong hash runs nothing');
  await refused('1.4.0', { archive: tgz({ control: CONTROL }, { out: '/etc' }) }, /link/, 'an archive with a link is refused');
  await refused('1.5.0', { archive: rawTgz('../escaped', 'x') }, /\.\./, 'an archive with .. is refused');
  await refused('1.6.0', { archive: rawTgz('/tmp/escaped', 'x') }, /absolute/, 'an absolute path is refused');
  await refused('1.7.0', { archive: tgz({ payload: 'x' }) }, /no control/, 'an archive without control is refused');
  ok(
    !fs.existsSync(dir('', 'escaped')) && !fs.readdirSync(path.join(tmp, 'cytv', 'programs')).some(n => n.charAt(0) === '.'),
    'nothing was left behind'
  );
  // long names (GNU and pax headers, as tar writes them) unpack
  const long = 'd'.repeat(60) + '/' + 'f'.repeat(120);
  offer('long', '1.0.0', '', { archive: tgz({ control: CONTROL.replace('cp payload', 'cp ' + long), [long]: 'long' }) });
  await post('/api/sources/check', {});
  await post('/api/sources/install', { type: 'program', id: 'long', source: key });
  ok(data('long', 'running') === 'long', 'a long file name unpacks: ' + JSON.stringify((await status()).last));

  // ---- an install cut off by a restart is ended, rolled back and remembered at the next start ----
  const programs = req('programs').create();
  const root = path.join(tmp, 'cytv', 'programs'),
    stage = path.join(root, '.staging-demo');
  const marker = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(stage, 'installing'), 'utf8'));
    } catch (_) {
      return {};
    }
  };
  // a service of its own installs a slow version and is killed in the middle: its script stays running
  const cutOff = async v => {
    offer('demo', v, 'slow ' + v);
    const entry = index.programs.filter(x => x.id === 'demo')[0];
    const script = `const fs = require('fs');
      require(${JSON.stringify(require.resolve(path.join(__dirname, '..', '..', 'helper', 'programs')))}).create().install(
        ${JSON.stringify(entry)},
        { key: ${JSON.stringify(key)}, download: async (rel, file) => fs.copyFileSync(${JSON.stringify(path.join(tmp, 'slow.tgz'))}, file) });`;
    fs.writeFileSync(path.join(tmp, 'slow.tgz'), files[entry.archive]);
    const child = cp.spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
    const gone = new Promise(r => child.on('exit', r));
    for (let i = 0; i < 600 && !(marker().pid && /install [\d.]+\n$/.test(data('demo', 'log'))); i++) await sleep(100);
    child.kill('SIGKILL');
    await gone;
  };
  const restart = async () => {
    part.start();
    await part.idle();
    part.stop();
  };
  await cutOff('2.0.0');
  const note = marker();
  // whose process it is, is read from Linux's /proc: the TV has it, a Mac does not
  const okProc = fs.existsSync('/proc/self/stat')
    ? ok
    : (_, name) => process.stdout.write('skip ' + name.split(':')[0] + ' (needs /proc)\n');
  okProc(note.version === '2.0.0' && note.source === key && note.pid > 1 && !!note.start, 'the marker names the version and the script');
  okProc(programs.running(), 'the script of the killed service still runs');

  // CleanYourTV's own updater, without the service, leaves it alone
  const release = await serve((q, res) => {
    const at = 'http://' + q.headers.host + '/',
      name = 'com.cleanyourtv.manager_9.9.9_all.ipk';
    res.end(
      JSON.stringify({
        tag_name: 'v9.9.9',
        assets: [name, name + '.sha256'].map(n => ({ name: n, browser_download_url: at + n })),
      })
    );
  });
  const self = await new Promise(resolve =>
    cp.execFile(
      process.execPath,
      [path.join(__dirname, '..', '..', 'helper', 'selfupdate.js'), 'install'],
      { env: Object.assign({}, process.env, { CYTV_API: release.url }), timeout: 30000 },
      (e, out) => resolve(out)
    )
  );
  release.server.close();
  okProc(/ERROR A plugin is being installed/.test(self) && !/downloading/.test(self), 'selfupdate.js waits for a plugin: ' + self);

  await restart();
  ok(!programs.running() && !/late/.test(data('demo', 'log')), 'the script was ended');
  ok(/rollback 2\.0\.0\n$/.test(data('demo', 'log')), 'before the rollback ran: ' + data('demo', 'log'));
  ok(data('demo', 'running') === '1.1.0' && !fs.existsSync(stage), 'rolled back, and the staging folder is gone');
  s = await status();
  ok(s.last.id === 'demo' && !s.last.ok && s.last.rolledBack && /cut off/.test(s.last.error), 'it is told: ' + s.last.error);
  await post('/api/sources/check', {});
  ok((await item('demo')).failed, 'and remembered as a version that did not work');
  const after = data('demo', 'log');
  await part.cycle();
  ok(data('demo', 'log') === after, 'so the automatic update does not try it again');

  // a rollback that fails then is told as after a failed install
  await cutOff('2.1.0');
  fs.writeFileSync(dir('demo', 'data/norollback'), '');
  await restart();
  fs.unlinkSync(dir('demo', 'data/norollback'));
  s = await status();
  ok(!s.last.rolledBack && /going back failed too/.test(s.last.error), 'a failed rollback is told: ' + s.last.error);

  // a restart after the record was written: the new version stays
  const kept = JSON.parse(fs.readFileSync(dir('demo', 'installed.json'), 'utf8'));
  req('netcompat').mkdirp(path.join(stage, 'files'));
  fs.writeFileSync(path.join(stage, 'files', 'control'), CONTROL + '# new\n');
  fs.writeFileSync(path.join(stage, 'installing'), JSON.stringify({ version: kept.version, source: key, at: kept.at }));
  const had = data('demo', 'log');
  await restart();
  ok(data('demo', 'log') === had && !fs.existsSync(stage), 'an install that was recorded is not rolled back');
  ok(/# new/.test(fs.readFileSync(dir('demo', 'current/control'), 'utf8')), 'and its control is kept');
  // the same version installed again and cut off before its record is rolled back like any other
  req('netcompat').mkdirp(path.join(stage, 'files'));
  fs.writeFileSync(path.join(stage, 'files', 'control'), CONTROL);
  fs.writeFileSync(path.join(stage, 'installing'), JSON.stringify({ version: kept.version, source: key, at: kept.at + 1 }));
  await restart();
  ok(data('demo', 'log') !== had, 'an earlier record of the same version does not count');

  // ---- not while CleanYourTV updates itself, and no update of CleanYourTV while a plugin is installed ----
  features.manager = { updating: () => true };
  r = await post('/api/sources/install', { type: 'program', id: 'demo', source: key });
  ok(r.code === 400 && /being updated/.test(r.j.error), 'nothing is installed during an update: ' + r.j.error);
  delete features.manager;
  offer('demo', '2.2.0');
  await post('/api/sources/check', {});
  const updates = req('updates').create(ctx);
  await api('/api/sources/install', { type: 'program', id: 'demo', source: key });
  ok(part.installing(), 'an install is running');
  await updates.updateService('9.9.9');
  ok(updates.job().state === 'error' && /plugin is being installed/.test(updates.job().message), 'the update is refused');
  await part.idle();
  ok(!part.installing() && data('demo', 'running') === '2.2.0', 'and the install ends');
  // back to 1.1.0 for what follows
  fs.writeFileSync(dir('demo', 'data/running'), '1.1.0');
  fs.writeFileSync(dir('demo', 'installed.json'), JSON.stringify(Object.assign(kept, { version: '1.1.0' })));
  offer('demo', '1.1.0');
  await post('/api/sources/check', {});

  // ---- add-ons from the same source, updated the same way ----
  const addon = v => {
    const m = JSON.stringify({
      id: 'hello',
      name: 'Hello',
      version: v,
      kind: 'service',
      entry: { service: 'service.js' },
      permissions: [],
    });
    files['catalog/hello/addon.json'] = m;
    files['catalog/hello/service.js'] = 'exports.create = () => ({});';
    index.addons = [
      {
        id: 'hello',
        name: 'Hello',
        version: v,
        kind: 'service',
        permissions: [],
        files: { 'addon.json': sha(m), 'service.js': sha(files['catalog/hello/service.js']) },
      },
    ];
  };
  addon('1.0.0');
  await post('/api/sources/check', {});
  await part.cycle();
  ok(!features.addons.list().length, 'a new add-on is not installed by itself');
  await post('/api/sources/install', { type: 'addon', id: 'hello', source: key });
  ok(features.addons.list()[0].version === '1.0.0' && features.addons.list()[0].source === key, 'installed from the source');
  addon('1.1.0');
  await post('/api/sources/auto', { key, on: false });
  await post('/api/sources/check', {});
  it = await item('hello');
  ok(it.type === 'addon' && it.installed === '1.0.0' && it.update, 'its update is listed');
  await post('/api/sources/auto', { key, on: true });
  await part.cycle();
  ok(features.addons.list()[0].version === '1.1.0', 'and installed by itself');
  await post('/api/sources/uninstall', { type: 'addon', id: 'hello' });
  ok(!features.addons.list().length, 'uninstalled');

  // ---- the source removed: what it installed stays ----
  offer('demo', '3.0.0');
  await post('/api/sources/remove', { key });
  s = await status();
  it = await item('demo');
  ok(!s.sources.length && it.installed === '1.1.0' && !it.update && !config.get().sources, 'what it installed stays, and is not updated');
  await part.cycle();
  ok(data('demo', 'running') === '1.1.0', 'nothing happens without sources');
  r = await post('/api/sources/add', { code: setup('/tv') });
  await post('/api/sources/check', {});
  ok(r.j.key === key && (await item('demo')).update, 'the same address added again takes up what it installed');
  await post('/api/sources/uninstall', { type: 'program', id: 'demo' });
  ok(
    !data('demo', 'running') && !fs.existsSync(dir('demo', 'installed.json')) && data('demo', 'log'),
    'remove takes it off; its data stays'
  );

  // ---- at most 8 ----
  for (let i = 1; i < 8; i++) await post('/api/sources/add', { code: setup('/more' + i) });
  r = await post('/api/sources/add', { code: setup('/more8') });
  ok(r.code === 400 && config.get().sources.length === 8, 'at most 8 sources');

  // ---- the phone page ----
  for (const x of config.get().sources) await post('/api/sources/remove', { key: x.key });
  r = await api('/api/sources/pair', {});
  const phone = (p, x, body) =>
    new Promise(resolve => {
      const q = http.request(
        { host: '127.0.0.1', port: sources.PAIR_PORT, path: p, method: body ? 'POST' : 'GET', headers: x ? { 'x-code': x } : {} },
        res => {
          let t = '';
          res.on('data', c => (t += c));
          res.on('end', () => resolve({ code: res.statusCode, text: t }));
        }
      );
      q.on('error', () => resolve({ code: 0, text: '' }));
      q.end(body ? JSON.stringify(body) : undefined);
    });
  const page = await phone('/');
  ok(page.code === 200 && /Add a source/.test(page.text) && /as root/.test(page.text), 'the phone page, with the warning');
  ok((await phone('/api/add', '000000', { code: setup('/tv') })).code === 403, 'without the code of the TV nothing is added');
  const added = await phone('/api/add', r.j.code, { code: setup('/tv') });
  replies.push(added.text, (await phone('/api/state', r.j.code)).text);
  ok(/"ok":true/.test(added.text) && config.get().sources.length === 1, 'a setup code pasted on the phone adds the source');
  await api('/api/sources/pair', { stop: true });
  await sleep(50);
  ok((await phone('/')).code === 0, 'the page closes with the screen');

  // a connection that is already open obeys the same limits
  const kept1 = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const onOpen = x =>
    new Promise(resolve => {
      http
        .get({ host: '127.0.0.1', port: sources.PAIR_PORT, path: '/api/state', agent: kept1, headers: { 'x-code': x } }, res => {
          res.resume();
          res.on('end', () => resolve({ code: res.statusCode, connection: res.headers.connection }));
        })
        .on('error', () => resolve({ code: 0 }));
    });
  // sends the head of an addition and holds back its body
  const held = x => {
    const body = JSON.stringify({ code: setup('/more1') });
    const sock = require('net').connect(sources.PAIR_PORT, '127.0.0.1');
    const h = { got: '', closed: false, send: () => sock.destroyed || sock.write(body), end: () => sock.destroy() };
    sock.on('data', c => (h.got += c));
    sock.on('close', () => (h.closed = true));
    sock.on('error', () => {});
    sock.write('POST /api/add HTTP/1.1\r\nHost: tv\r\nx-code: ' + x + '\r\nContent-Length: ' + body.length + '\r\n\r\n');
    return h;
  };
  r = await api('/api/sources/pair', {});
  let pairCode = r.j.code;
  let got = await onOpen(pairCode);
  ok(got.code === 200 && got.connection === 'close', 'a reply closes its connection');
  let waiting = held(pairCode);
  await sleep(100);
  const count = config.get().sources.length;
  for (let i = 0; i < 8; i++) got = await onOpen('000000');
  ok(got.code === 403, 'the eighth wrong code is answered');
  ok((await onOpen(pairCode)).code === 0, 'and ends the pairing: the right code does not help any more');
  await sleep(100);
  waiting.send();
  await sleep(100);
  ok(waiting.closed && !waiting.got && config.get().sources.length === count, 'an open connection is cut with it');
  r = await api('/api/sources/pair', {});
  pairCode = r.j.code;
  waiting = held(pairCode);
  await sleep(100);
  await api('/api/sources/pair', { stop: true });
  await sleep(100);
  waiting.send();
  await sleep(100);
  ok(waiting.closed && !waiting.got && config.get().sources.length === count, 'and when the screen closes');
  waiting.end();
  kept1.destroy();

  // no source can pass for CleanYourTV in "from <name>"
  for (const name of ['CleanYourTV', ' clean your tv ', 'Clean\u00a0Your\u200bTV', '\uff23leanYour\u3000TV']) {
    for (const x of config.get().sources) await post('/api/sources/remove', { key: x.key });
    index = { name, addons: [], programs: [] };
    await post('/api/sources/add', { code: setup('/tv') });
    ok(config.get().sources[0].name === url.slice(8), 'a source may not be called ' + JSON.stringify(name));
  }

  // ---- the secret ----
  console.log = log;
  console.error = err;
  ok(
    replies.every(t => String(t).indexOf('SECRET') < 0 && String(t).indexOf('CERTIFICATE') < 0),
    'no reply holds the token or the certificate'
  );
  ok(!lines.some(l => l.indexOf('SECRET') >= 0), 'and the log does not either');
  part.stop();
  srv.close();
  own.server.close();
});
