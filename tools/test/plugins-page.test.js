// The manager's Plugins screens (manager/src/js/plugins.js) in the built page, with a small stand-in for the document and for the
// service: the list, installing with its confirm and the wait for it, automatic updates behind their confirm, adding a source.
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');
const { ok, run, root, sleep } = require('./lib');

function element() {
  const e = {
    style: {},
    value: '',
    textContent: '',
    className: '',
    children: [],
    classList: { toggle() {}, add() {}, remove() {} },
    offsetTop: 0,
    offsetHeight: 0,
    clientHeight: 0,
    scrollHeight: 0,
    parts: {},
    set innerHTML(h) {
      // one child per row or separator, as draw() writes them
      this.children = (String(h).match(/<div class="(row|sep)/g) || []).map(element);
    },
    get innerHTML() {
      return '';
    },
    querySelector(s) {
      return this.parts[s] || (this.parts[s] = element());
    },
    appendChild() {},
    setAttribute() {},
    getAttribute: () => null,
    focus() {},
    blur() {},
    getContext: () => ({ fillRect() {} }),
  };
  return e;
}

run(async () => {
  const html = fs.readFileSync(path.join(root, 'manager', 'app', 'index.html'), 'utf8');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];

  // the stand-in service
  const calls = [];
  let sources = [],
    installed = false,
    down = '',
    offer = false,
    working = null;
  const status = () => ({
    sources,
    items: sources.length
      ? [
          {
            type: 'program',
            id: 'demo',
            name: 'Demo',
            version: '0.4.2',
            installed: installed ? '0.4.1' : '',
            update: installed,
            source: 's-1',
            sourceName: 'Example',
            permissions: [],
            description: 'A demo',
          },
        ].concat(
          offer
            ? [
                {
                  type: 'addon',
                  id: 'bell',
                  name: 'Doorbell',
                  version: '1.0.0',
                  installed: '',
                  source: 's-1',
                  sourceName: 'Example',
                  permissions: ['net.fetch', 'net.local', 'notify', 'luna'],
                  local: [8080],
                  luna: ['luna://com.webos.audio/getVolume'],
                  description: 'Who is at the door',
                },
              ]
            : []
        )
      : [],
    working,
    last: { ok: true, error: '' },
    catalogError: '',
  });
  const answer = (p, body) => {
    if (p === '/api/addons') return { addons: [], paused: false };
    if (p === '/api/sources/add') {
      sources = [{ key: 's-1', name: 'Example', host: 'example.com', tokenHint: '', auto: false, error: '' }];
      return { ok: true };
    }
    if (p === '/api/sources/install') {
      installed = true;
      return { started: true };
    }
    if (p === '/api/sources/auto') {
      sources[0].auto = body.on;
      return { ok: true };
    }
    if (p.indexOf('/api/sources') === 0) return status();
    return {};
  };
  function XHR() {
    this.open = (m, u) => (this.url = u.replace('http://127.0.0.1:8765', ''));
    this.setRequestHeader = () => {};
    this.send = data => {
      const body = data ? JSON.parse(data) : undefined;
      calls.push([this.url, body]);
      setTimeout(() => {
        this.responseText = JSON.stringify(answer(this.url, body));
        this.onload();
      }, 1);
    };
  }
  const els = {};
  const document = {
    hidden: false,
    activeElement: null,
    documentElement: element(),
    body: element(),
    getElementById: i => els[i] || (els[i] = element()),
    createElement: element,
    createTextNode: element,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const window = { close() {}, addEventListener() {} };
  const page = vm.createContext({
    document,
    window,
    XMLHttpRequest: XHR,
    navigator: { language: 'en' },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Promise,
    console,
    qrcode: () => ({ addData() {}, make() {}, getModuleCount: () => 21, isDark: () => false }),
    PalmServiceBridge: function () {
      this.call = () => {};
    },
  });
  // without the page's own first read of the TV's status (status.js): the main screen is not under test
  vm.runInContext(script.replace(/\nload\(\);\nwantView\(\);/, ''), page);
  vm.runInContext('st = { options: {}, frontend: {}, service: {} };', page);

  const js = s => vm.runInContext(s, page);
  const labels = () => js('rows.filter(function (r) { return !r.sep; }).map(function (r) { return r.label + "|" + (r.sub || ""); })');
  const press = async label => {
    const i = js('rows.map(function (r) { return r.label; })').indexOf(label);
    if (i < 0) throw new Error('no row ' + label + ' in ' + labels().join(' / '));
    js('idx = ' + i + '; act()');
    await sleep(30);
  };
  const has = re => labels().some(l => re.test(l));

  js('openAddons()');
  await sleep(30);
  ok(js('view') === 'addons' && has(/^No plugins on this TV/) && has(/^Add a source/), 'Plugins with nothing yet');

  await press('Add a source\u2026');
  ok(js('view') === 'confirm-source' && /as root/.test(els.sub.textContent), 'the first source asks, and says it runs as root');
  await press('Yes, add a source');
  ok(has(/^With your phone/) && has(/^Type the address/), 'then: the phone or the remote');
  await press('Type the address');
  els.srcin.value = 'https://example.com/addons';
  js('build(); draw()');
  await press('Add');
  await sleep(30);
  ok(js('view') === 'addons' && calls.some(c => c[0] === '/api/sources/add' && c[1].code === 'https://example.com/addons'), 'added');
  ok(has(/^Demo\|Install \u00b7 0\.4\.2 \u00b7 Example/) && has(/^Example\|Source \u00b7 Automatic updates: Off/), 'listed');

  await press('Demo');
  ok(js('view') === 'confirm-addon' && /Source: Example/.test(els.sub.textContent), 'installing asks and names the source');
  working = null;
  await press('Yes, install Demo');
  await sleep(1700);
  ok(
    calls.some(c => c[0] === '/api/sources/install' && c[1].source === 's-1' && c[1].type === 'program'),
    'the install is asked for with its source'
  );
  ok(has(/^Demo\|0\.4\.1, update to 0\.4\.2 \u00b7 Example/), 'installed, with its update: ' + labels().join(' / '));
  await press('Demo');
  ok(js('view') === 'program' && has(/^Update to 0\.4\.2/) && has(/^Remove/), "the program's screen");
  js('pop()');

  await press('Example');
  await press('Automatic updates');
  ok(js('view') === 'confirm-auto' && /without asking/.test(els.sub.textContent), 'switching automatic updates on asks');
  ok(!calls.some(c => c[0] === '/api/sources/auto'), 'and nothing is switched before the yes');
  await press('Yes, update automatically');
  ok(sources[0].auto === true && js('view') === 'source', 'on');
  await press('Automatic updates');
  ok(sources[0].auto === false, 'off again without a question');

  // what a person needs before saying yes stands whole left of the list, in plain words
  js('pop()');
  offer = true;
  js('openAddons()');
  await sleep(30);
  await press('Doorbell');
  const asked = els.sub.textContent;
  ok(
    [
      'as root',
      'Doorbell 1.0.0',
      'Source: Example',
      'talk to other computers, on your network and on the internet',
      'talk to programs on this TV (port 8080)',
      'show notifications',
      'use LG\u2019s system functions, which can read or change things on this TV',
    ].every(x => asked.indexOf(x) >= 0) && !/luna:/.test(asked),
    'the question before an install says in full what it may do: ' + asked
  );
  ok(has(/^Yes, install Doorbell\|$/), 'and the yes row has nothing to cut off');
  js('pop()');

  down = 'the server did not answer';
  sources[0].error = down;
  js('openAddons()');
  await sleep(30);
  ok(has(/^Example\|Source \u00b7 the server did not answer/), 'a source that did not answer says so in its row: ' + labels().join(' / '));
  await press('Example');
  ok(
    els.sub.textContent.indexOf(down) >= 0 && js('rows[idx].label') === 'Automatic updates',
    'its screen says why, focus on a row that does something'
  );

  js('ad.installed = [{ id: "plex", name: "Plex", bundled: true, permissions: [], status: "on" }]; ad.sel = "plex"; pluginOpen("addon")');
  ok(/anything CleanYourTV itself can do/.test(els.sub.textContent), 'a bundled add-on is not said to do less than it can');
});
