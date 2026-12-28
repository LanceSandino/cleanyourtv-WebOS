// The stand-in way (LG's native Home) while it runs: the stand-in after a restart of the app manager, and the watchdog's checks
// for an empty screen (scripts.test.js has the setup, scripts-boot.test.js the boot).
const fs = require('fs'),
  path = require('path'),
  cp = require('child_process');
const { root, tmp, ok, run, sleep } = require('./lib');

run(async () => {
  // everything waits for what it expects (up to 15 s) instead of for a fixed time, so a slow machine does not fail it
  const waitFor = async (cond, ms) => {
    for (let t = 0; t < (ms || 15000) && !cond(); t += 100) await sleep(100);
    return cond();
  };
  const text = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

  // the app manager restarts when the TV goes to standby: the stand-in sees its registration end with "is not running", waits until
  // the app manager answers again, has webapp-mgr close the launcher and ends, so the new app manager starts Home afresh (a launcher
  // left open as com.webos.app.home was taken for Home, and nothing came to the front: a black screen with only the pointer)
  {
    const D = path.join(tmp, 'standin-sam');
    fs.mkdirSync(path.join(D, 'bin'), { recursive: true });
    fs.writeFileSync(
      path.join(D, 'bin', 'luna-send'),
      '#!/bin/sh\nD=' +
        JSON.stringify(D) +
        '\nfor a; do case "$a" in luna://*) m=$a ;; esac; done\necho "$m" >> $D/calls\n' +
        'case "$m" in\n*registerApp) echo \'{"registered":true,"event":"registered"}\'; sleep 1;' +
        ' echo \'{"serviceName":"com.webos.applicationManager","returnValue":false,"errorCode":-1,"errorText":"com.webos.applicationManager is not running."}\'; while :; do sleep 1; done ;;\n' +
        '*/running) n=$(cat $D/asked 2>/dev/null || echo 0); echo $((n+1)) > $D/asked; [ $n -ge 1 ] && echo \'{"returnValue":true,"running":[]}\' ;;\n' +
        '*) echo \'{"returnValue":true}\' ;;\nesac\n'
    );
    fs.chmodSync(path.join(D, 'bin', 'luna-send'), 0o755);
    const t0 = Date.now();
    const r = cp.spawnSync('sh', [path.join(root, 'scripts', 'home-standin.sh'), '{"reason":"preload"}'], {
      env: Object.assign({}, process.env, { PATH: path.join(D, 'bin') + ':' + process.env.PATH, CYTV_BOOT_LOG: path.join(D, 'boot.log') }),
      timeout: 20000,
      encoding: 'utf8',
    });
    cp.spawnSync('pkill', ['-f', D]); // nothing of the stand-in luna-send is left
    const log = fs.readFileSync(path.join(D, 'boot.log'), 'utf8'),
      calls = fs.readFileSync(path.join(D, 'calls'), 'utf8');
    ok(
      (r.status === 0 || r.signal === 'SIGTERM') &&
        Date.now() - t0 < 15000 &&
        /registered with the app manager/.test(log) &&
        /the app manager restarted \(the TV went to standby\); the launcher is closed/.test(log) &&
        calls.indexOf('/running') >= 0 &&
        calls.lastIndexOf('/running') < calls.indexOf('killApp'),
      'after the app manager restarts, the stand-in waits for it, closes the launcher and ends (' + (Date.now() - t0) + ' ms)'
    );
  }

  // nothing on screen (the stand-in way, upstream issue 162): with the TV on and no app in front for two checks, the watchdog closes
  // the stand-in and the launcher and has the app manager open Home; when that does not help twice, LG's Home comes back. The app in
  // front comes from the service's answer (a stand-in service that reads the file fg); a stand-in luna-send answers the power state,
  // the running list and the launch of Home ("fixes": it brings Home to the front).
  const blankCase = async (name, fixes, o) => {
    o = o || {};
    const D = path.join(tmp, name);
    fs.mkdirSync(D);
    fs.writeFileSync(path.join(D, 'helper.js'), 'setInterval(function () {}, 1000);\n');
    fs.writeFileSync(path.join(D, 'fg'), o.fg || '');
    if (o.running)
      fs.writeFileSync(path.join(D, 'running'), '{"returnValue":true,"running":[{"id":"com.webos.app.home","processid":"1"}]}');
    if (fixes) fs.writeFileSync(path.join(D, 'fixes'), '');
    const exe = path.join(D, 'com.webos.app.home');
    fs.writeFileSync(exe, 'sleep 60\n');
    fs.writeFileSync(path.join(D, 'standin'), exe + '\n');
    fs.writeFileSync(path.join(D, 'mounts'), '/dev/x ' + exe + ' ext4 rw 0 0\n');
    fs.writeFileSync(path.join(D, 'undo-home.sh'), 'echo "undo $1" >> "$(dirname "$0")/calls"\n');
    const luna = path.join(D, 'luna-send');
    fs.writeFileSync(
      luna,
      '#!/bin/sh\nD=$(dirname "$0")\nfor a; do case "$a" in luna://*) m=$a ;; esac; done\necho "$m" >> $D/calls\n' +
        'case "$m" in\n' +
        '*getPowerState) echo \'{"returnValue":true,"state":"Active"}\' ;;\n' +
        '*/launch) [ -f $D/fixes ] && echo com.webos.app.home > $D/fg; echo \'{"returnValue":true}\' ;;\n' +
        '*/killApp) rm -f $D/running; echo \'{"returnValue":true}\' ;;\n' +
        '*/running) cat $D/running 2>/dev/null || echo \'{"returnValue":true,"running":[]}\' ;;\n' +
        '*) echo \'{"returnValue":true}\' ;;\nesac\n'
    );
    fs.chmodSync(luna, 0o755);
    const standin = o.running ? { kill: () => {}, on: () => {} } : cp.spawn('/bin/sh', [exe], { stdio: 'ignore' });
    standin.gone = !!o.running;
    standin.on('exit', () => (standin.gone = true));
    const srv = require('http').createServer((q, r) =>
      r.end(JSON.stringify({ returnValue: true, appId: fs.readFileSync(path.join(D, 'fg'), 'utf8').trim() }))
    );
    await new Promise(res => srv.listen(0, '127.0.0.1', res));
    const w = cp.spawn('sh', [path.join(root, 'scripts', 'watchdog.sh')], {
      env: Object.assign({}, process.env, {
        CYTV_DIR: D,
        CYTV_BOOT_LOG: path.join(D, 'boot.log'),
        CYTV_SERVICE_LOG: path.join(D, 'helper.log'),
        CYTV_SERVICE_URL: 'http://127.0.0.1:' + srv.address().port + '/api/foreground',
        CYTV_WATCH_SECS: '1',
        CYTV_WATCH_GRACE: String(o.grace || 0),
        CYTV_STANDIN: path.join(D, 'standin'),
        CYTV_MOUNTS: path.join(D, 'mounts'),
        CYTV_LUNA: luna,
      }),
      stdio: 'ignore',
    });
    w.gone = false;
    w.on('exit', () => (w.gone = true));
    const log = () => text(path.join(D, 'boot.log')),
      calls = () => text(path.join(D, 'calls'));
    const t0 = Date.now();
    const done = await waitFor(
      () => (o.until ? o.until(calls()) : fixes ? /launch/.test(calls()) : /undo temp/.test(calls())),
      o.wait || 25000
    );
    const took = Date.now() - t0;
    await sleep(fixes || o.running ? 4000 : 2000); // nothing more happens after that
    const res = { done, took, log: log(), calls: calls(), standinGone: standin.gone };
    fs.unlinkSync(path.join(D, 'helper.js'));
    await waitFor(() => w.gone, 10000);
    if (!w.gone) w.kill();
    if (!standin.gone) standin.kill();
    srv.close();
    return res;
  };
  let bc = await blankCase('wd-blank', true);
  ok(
    bc.done &&
      bc.standinGone &&
      (bc.log.match(/nothing on screen; Home is set up again \(try 1\)/g) || []).length === 1 &&
      !/try 2/.test(bc.log) &&
      bc.calls.indexOf('killApp') >= 0 &&
      bc.calls.indexOf('killApp') < bc.calls.indexOf('/launch') &&
      !/undo/.test(bc.calls),
    'with the TV on and nothing on screen the watchdog closes the stand-in and the launcher and opens Home again, once'
  );
  bc = await blankCase('wd-blank-grace', true, { grace: 4 });
  ok(bc.done && bc.took >= 4000, 'the screen checks wait for the grace checks at the start (' + bc.took + ' ms)');
  bc = await blankCase('wd-blank-stays', false);
  ok(
    bc.done &&
      /try 1/.test(bc.log) &&
      /try 2/.test(bc.log) &&
      /still nothing on screen; LG's Home until the next reboot/.test(bc.log) &&
      (bc.calls.match(/undo temp/g) || []).length === 1,
    "when the screen stays empty after two tries, LG's Home comes back until the next reboot (once)"
  );
  // Home listed as running by the app manager while no stand-in runs (a restart of the app manager can end it too): the Home key does
  // nothing. With another app in front the launcher is only closed; with Home in front it is opened again.
  bc = await blankCase('wd-orphan', false, { running: true, fg: 'youtube.leanback.v4', until: c => /killApp/.test(c) });
  ok(
    bc.done &&
      /Home runs without its stand-in \(the app manager restarted\); the launcher is closed/.test(bc.log) &&
      (bc.calls.match(/killApp/g) || []).length === 1 &&
      !/\/launch/.test(bc.calls) &&
      !/undo/.test(bc.calls),
    'Home running without its stand-in and another app in front: the launcher is closed once, nothing is opened over the app'
  );
  bc = await blankCase('wd-orphan-front', true, { running: true, fg: 'com.webos.app.home' });
  ok(
    bc.done &&
      /Home runs without its stand-in \(the app manager restarted\); Home is set up again/.test(bc.log) &&
      bc.calls.indexOf('killApp') < bc.calls.indexOf('/launch') &&
      !/undo/.test(bc.calls),
    'Home running without its stand-in and in front: the launcher is closed and Home opened again'
  );
  // an app in front, the TV on, the stand-in running: no call to luna at all (the service's answer is enough)
  bc = await blankCase('wd-quiet', false, { fg: 'netflix', until: () => false, wait: 5000 });
  ok(!bc.calls && !/watchdog/.test(bc.log), 'with an app in front the screen checks call nothing and do nothing: ' + bc.calls);
});
