// Phone remote (remote.js): pairing with the code shown on the TV (five wrong codes close it), a key per phone kept only as its hash,
// the presses reaching LG's network input (sendSpecialKey or a key code; the pointer on a stand-in socket), the volume LG's audio
// service, typing and the apps, the
// LAN server only for the home network and only from its own page, and a phone removed on the TV losing access.
const http = require('http'),
  net = require('net'),
  fs = require('fs'),
  os = require('os'),
  path = require('path');
const { ok, call, sleep, serve, req, memoryConfig, run } = require('./lib');

function lan(method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port: +process.env.CYTV_REMOTE_PORT,
        path: p,
        method,
        agent: false,
        headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
      },
      res => {
        const b = [];
        res.on('data', c => b.push(c));
        res.on('end', () => {
          const t = Buffer.concat(b).toString();
          let j = null;
          try {
            j = JSON.parse(t);
          } catch (_) {}
          resolve({ code: res.statusCode, text: t, j, headers: res.headers });
        });
      }
    );
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

run(async () => {
  // LG's network input, as a local socket that keeps what it is sent
  const sockPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cytv-remote-')), 'pointer.sock');
  let raw = Buffer.alloc(0);
  const input = net.createServer(c => c.on('data', d => (raw = Buffer.concat([raw, d]))));
  // the messages as network input reads them: each after its length (4 bytes, big-endian)
  const frames = () => {
    const out = [];
    for (let i = 0; i + 4 <= raw.length; ) {
      const n = raw.readUInt32BE(i);
      out.push(raw.slice(i + 4, i + 4 + n).toString());
      i += 4 + n;
    }
    return out;
  };
  await new Promise(r => input.listen(sockPath, r));
  process.env.CYTV_REMOTE_SOCK = sockPath;
  const calls = [];
  const config = memoryConfig({ dock: ['b.two'], hidden: ['c.hide'] });
  const apps = {
    name: 'apps',
    apps: async () => [
      { id: 'a.one', title: 'Zed' },
      { id: 'b.two', title: 'Plex' },
      { id: 'c.hide', title: 'Hidden' },
      { id: 'com.webos.app.hdmi1', title: 'HDMI 1', input: 1 },
    ],
    handle: async (rq, rs) => {
      rs.writeHead(200, { 'content-type': 'image/png' });
      rs.end('png');
    },
  };
  let soundOut = 'external_arc'; // where the TV's sound goes, for the sound set up again
  let powerState = 'Active', // what tvpower says (the power key's sheet asks it)
    screenRefuses = false,
    lunaThrows = false; // a call to the network input fails with a message that has an address and a path in it
  const fixes = []; // Fix the picture from the phone (picturediag.js: LG's logs kept, then the TV restarted)
  const picStub = { fix: async b => (fixes.push(b), { saved: 'picture-x', restarting: true }) };
  let oldNet = false; // network input as on webOS 22: no sendKeyCodes, no long press
  // the Sonos part, for the sound: its own volume and mute while it follows a soundbar
  const sonosStub = { status: () => ({ enabled: false }) };
  // the watch part, for what is on: an app's Continue watching; and add-ons that know what plays in their app
  const watchStub = {
    known: () => [
      { title: 'Bluey', sub: 'S2 E3', launch: { id: 'com.disney.disneyplus-prod', params: {} } },
      { title: 'Older', sub: '', launch: { id: 'com.disney.disneyplus-prod', params: {} } },
    ],
  };
  const playing = (id, apps, now) => ({ id, title: id, apps, bundled: false, part: { now } });
  const addonsStub = {
    providers: what =>
      what !== 'watch'
        ? []
        : [
            playing('library', ['a.library'], async () => ({ show: 'A Film', state: 'playing' })),
            playing('shows', ['com.example.shows'], async app =>
              app === 'com.example.shows'
                ? { show: ' The Far Orbit ', season: 2, episode: 3, title: 'Lights', state: 'paused', secret: 'x' }
                : null
            ),
            playing('broken', ['com.disney.disneyplus-prod'], async () => {
              throw new Error('down');
            }),
          ],
  };
  const R = req('remote').create({
    config,
    luna: async (uri, p) => (
      calls.push([uri, p]),
      lunaThrows &&
        /controls\/power$/.test(uri) &&
        (() => {
          throw new Error('connect ECONNREFUSED 10.1.2.3:3000 at Socket.<anonymous> (/media/developer/x.js:1:1)');
        })(),
      oldNet && /\/(sendKeyCodes|sendLongKeyEvent)$/.test(uri)
        ? { returnValue: false, errorCode: -1, errorText: 'Unknown method "' + uri.split('/').pop() + '" for category "/"' }
        : /getVolume/.test(uri)
          ? { returnValue: true, volumeStatus: { muteStatus: false } }
          : /getSoundOutput/.test(uri)
            ? { returnValue: true, soundOutput: soundOut }
            : /getPowerState$/.test(uri)
              ? { returnValue: true, state: powerState }
              : /turnOnScreen$/.test(uri) && screenRefuses
                ? { returnValue: false, errorText: 'screen is already on' }
                : { returnValue: true }
    ),
    feature: n =>
      n === 'apps'
        ? apps
        : n === 'watch'
          ? watchStub
          : n === 'addons'
            ? addonsStub
            : n === 'sonos'
              ? sonosStub
              : n === 'picturediag'
                ? picStub
                : null,
  });
  R.start();
  ok(
    R.homeAddress === undefined &&
      req('remote').homeAddress('192.168.1.30') &&
      req('remote').homeAddress('::ffff:10.0.0.2') &&
      req('remote').homeAddress('fd12::1') &&
      !req('remote').homeAddress('8.8.8.8') &&
      !req('remote').homeAddress('172.32.0.1'),
    'the home network: private, link-local and loopback addresses only'
  );
  let r = await call(R, '/api/remote/status', 'GET');
  ok(r.j.on === false && r.j.devices.length === 0 && r.j.url === '', 'off, and no server on the LAN, until a phone is paired');
  r = await call(R, '/api/remote/pair', 'POST', {});
  const code = r.j.code;
  ok(
    /^\d{6}$/.test(code) && r.j.qr === r.j.url + '/#p=' + code && r.j.seconds === 300,
    'pairing opens for five minutes with a six-digit code, carried in the QR code'
  );
  const pageR = await lan('GET', '/');
  ok(
    pageR.code === 200 &&
      /TV remote/.test(pageR.text) &&
      /x-remote-key/.test(pageR.text) &&
      /frame-ancestors|DENY/.test(JSON.stringify(pageR.headers)),
    'the phone page is served, and may not be framed by another site'
  );
  // an iPhone's tap: every key carries a switch the finger flips (the vibration test and its other ways are gone: an iPhone
  // taps for this one)
  ok(
    /fb = \{ vibrate: true, sound: false \}/.test(pageR.text) &&
      /var on = fb\.vibrate && !navigator\.vibrate;/.test(pageR.text) &&
      /function switches\(\)/.test(pageR.text) &&
      /querySelectorAll\('button\.key, button\[data-k\]'\)/.test(pageR.text) &&
      /i\.setAttribute\('switch', ''\)/.test(pageR.text) &&
      /function showSound\(snd\)/.test(pageR.text) &&
      /fetch\('\/hub\/tvs'/.test(pageR.text) &&
      /h\['x-tv'\] = tv/.test(pageR.text) &&
      /function tvSheet\(\)/.test(pageR.text) &&
      /sleeping\(false\); \/\* the other TV/.test(pageR.text) &&
      /call\('\/sound\/reset'\)/.test(pageR.text) &&
      /call\('\/picture\/fix', \{ media: true \}\)/.test(pageR.text) &&
      /call\('\/picture\/fix', \{ restart: true \}\)/.test(pageR.text) &&
      /send\('\/input', \{ id: x\.id \}\)/.test(pageR.text) &&
      /function layout\(\)/.test(pageR.text) &&
      /w > h && h >= 400 && w >= 560 \? 'wide' : w >= 460 && w \/ h >= 0\.6 \? 'rail' : ''/.test(pageR.text) &&
      !/m\.setAttribute\('content', 'width=/.test(pageR.text) &&
      /window\.visualViewport\.addEventListener\('resize', turned\)/.test(pageR.text) &&
      /window\.addEventListener\('orientationchange', turned\)/.test(pageR.text) &&
      /setInterval\(function \(\) \{\s*if \(!document\.hidden\) layout\(\);/.test(pageR.text) &&
      /call\('\/screen', r\)/.test(pageR.text) &&
      /\.rail\.dl #main\{grid-template-columns/.test(pageR.text) &&
      /\.rail\.db #main\{max-width:400px/.test(pageR.text) &&
      /\.wide\.dl #main\{grid-template-columns/.test(pageR.text) &&
      /\.wide\.db #main\{max-width/.test(pageR.text) &&
      /var side = lay === 'wide' \? at\.landscape : at\.portrait;/.test(pageR.text) &&
      /at = \{ portrait: 'right', landscape: 'bottom' \}/.test(pageR.text) &&
      /localStorage\.setItem\(AT, JSON\.stringify\(at\)\)/.test(pageR.text) &&
      /\.rail section:not\(#keys\),\.wide section:not\(#keys\)\{contain:size;overflow-y:auto/.test(pageR.text) &&
      /a\.tagName === 'INPUT' && \/\^\(text\|search\|number\|tel\|email\|url\|password\)\$\/\.test\(a\.type\)\)\)\) return;\n  var z = windowSize\(\)/.test(
        pageR.text
      ) &&
      /\.rail #main\{max-width:calc\(400px \+ clamp\(84px,19vw,132px\) \+ 14px\)/.test(pageR.text) &&
      /\.wide #keys\{grid-area:keys;display:flex!important\}/.test(pageR.text) &&
      /<div id=dock><\/div>/.test(pageR.text) &&
      /if \(open && lay !== 'wide'\) tab\('keys'\)/.test(pageR.text) &&
      /appsDone = false;\n  sleeping\(false\)/.test(pageR.text) &&
      /id=inb aria-label="Input"/.test(pageR.text) &&
      /\$\('off'\)\.onclick = function \(\) \{ if \(asleep\) return wake\(\); buzz\(\); powerSheet\(\); \}/.test(pageR.text) &&
      /if \(\+\+n > 90\)/.test(pageR.text) &&
      /call\('\/name'/.test(pageR.text) &&
      /mute\.classList\.toggle\('muted'/.test(pageR.text) &&
      !/Vibration test/.test(pageR.text) &&
      !/fb\.way/.test(pageR.text) &&
      !/The iPhone's own switch/.test(pageR.text),
    'every key carries a switch the finger flips (an iPhone taps only then), with no vibration test; the page fits the screen, the apps upright and turned each on their own side'
  );
  // wrong codes: five of them close pairing
  for (let i = 0; i < 4; i++) await lan('POST', '/pair', { code: '000000' });
  r = await lan('POST', '/pair', { code: '000000' });
  await sleep(300);
  const closed = await lan('POST', '/pair', { code }).catch(() => ({ code: 0 }));
  ok(
    r.code === 403 && closed.code === 0,
    'five wrong codes close pairing (and the server, with no phone paired): even the right one is refused'
  );
  r = await call(R, '/api/remote/pair', 'POST', {});
  const p1 = await lan('POST', '/pair', { code: r.j.code, name: 'Sam’s <b>phone</b>' });
  const dev = config.get().remote.devices[0];
  ok(
    p1.code === 200 &&
      /^[A-Za-z0-9_-]{43}$/.test(p1.j.key) &&
      dev.name === 'Sam’s bphone/b' &&
      /^[0-9a-f]{64}$/.test(dev.hash) &&
      JSON.stringify(config.get()).indexOf(p1.j.key) < 0,
    'the right code gives the phone its own key; only its hash is kept, with the name cleaned'
  );
  const key = { 'x-remote-key': p1.j.key };
  calls.length = 0;
  r = await lan('POST', '/press', { key: 'UP' }, key);
  await lan('POST', '/press', { key: 'ENTER' }, key);
  await lan('POST', '/press', { key: 'MENU' }, key);
  await lan('POST', '/press', { key: '7' }, key);
  const N = 'luna://com.webos.service.networkinput/';
  ok(
    r.code === 200 &&
      JSON.stringify(calls) ===
        JSON.stringify([
          [N + 'sendKeyCodes', { keyCode1: 103 }],
          [N + 'sendSpecialKey', { key: 'ENTER' }],
          [N + 'sendSpecialKey', { key: 'QMENU' }],
          [N + 'sendKeyCodes', { keyCode1: 8 }],
        ]),
    'keys LG names go through sendSpecialKey (the gear key is its QMENU), the others as Linux key codes: ' + JSON.stringify(calls)
  );
  calls.length = 0;
  await lan('POST', '/press', { key: 'VOLUMEUP' }, key);
  await lan('POST', '/press', { key: 'VOLUMEDOWN' }, key);
  await lan('POST', '/press', { key: 'MUTE' }, key);
  const A = 'luna://com.webos.service.audio/master/';
  ok(
    JSON.stringify(calls) ===
      JSON.stringify([
        [A + 'volumeUp', {}],
        [A + 'volumeDown', {}],
        [A + 'getVolume', {}],
        [A + 'muteVolume', { mute: true }],
      ]),
    "the volume goes to LG's audio service (which drives a soundbar on eARC), and Mute switches the mute it reads: " + JSON.stringify(calls)
  );
  calls.length = 0;
  await lan('POST', '/move', { dx: 12.6, dy: -900 }, key);
  await lan('POST', '/click', {}, key);
  await lan('POST', '/scroll', { dy: 3 }, key);
  await sleep(100);
  ok(
    JSON.stringify(frames()) ===
      JSON.stringify(['type:move\ndx:13\ndy:-300\ndown:0\n\n', 'type:click\n\n', 'type:scroll\ndx:0\ndy:3\n\n']) && !calls.length,
    "the pointer moves, clicks and scrolls through LG's pointer socket, each message after its length (a move is held to 300 px): " +
      JSON.stringify(frames())
  );
  r = await lan('POST', '/hold', { key: 'ENTER' }, key);
  const r2 = await lan('POST', '/hold', { key: 'RIGHT' }, key);
  ok(
    r.code === 200 && r2.code === 400 && JSON.stringify(calls) === JSON.stringify([[N + 'sendLongKeyEvent', { key: 'ENTER' }]]),
    "holding OK on the phone is LG's long press; a key it does not hold is refused: " + JSON.stringify(calls)
  );
  // webOS 22 (a 2022 TV): network input answers "Unknown method" for sendKeyCodes and for the long press; the arrows go
  // through test/sendKeyCode with the same codes, asked the new way only once, and a held key is its plain press
  oldNet = true;
  calls.length = 0;
  r = await lan('POST', '/press', { key: 'DOWN' }, key);
  await lan('POST', '/press', { key: 'LEFT' }, key);
  await lan('POST', '/press', { key: 'BACK' }, key);
  const held = await lan('POST', '/hold', { key: 'HOME' }, key);
  await lan('POST', '/hold', { key: 'BACK' }, key);
  ok(
    r.code === 200 &&
      held.code === 200 &&
      JSON.stringify(calls) ===
        JSON.stringify([
          [N + 'sendKeyCodes', { keyCode1: 108 }],
          [N + 'test/sendKeyCode', { keyCode: 108 }],
          [N + 'test/sendKeyCode', { keyCode: 105 }],
          [N + 'sendSpecialKey', { key: 'BACK' }],
          [N + 'sendLongKeyEvent', { key: 'HOME' }],
          [N + 'sendSpecialKey', { key: 'HOME' }],
          [N + 'sendSpecialKey', { key: 'BACK' }],
        ]),
    'webOS 22: the arrows through test/sendKeyCode (sendKeyCodes asked once), a held key its plain press: ' + JSON.stringify(calls)
  );
  r = await lan('POST', '/press', { key: 'rm -rf' }, key);
  const nokey = await lan('POST', '/press', { key: 'UP' });
  const badkey = await lan(
    'POST',
    '/press',
    { key: 'UP' },
    { 'x-remote-key': p1.j.key.slice(0, 42) + (p1.j.key.slice(-1) === 'A' ? 'E' : 'A') }
  );
  const other = await lan('POST', '/press', { key: 'UP' }, Object.assign({ origin: 'http://evil.example' }, key));
  ok(
    r.code === 400 && nokey.code === 401 && badkey.code === 401 && other.code === 403,
    'an unknown key, no key, a wrong key and another site are refused: ' + [r.code, nokey.code, badkey.code, other.code].join()
  );
  calls.length = 0;
  await lan('POST', '/text', { text: 'blu\u0007ey' }, key);
  await lan('POST', '/backspace', {}, key);
  await lan('POST', '/enter', {}, key);
  ok(
    JSON.stringify(calls) ===
      JSON.stringify([
        ['luna://com.webos.service.ime/insertText', { text: 'bluey', replace: 0 }],
        ['luna://com.webos.service.ime/deleteCharacters', { count: 1 }],
        ['luna://com.webos.service.ime/sendEnterKey', {}],
      ]),
    "typing goes to LG's keyboard service: " + JSON.stringify(calls)
  );
  r = await lan('POST', '/apps', {}, key);
  calls.length = 0;
  const l1 = await lan('POST', '/launch', { id: 'a.one' }, key);
  const l2 = await lan('POST', '/launch', { id: 'c.hide' }, key);
  const icon = await lan('GET', '/icon/a.one', undefined, key);
  ok(
    JSON.stringify(r.j.apps.map(a => a.id)) === '["b.two","a.one"]' &&
      l1.code === 200 &&
      l2.code === 400 &&
      calls.length === 1 &&
      calls[0][0] === 'luna://com.webos.applicationManager/launch' &&
      icon.text === 'png',
    'the apps come in the order of the dock (hidden apps and inputs left out), and only those open'
  );
  // the phone's screen (the page's layouts): to the service log once per new set of sizes, numbers and the layout's name only
  const logged = [],
    log0 = console.log;
  console.log = (...a) => (/^remote: a phone screen/.test(String(a[0])) ? logged.push(a.join(' ')) : log0(...a));
  const sc = { w: 382, h: 678, iw: 382, cw: 382, vs: 1, dpr: 3, lay: 'rail', evil: 'x\ny', sw: 'not a number' };
  const s1 = await lan('POST', '/screen', sc, key);
  await lan('POST', '/screen', sc, key);
  await lan('POST', '/screen', Object.assign({}, sc, { lay: '<b>' }), key);
  console.log = log0;
  ok(
    s1.code === 200 &&
      logged.length === 2 &&
      logged[0] === 'remote: a phone screen: w=382 h=678 iw=382 cw=382 vs=1 dpr=3 lay=rail' &&
      /lay=phone$/.test(logged[1]),
    'a phone screen is logged once per new set of sizes, numbers only: ' + JSON.stringify(logged)
  );
  // the Input key: the TV's inputs as its Inputs picker lists them (the name of what is plugged in, then the port), the one on the
  // screen marked, Live TV while it is on; only those are switched to, Live TV in this launcher's Home
  apps.inputs = async () => ({
    returnValue: true,
    devices: [
      { appId: 'com.webos.app.hdmi1', port: 1, label: 'HDMI 1', hdmiPlugIn: false },
      { appId: 'com.webos.app.hdmi4', port: 4, label: ' PS5 Game Console ', hdmiPlugIn: true },
      { appId: 'com.lge.other', port: 9, label: 'Other' },
    ],
  });
  apps.current = () => ({ id: 'com.webos.app.hdmi4', title: 'HDMI 4', input: { port: 4, label: 'PS5 Game Console' } });
  r = await lan('POST', '/inputs', {}, key);
  calls.length = 0;
  const i1 = await lan('POST', '/input', { id: 'com.webos.app.hdmi4' }, key);
  const i2 = await lan('POST', '/input', { id: 'live' }, key);
  const i3 = await lan('POST', '/input', { id: 'com.webos.app.hdmi9' }, key);
  const i4 = await lan('POST', '/input', { id: 'a.one' }, key);
  ok(
    JSON.stringify(r.j.inputs) ===
      JSON.stringify([
        { id: 'com.webos.app.hdmi1', title: 'HDMI 1', port: '', plugged: false, on: false },
        { id: 'com.webos.app.hdmi4', title: 'PS5 Game Console', port: 'HDMI 4', plugged: true, on: true },
        { id: 'live', title: 'Live TV', port: '', plugged: true, on: false },
      ]) &&
      i1.code === 200 &&
      i2.code === 200 &&
      i3.code === 400 &&
      i4.code === 400 &&
      JSON.stringify(calls) ===
        JSON.stringify([
          ['luna://com.webos.applicationManager/launch', { id: 'com.webos.app.hdmi4', params: {} }],
          ['luna://com.webos.applicationManager/launch', { id: 'com.webos.app.home', params: { live: true } }],
        ]),
    'the Input key lists the inputs and Live TV, and switches only to those: ' + JSON.stringify([r.j, calls])
  );
  config.update('test', c => ((c.options = Object.assign({}, c.options, { liveTv: false })), c));
  r = await lan('POST', '/inputs', {}, key);
  const i5 = await lan('POST', '/input', { id: 'live' }, key);
  ok(
    r.j.inputs.map(x => x.id).join() === 'com.webos.app.hdmi1,com.webos.app.hdmi4' && i5.code === 400,
    'with Live TV switched off in the manager the Input key leaves it out'
  );
  config.update('test', c => ((c.options = Object.assign({}, c.options, { liveTv: true })), c));
  delete apps.current;
  // a hub on the home network (hub/server.js): the QR code and the address shown point there; only http://<home address>:<port>
  const bad = await call(R, '/api/remote/helper', 'POST', { url: 'http://8.8.8.8:8794' });
  const bad2 = await call(R, '/api/remote/helper', 'POST', { url: 'https://192.168.1.40:8794/x' });
  r = await call(R, '/api/remote/helper', 'POST', { url: 'http://192.168.1.40:8794/' });
  const pr = await call(R, '/api/remote/pair', 'POST', {});
  ok(
    bad.code === 400 &&
      bad2.code === 400 &&
      r.j.helper === 'http://192.168.1.40:8794' &&
      r.j.url === 'http://192.168.1.40:8794' &&
      new RegExp('^http://192\\.168\\.1\\.40:8794/#p=' + pr.j.code + '&tv=[0-9a-fA-F.:%]+$').test(pr.j.qr),
    'a hub on the home network is where the QR code and the address point (with this TV named, for a hub with several); any other address is refused: ' +
      pr.j.qr
  );
  await call(R, '/api/remote/pair', 'POST', { stop: true });
  // through the hub: the LAN server closes, the TV links out to the hub and answers what comes down the link with the same handler
  const replies = [];
  let linkKeys = [];
  const fakeHub = await serve((rq, rs) => {
    if (rq.url === '/link') {
      linkKeys.push(rq.headers['x-link-key']);
      rs.writeHead(200, { 'content-type': 'application/x-ndjson' });
      rs.write('\n');
      rs.write(
        JSON.stringify({ id: 'a1', method: 'GET', url: '/', headers: { host: 'hub.test:8794' }, ip: '192.168.1.30', body: '' }) + '\n'
      );
      rs.write(
        JSON.stringify({
          id: 'a2',
          method: 'POST',
          url: '/press',
          headers: { host: 'hub.test:8794', 'x-remote-key': p1.j.key },
          ip: '8.8.8.8',
          body: Buffer.from('{"key":"UP"}').toString('base64'),
        }) + '\n'
      );
      rs.write(JSON.stringify({ id: 'a3', method: 'GET', url: '/status-data', headers: {}, ip: '127.0.0.1', body: '', self: true }) + '\n');
      rs.write(JSON.stringify({ id: 'a4', method: 'POST', url: '/press', headers: {}, ip: '127.0.0.1', body: '', self: true }) + '\n');
      rs.write(JSON.stringify({ id: 'a5', method: 'GET', url: '/tv-info', headers: {}, ip: '127.0.0.1', body: '', self: true }) + '\n');
      return;
    }
    const b = [];
    rq.on('data', d => b.push(d));
    rq.on('end', () => {
      replies.push(JSON.parse(Buffer.concat(b).toString()));
      rs.end('{}');
    });
  });
  const hubPort = fakeHub.url.split(':').pop();
  // the fake hub listens on 127.0.0.1, a home address the hub setting accepts
  await call(R, '/api/remote/helper', 'POST', { url: 'http://127.0.0.1:' + hubPort });
  r = await call(R, '/api/remote/via', 'POST', { via: 'hub' });
  await sleep(400);
  const lanGone = await lan('GET', '/').then(
    () => false,
    () => true
  );
  const page = replies.filter(x => x.id === 'a1')[0],
    far = replies.filter(x => x.id === 'a2')[0];
  ok(
    r.j.via === 'hub' &&
      lanGone &&
      /^[A-Za-z0-9_-]{43}$/.test(linkKeys[0] || '') &&
      !!page &&
      page.status === 200 &&
      /TV remote/.test(Buffer.from(page.body, 'base64').toString()) &&
      !!far &&
      far.status === 403,
    "through the hub the TV listens on nothing, links out with its own key, and answers the hub's requests with the same checks (an address off the home network refused)"
  );
  const hubRead = replies.filter(x => x.id === 'a3')[0],
    hubPress = replies.filter(x => x.id === 'a4')[0],
    hubName = replies.filter(x => x.id === 'a5')[0];
  const named = hubName && JSON.parse(Buffer.from(hubName.body, 'base64').toString());
  ok(
    !!hubRead && hubRead.status !== 401 && hubRead.status !== 403 && !!hubPress && hubPress.status === 403,
    "the hub's own request (self) may read the status without a phone's key, and do nothing else"
  );
  ok(
    !!named && hubName.status === 200 && typeof named.name === 'string' && named.name.length > 0,
    "the hub may ask the TV's name (self /tv-info), for its list of TVs: " + JSON.stringify(named)
  );
  r = await call(R, '/api/remote/name', 'POST', { name: '  Living Room\u0007 ' });
  const setName = r.j.name;
  await call(R, '/api/remote/name', 'POST', { name: '' });
  ok(setName === 'Living Room' && config.get().remote.name === undefined, "the TV's own name for the list is set, cleaned, and cleared");
  r = await call(R, '/api/remote/via', 'POST', { via: 'tv' });
  await sleep(200);
  const back = await lan('GET', '/').then(
    x => x.code,
    () => 0
  );
  ok(r.j.via === 'tv' && back === 200, 'back to the TV: the LAN server answers again');
  fakeHub.server.close();
  r = await call(R, '/api/remote/helper', 'POST', { url: '' });
  ok(r.j.helper === '' && r.j.url.indexOf('http://192.168.1.40:') !== 0, 'clearing the hub points back at the TV');
  // off on the TV: the phone is refused; on again; removed: the key no longer works and the server stops
  await call(R, '/api/remote/on', 'POST', { on: false });
  await sleep(300);
  r = await call(R, '/api/remote/status', 'GET');
  const offTry = await lan('POST', '/press', { key: 'UP' }, key).catch(() => ({ code: 0 }));
  ok(r.j.on === false && offTry.code === 0, 'switched off on the TV, the LAN server stops');
  await call(R, '/api/remote/on', 'POST', { on: true });
  r = await lan('POST', '/ping', {}, key);
  ok(r.code === 200, 'switched on again, the paired phone works');
  // what is on the TV comes with every /ping: the app or input in front (apps.js), and what plays in it when an add-on knows
  {
    apps.current = () => ({ id: 'com.example.shows', title: 'My Shows', input: null });
    await sleep(2100); // past the two seconds the answer is kept
    r = await lan('POST', '/ping', {}, key);
    const n = JSON.parse(r.text).now;
    apps.current = () => ({ id: 'com.webos.app.hdmi2', title: 'HDMI 2', input: { port: 2, label: 'Game console' } });
    await sleep(2100);
    const n2 = JSON.parse((await lan('POST', '/ping', {}, key)).text).now;
    apps.current = () => ({ id: 'com.disney.disneyplus-prod', title: 'Disney+', input: null });
    await sleep(2100);
    const n3 = JSON.parse((await lan('POST', '/ping', {}, key)).text).now;
    apps.current = () => ({ id: 'a.library', title: 'Library', input: null });
    await sleep(2100);
    const n4 = JSON.parse((await lan('POST', '/ping', {}, key)).text).now;
    ok(
      n3.playing.show === 'Bluey' &&
        n3.playing.sub === 'S2 E3' &&
        n3.playing.last === true &&
        n4.playing.show === 'A Film' &&
        n4.playing.state === 'playing',
      'any app: its newest Continue watching (said to be the last watched), also when its add-on fails; else what the add-on says: ' +
        JSON.stringify([n3, n4])
    );
    // the sound with every ping: the soundbar's own while the Sonos part follows one, else LG's own (no number LG does not know)
    sonosStub.status = () => ({ enabled: true, using: { name: 'Living Room' }, volume: 24, muted: true });
    const s1 = JSON.parse((await lan('POST', '/ping', {}, key)).text).sound;
    sonosStub.status = () => ({ enabled: false });
    const s2 = JSON.parse((await lan('POST', '/ping', {}, key)).text).sound;
    ok(
      s1.volume === 24 && s1.muted === true && s1.out === 'sonos' && s1.name === 'Living Room' && s2.volume === null && s2.muted === false,
      "the ping says the sound: the soundbar's volume and mute, else LG's own: " + JSON.stringify([s1, s2])
    );
    // from the phone: the TV's name, and the sound through a soundbar set up again (to the TV's speakers and back, not twice at once)
    const nm = JSON.parse((await lan('POST', '/name', { name: '  Second\u0007 TV ' }, key)).text);
    const named2 = config.get().remote.name;
    await lan('POST', '/name', { name: '' }, key);
    calls.length = 0;
    const rs1 = await lan('POST', '/sound/reset', {}, key);
    const outs = calls.filter(c => /changeSoundOutput/.test(c[0])).map(c => c[1].output);
    const rs2 = await lan('POST', '/sound/reset', {}, key);
    soundOut = 'tv_speaker';
    await sleep(10);
    ok(
      nm.name === 'Second TV' &&
        named2 === 'Second TV' &&
        config.get().remote.name === undefined &&
        rs1.code === 200 &&
        outs.join() === 'tv_speaker,external_arc' &&
        rs2.code === 429,
      'from the phone: the TV renamed (and back to LG name), and the soundbar set up again by the TV speakers and back, not twice at once: ' +
        outs.join()
    );
    // Fix the picture from the phone: the picture part keeps LG's logs and restarts the TV (also for a page from before media)
    const px = await lan('POST', '/picture/fix', {}, key);
    const pj = JSON.parse(px.text);
    ok(
      px.code === 200 && pj.restarting === true && fixes.length === 1 && fixes[0].restart === true && /phone/.test(fixes[0].why),
      "Restart the TV from the phone: LG's logs kept, then the TV restarted: " + JSON.stringify(fixes)
    );
    // a black picture from the power key: the media services restarted, the TV left on
    const pm = await lan('POST', '/picture/fix', { media: true }, key);
    ok(
      pm.code === 200 && fixes.length === 2 && fixes[1].media === true && !fixes[1].restart && /phone/.test(fixes[1].why),
      'Fix a black picture from the phone: the media services, not the TV: ' + JSON.stringify(fixes)
    );
    // Screen off from the power key: LG's own screen off (the sound and the network stay on), able to come back (standbyMode active),
    // Screen on again, and the TV's power state for the sheet; never a full shut down
    calls.length = 0;
    const soff = await lan('POST', '/picture/off', {}, key);
    const offCall = calls.filter(c => /tvpower/.test(c[0]))[0];
    powerState = 'Screen Off';
    const sst = JSON.parse((await lan('POST', '/picture/state', {}, key)).text);
    calls.length = 0;
    const son = await lan('POST', '/picture/on', {}, key);
    const onCall = calls.filter(c => /tvpower/.test(c[0]))[0];
    screenRefuses = true;
    const sbad = await lan('POST', '/picture/on', {}, key);
    screenRefuses = false;
    powerState = 'Active';
    // a call that throws: the phone is told a fixed sentence, the detail (an address, a path) goes to the service log only
    lunaThrows = true;
    const logged = [],
      realLog = console.log;
    console.log = (...a) => logged.push(a.join(' '));
    const thr = await lan('POST', '/power', {}, key);
    console.log = realLog;
    lunaThrows = false;
    ok(
      thr.code === 502 &&
        JSON.parse(thr.text).error === 'the TV could not do that' &&
        !/ECONNREFUSED|10\.1\.2\.3|media/.test(thr.text) &&
        logged.some(l => /remote: \/power: .*ECONNREFUSED/.test(l)),
      'a failing call tells the phone a fixed sentence and logs the detail: ' + thr.text
    );
    const remoteSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'helper', 'remote.js'), 'utf8');
    ok(
      soff.code === 200 &&
        JSON.parse(soff.text).ok === true &&
        offCall[0] === 'luna://com.webos.service.tvpower/power/turnOffScreen' &&
        offCall[1].standbyMode === 'active' &&
        sst.state === 'Screen Off' &&
        son.code === 200 &&
        onCall[0] === 'luna://com.webos.service.tvpower/power/turnOnScreen' &&
        onCall[1].standbyMode === 'active' &&
        sbad.code === 502 &&
        /already on/.test(JSON.parse(sbad.text).error) &&
        !/shutDown|power\/powerOff/.test(remoteSrc),
      "Screen off and on from the phone: LG's turnOffScreen and turnOnScreen (standbyMode active), the power state for the sheet, a refusal said; no shut down: " +
        JSON.stringify([offCall, sst, onCall, sbad.text])
    );
    ok(
      /\[t\('Screen off \(the sound stays on\)'\), screenOff\]/.test(pageR.text) &&
        /dark \? \[t\('Screen on'\), screenOn\]/.test(pageR.text) &&
        /call\('\/picture\/state'\)/.test(pageR.text) &&
        /r\.state === 'Screen Off'/.test(pageR.text) &&
        /send\('\/picture\/off'\)/.test(pageR.text) &&
        /send\('\/picture\/on'\)/.test(pageR.text) &&
        /Any key on the TV\\'s remote, or Power > Screen on here, brings it back/.test(pageR.text),
      "the power key's sheet offers Screen off, and Screen on first while the TV says its screen is off, with how to bring the picture back"
    );
    // the sheet itself, run with a stand-in for the page's elements: the rows as drawn before and after the TV's answer
    const fnSrc = name => {
      const at = pageR.text.indexOf('function ' + name + '(');
      let i = pageR.text.indexOf('{', at),
        depth = 0;
      for (; i < pageR.text.length; i++) {
        if (pageR.text[i] === '{') depth++;
        else if (pageR.text[i] === '}' && --depth === 0) return pageR.text.slice(at, i + 1);
      }
      return '';
    };
    const sheetRows = async state => {
      const els = {},
        el = id => (els[id] = els[id] || { id, textContent: '', className: 'hide', kids: [], appendChild: c => el(id).kids.push(c) }),
        doc = { createElement: () => ({ className: '', textContent: '' }) };
      const sent = [];
      const sheet = new Function(
        '$',
        'document',
        't',
        'call',
        'send',
        'buzz',
        'note',
        'fixPicture',
        'restartTv',
        fnSrc('powerSheet') + fnSrc('screenOff') + fnSrc('screenOn') + 'return powerSheet;'
      )(
        el,
        doc,
        x => x,
        () => Promise.resolve({ ok: true, state }),
        p => (sent.push(p), Promise.resolve({ ok: true })),
        () => {},
        () => {},
        () => {},
        () => {}
      );
      sheet();
      const n = el('sheetlist').kids.length,
        before = el('sheetlist').kids.map(b => b.textContent);
      await sleep(5);
      // drawn again after the TV's answer (textContent = '' empties the list on a page; here the new rows come after the first ones)
      const shown = el('sheetlist').kids.length > n ? el('sheetlist').kids.slice(n) : el('sheetlist').kids,
        rows = shown.map(b => b.textContent);
      const on = shown.filter(b => b.textContent === 'Screen on')[0];
      if (on) on.onclick();
      const off = shown.filter(b => /^Screen off/.test(b.textContent))[0];
      if (off) off.onclick();
      return { before, rows, sent, p: el('sheetp').textContent };
    };
    const lit = await sheetRows('Active'),
      dark = await sheetRows('Screen Off');
    ok(
      lit.rows.join('|') ===
        'Turn the TV off|Screen off (the sound stays on)|Fix a black picture (only sound or subtitles)|Restart the TV' &&
        lit.sent.join() === '/picture/off' &&
        dark.before.indexOf('Screen off (the sound stays on)') === 1 &&
        dark.rows.join('|') === 'Screen on|Turn the TV off|Fix a black picture (only sound or subtitles)|Restart the TV' &&
        dark.sent.join() === '/picture/on' &&
        /Screen on here/.test(dark.p),
      'the power sheet: Screen off beside Turn the TV off; with the screen off, Screen on first and how to get the picture back: ' +
        JSON.stringify([lit.rows, dark.rows, dark.p])
    );
    ok(
      n.app === 'com.example.shows' &&
        n.playing.show === 'The Far Orbit' &&
        n.playing.season === 2 &&
        n.playing.episode === 3 &&
        n.playing.state === 'paused' &&
        n.playing.secret === undefined &&
        n2.title === 'HDMI 2' &&
        n2.input.label === 'Game console' &&
        !n2.playing,
      'the ping says what is on: an app with the show it plays, an input with what is on it: ' + JSON.stringify([n, n2])
    );
  }
  await call(R, '/api/remote/forget', 'POST', { id: dev.id });
  await sleep(300);
  const gone = await lan('POST', '/ping', {}, key).catch(() => ({ code: 0 }));
  ok(gone.code === 0 && config.get().remote.devices.length === 0, 'a phone removed on the TV: no key works and the server stops');
  R.stop();
  input.close();
  // a link that goes quiet is made again (a TV that slept keeps a connection the hub closed long ago); one the hub keeps writing to
  // (its heartbeat every 20 s) is kept
  {
    let connects = 0,
      beat = null;
    const quiet = await serve((rq, rs) => {
      if (rq.url !== '/link') return rs.end('{}');
      connects++;
      rs.writeHead(200, { 'content-type': 'application/x-ndjson' });
      rs.write('\n');
      if (rq.headers['x-beat'] === undefined && quiet.beating) beat = setInterval(() => rs.write('\n'), 40);
    });
    const conf2 = memoryConfig({
      remote: {
        on: true,
        via: 'hub',
        helper: quiet.url,
        devices: [{ id: 'aaaaaaaaaaaa', name: 'Phone', hash: 'x'.repeat(64), added: 1, used: 1 }],
      },
    });
    const R2 = req('remote').create({ config: conf2, luna: async () => ({ returnValue: true }) }, { linkQuietMs: 250, watchMs: 50 });
    R2.start();
    await sleep(1600);
    const quietConnects = connects;
    R2.stop();
    connects = 0;
    quiet.beating = true;
    const R3 = req('remote').create({ config: conf2, luna: async () => ({ returnValue: true }) }, { linkQuietMs: 250, watchMs: 50 });
    R3.start();
    await sleep(700);
    R3.stop();
    clearInterval(beat);
    quiet.server.closeAllConnections && quiet.server.closeAllConnections();
    quiet.server.close();
    ok(
      quietConnects >= 2 && connects === 1,
      'a quiet link is made again (' + quietConnects + ' links in 1.6 s); one with a heartbeat is kept (' + connects + ')'
    );
  }
});
