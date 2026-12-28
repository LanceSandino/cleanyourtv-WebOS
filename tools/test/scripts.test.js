// The shell side, setup and update: the scripts parse, and the setup keeps the options the user chose (issues 6 and 7); the boot
// scripts are in scripts-boot.test.js, the stand-in and the empty screen in scripts-screen.test.js (the three can run at once).
const fs = require('fs'),
  path = require('path'),
  cp = require('child_process');
const { root, tmp, ok, run } = require('./lib');

run(async () => {
  const scripts = fs
    .readdirSync(path.join(root, 'scripts'))
    .filter(f => !/\.js$/.test(f))
    .map(f => path.join('scripts', f))
    .concat(['install.sh', 'uninstall.sh', 'tools/diagnose.sh']);
  for (const f of scripts) {
    const r = cp.spawnSync('sh', ['-n', path.join(root, f)], { encoding: 'utf8' });
    ok(r.status === 0, 'shell syntax ' + f + (r.status ? ': ' + r.stderr : ''));
  }
  const jt = path.join(root, 'scripts', 'jtool.js'),
    cfg = path.join(tmp, 'config.json');
  const opts = function () {
    return cp.spawnSync(process.execPath, [jt, 'options', cfg].concat([].slice.call(arguments)), { encoding: 'utf8' });
  };
  fs.writeFileSync(cfg, JSON.stringify({ options: { inputKey: false, debloat: false, liveTv: false }, keep: 1 }));
  let r = opts('', '');
  let c = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  ok(
    r.status === 0 && c.options.inputKey === false && c.options.debloat === false && c.options.liveTv === false && c.keep === 1,
    'an update (no values) keeps Input key, Debloat and Live TV as they were'
  );
  ok(/\(kept\)/.test(r.stdout), 'the setup log says the options were kept');
  r = opts('1', '1');
  c = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  ok(
    c.options.inputKey === true && c.options.debloat === true && /were/.test(r.stdout),
    'setup with values sets them and says what they were'
  );
  fs.writeFileSync(cfg, '{}');
  opts('', '');
  c = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  ok(c.options.inputKey === true && c.options.debloat === true, 'a first install without values defaults both to on');
  // the stand-in way (LG's native Home): the program it is mounted over, and the request to webapp-mgr
  const jtool = args => cp.spawnSync(process.execPath, [jt].concat(args), { encoding: 'utf8' });
  const prog = path.join(tmp, 'lg-home-program'),
    nat = path.join(tmp, 'native-home.json');
  fs.writeFileSync(prog, '');
  fs.writeFileSync(nat, JSON.stringify({ id: 'com.webos.app.home', type: 'native', main: prog }));
  r = jtool(['exe', nat]);
  ok(r.status === 0 && r.stdout.trim() === prog, "jtool exe: the program of LG's native Home");
  fs.writeFileSync(nat, JSON.stringify({ id: 'com.webos.app.home', type: 'native', main: path.join(tmp, 'missing') }));
  ok(jtool(['exe', nat]).status === 1, 'jtool exe: a missing program is reported, so the mount way is used instead');
  const ov = path.join(tmp, 'overlay.json'),
    req = path.join(tmp, 'wam-launch.json');
  fs.writeFileSync(ov, JSON.stringify({ id: 'com.webos.app.home', type: 'web', main: 'index.html' }));
  jtool(['wamlaunch', ov, '/media/developer/cleanyourtv/home-overlay', req]);
  const q = JSON.parse(fs.readFileSync(req, 'utf8')),
    qs = JSON.parse(fs.readFileSync(req + '.str', 'utf8'));
  ok(
    q.appDesc.id === 'com.webos.app.home' &&
      q.appDesc.type === 'web' &&
      q.appDesc.folderPath === '/media/developer/cleanyourtv/home-overlay' &&
      JSON.parse(qs.appDesc).folderPath === q.appDesc.folderPath,
    'jtool wamlaunch: webapp-mgr opens the launcher folder as com.webos.app.home (also with the description as a string)'
  );
  // reload-home.sh: webOS starts Home again by itself after its page is stopped, so Home is launched only when no new Home process
  // came up (a launch on top of it showed as a second load after an update); stand-ins for pgrep, pkill and luna-send
  const rbin = path.join(tmp, 'reload-bin'),
    st = path.join(tmp, 'reload-state');
  fs.mkdirSync(rbin);
  const stand = (name, body) => {
    fs.writeFileSync(path.join(rbin, name), '#!/bin/sh\n' + body + '\n');
    fs.chmodSync(path.join(rbin, name), 0o755);
  };
  stand('pgrep', 'cat "' + st + '/pids" 2>/dev/null; [ -s "' + st + '/pids" ]');
  stand('pkill', 'echo pkill >> "' + st + '/calls"; cat "' + st + '/after" > "' + st + '/pids"');
  stand('luna-send', 'echo "luna $*" >> "' + st + '/calls"');
  const reload = (before, after) => {
    cp.spawnSync('rm', ['-rf', st]);
    fs.mkdirSync(st);
    fs.writeFileSync(path.join(st, 'pids'), before);
    fs.writeFileSync(path.join(st, 'after'), after);
    const r = cp.spawnSync('sh', [path.join(root, 'scripts', 'reload-home.sh')], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { CYTV_TEST_BIN: rbin, CYTV_HOME_WAIT: '2' }),
    });
    const calls = fs.existsSync(path.join(st, 'calls')) ? fs.readFileSync(path.join(st, 'calls'), 'utf8') : '';
    return { status: r.status, killed: /pkill/.test(calls), launched: /applicationManager\/launch/.test(calls) };
  };
  let rh = reload('100\n', '200\n');
  ok(rh.status === 0 && rh.killed && !rh.launched, 'Home came back by itself (a new process): it is not launched again');
  rh = reload('100\n', '');
  ok(rh.killed && rh.launched, 'Home did not come back: it is launched');
  rh = reload('100\n', '100\n');
  ok(rh.killed && rh.launched, 'the stopped process still listed is not taken for a new one: Home is launched');

  // bootstrap.sh run for real against a folder that stands in for the TV's root (CYTV_TEST_ROOT), with stand-ins for luna-send and systemctl
  const R = path.join(tmp, 'root'),
    S = path.join(tmp, 'pkg'),
    BIN = path.join(tmp, 'bin');
  const write = (f, data, mode) => {
    cp.spawnSync('mkdir', ['-p', path.dirname(f)]);
    fs.writeFileSync(f, data);
    if (mode) fs.chmodSync(f, mode);
  };
  const copyDir = (from, to, filter) => {
    cp.spawnSync('mkdir', ['-p', to]);
    for (const n of fs.readdirSync(from)) if (!filter || filter(n)) fs.copyFileSync(path.join(from, n), path.join(to, n));
  };
  copyDir(path.join(root, 'helper'), path.join(S, 'helper'), n => /\.js$/.test(n));
  copyDir(path.join(root, 'scripts'), path.join(S, 'scripts'), n => n !== 'bootstrap.sh');
  fs.copyFileSync(path.join(root, 'scripts', 'bootstrap.sh'), path.join(S, 'bootstrap.sh'));
  write(path.join(S, 'inputhook', 'ezinject'), '', 0o755);
  write(path.join(S, 'inputhook', 'libinputhookpp.so'), '');
  write(path.join(S, 'native', 'cytv-cec'), 'LISTENER 1', 0o755);
  fs.copyFileSync(path.join(root, 'compat.json'), path.join(S, 'compat.json'));
  fs.copyFileSync(path.join(root, 'config.example.json'), path.join(S, 'config.example.json'));
  write(path.join(S, 'payload', 'app', 'index.html'), '<!doctype html>');
  fs.copyFileSync(path.join(root, 'app', 'version.json'), path.join(S, 'payload', 'app', 'version.json'));
  write(
    path.join(R, 'usr/palm/applications/com.webos.app.home/appinfo.json'),
    JSON.stringify({ id: 'com.webos.app.home', type: 'flutter' })
  );
  const NA = path.join(R, 'media/developer/apps/usr/palm/applications/com.cleanyourtv.notify/appinfo.json');
  write(NA, JSON.stringify({ id: 'com.cleanyourtv.notify', defaultWindowType: 'topui' }));
  cp.spawnSync('mkdir', ['-p', path.join(R, 'var/lib/webosbrew/init.d')]);
  // what the TV's luna answers (getSystemInfo); each case below writes its own
  const reply = path.join(tmp, 'luna-reply.json'),
    tvInfo = (sdk, firmware, model) =>
      fs.writeFileSync(
        reply,
        JSON.stringify(
          Object.assign(
            { returnValue: true, modelName: model || 'OLED65G26LA', firmwareVersion: firmware || '33.99.10' },
            sdk ? { sdkVersion: sdk } : {}
          )
        )
      );
  write(path.join(BIN, 'luna-send'), '#!/bin/sh\ncat "' + reply + '"\n', 0o755);
  write(path.join(BIN, 'systemctl'), '#!/bin/sh\nexit 0\n', 0o755);
  // a Node.js that says it is 8.12 (webOS 5 and 6), ahead of the real one on PATH; bootstrap.sh puts /usr/bin and /bin first
  const fakeNode = v => {
    const dir = path.join(tmp, 'node-' + v);
    write(
      path.join(dir, 'node'),
      '#!/bin/sh\ncase "$1" in -v|--version) echo ' + v + '; exit 0 ;; esac\nexec "' + process.execPath + '" "$@"\n',
      0o755
    );
    return dir;
  };
  // and one that says it is 12.21.0, as webOS 22 has
  const NODE8 = fakeNode('v8.12.0'),
    NODE12 = fakeNode('v12.21.0');
  const systemNode = ['/usr/bin/node', '/usr/sbin/node', '/bin/node', '/sbin/node'].some(f => fs.existsSync(f));
  // ("--": watchdog.sh waits while it sees "sh .../bootstrap.sh", and the watchdog tests of scripts-boot.test.js may run meanwhile)
  const boot = (args, nodeDir) =>
    cp.spawnSync('sh', ['--', path.join(S, 'bootstrap.sh')].concat(args), {
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        PATH: (nodeDir ? nodeDir + ':' : '') + process.env.PATH + ':' + BIN,
        CYTV_TEST_ROOT: R,
      }),
      timeout: 60000,
    });
  const D = path.join(R, 'media/developer/cleanyourtv');
  // below the floor (webOS 22, SDK 7, Node.js 12: DECISIONS.md D-20261101-1) the setup stops before it changes anything,
  // --force or not; only a TV whose version could not be read can be set up anyway
  let b;
  for (const c of [
    ['webOS 5 (SDK 5.4.3)', '5.4.3', []],
    ['webOS 6 (SDK 6.5.3), also with --force', '6.5.3', ['--force']],
  ]) {
    tvInfo(c[1]);
    b = boot(['install', '--no-start'].concat(c[2]));
    const refused =
      b.status !== 0 &&
      new RegExp('webOS SDK ' + c[1].replace(/\./g, '\\.') + '.*needs webOS 22 \\(SDK 7\\) or newer').test(b.stderr) &&
      /Nothing was changed/.test(b.stderr) &&
      !fs.existsSync(D);
    ok(refused, c[0] + ': the setup refuses the TV and changes nothing' + (refused ? '' : ': ' + (b.stdout + b.stderr).trim().slice(-300)));
  }
  tvInfo('10.3.2');
  if (systemNode) console.log('     skipped: a Node.js in /usr/bin or /bin comes before the stand-in Node.js 8.12');
  else {
    b = boot(['install', '--no-start', '--force'], NODE8);
    const refused =
      b.status !== 0 && /Node\.js \(v8\.12\.0\) is too old/.test(b.stderr) && /Nothing was changed/.test(b.stderr) && !fs.existsSync(D);
    ok(refused, 'Node.js 8.12 is refused before anything else, also with --force' + (refused ? '' : ': ' + b.stderr.trim().slice(-300)));
  }
  tvInfo('');
  b = boot(['install', '--no-start']);
  const unread = b.status !== 0 && /could not read this TV's webOS version/.test(b.stderr) && /--force/.test(b.stderr) && !fs.existsSync(D);
  ok(unread, 'a TV whose webOS version cannot be read is not set up without --force' + (unread ? '' : ': ' + b.stderr.trim().slice(-300)));
  tvInfo('10.3.2');
  b = boot(['install', '--no-start', '--no-input-key']);
  const out1 = b.stdout + b.stderr;
  ok(b.status === 0, 'bootstrap.sh install runs to the end (' + (b.status === 0 ? 'ok' : out1.slice(-400)) + ')');
  ok(
    /webOS SDK 10\.3\.2/.test(out1) && /not in the compatibility list; continuing because LG's Home is the flutter or web kind/.test(out1),
    'it reads the TV and accepts a flutter Home that is not in the list'
  );
  ok(
    JSON.parse(fs.readFileSync(NA, 'utf8')).defaultWindowType === 'topui' && !/use the .* window/.test(out1),
    'on SDK 10 the notification app keeps the topui window it ships with (tvprofile.js)'
  );
  ok(
    fs.existsSync(path.join(D, 'helper.js')) &&
      fs.existsSync(path.join(D, 'tvprofile.js')) &&
      fs.existsSync(path.join(D, 'app', 'version.json')),
    'the service files and the launcher are in place'
  );
  let conf = JSON.parse(fs.readFileSync(path.join(D, 'config.json'), 'utf8'));
  ok(conf.options.inputKey === false && conf.options.debloat === true, 'the setup stores the chosen options');
  const initd = path.join(R, 'var/lib/webosbrew/init.d');
  ok(
    fs.lstatSync(path.join(initd, '10-cleanyourtv-home')).isSymbolicLink() &&
      fs.lstatSync(path.join(initd, '15-cleanyourtv-debloat')).isSymbolicLink(),
    'the boot scripts are linked'
  );
  b = boot(['update', '1.6.0', '--no-start']);
  const out2 = b.stdout + b.stderr;
  conf = JSON.parse(fs.readFileSync(path.join(D, 'config.json'), 'utf8'));
  ok(
    b.status === 0 && conf.options.inputKey === false && /options: .*\(kept\)/.test(out2),
    'an update keeps the Input key switched off (issues 6 and 7)'
  );
  ok(fs.existsSync(path.join(D, 'backup', 'service-prev.tgz')), 'an update keeps the previous service files for a rollback');
  // parts that became bundled add-ons: an update removes their old copies beside the service, and a rollback brings the previous
  // version back whole (its own files, and no add-on it did not have)
  {
    const moved = ['sonos.js', 'lgvolume.js', 'hdmivolume.js', 'photofeed.js'];
    for (const n of moved) write(path.join(D, n), 'OLD ' + n);
    write(path.join(D, 'mine.js'), 'kept');
    cp.spawnSync('rm', ['-rf', path.join(D, 'addons-bundled')]); // the previous version had no bundled add-ons
    write(path.join(S, 'helper', 'addons-bundled', 'sonos', 'service.js'), 'NEW');
    b = boot(['update', '1.6.0', '--no-start']);
    ok(
      b.status === 0 &&
        moved.every(n => !fs.existsSync(path.join(D, n))) &&
        fs.existsSync(path.join(D, 'mine.js')) &&
        fs.readFileSync(path.join(D, 'addons-bundled', 'sonos', 'service.js'), 'utf8') === 'NEW',
      'an update removes the old copies of the moved files, only those, and copies the bundled add-ons'
    );
    const text = fs.readFileSync(path.join(S, 'bootstrap.sh'), 'utf8'),
      at = text.indexOf('restore_previous() {'),
      fn = text.slice(at, text.indexOf('\n}\n', at) + 3);
    const back = cp.spawnSync('sh', ['-c', fn + 'restore_previous'], { encoding: 'utf8', env: Object.assign({}, process.env, { D }) });
    ok(
      at > 0 &&
        back.status === 0 &&
        moved.every(n => fs.readFileSync(path.join(D, n), 'utf8') === 'OLD ' + n) &&
        !fs.existsSync(path.join(D, 'addons-bundled')),
      "a rollback brings back the previous version's files and leaves no add-on of the new one"
    );
    cp.spawnSync('rm', ['-rf', path.join(S, 'helper', 'addons-bundled'), path.join(D, 'mine.js')].concat(moved.map(n => path.join(D, n))));
  }
  // a rollback to a service from before sources: it would give their tokens to the launcher page, so they are set aside (root only)
  // and put back by the next setup or update of a version that knows them
  {
    const T = path.join(tmp, 'park'),
      conf = path.join(T, 'config.json'),
      parked = path.join(T, 'backup', 'sources.json'),
      sources = [{ key: 's-1', url: 'https://example.com/list', token: 'example-token' }];
    const text = fs.readFileSync(path.join(S, 'bootstrap.sh'), 'utf8'),
      at = text.indexOf('restore_previous() {'),
      fn = text.slice(at, text.indexOf('\n}\n', at) + 3);
    const rollback = apps => {
      write(path.join(T, 'old', 'apps.js'), apps);
      write(conf, JSON.stringify({ options: { liveTv: false }, sources }));
      cp.spawnSync('mkdir', ['-p', path.dirname(parked)]);
      cp.spawnSync('tar', ['czf', path.join(T, 'backup', 'service-prev.tgz'), '-C', path.join(T, 'old'), 'apps.js']);
      return cp.spawnSync('sh', ['-c', fn + 'restore_previous'], {
        env: Object.assign({}, process.env, { D: T, J: process.execPath + ' ' + path.join(S, 'scripts', 'jtool.js') }),
      });
    };
    const json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
    const knows = rollback(fs.readFileSync(path.join(root, 'helper', 'apps.js'), 'utf8'));
    ok(
      knows.status === 0 && json(conf).sources.length === 1 && !fs.existsSync(parked),
      'a rollback to a version that knows sources leaves them in the settings'
    );
    const before = rollback('delete c.addons;');
    ok(
      before.status === 0 &&
        !json(conf).sources &&
        json(conf).options.liveTv === false &&
        json(parked).sources[0].token === 'example-token' &&
        (fs.statSync(parked).mode & 0o777) === 0o600 &&
        (fs.statSync(conf).mode & 0o777) === 0o600,
      'a rollback to a version from before sources moves them out of the settings into a file only root reads'
    );
    fs.copyFileSync(parked, path.join(D, 'backup', 'sources.json'));
    const u = boot(['update', '1.6.0', '--no-start']);
    ok(
      u.status === 0 &&
        json(path.join(D, 'config.json')).sources[0].token === 'example-token' &&
        !fs.existsSync(path.join(D, 'backup', 'sources.json')),
      'a version that knows sources, installed again, puts them back'
    );
    const restart = text.slice(text.indexOf('restart_for_update() {'), text.indexOf('start_install() {'));
    ok(
      /pkill -f "\[c\]leanyourtv\/helper\.js"; sleep 1\n {2}unpark_sources\n {2}clean_sh/.test(restart),
      'an update puts them back once the older service has stopped, before the new one starts'
    );
  }
  // an update that arrives on a TV below the floor (the package was installed anyway): the running service's files stay, and the
  // note in last-error.txt keeps updates.js from applying the same package again and again
  const svcFile = path.join(D, 'helper.js'),
    then = new Date(2020, 0, 1);
  fs.utimesSync(svcFile, then, then);
  tvInfo('6.5.3');
  b = boot(['update', '1.6.1', '--no-start']);
  const kept =
    b.status !== 0 &&
    /needs webOS 22 \(SDK 7\) or newer/.test(b.stderr) &&
    fs.statSync(svcFile).mtime.getTime() === then.getTime() &&
    fs.existsSync(path.join(D, 'last-error.txt')) &&
    /update to 1\.6\.1 failed/.test(fs.readFileSync(path.join(D, 'last-error.txt'), 'utf8'));
  ok(
    kept,
    'an update below the floor is refused, the service files stay and last-error.txt says so' +
      (kept ? '' : ': ' + b.stderr.trim().slice(-300))
  );
  if (fs.existsSync(path.join(D, 'last-error.txt'))) fs.unlinkSync(path.join(D, 'last-error.txt'));
  // an update where the version cannot be read goes on (the TV was set up, and Node.js was checked)
  tvInfo('');
  b = boot(['update', '1.6.0', '--no-start']);
  ok(b.status === 0 && /could not read this TV's webOS version/.test(b.stderr), 'an update on a TV whose version cannot be read goes on');
  tvInfo('10.3.2');
  // the input hook is loaded in lginput2 on the TV: an update must never write over it in place (a truncated mapped library crashed
  // lginput2, and LG rebooted the TV at the next standby). Held open here as lginput2 holds it: an unchanged hook is left alone, a
  // changed one replaces it by a rename, so the open copy keeps its bytes; the rollback's archive leaves the hook out
  const hook = path.join(D, 'inputhook', 'libinputhookpp.so'),
    ino0 = fs.statSync(hook).ino;
  boot(['update', '1.6.0', '--no-start']);
  const same = fs.statSync(hook).ino === ino0;
  fs.writeFileSync(hook + '.tmp', 'OLD HOOK BYTES');
  fs.renameSync(hook + '.tmp', hook);
  const held = fs.openSync(hook, 'r');
  write(path.join(S, 'inputhook', 'libinputhookpp.so'), 'NEW HOOK');
  b = boot(['update', '1.6.0', '--no-start']);
  const hookKept = Buffer.alloc(14);
  fs.readSync(held, hookKept, 0, 14, 0);
  fs.closeSync(held);
  const listed = cp.spawnSync('tar', ['tzf', path.join(D, 'backup', 'service-prev.tgz')], { encoding: 'utf8' }).stdout || '';
  ok(
    b.status === 0 &&
      same &&
      hookKept.toString() === 'OLD HOOK BYTES' &&
      fs.readFileSync(hook, 'utf8') === 'NEW HOOK' &&
      !fs.existsSync(hook + '.new') &&
      (fs.statSync(path.join(D, 'inputhook', 'ezinject')).mode & 0o111) !== 0 &&
      !/^inputhook\//m.test(listed) &&
      /^helper\.js$/m.test(listed),
    'an update never writes over the loaded input hook: unchanged it stays, changed it is renamed in, the open copy keeps its bytes, the rollback leaves it out'
  );
  // the service's own programs (native/): the HDMI listener may be running, and a running program cannot be written over (ETXTBSY):
  // a changed one is renamed in, executable, and an open copy keeps its bytes
  const lis = path.join(D, 'native', 'cytv-cec'),
    lisHeld = fs.openSync(lis, 'r');
  write(path.join(S, 'native', 'cytv-cec'), 'LISTENER 2', 0o644);
  b = boot(['update', '1.6.0', '--no-start']);
  const lisKept = Buffer.alloc(10);
  fs.readSync(lisHeld, lisKept, 0, 10, 0);
  fs.closeSync(lisHeld);
  ok(
    b.status === 0 &&
      lisKept.toString() === 'LISTENER 1' &&
      fs.readFileSync(lis, 'utf8') === 'LISTENER 2' &&
      (fs.statSync(lis).mode & 0o111) !== 0 &&
      !fs.existsSync(lis + '.new'),
    'an update renames a changed native program in (executable), never writes over the one that may be running'
  );
  fs.writeFileSync(
    path.join(R, 'usr/palm/applications/com.webos.app.home/appinfo.json'),
    JSON.stringify({ id: 'com.webos.app.home', type: 'native' })
  );
  fs.unlinkSync(path.join(D, 'backup', 'home-appinfo.orig.json'));
  b = boot(['install', '--no-start']);
  ok(
    b.status !== 0 && /Set up anyway/.test(b.stderr),
    'a native Home that is not in the list stops the setup with the hint to set up anyway'
  );
  b = boot(['install', '--no-start', '--force']);
  ok(b.status === 0 && /continuing because of --force/.test(b.stderr), 'with --force it continues');
  // with --force a TV whose version could not be read is set up, with the notification window older TVs need
  tvInfo('');
  b = boot(['install', '--no-start', '--force']);
  ok(
    b.status === 0 &&
      /could not read this TV's webOS version; continuing because of --force/.test(b.stderr) &&
      JSON.parse(fs.readFileSync(NA, 'utf8')).defaultWindowType === 'overlay',
    'with --force a TV of unknown version is set up, and its notification app gets the overlay window (tvprofile.js)'
  );
  // webOS 22, the oldest supported (DECISIONS.md D-20261101-1): a second TV, an 86UQ8000AUB with firmware 04.60.91 and
  // Node.js 12.21, a firmware the compatibility list has (43NANO786QA, issue 31). With LG's native Home it is set up without --force,
  // and the notification app gets the overlay window (an app of the topui type does not start before SDK 10)
  if (systemNode) console.log('     skipped: a Node.js in /usr/bin or /bin comes before the stand-in Node.js 12.21');
  else {
    fs.unlinkSync(path.join(D, 'backup', 'home-appinfo.orig.json'));
    fs.writeFileSync(NA, JSON.stringify({ id: 'com.cleanyourtv.notify', defaultWindowType: 'topui' }));
    tvInfo('7.6.0', '04.60.91', '86UQ8000AUB');
    b = boot(['install', '--no-start', '--no-input-key'], NODE12);
    const out22 = b.stdout + b.stderr;
    ok(
      b.status === 0 &&
        /webOS SDK 7\.6\.0/.test(out22) &&
        /this firmware is in the compatibility list \(43NANO786QA, webOS 22/.test(out22) &&
        /LG's Home app is 'native'/.test(out22) &&
        !/--force/.test(out22) &&
        JSON.parse(fs.readFileSync(NA, 'utf8')).defaultWindowType === 'overlay' &&
        /picture notifications use the overlay window/.test(out22),
      'webOS 22 with Node.js 12.21 and the native Home (firmware 04.60.91, in the list) is set up without --force, with the overlay ' +
        'notification window' +
        (b.status === 0 ? '' : ': ' + out22.slice(-400))
    );
  }
  tvInfo('10.3.2');
  const bootText = fs.readFileSync(path.join(root, 'scripts', 'bootstrap.sh'), 'utf8');
  ok(
    /TV="node \$S\/helper\/tvprofile\.js"/.test(bootText) &&
      /\$TV get notifyWindow/.test(bootText) &&
      /\$TV get testedNote/.test(bootText) &&
      /\$TV get homeSupported/.test(bootText) &&
      !/TESTED_SDK/.test(bootText),
    'the setup takes the window type and the compatibility list from tvprofile.js'
  );
  // the floor: bootstrap.sh asks tvprofile.js; its own Node.js check (before tvprofile.js runs) and install.sh (which runs before the
  // package is on the TV) have the same numbers
  const tvp = require(path.join(root, 'helper', 'tvprofile.js')),
    installText = fs.readFileSync(path.join(root, 'install.sh'), 'utf8'),
    num = (t, k) => parseInt((new RegExp('\\b' + k + '=(\\d+)').exec(t) || [])[1], 10);
  ok(
    /\$TV get supported/.test(bootText) &&
      num(bootText, 'MIN_NODE') === tvp.FLOOR.node &&
      num(installText, 'MIN_NODE') === tvp.FLOOR.node &&
      num(installText, 'MIN_SDK') === tvp.FLOOR.sdk,
    'bootstrap.sh and install.sh refuse below the floor of tvprofile.js (SDK ' + tvp.FLOOR.sdk + ', Node.js ' + tvp.FLOOR.node + ')'
  );
  // install.sh's own check, run with stand-ins for the TV's luna-send and node (the rest of install.sh needs root and downloads)
  {
    const I = path.join(tmp, 'inst'),
      ib = path.join(I, 'bin'),
      rep = path.join(I, 'reply.json');
    write(path.join(ib, 'luna-send'), '#!/bin/sh\ncat "' + rep + '"\n', 0o755);
    write(
      path.join(I, 'check.sh'),
      installText.replace(/\nmain "\$@"\s*$/, '\n') + '\nif why=$(too_old); then echo "old: $why"; else echo fine; fi\n'
    );
    const tooOld = (sdk, nodeV) => {
      fs.writeFileSync(rep, JSON.stringify(Object.assign({ returnValue: true }, sdk ? { sdkVersion: sdk } : {})));
      write(
        path.join(ib, 'node'),
        '#!/bin/sh\ncase "$1" in -v|--version) echo ' + nodeV + '; exit 0 ;; esac\nexec "' + process.execPath + '" "$@"\n',
        0o755
      );
      return cp
        .spawnSync('sh', [path.join(I, 'check.sh')], {
          encoding: 'utf8',
          env: Object.assign({}, process.env, { PATH: ib + ':' + process.env.PATH }),
        })
        .stdout.trim();
    };
    const res = [
      tooOld('10.3.2', 'v16.20.2'),
      tooOld('11.2.0', 'v20.12.2'),
      tooOld('', 'v16.20.2'),
      tooOld('7.6.0', 'v12.21.0'),
      tooOld('9.2.4', 'v16.19.1'),
      tooOld('6.5.3', 'v8.12.0'),
      tooOld('6.5.3', 'v12.21.0'),
      tooOld('7.6.0', 'v11.15.0'),
    ];
    ok(
      res[0] === 'fine' &&
        res[1] === 'fine' &&
        res[2] === 'fine' &&
        res[3] === 'fine' &&
        res[4] === 'fine' &&
        /^old: .*Node\.js \(v8\.12\.0\)/.test(res[5]) &&
        /^old: .*webOS SDK 6\.5\.3/.test(res[6]) &&
        /^old: .*Node\.js \(v11\.15\.0\)/.test(res[7]),
      'install.sh installs on webOS 22 (SDK 7, Node.js 12.21) and newer, nothing on webOS 6 or with a Node.js older than 12; an unread ' +
        'version is left to the setup: ' +
        res.join(' | ')
    );
  }
});
