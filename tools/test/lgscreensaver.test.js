// LG's screensaver question answered by the service (lgscreensaver.js), through a stand-in for LG's bus module (palmbus): one
// connection (Handle) holds the subscription and delivers a question; the answer must go out on that same connection, as tvpowerd
// takes an answer only from the connection that registered (an answer from another luna-send was refused on the owner's TV: "[setNack]
// ... clientName: cleanyourtv is not exist", then the timeout and a fault reboot at standby). The answer goes out at once: no (and Home
// told to show the photos) when the screensaver is ours and Home is in front, yes when it is off or has no photos, yes over an HDMI
// input. An app in front stays there: no at first, and after about twelve minutes yes, so LG's own screensaver covers it. Each answer is kept in a short record with LG's reply. LG's responseScreenSaverRequest takes the timestamp only as a
// string, and the answer carries it unchanged. Without the bus module nothing is registered. A subscription that ends is asked again.
// Only on webOS 22 and from webOS 25 on (tvprofile.js lgScreensaver: 'bus', where this was tried): on webOS 23 and 24 nothing is
// registered, and while the TV's version is not known yet it waits for it.
const fs = require('fs'),
  path = require('path'),
  EventEmitter = require('events');
const { ok, tmp, sleep, req, memoryConfig, run } = require('./lib');

run(async () => {
  process.setMaxListeners(30); // every part made here ends with the process (process.once('exit')), as the one in the service does
  const S = req('lgscreensaver');
  const record = path.join(tmp, 'ss-answers.log');
  // the stand-in bus: every Handle is one connection; calls and subscriptions are noted with the connection they came from
  function fakeBus(opts) {
    const o = Object.assign({ reply: { returnValue: true } }, opts);
    const bus = { handles: [], calls: [], subs: [] };
    let n = 0;
    bus.Handle = function () {
      this.id = ++n;
      bus.handles.push(this);
    };
    bus.Handle.prototype.subscribe = function (uri, json) {
      const c = new EventEmitter();
      c.cancelled = false;
      c.cancel = () => {
        c.cancelled = true;
      };
      c.handle = this.id;
      c.uri = uri;
      c.args = JSON.parse(json);
      bus.subs.push(c);
      setImmediate(() => c.emit('response', { payload: () => '{"returnValue":true,"subscribed":true}' }));
      return c;
    };
    bus.Handle.prototype.call = function (uri, json) {
      const c = new EventEmitter();
      bus.calls.push({ handle: this.id, uri: uri.replace(/^luna:\/\//, ''), args: JSON.parse(json) });
      setImmediate(() => c.emit('response', { payload: () => JSON.stringify(o.reply) }));
      return c;
    };
    // LG asks: a question on the newest subscription
    bus.ask = ts => {
      const s = bus.subs[bus.subs.length - 1];
      s.emit('response', { payload: () => JSON.stringify({ returnValue: true, timestamp: ts, state: 'Active' }) });
    };
    return bus;
  }
  // the photos come from the wallpapers part (its list: uploads, Immich, the feed) and the photo feed (its count), as on the TV
  const featureOf = photos => n =>
    n === 'wallpapers' ? { list: () => Array.from({ length: photos }, (_, i) => 'u/' + i) } : n === 'photofeed' ? { count: () => 0 } : null;
  // the TV's profile as tvprofile.js makes it: webOS 25 unless a test says otherwise
  const tv = req('tvprofile');
  const profileOf = sdk => ({ get: () => tv.decide({ sdk, home: 'com.webos.app.home flutter' }) });
  const webOS25 = profileOf('10.2.2');
  async function once(conf, fg, opts) {
    const o = opts || {};
    const bus = fakeBus(o.bus);
    const luna = [];
    const ctx = {
      config: memoryConfig(conf),
      profile: webOS25,
      feature: featureOf(conf._photos === undefined ? 3 : conf._photos),
      luna: async (uri, p) => {
        luna.push([uri.replace(/^luna:\/\//, ''), p]);
        if (/getForegroundAppInfo/.test(uri)) return { returnValue: true, appId: fg };
        if (/getActivePipelines$/.test(uri) && o.pipelines) return o.pipelines;
        return { returnValue: true };
      },
    };
    const part = S.create(ctx, { bus: () => bus, record, keep: 3, minWaitMs: 50, maxWaitMs: 100, proc: path.join(tmp, 'no-proc') });
    part.start();
    await sleep(20);
    bus.ask('5934:120');
    for (let i = 0; i < 60 && !bus.calls.length; i++) await sleep(20);
    await sleep(60);
    part.stop();
    return { bus, luna, part };
  }
  const on = { saver: { on: true } };
  let r = await once(on, 'netflix');
  const sub = r.bus.subs[0],
    resp = r.bus.calls.filter(x => /responseScreenSaverRequest/.test(x.uri))[0],
    launched = x => x.luna.filter(l => /applicationManager\/launch/.test(l[0]));
  ok(
    !!sub &&
      sub.args.subscribe === true &&
      sub.args.clientName === 'cleanyourtv' &&
      /registerScreenSaverRequest$/.test(sub.uri) &&
      r.bus.handles.length === 1,
    'one connection to LG bus registers for the question, as cleanyourtv'
  );
  ok(
    !!resp &&
      resp.handle === sub.handle &&
      resp.args.ack === false &&
      resp.args.timestamp === '5934:120' &&
      resp.args.clientName === 'cleanyourtv' &&
      !r.luna.some(x => /responseScreenSaverRequest/.test(x[0])),
    'the answer goes out on the connection that registered (never through another luna-send), with the timestamp unchanged: ' +
      JSON.stringify(r.bus.calls)
  );
  ok(!launched(r).length, 'over an app Home is not opened: the app stays in front, as it is');
  let rec = fs
    .readFileSync(record, 'utf8')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l));
  ok(
    rec.length === 1 &&
      rec[0].ack === false &&
      rec[0].over === 'netflix' &&
      rec[0].lg === 'ok' &&
      rec[0].ms >= 0 &&
      !rec[0].ts &&
      /T/.test(rec[0].at),
    'the answer is kept in the record with the app in front, how long it took and LG reply: ' + JSON.stringify(rec)
  );
  // LG refuses the answer: the record says why
  await once(on, 'netflix', { bus: { reply: { returnValue: false, errorCode: -13, errorText: 'The response is too late' } } });
  rec = fs
    .readFileSync(record, 'utf8')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l));
  ok(rec.length === 2 && rec[1].lg === 'The response is too late', "LG's refusal is kept in the record: " + JSON.stringify(rec[1]));
  r = await once({ saver: { on: false } }, 'netflix');
  ok(
    r.bus.calls.some(x => /responseScreenSaverRequest/.test(x.uri) && x.args.ack === true) &&
      !r.luna.some(x => /launch/.test(x[0])) &&
      !r.luna.some(x => /getForeground/.test(x[0])),
    'switched off: LG decides (yes), nothing opens'
  );
  r = await once({ saver: { on: true }, _photos: 0 }, 'netflix');
  ok(
    r.bus.calls.some(x => /responseScreenSaverRequest/.test(x.uri) && x.args.ack === true) && !r.luna.some(x => /launch/.test(x[0])),
    'no photos: LG decides'
  );
  rec = fs.readFileSync(record, 'utf8').trim().split('\n');
  ok(rec.length === 3, 'the record keeps only the last answers (' + rec.length + ')');
  r = await once(on, 'com.webos.app.hdmi2');
  ok(
    r.bus.calls.some(x => /responseScreenSaverRequest/.test(x.uri) && x.args.ack === true) &&
      !r.luna.some(x => /applicationManager\/launch/.test(x[0])),
    'over an HDMI input: left to LG'
  );
  r = await once(on, 'com.webos.app.home');
  ok(
    r.bus.calls.some(x => /responseScreenSaverRequest/.test(x.uri) && x.args.ack === false) &&
      launched(r).length === 1 &&
      launched(r)[0][1].id === 'com.webos.app.home' &&
      launched(r)[0][1].params.saver === 'start' &&
      !launched(r)[0][1].params.from,
    'Home in front: LG told no, and Home shows the photos'
  );
  // An app in front, asked again and again as LG does (every 180 s without a key): Home never comes over it, since that ends a paused
  // video and loses the place in the app (the owner's TV, 2026-12-23). No for the first questions, then yes: LG's own screensaver
  // covers the picture and the app stays open. asks: [minute, app in front]; the pipelines are as the owner's TV listed them
  {
    const media = (app, held) => ({
      id: '_vMWjQq8t2NTdkA',
      type: 'media',
      sub_type: 'card',
      appStatus: 6,
      currentAppId: app,
      is_foreground: true,
      resource: held.map((x, i) => ({ index: i, resource: x })),
    });
    const idle = { id: '_37CRA28TeML4Nb', type: 'vtclient', sub_type: 'card', is_foreground: false, resource: [] };
    const music = app => media(app, ['PCMMC']),
      paused = app => media(app, ['ADEC', 'SVP_CPB', 'DVR_HANDLE', 'VBM_HANDLE', 'VDEC', 'VDEC', 'IP1']);
    async function asks(list, pipelines, opts) {
      const bus = fakeBus(),
        luna = [];
      let now = 1e12,
        fg = '';
      const part = S.create(
        {
          config: memoryConfig(on),
          profile: webOS25,
          feature: featureOf(3),
          luna: async uri => {
            luna.push(uri);
            if (/getForegroundAppInfo/.test(uri)) return { returnValue: true, appId: fg };
            if (/getActivePipelines$/.test(uri)) return typeof pipelines === 'function' ? pipelines() : pipelines;
            return { returnValue: true };
          },
        },
        Object.assign({ bus: () => bus, record, keep: 3, now: () => now, mediaMs: 60, proc: path.join(tmp, 'no-proc') }, opts)
      );
      part.start();
      await sleep(20);
      const start = now;
      for (const [min, app] of list) {
        now = start + min * 60000;
        fg = app;
        const n = bus.calls.length;
        bus.ask('t:' + min);
        for (let i = 0; i < 60 && bus.calls.length === n; i++) await sleep(5);
        await sleep(15);
      }
      part.stop();
      return {
        said: bus.calls.map(c => (c.args.ack ? 'yes' : 'no')).join(' '),
        opened: luna.filter(u => /applicationManager\/launch/.test(u)).length,
        media: luna.filter(u => /getActivePipelines/.test(u)).length,
        last: part.status().last,
      };
    }
    const every3 = (app, n) => Array.from({ length: n }, (_, i) => [i * 3, app]);
    let m = await asks(every3('netflix', 4), [idle, paused('netflix')]);
    ok(
      m.said === 'no no no yes' && !m.opened && /own screensaver/.test(m.last),
      "a paused video: left alone for about twelve minutes, then LG's own screensaver, never Home: " + m.said + ', ' + m.last
    );
    m = await asks(every3('netflix', 4), [idle]);
    ok(m.said === 'no no no yes' && !m.opened, 'the same in an app with nothing playing (its menus): ' + m.said);
    m = await asks(every3('spotify-beehive', 6), [idle, music('spotify-beehive')]);
    ok(
      m.said === 'no no no no no no' && !m.opened && /music/.test(m.last),
      'music in the app on screen is never covered: ' + m.said + ', ' + m.last
    );
    m = await asks(every3('spotify-beehive', 4), [idle, music('netflix')]);
    ok(m.said === 'no no no yes', "another app's sound is not the app on screen's: " + m.said);
    // the video went on for a while (LG does not ask then), and is paused again: the count starts anew
    m = await asks(
      every3('netflix', 3).concat([
        [40, 'netflix'],
        [43, 'netflix'],
        [46, 'netflix'],
        [49, 'netflix'],
      ]),
      [paused('netflix')]
    );
    ok(m.said === 'no no no no no no yes', 'after the video went on, a new pause has its whole time again: ' + m.said);
    m = await asks(
      every3('netflix', 3).concat([
        [9, 'youtube.leanback.v4'],
        [12, 'youtube.leanback.v4'],
      ]),
      []
    );
    ok(m.said === 'no no no no no', 'another app has its own time: ' + m.said);
    m = await asks(
      every3('netflix', 3).concat([
        [9, 'com.webos.app.home'],
        [12, 'netflix'],
      ]),
      []
    );
    ok(m.said === 'no no no no no' && m.opened === 1, 'Home in between shows the photos, and the app starts anew after it: ' + m.said);
    m = await asks(every3('netflix', 4), { returnValue: false, errorText: 'no' });
    ok(m.said === 'no no no yes', 'the media service answers with an error: as without music: ' + m.said);
    m = await asks(every3('netflix', 4), () => new Promise(() => {}));
    ok(m.said === 'no no no yes', 'the media service does not answer: LG still gets its answer in time: ' + m.said);
    ok(m.media === 1, 'and it is asked only when the answer depends on it');
    const off = await once({ saver: { on: false } }, 'spotify-beehive', { pipelines: [music('spotify-beehive')] });
    ok(!off.luna.some(l => /getActivePipelines/.test(l[0])), 'switched off: nothing is asked');
  }
  // without LG's bus module nothing is registered: a question no one can answer is worse than LG's own screensaver
  {
    const calls = [];
    const part = S.create(
      { config: memoryConfig(on), profile: webOS25, feature: featureOf(3), luna: async u => (calls.push(u), { returnValue: true }) },
      { bus: () => null, proc: path.join(tmp, 'no-proc') }
    );
    part.start();
    await sleep(30);
    part.stop();
    ok(
      !calls.length && part.status().listening === false && /not registered/.test(part.status().last),
      'without the bus module nothing is registered: ' + part.status().last
    );
  }
  // webOS 22 (the owner's 86UQ8000): registered and answered on the same connection, as on webOS 25
  {
    const bus = fakeBus();
    const part = S.create(
      { config: memoryConfig(on), profile: profileOf('7.6.0'), feature: featureOf(3), luna: async () => ({ returnValue: true }) },
      { bus: () => bus, minWaitMs: 30, maxWaitMs: 60, proc: path.join(tmp, 'no-proc') }
    );
    part.start();
    await sleep(20);
    bus.ask('2176077378');
    for (let i = 0; i < 40 && !bus.calls.length; i++) await sleep(10);
    part.stop();
    const a = bus.calls.filter(x => /responseScreenSaverRequest/.test(x.uri))[0];
    ok(
      bus.subs.length === 1 && !!a && a.handle === bus.subs[0].handle && a.args.ack === false && a.args.timestamp === '2176077378',
      'webOS SDK 7.6.0: registered, and the answer on the same connection: ' + JSON.stringify(bus.calls)
    );
  }
  // webOS 23 and 24 (tvprofile.js lgScreensaver ''): not tried there, and a registered client that answers wrong is a fault that
  // reboots the TV at standby, so nothing registers and LG shows its own screensaver
  for (const sdk of ['8.4.0', '9.2.4']) {
    const bus = fakeBus();
    const part = S.create(
      { config: memoryConfig(on), profile: profileOf(sdk), feature: featureOf(3), luna: async () => ({ returnValue: true }) },
      { bus: () => bus, minWaitMs: 30, maxWaitMs: 60, proc: path.join(tmp, 'no-proc') }
    );
    part.start();
    await sleep(40);
    part.stop();
    ok(
      !bus.handles.length &&
        !bus.subs.length &&
        part.status().listening === false &&
        /not registered on webOS SDK/.test(part.status().last),
      'webOS SDK ' + sdk + ': no connection to LG bus and nothing registered, LG decides: ' + part.status().last
    );
  }
  // the TV's version not known yet (the first start): it waits, and registers once the profile says webOS 25
  {
    const bus = fakeBus();
    let p = tv.decide({}, []);
    const part = S.create(
      { config: memoryConfig(on), profile: { get: () => p }, feature: featureOf(3), luna: async () => ({ returnValue: true }) },
      { bus: () => bus, profileWaitMs: 20, minWaitMs: 30, maxWaitMs: 60, proc: path.join(tmp, 'no-proc') }
    );
    part.start();
    await sleep(50);
    const before = bus.subs.length;
    p = webOS25.get();
    for (let i = 0; i < 40 && !bus.subs.length; i++) await sleep(10);
    part.stop();
    ok(
      before === 0 && bus.subs.length === 1,
      'an unknown version waits; it registers once the profile is read (' + before + ', ' + bus.subs.length + ')'
    );
  }
  // a luna-send subscription left by an earlier version is ended at start; other programs are left alone
  const proc = path.join(tmp, 'ss-proc'),
    killed = [];
  [
    [
      '4242',
      'luna-send\0-i\0luna://com.webos.service.tvpower/power/registerScreenSaverRequest\0{"subscribe":true,"clientName":"cleanyourtv"}\0',
    ],
    ['4343', 'luna-send\0-i\0luna://com.webos.service.tvpower/power/getPowerState\0{}\0'],
    ['4444', 'node\0helper.js\0'],
  ].forEach(([pid, cmd]) => {
    fs.mkdirSync(path.join(proc, pid), { recursive: true });
    fs.writeFileSync(path.join(proc, pid, 'cmdline'), cmd);
  });
  const sw = S.create(
    { config: memoryConfig(on), profile: webOS25, feature: featureOf(3), luna: async () => ({ returnValue: true }) },
    { bus: () => fakeBus(), proc, kill: pid => killed.push(pid), minWaitMs: 100 }
  );
  sw.start();
  sw.stop();
  ok(killed.join() === '4242', 'a luna-send subscription left by an earlier version is ended at start, nothing else: ' + killed.join());
  // the service is asked to end (an update): its subscription is cancelled while there is time to send that, or LG's hub may keep it
  {
    const diag = req('diag'),
      told = [];
    const real = diag.onStop;
    diag.onStop = f => told.push(f);
    const bus = fakeBus();
    const part = S.create(
      { config: memoryConfig(on), profile: webOS25, feature: featureOf(3), luna: async () => ({ returnValue: true }) },
      { bus: () => bus, minWaitMs: 30, maxWaitMs: 60, proc: path.join(tmp, 'no-proc') }
    );
    part.start();
    diag.onStop = real;
    await sleep(20);
    const before = bus.subs[0].cancelled;
    told.forEach(f => f());
    await sleep(80);
    ok(
      told.length === 1 && before === false && bus.subs[0].cancelled === true && bus.subs.length === 1 && !part.status().listening,
      'the service ends: the subscription is cancelled, and not asked again (' + told.length + ', ' + bus.subs.length + ')'
    );
  }
  // the subscription ends (the power service restarted): it is asked again, on the same connection, and stop cancels it
  {
    const bus = fakeBus();
    const part = S.create(
      { config: memoryConfig(on), profile: webOS25, feature: featureOf(3), luna: async () => ({ returnValue: true }) },
      { bus: () => bus, minWaitMs: 30, maxWaitMs: 60, proc: path.join(tmp, 'no-proc') }
    );
    part.start();
    await sleep(20);
    bus.subs[0].emit('cancel', { payload: () => '{}' });
    for (let i = 0; i < 40 && bus.subs.length < 2; i++) await sleep(10);
    part.stop();
    ok(
      bus.subs.length === 2 && bus.subs[1].handle === bus.subs[0].handle && bus.subs[1].cancelled === true && bus.handles.length === 1,
      'an ended subscription is asked again on the same connection, and stop cancels it (' + bus.subs.length + ')'
    );
  }
});
