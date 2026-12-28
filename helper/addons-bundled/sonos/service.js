// Sonos volume on screen (optional, off by default). When the TV's sound goes to a Sonos soundbar (HDMI ARC/eARC or optical), LG's own
// volume display has no number to show. This part follows the speaker's own volume and shows it as a small bar over whatever is on
// screen (the notify app, kind "volume") each time it changes, while the screen is on and the sound goes out of the TV.
// Read only, by construction: it finds Sonos players with SSDP, reads their device description and asks only GetVolume and GetMute
// (UPnP RenderingControl on port 1400 of the speaker, local, no account). Changes arrive as UPnP events (SUBSCRIBE) on a port the
// system picks, open only while the option is on, answered only for the chosen speaker's address and a random path; when no events
// arrive there it reads the volume once a second instead. Nothing here can change the volume, mute or any setting of the speaker.
// While it is on, LG's own volume bar (which shows no number for a soundbar) can be hidden too: lgvolume.js, option hideLg.
// API (loopback only): GET /api/sonos/status, POST /api/sonos/find (search the network), POST /api/sonos/set {enabled, speaker, position,
// hideLg}, GET /api/sonos/wait?since=<seq> (the open notify app waits there for the next change: answered at once by a change)
const http = require('http'),
  fs = require('fs'),
  dgram = require('dgram'),
  os = require('os'),
  crypto = require('crypto');
const web = require('../../web'),
  P = require('../../paths');

// speaker null: found automatically; hideLg: LG's volume bar is hidden while this is on and the sound goes to the soundbar
const DEFAULTS = { enabled: false, speaker: null, position: 'top-left', hideLg: true };
const POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const ST = 'urn:schemas-upnp-org:device:ZonePlayer:1';
const RC = 'urn:schemas-upnp-org:service:RenderingControl:1';
const DESCRIPTION = '/xml/device_description.xml',
  CONTROL = '/MediaRenderer/RenderingControl/Control',
  EVENTS = '/MediaRenderer/RenderingControl/Event';
// the only actions this part ever sends to a speaker; both only read
const READ_ONLY = ['GetVolume', 'GetMute'];
// the Sonos models that take the TV's sound, for the automatic choice (a Sub or the surrounds of a set answer the search too)
const THEATER = /\b(Playbar|Playbase|Beam|Arc|Ray|Amp)\b/i;
const MAX_BYTES = 256 * 1024,
  SECONDS_SHOWN = 3,
  // the notify app stays open, empty, this long after the bar fades: the next change then shows at once instead of after the app's
  // 1 to 3 s start (a TV: 0.4-3.1 s cold, 0.07-0.5 s when it was still open). Where its window is a "topui" one (from SDK
  // 10) it is kept ready all the time instead: opened before the first change, and each answer to its wait renews this
  STAY_SECONDS = 600,
  // the same over an HDMI input on the TVs where it is not kept ready (an "overlay" window can hold the remote there): it closes as
  // soon as the bar has faded
  HDMI_STAY_SECONDS = 0,
  HDMI = /^com\.webos\.app\.hdmi\d+$/;

// one request to a speaker; resolves {status, headers, body, local} (local: this TV's address on that connection) or {error}, never
// rejects, always ends (time limit) and reads at most MAX_BYTES
function request(host, port, method, path, headers, body, ms) {
  return new Promise(resolve => {
    let done = false,
      local = '',
      q = null;
    const end = r => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve(r);
    };
    const t = setTimeout(() => {
      end({ error: 'no answer' });
      if (q) q.destroy();
    }, ms || 4000);
    const data = body ? Buffer.from(body) : Buffer.alloc(0);
    // a request without a body still says so: Node would send any other method than GET as chunked
    const h = Object.assign({ 'CONTENT-LENGTH': data.length, CONNECTION: 'close' }, headers);
    q = http.request({ host, port, method, path, headers: h, agent: false }, res => {
      const parts = [];
      let n = 0;
      res.on('data', c => {
        n += c.length;
        if (n > MAX_BYTES) {
          end({ error: 'answer too large' });
          return q.destroy();
        }
        parts.push(c);
      });
      res.on('aborted', () => end({ error: 'connection dropped' }));
      res.on('end', () => end({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString('utf8'), local }));
    });
    q.on('socket', s => s.on('connect', () => (local = String(s.localAddress || '').replace(/^::ffff:/, ''))));
    q.on('error', e => end({ error: e.message }));
    q.end(data);
  });
}

const unxml = s =>
  String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
const tag = (x, name) => {
  const m = new RegExp('<' + name + '>([^<]*)</' + name + '>').exec(x);
  return m ? unxml(m[1]).trim() : '';
};
// the addresses of this TV: an answer to the search must not point the service at the TV itself
function ownAddresses() {
  const out = ['127.0.0.1'],
    n = os.networkInterfaces();
  for (const k of Object.keys(n))
    for (const a of n[k] || []) if (String(a.family) === 'IPv4' || String(a.family) === '4') out.push(a.address);
  return out;
}
// a player's device description: its id, room and model
function parseDescription(x) {
  const id = /^uuid:(RINCON_[A-Za-z0-9]+)$/.exec(tag(x, 'UDN'));
  if (!id) return null;
  const model = tag(x, 'modelName').slice(0, 60);
  return {
    id: id[1],
    name: (tag(x, 'roomName') || tag(x, 'displayName') || model || 'Sonos').slice(0, 60),
    model,
    theater: THEATER.test(model),
  };
}
// a RenderingControl event: {volume, muted} from its LastChange (the master channel), or null
function parseEvent(body) {
  const m = /<LastChange>([\s\S]*?)<\/LastChange>/.exec(body || '');
  if (!m) return null;
  const x = unxml(m[1]),
    r = {},
    re = /<(Volume|Mute)\b([^>]*)>/g;
  let e;
  while ((e = re.exec(x))) {
    const ch = /\bchannel="([^"]*)"/.exec(e[2]),
      val = /\bval="(\d+)"/.exec(e[2]);
    if (!ch || ch[1] !== 'Master' || !val) continue;
    if (e[1] === 'Volume') r.volume = Math.min(100, +val[1]);
    else r.muted = val[1] === '1';
  }
  return 'volume' in r || 'muted' in r ? r : null;
}

// a Sonos player's id holds its network card's (MAC) address: RINCON_, then 12 hex digits, then the port
function macOf(id) {
  const m = /^RINCON_([0-9A-F]{12})/i.exec(String(id || ''));
  return m ? m[1].toLowerCase().replace(/(..)(?!$)/g, '$1:') : '';
}
// the address the TV's neighbour table (ARP) has for a network card, or ''
function arpFor(file, mac) {
  if (!mac) return '';
  try {
    for (const l of fs.readFileSync(file, 'utf8').split('\n').slice(1)) {
      const w = l.trim().split(/\s+/);
      if (w.length >= 4 && w[3].toLowerCase() === mac && w[2] !== '0x0' && /^\d+\.\d+\.\d+\.\d+$/.test(w[0])) return w[0];
    }
  } catch (_) {}
  return '';
}

function create(ctx, opts) {
  const o = Object.assign(
    {
      findMs: 2500, // how long a search waits for answers
      firstEventMs: 8000, // without an event by then, the events do not reach the TV: read the volume instead
      pollMs: 1000,
      retryMs: 15000, // the first wait after a failure; it doubles up to five minutes
      screenMs: 3000, // how long the TV's power state and sound output are trusted
      darkMs: 300, // the same when they said no: a press often comes just as the screen or the soundbar wakes
      darkTries: 6, // how often a press of the remote is looked at again after a no
      trustMs: 60000, // how old a yes may be when the open page takes the change (it is looked at again right after)
      readyMs: 15000, // how often it is looked at whether the bar's window is still ready
      askMs: 5000, // a page that asked or was opened this recently is taken as there
      readyStartMs: 60000, // not before this long after the service started: the TV is still booting
      readyStarts: 3, // opened at most this often within readyWindowMs; after that the TV keeps closing it: left alone until it wakes
      readyWindowMs: 10 * 60 * 1000,
      wakeGapMs: 60000, // a clock jump this long means the TV slept
      subSeconds: 1800, // how long a subscription is asked for; renewed at half
      outputMs: 20000, // how often the TV's sound output is looked at while LG's bar may be hidden
      holdMs: 30000, // how long the open notify app's request waits for a change before it is answered and asked again
      ackMs: 1000, // a page that was handed a change asks again within this; one that does not has closed, so the next change launches
      lgDir: '', // lgvolume.js / lgconfig.js: the configd layer, the record of what was written, the old 1.6.19 folder (tests)
      lgRecord: '',
      lgOldDir: '',
      ssdp: { address: '239.255.255.250', port: 1900 },
      selfOk: false, // the tests' stand-in speaker runs on this computer
      arp: P.PROC + '/net/arp', // the TV's neighbour table: where the followed soundbar's network card is now
      speakerPort: 1400, // a Sonos player's port, for an address from the neighbour table (tests: a stand-in's)
      hdmi: {}, // hdmivolume.js: {bin} (tests)
      hdmiWinsMs: 3000, // after the soundbar reported its volume over HDMI, the network's readings wait this long (see apply)
    },
    opts
  );
  const { config } = ctx;
  const luna = ctx.luna;
  const notify = () => ctx.notify || ctx.feature('notify');
  // without picture notifications there is nothing to show the volume with: the add-on does not start (it is listed as failed)
  if (!notify()) throw new Error('picture notifications did not start');
  const cfg = () => Object.assign({}, DEFAULTS, config.get().sonos || {});
  const save = n =>
    config.update('sonos', c => {
      c.sonos = n;
    });

  let gen = 0, // raised on every change of the settings, so work that was started before stops
    speaker = null, // the speaker followed: {id, host, port, name, model}
    srv = null,
    srvPort = 0,
    evPath = '', // the random path of the current subscription
    sid = '',
    evSeen = false,
    timers = [],
    /** @type {any} */ poll = null,
    wait = 0,
    searching = null,
    stopped = false; // stop(): the add-on is taken down; the setting stays as it is
  const found = new Map(); // id -> the speaker as last found, for set({speaker})
  const st = { state: 'off', mode: '', volume: null, muted: null, error: '' };
  // the soundbar's own reports over HDMI-CEC (hdmivolume.js): its real volume about 0.1 s after each press of the remote's volume keys,
  // without the network. They run while the option is on, beside the speaker on the network (which tells about the Sonos app too).
  const hdmi = ctx.hdmivolume || require('./hdmivolume').create(o.hdmi);
  let hdmiAt = 0; // when it last reported

  const later = (ms, fn) => {
    const t = setTimeout(fn, ms);
    timers.push(t);
    return t;
  };
  function clearTimers() {
    timers.forEach(clearTimeout);
    timers = [];
    if (poll) clearInterval(poll);
    poll = null;
  }

  // SSDP: the players that answer, each with the address of its description (which must be the address that answered)
  function ssdp() {
    return new Promise(resolve => {
      const out = new Map(),
        own = o.selfOk ? [] : ownAddresses();
      let s;
      try {
        s = dgram.createSocket('udp4');
      } catch (_) {
        return resolve([]);
      }
      const msg = Buffer.from(
        ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 1', 'ST: ' + ST, '', ''].join('\r\n')
      );
      const send = () => {
        try {
          s.send(msg, 0, msg.length, o.ssdp.port, o.ssdp.address);
        } catch (_) {}
      };
      s.on('error', () => {});
      s.on('message', (b, from) => {
        const t = b.toString('utf8', 0, Math.min(b.length, 4096));
        const loc = /^location:[ \t]*(\S+)/im.exec(t),
          usn = /^usn:[ \t]*uuid:(RINCON_[A-Za-z0-9]+)/im.exec(t);
        if (!loc || !usn || out.has(usn[1])) return;
        const u = /^http:\/\/(\d+\.\d+\.\d+\.\d+):(\d{1,5})(\/\S*)$/.exec(loc[1]);
        // a device may only point at its own Sonos description, never at another address or at this TV
        if (!u || u[1] !== from.address || u[3] !== DESCRIPTION || own.indexOf(u[1]) >= 0) return;
        out.set(usn[1], { host: u[1], port: +u[2] });
      });
      s.bind(0, () => {
        try {
          s.setMulticastTTL(2);
        } catch (_) {}
        send();
        setTimeout(send, 400); // a search is a single datagram: twice, in case one is lost
      });
      setTimeout(() => {
        try {
          s.close();
        } catch (_) {}
        resolve(Array.from(out.values()));
      }, o.findMs);
    });
  }
  async function describe(host, port) {
    const r = await request(host, port, 'GET', DESCRIPTION, {}, null, 4000);
    const d = r.status === 200 ? parseDescription(r.body) : null;
    return d ? Object.assign(d, { host, port }) : null;
  }
  // search the network; one search at a time, the others wait for it
  function find() {
    if (searching) return searching;
    searching = ssdp()
      .then(list => Promise.all(list.map(x => describe(x.host, x.port))))
      .then(list => {
        searching = null;
        const out = list.filter(Boolean);
        out.forEach(x => found.set(x.id, x));
        return out.sort((a, b) => Number(b.theater) - Number(a.theater) || a.name.localeCompare(b.name));
      });
    return searching;
  }
  const pub = x => ({ id: x.id, name: x.name, model: x.model, theater: !!x.theater });

  // only reads; anything else is refused before it is sent
  async function read(sp, action) {
    if (READ_ONLY.indexOf(action) < 0) throw new Error('not a read: ' + action);
    const body =
      '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
      's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:' +
      action +
      ' xmlns:u="' +
      RC +
      '"><InstanceID>0</InstanceID><Channel>Master</Channel></u:' +
      action +
      '></s:Body></s:Envelope>';
    const r = await request(
      sp.host,
      sp.port,
      'POST',
      CONTROL,
      { 'CONTENT-TYPE': 'text/xml; charset="utf-8"', SOAPACTION: '"' + RC + '#' + action + '"' },
      body
    );
    if (r.error || r.status !== 200) return { error: r.error || 'the speaker answered ' + r.status };
    return { body: r.body, local: r.local };
  }
  async function readState(sp) {
    const v = await read(sp, 'GetVolume');
    if (v.error) return v;
    const m = await read(sp, 'GetMute');
    if (m.error) return m;
    const vol = /<CurrentVolume>(\d+)<\/CurrentVolume>/.exec(v.body),
      mute = /<CurrentMute>([01])<\/CurrentMute>/.exec(m.body);
    if (!vol) return { error: 'no volume in the answer' };
    return { volume: Math.min(100, +vol[1]), muted: !!mute && mute[1] === '1', local: v.local };
  }

  // the TV's screen is on and its sound goes out (to the soundbar); asked at most every few seconds. A TV that does not answer the
  // sound question shows the bar anyway: the option was switched on for it.
  let screen = { at: 0, ok: true, p: null };
  function screenOk() {
    if (Math.abs(Date.now() - screen.at) < (screen.ok ? o.screenMs : o.darkMs)) return Promise.resolve(screen.ok);
    if (screen.p) return screen.p;
    const q = Promise.all([
      luna('luna://com.webos.service.tvpower/power/getPowerState', {}),
      luna('luna://com.webos.service.audio/getSoundOutput', {}),
    ]).then(
      r => {
        // LG's screensaver counts as on: the window stays ready under it, and the press that ends it shows the bar
        const on = !r[0].state || r[0].state === 'Active' || r[0].state === 'Screen Saver',
          out = !/^tv_speaker/.test(String(r[1].soundOutput || ''));
        screen = { at: Date.now(), ok: on && out, p: null };
        return screen.ok;
      },
      () => {
        screen = { at: Date.now(), ok: true, p: null };
        return true;
      }
    );
    screen.p = q;
    return q;
  }

  // the bar over the running app. While the notify app is open for the bar, its page waits on GET /api/sonos/wait (a long poll on the
  // loopback, with the API token like our other apps): a change answers it at once and nothing is launched. Otherwise the app is
  // launched: one launch at a time, then the latest value. A page that was handed a change asks again within ackMs (it does so as soon
  // as it has shown it); one that does not has closed, and the latest value is launched. Each change has a number (seq) from the clock,
  // so it only grows, also over a restart of the service; the page tells which one it has (since). A page from before this service
  // started is told to close: it may be the page of the version before an update, and a new one is made ready.
  let vseq = Date.now(),
    /** @type {any} */ cur = null, // the latest change to show, as the notify app's launch parameters with its seq
    sent = 0, // the latest seq handed to the page or to a launch
    seen = 0, // the latest seq the page said it has
    launching = false,
    askedAt = 0, // when a page last asked, or was last answered
    /** @type {any} */ ackT = null;
  const born = vseq; // every change counts on from here, also when the TV's clock is set back after its start
  /** @type {{res: any, t: any}[]} */ const waiters = [];
  // where the time goes, one line per change shown, in the service's log (RAM, /tmp): how it arrived (a speaker's event or the poll),
  // then milliseconds since it arrived: the TV's checks done (screen, sound output, app in front), the launch or the hand to the
  // open page (wake), and when the page said it showed it. Changes that came before the last one was sent count as merged.
  const traces = new Map(); // seq -> {how, at, ready, by, sent, merged}
  function traced(seq, t) {
    // the ones the page never said it showed (it closed, or the change came while the screen went off): logged without it
    for (const k of Array.from(traces.keys())) if (traces.size >= 8 || t.at - traces.get(k).at > 10000) report(k, 0);
    traces.set(seq, t);
  }
  function marked(seq, by) {
    const t = traces.get(seq);
    if (!t) return;
    t.by = t.by ? t.by + ', no answer, ' + by : by;
    t.sent = Date.now();
  }
  function report(seq, at) {
    const t = traces.get(seq);
    if (!t) return;
    traces.delete(seq);
    const ms = x => (x ? x - t.at + ' ms' : '-');
    console.log(
      'sonos: bar ' +
        t.vol +
        ' (' +
        t.how +
        (t.merged ? ', ' + t.merged + ' more merged' : '') +
        '): checks ' +
        ms(t.ready) +
        ', ' +
        (t.by || 'not sent') +
        ' ' +
        ms(t.sent) +
        ', shown ' +
        ms(at)
    );
  }
  const reply = (res, x) => {
    try {
      if (!res.finished) web.json(res, x);
    } catch (_) {}
  };
  function overlay(fg, t) {
    const prev = cur && cur.seq > sent ? traces.get(cur.seq) : null; // the change before this one, not sent yet: merged into it
    if (prev) traces.delete(cur.seq);
    vseq = Math.max(vseq + 1, Date.now());
    cur = {
      kind: 'volume',
      volume: st.volume,
      muted: !!st.muted,
      seconds: SECONDS_SHOWN,
      position: cfg().position,
      stay: HDMI.test(fg || '') ? HDMI_STAY_SECONDS : STAY_SECONDS,
      seq: vseq,
    };
    if (t)
      traced(
        vseq,
        Object.assign(t, { ready: Date.now(), vol: st.volume + (st.muted ? ' muted' : ''), merged: prev ? (prev.merged || 0) + 1 : 0 })
      );
    deliver();
  }
  function deliver() {
    if (!cur || cur.seq <= sent) return;
    if (waiters.length) return hand(waiters.splice(0));
    if (launching || ackT) return; // after the launch, or when the page that was just handed one asks again: the latest value
    const p = cur,
      n = notify();
    sent = p.seq;
    launching = true;
    marked(p.seq, 'launch');
    Promise.resolve(n ? n.show(p, true) : null)
      .catch(() => {})
      .then(() => {
        launching = false;
        deliver();
      });
  }
  // the latest change to the page's waiting requests (one, normally); it should ask again within ackMs
  function hand(list) {
    const p = cur;
    if (p.seq > sent) {
      sent = p.seq;
      marked(p.seq, 'wake');
    }
    list.forEach(w => {
      clearTimeout(w.t);
      reply(w.res, p);
    });
    clearTimeout(ackT);
    ackT = setTimeout(() => {
      ackT = null;
      if (cur && cur.seq > seen) {
        sent = seen; // the page closed before it showed it: launch the latest
        deliver();
      }
    }, o.ackMs);
  }
  function endWaits(x) {
    waiters.splice(0).forEach(w => {
      clearTimeout(w.t);
      reply(w.res, x);
    });
    clearTimeout(ackT);
    ackT = null;
  }
  // GET /api/sonos/wait?since=<seq>: answered at once with a newer change, else held until one comes or holdMs passed. {stop: true}
  // while the option is off, and after a wait while the screen is off (or the sound is on the TV's speakers): the page then stops
  // asking and its window closes.
  function waitHere(req, res) {
    const since = +(/[?&]since=(\d{1,16})(&|$)/.exec(req.url) || [])[1] || 0,
      shown = +(/[?&]shown=(\d{1,16})(&|$)/.exec(req.url) || [])[1] || 0;
    if (shown) {
      for (const k of Array.from(traces.keys())) if (k < shown) report(k, 0); // older ones it never said it showed
      report(shown, Date.now());
    }
    if (!cfg().enabled || (since && since < born)) return reply(res, { stop: true });
    if (since > seen) seen = since;
    askedAt = Date.now();
    clearTimeout(ackT);
    ackT = null;
    if (cur && cur.seq > since) return hand([{ res, t: null }]);
    while (waiters.length >= 2) {
      const old = waiters.shift(); // one page, one request: an older one is let go
      clearTimeout(old.t);
      reply(old.res, { idle: true });
    }
    const w = { res, t: null };
    const drop = () => {
      clearTimeout(w.t);
      const i = waiters.indexOf(w);
      if (i >= 0) waiters.splice(i, 1);
    };
    w.t = setTimeout(() => {
      drop();
      askedAt = Date.now(); // still there while the TV is asked below (keepReady)
      if (!cfg().enabled) return reply(res, { stop: true });
      screenOk().then(ok => {
        askedAt = Date.now();
        reply(res, !ok ? { stop: true } : always() ? { idle: true, stay: STAY_SECONDS } : { idle: true });
      });
    }, o.holdMs);
    if (res.on) res.on('close', drop);
    waiters.push(w);
  }
  // a new reading: the first after (re)connecting only sets what is current, unless it is the soundbar's answer to a press over HDMI;
  // a change shows the bar. For a few seconds after a report over HDMI the network's readings are left out: the speaker's events come
  // later and may still carry a value from before the last press, which would move the bar back.
  function apply(r, how) {
    if (how === 'hdmi') hdmiAt = Date.now();
    else if (Date.now() - hdmiAt < o.hdmiWinsMs) return;
    const vol = st.volume,
      mut = st.muted;
    if (typeof r.volume === 'number') st.volume = r.volume;
    if (typeof r.muted === 'boolean') st.muted = r.muted;
    if ((vol === null && !r.press) || (st.volume === vol && st.muted === mut)) return;
    const t = { how: how || 'event', at: Date.now() };
    const follows = () => cfg().enabled && (st.state === 'listening' || how === 'hdmi'); // over HDMI it needs no speaker on the network
    // the open page asked a moment ago and the TV said yes then: shown at once, and the TV is asked again behind it
    if (waiters.length && screen.ok && Math.abs(Date.now() - screen.at) < o.trustMs) {
      if (!follows()) return;
      overlay('', t);
      return void screenOk();
    }
    const g = gen;
    const look = left =>
      screenOk().then(ok => {
        if (g !== gen || !follows()) return;
        // the remote was pressed, so someone is there: the TV is just waking, or its sound is moving to the soundbar
        if (!ok) return void (how === 'hdmi' && left > 0 && later(o.darkMs, () => look(left - 1)));
        if (always()) return overlay('', t);
        luna('luna://com.webos.applicationManager/getForegroundAppInfo', {}).then(
          f => overlay((f && f.appId) || '', t),
          () => overlay('', t)
        );
      });
    look(o.darkTries);
  }

  // the bar's window kept ready, so also the first change shows at once: after a start of the TV, on an HDMI input, after a film, after
  // LG's screensaver. Only where the window cannot take the remote (tvprofile.js notifyWindow: 'topui'); elsewhere it opens with the
  // first change and stays for STAY_SECONDS, as before. A page that waits (or just did) is ready; with none, and the screen on and the
  // sound on the soundbar, the notify app is opened with {ready}: it shows nothing and waits.
  const always = () => ((ctx.profile && ctx.profile.get && ctx.profile.get()) || {}).notifyWindow === 'topui';
  /** @type {any} */ let readyTimer = null;
  let readyTick = 0,
    gaveUp = false,
    /** @type {number[]} */ starts = [];
  async function keepReady() {
    const now = Date.now();
    if (now - readyTick > o.readyMs + o.wakeGapMs) {
      starts = []; // the TV woke: tried anew
      gaveUp = false;
    }
    readyTick = now;
    if (!cfg().enabled || !always() || gaveUp || Math.abs(now - born) < o.readyStartMs) return;
    if (waiters.length || launching || ackT || Math.abs(now - askedAt) < o.askMs) return;
    if (!(await screenOk()) || waiters.length || launching || stopped || !cfg().enabled) return;
    starts = starts.filter(t => now - t < o.readyWindowMs);
    if (starts.length >= o.readyStarts) {
      gaveUp = true;
      return console.log('sonos: the TV keeps closing the bar; it opens with the next change instead');
    }
    starts.push(now);
    vseq = Math.max(vseq + 1, now); // newer than any change before it, so the page shows none of them
    launching = true;
    const n = notify();
    await Promise.resolve(n ? n.show({ kind: 'volume', ready: true, stay: STAY_SECONDS, seq: vseq }, true) : null).catch(() => {});
    launching = false;
    askedAt = Date.now(); // the page needs a moment to start and ask
    deliver();
  }
  function readyPlan() {
    clearInterval(readyTimer);
    readyTick = Date.now();
    readyTimer = cfg().enabled ? setInterval(() => keepReady().catch(() => {}), o.readyMs) : null;
  }

  // the event port: NOTIFY from the followed speaker, on the current subscription's path, nothing else
  function onNotify(req, res) {
    const reply = c => {
      res.writeHead(c, { 'content-length': 0, connection: 'close' });
      res.end();
    };
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (req.method !== 'NOTIFY' || !speaker || ip !== speaker.host || !evPath || req.url !== evPath) {
      req.resume();
      return reply(403);
    }
    const g = gen,
      parts = [];
    let n = 0;
    req.on('data', c => {
      n += c.length;
      if (n <= MAX_BYTES) parts.push(c);
    });
    req.on('end', () => {
      if (n > MAX_BYTES) return reply(413);
      const s = String(req.headers.sid || '');
      if (sid && s !== sid) return reply(412); // UPnP: an unknown subscription
      reply(200);
      if (g !== gen) return;
      if (!evSeen) {
        evSeen = true;
        console.log('sonos: volume events arrive from the ' + speaker.model);
      }
      const r = parseEvent(Buffer.concat(parts).toString('utf8'));
      if (r) apply(r, 'event');
    });
  }
  function listen() {
    if (srv) return Promise.resolve(srvPort);
    return new Promise(resolve => {
      const s = http.createServer(onNotify);
      s.setTimeout(5000);
      s.on('error', e => {
        console.error('sonos: event port: ' + e.message);
        resolve(0);
      });
      s.listen(0, '0.0.0.0', () => {
        if (stopped) {
          s.close();
          return resolve(0);
        }
        srv = s;
        srvPort = /** @type {any} */ (s.address()).port;
        resolve(srvPort);
      });
    });
  }
  function closePort() {
    if (srv)
      try {
        srv.close();
      } catch (_) {}
    srv = null;
    srvPort = 0;
  }
  function unsubscribe() {
    if (sid && speaker) request(speaker.host, speaker.port, 'UNSUBSCRIBE', EVENTS, { SID: sid }, null, 3000);
    sid = '';
    evPath = '';
  }

  function fail(g, state, error) {
    if (g !== gen) return;
    if (poll) clearInterval(poll);
    poll = null;
    st.state = state;
    st.mode = '';
    st.error = error;
    wait = Math.min(300000, wait ? wait * 2 : o.retryMs);
    console.log('sonos: ' + error + '; trying again in ' + Math.round(wait / 1000) + ' s');
    later(wait, () => g === gen && connect(g));
  }
  // the speaker to follow: the chosen one (found again by its id when its address changed), else the soundbar followed before (seenBar,
  // kept by its id), else the only soundbar on the network, else the only speaker. A soundbar once followed is never swapped for
  // another speaker because it missed one search: after the TV woke, a soundbar that had not answered yet left only another one,
  // which was followed from then on, and the TV's volume never showed.
  async function locate() {
    const c = cfg();
    if (c.speaker && c.speaker.id) {
      if (c.speaker.host) {
        const d = await describe(c.speaker.host, c.speaker.port || 1400);
        if (d && d.id === c.speaker.id) return d;
      }
      const list = await find();
      const d = list.filter(x => x.id === c.speaker.id)[0];
      if (!d) st.error = 'the chosen speaker was not found on the network';
      else if (cfg().speaker && cfg().speaker.id === d.id) save(Object.assign(cfg(), { speaker: d })); // its new address
      return d || null;
    }
    // the soundbar followed before: where it was last, else the search, else where the TV's neighbour table has its network card now
    // (its id holds that card's address), so a missed search or a new address does not lose it
    const seen = c.seenBar && c.seenAt && c.seenAt.host ? await describe(c.seenAt.host, c.seenAt.port || 1400) : null;
    if (seen && seen.id === c.seenBar) return seen;
    const list = await find(),
      bars = list.filter(x => x.theater);
    const keep = d => {
      const n = cfg();
      if (n.seenBar !== d.id || !n.seenAt || n.seenAt.host !== d.host || n.seenAt.port !== d.port)
        save(Object.assign(n, { seenBar: d.id, seenAt: { host: d.host, port: d.port } }));
      return d;
    };
    if (c.seenBar) {
      const d = list.filter(x => x.id === c.seenBar)[0];
      if (d) return keep(d);
      const ip = arpFor(o.arp, macOf(c.seenBar));
      const at = c.seenAt || {},
        a = ip && !(ip === at.host && o.speakerPort === at.port) ? await describe(ip, o.speakerPort) : null;
      if (a && a.id === c.seenBar) return keep(a);
      if (!bars.length) {
        st.error = 'the soundbar did not answer the search';
        return null;
      }
    }
    if (bars.length === 1) return keep(bars[0]);
    if (list.length === 1 && !c.seenBar) return list[0];
    st.error = list.length ? 'several speakers: choose one' : '';
    return null;
  }
  async function connect(g) {
    clearTimers();
    unsubscribe();
    st.state = 'searching';
    st.mode = '';
    st.error = '';
    const sp = await locate();
    if (g !== gen) return;
    if (!sp) return fail(g, 'not found', st.error || 'no Sonos speaker found on the network');
    speaker = sp;
    const r = await readState(sp);
    if (g !== gen) return;
    if (r.error) return fail(g, 'error', r.error);
    st.volume = r.volume;
    st.muted = r.muted;
    st.error = '';
    st.state = 'listening';
    wait = 0;
    const port = await listen();
    if (g !== gen) return;
    if (!port || !r.local) return polling(g, 'no event port');
    evPath = '/sonos/' + crypto.randomBytes(12).toString('hex');
    evSeen = false;
    const s = await request(sp.host, sp.port, 'SUBSCRIBE', EVENTS, {
      CALLBACK: '<http://' + r.local + ':' + port + evPath + '>',
      NT: 'upnp:event',
      TIMEOUT: 'Second-' + o.subSeconds,
    });
    if (g !== gen) return;
    if (s.status !== 200 || !s.headers.sid) return polling(g, 'the speaker refused the subscription');
    sid = String(s.headers.sid);
    st.mode = 'events';
    console.log('sonos: following the volume of the ' + sp.model); // the model, not the room: the log goes into Share log
    renewLater(g, s.headers.timeout);
    later(o.firstEventMs, () => {
      if (g === gen && !evSeen) polling(g, 'no events reach the TV');
    });
  }
  function renewLater(g, timeout) {
    const m = /Second-(\d+)/i.exec(String(timeout || '')),
      secs = m ? +m[1] : o.subSeconds;
    later(Math.max(1000, (secs * 1000) / 2), async () => {
      if (g !== gen || !sid) return;
      const s = await request(speaker.host, speaker.port, 'SUBSCRIBE', EVENTS, { SID: sid, TIMEOUT: 'Second-' + o.subSeconds });
      if (g !== gen) return;
      if (s.status === 200) return renewLater(g, s.headers.timeout);
      // the speaker restarted or moved: subscribe again
      sid = '';
      connect(g);
    });
  }
  function polling(g, why) {
    unsubscribe();
    st.mode = 'polling';
    console.log('sonos: ' + why + '; reading the volume every ' + o.pollMs / 1000 + ' s');
    let busy = false,
      misses = 0;
    poll = setInterval(async () => {
      if (busy || g !== gen) return;
      busy = true;
      if (await screenOk()) {
        const r = await readState(speaker);
        if (g === gen) {
          if (!r.error) {
            misses = 0;
            apply(r, 'poll');
          } else if (++misses >= 5) {
            busy = false;
            return fail(g, 'error', r.error);
          }
        }
      }
      busy = false;
    }, o.pollMs);
  }

  // LG's own volume bar (lgvolume.js): hidden while this option and hideLg are on and the sound goes to the soundbar (HDMI ARC or
  // optical); back as soon as one of them is no longer so, also when the sound moves to the TV's speakers or headphones. Looked at
  // after every change of the settings and every 20 s while it may apply. Only ever one look at a time; a change during one looks again.
  const lg = ctx.lgvolume || require('./lgvolume').create(ctx, { dir: o.lgDir, record: o.lgRecord, oldDir: o.lgOldDir });
  /** @type {any} */ let lgTimer = null;
  let lgBusy = false,
    lgAgain = false;
  async function lgSync() {
    if (lgBusy) return void (lgAgain = true);
    lgBusy = true;
    try {
      do {
        lgAgain = false;
        const c = cfg();
        let want = false;
        if (!stopped && c.enabled && c.hideLg && lg.supported()) {
          const out = await luna('luna://com.webos.service.audio/getSoundOutput', {});
          want = /^external_(arc|optical)/.test(String((out && out.soundOutput) || ''));
        }
        if (want && !lg.hidden()) await lg.hide();
        else if (!want) await lg.show(); // removes only what it wrote; nothing to do (and no luna call) when nothing is there
      } while (lgAgain);
    } catch (e) {
      console.error("sonos: LG's volume bar: " + ((e && e.message) || e));
    }
    lgBusy = false;
  }

  // make the running work match the settings: at start and after every change
  // LG's bar after a change of the settings: looked at now, and every 20 s while it may apply
  function lgPlan() {
    const c = cfg();
    if (lgTimer) clearInterval(lgTimer);
    lgTimer = c.enabled && c.hideLg ? setInterval(lgSync, o.outputMs) : null;
    lgSync();
  }
  function sync() {
    const c = cfg();
    stopped = false;
    gen++;
    clearTimers();
    unsubscribe();
    wait = 0;
    lgPlan();
    readyPlan();
    if (c.enabled) hdmi.start(r => cfg().enabled && apply(r, 'hdmi'));
    else hdmi.stop();
    if (!c.enabled) {
      endWaits({ stop: true });
      for (const k of Array.from(traces.keys())) report(k, 0);
      cur = null;
      sent = seen = 0;
      closePort();
      speaker = null;
      Object.assign(st, { state: 'off', mode: '', volume: null, muted: null, error: '' });
      return;
    }
    st.volume = st.muted = null;
    connect(gen);
  }
  // the add-on is taken down: the work ends and LG's volume bar is back; the setting is not changed
  function stop() {
    stopped = true;
    gen++;
    clearTimers();
    unsubscribe();
    clearInterval(readyTimer);
    clearInterval(lgTimer);
    readyTimer = lgTimer = null;
    hdmi.stop();
    endWaits({ stop: true });
    traces.clear();
    cur = null;
    closePort();
    speaker = null;
    Object.assign(st, { state: 'off', mode: '', volume: null, muted: null, error: '' });
    return lgSync();
  }
  function status() {
    const c = cfg();
    return {
      enabled: !!c.enabled,
      speaker: c.speaker ? pub(c.speaker) : null, // null: found automatically
      using: c.enabled && speaker ? pub(speaker) : null,
      position: c.position,
      hideLg: !!c.hideLg,
      lgBar: !lg.supported() ? 'unsupported' : lg.hidden() ? 'hidden' : 'shown', // LG's own volume bar
      state: st.state,
      mode: st.mode,
      volume: st.volume,
      muted: st.muted,
      hdmi: hdmi.state(), // the soundbar's reports over HDMI: off, starting, listening, unsupported (no CEC line), stopped
      error: st.error,
    };
  }
  function set(b) {
    const n = cfg();
    if (typeof b.enabled === 'boolean') n.enabled = b.enabled;
    if (typeof b.speaker === 'string') {
      if (!b.speaker) n.speaker = null;
      else if (found.has(b.speaker)) n.speaker = found.get(b.speaker);
      else return { error: 'unknown speaker: search again' };
    }
    if (POSITIONS.indexOf(b.position) >= 0) n.position = b.position;
    if (typeof b.hideLg === 'boolean') n.hideLg = b.hideLg;
    const was = cfg();
    save(n);
    // only switching on or off and another speaker start again; the place and LG's bar keep the subscription (a change of the
    // volume while it subscribes again would not show)
    if (!!was.enabled !== !!n.enabled || (was.speaker && was.speaker.id) !== (n.speaker && n.speaker.id)) sync();
    else lgPlan();
    return status();
  }

  async function handle(req, res, u, body) {
    if (u === '/api/sonos/status') return web.json(res, status());
    if (u === '/api/sonos/wait' && req.method === 'GET') return waitHere(req, res);
    if (req.method !== 'POST') return web.json(res, { error: 'POST expected' }, 405);
    const b = await body(req);
    if (u === '/api/sonos/find') return web.json(res, { speakers: (await find()).map(pub) });
    if (u === '/api/sonos/set') {
      const r = set(b);
      return web.json(res, r, r.error ? 400 : 200);
    }
    web.notFound(res);
  }

  return {
    name: 'sonos',
    prefix: '/api/sonos/',
    handle,
    start: sync,
    sync,
    status,
    set,
    find,
    lgSync,
    eventPort: () => srvPort, // the port its events arrive on while it is on (TV health names it)
    stop,
  };
}

// the add-on is off, paused or did not start (addons.js): LG's volume bar, hidden by an earlier run, is given back
const tidy = (ctx, o) => require('./lgvolume').create(ctx, o).show();

module.exports = { create, tidy, parseEvent, parseDescription, macOf, arpFor, READ_ONLY, POSITIONS };
