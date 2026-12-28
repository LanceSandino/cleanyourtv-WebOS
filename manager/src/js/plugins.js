/* Plugins (More > Plugins): the add-ons and programs on the TV, what the project's catalog and the owner's sources offer
   (helper/addons.js, helper/sources.js), and the sources. ad is in core.js; the internal names keep "add-on". */
var PLUGIN_VIEWS = {
    addons: 1,
    addon: 1,
    program: 1,
    'confirm-addon': 1,
    source: 1,
    addsource: 1,
    'confirm-source': 1,
    'confirm-auto': 1,
    srcaddr: 1,
  },
  pluginT = 0;
function pluginRead() {
  return Promise.all([api('/api/addons'), api('/api/sources')]).then(function (r) {
    ad.installed = (r[0] && r[0].addons) || [];
    ad.paused = !!(r[0] && r[0].paused);
    pluginStatus(r[1]);
  });
}
function pluginStatus(s) {
  ad.items = (s && s.items) || [];
  ad.sources = (s && s.sources) || [];
  ad.working = (s && s.working) || null;
  ad.last = (s && s.last) || null;
  ad.error = (s && s.catalogError) || '';
}
function pluginRedraw() {
  if (!PLUGIN_VIEWS[view]) return;
  if ((view === 'addon' && !addonSel()) || (view === 'program' && !itemOf('program', ad.sel)) || (view === 'source' && !sourceSel())) pop();
  build();
  if (idx >= rows.length) idx = 0;
  draw();
}
function pluginLoad() {
  return pluginRead().then(pluginRedraw, function () {
    banner('The service did not answer', 'err');
  });
}
/* the screen opens with what the service knows; the sources and the catalog are then read again */
function openAddons() {
  pluginRead().then(
    function () {
      pluginOpen('addons');
      api('/api/sources/check', {}, 90000).then(pluginLoad, function () {});
    },
    function () {
      banner('The service did not answer', 'err');
    }
  );
}
/* what an add-on may do, in plain words, from its permissions (helper/addons.js PERMISSIONS): one line each, shown in full left of
   the list. LG's calls are not named: the service's names say nothing to a person, and one of them can reach far */
function addonCan(e) {
  var p = e.permissions || [],
    local = e.local || [],
    out = [];
  if (p.indexOf('net.fetch') >= 0) out.push('talk to other computers, on your network and on the internet');
  if (p.indexOf('net.local') >= 0)
    out.push(local.length ? 'talk to programs on this TV (port ' + local.join(', ') + ')' : 'talk to programs on this TV');
  if (p.indexOf('notify') >= 0) out.push('show notifications');
  if (p.indexOf('luna') >= 0) out.push('use LG\u2019s system functions, which can read or change things on this TV');
  return out.length ? out : ['nothing beyond its own settings and folder'];
}
function mayDo(list) {
  return ['', tr('What it may do:')].concat(
    list.map(function (x) {
      return '\u2022 ' + tr(x);
    })
  );
}
function addonSel() {
  for (var i = 0; i < ad.installed.length; i++) if (ad.installed[i].id === ad.sel) return ad.installed[i];
  return null;
}
/* the offered or installed item of a type with this id that is the TV's own (not the same id elsewhere) */
function itemOf(type, id) {
  for (var i = 0; i < ad.items.length; i++) {
    var e = ad.items[i];
    if (e.type === type && e.id === id && e.installed) return e;
  }
  return null;
}
function sourceSel() {
  for (var i = 0; i < ad.sources.length; i++) if (ad.sources[i].key === ad.src) return ad.sources[i];
  return null;
}
function versionText(e) {
  return e.installed + (e.update ? ', update to ' + e.version : '');
}
/* an install or a removal goes on in the service: asked every second and a half until it is over */
function pluginWait(done) {
  clearTimeout(pluginT);
  pluginT = setTimeout(function () {
    api('/api/sources').then(
      function (s) {
        pluginStatus(s);
        if (s.working) {
          banner(s.working.step, 'work');
          return pluginWait(done);
        }
        if (s.last && s.last.error) banner(s.last.error, 'err');
        else banner(s.last && s.last.restartNeeded ? done + ' \u00B7 restart the TV to apply it' : done, 'ok');
        pluginLoad();
      },
      function () {
        banner('The service did not answer', 'err');
      }
    );
  }, 1500);
}
function pluginStart(path, body, done) {
  banner('Working\u2026', 'work');
  api(path, body).then(
    function (r) {
      if (r.error) return banner(r.error, 'err');
      pluginWait(done);
    },
    function () {
      banner('The service did not answer', 'err');
    }
  );
}
function addonDo(path, body, done) {
  banner('Working\u2026', 'work');
  api(path, body, 120000).then(
    function (r) {
      if (r.error) return banner(r.error, 'err');
      banner(r.restartNeeded ? done + ' \u00B7 restart the TV to apply it' : done, 'ok');
      pluginLoad();
    },
    function () {
      banner('The service did not answer', 'err');
    }
  );
}
function pluginOffer(e) {
  ad.offer = e;
  push('confirm-addon');
}
/* a row's full text for the left of the list: a row itself cuts what is long */
function full(t, parts) {
  return { t: t, d: parts.filter(Boolean).map(tr).join(' \u00B7 ') };
}
function noRow(label, sub) {
  return { label: label, sub: sub, info: sub ? full(label, [sub]) : null, dim: true, fn: function () {} };
}
/* a screen opens on the first row that does something; a removal is never under the first OK */
function pluginFocus() {
  for (var i = 0; i < rows.length; i++)
    if (!rows[i].sep && !rows[i].dim && rows[i].label !== 'Remove') {
      idx = i;
      return draw();
    }
}
function pluginOpen(v) {
  push(v);
  pluginFocus();
}
function pluginList() {
  if (ad.paused) rows.push(noRow('Add-ons are paused', 'the file DISABLE-ADDONS is present; remove it and restart'));
  var n = 0;
  ad.installed.forEach(function (a) {
    var e = itemOf('addon', a.id),
      line =
        (a.status === 'running' ? 'on' : a.status === 'off' ? 'off' : a.status === 'failed' ? 'failed' : a.status) +
        (a.version ? ' \u00B7 ' + versionText(e || { installed: a.version }) : '') +
        (a.bundled ? ' \u00B7 ships with CleanYourTV' : e ? ' \u00B7 ' + e.sourceName : '');
    n++;
    rows.push({
      label: a.name,
      sub: line,
      info: full(a.name, [line, a.description]),
      fn: function () {
        ad.sel = a.id;
        pluginOpen('addon');
      },
    });
  });
  ad.items.forEach(function (e) {
    if (e.type !== 'program' || !e.installed) return;
    n++;
    rows.push({
      label: e.name,
      sub: versionText(e) + (e.sourceName ? ' \u00B7 ' + e.sourceName : ''),
      info: full(e.name, [versionText(e), e.sourceName, e.description]),
      fn: function () {
        ad.sel = e.id;
        pluginOpen('program');
      },
    });
  });
  if (!n) rows.push(noRow('No plugins on this TV'));
  var offer = ad.items.filter(function (e) {
    return !e.installed && !e.bundled && !e.taken;
  });
  if (offer.length) rows.push({ sep: true });
  offer.forEach(function (e) {
    var line = (e.failed ? 'did not work last time' : 'Install') + ' \u00B7 ' + e.version + ' \u00B7 ' + e.sourceName;
    rows.push({
      label: e.name,
      sub: line,
      info: full(e.name, [line, e.description]),
      fn: function () {
        pluginOffer(e);
      },
    });
  });
  if (ad.error) rows.push(noRow('The catalog could not be read', ad.error));
  rows.push({ sep: true });
  ad.sources.forEach(function (s) {
    var auto = 'Automatic updates: ' + onoff(s.auto);
    rows.push({
      label: s.name,
      sub: 'Source \u00B7 ' + (s.error || auto),
      info: full(s.name, [s.host, auto, s.error]),
      fn: function () {
        ad.src = s.key;
        pluginOpen('source');
      },
    });
  });
  if (ad.sources.length)
    rows.push({
      label: 'Check now',
      sub: 'read every source again',
      fn: function () {
        banner('Working\u2026', 'work');
        api('/api/sources/check', {}, 90000).then(
          function () {
            banner('Checked', 'ok');
            pluginLoad();
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
  rows.push({
    label: 'Add a source\u2026',
    sub: 'more add-ons and programs, from people you trust',
    fn: function () {
      push(ad.sources.length ? 'addsource' : 'confirm-source');
    },
  });
}
/* the screens of Plugins; true when this view is one of them (build() in menu.js) */
function pluginRows() {
  if (!PLUGIN_VIEWS[view]) return false;
  if (view === 'confirm-addon') {
    var o1 = ad.offer || {};
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: (o1.update ? 'Yes, update ' : 'Yes, install ') + (o1.name || ''),
      fn: function () {
        pop();
        pluginStart(
          '/api/sources/install',
          { type: o1.type, id: o1.id, source: o1.source },
          o1.name + (o1.update ? ' updated' : ' installed')
        );
      },
    });
    return true;
  }
  if (view === 'confirm-source' || view === 'confirm-auto') {
    var adding = view === 'confirm-source';
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: adding ? 'Yes, add a source' : 'Yes, update automatically',
      sub: adding ? 'only of people you trust' : 'new versions are installed without asking',
      fn: function () {
        pop();
        if (adding) return push('addsource');
        addonDo('/api/sources/auto', { key: ad.src, on: true }, 'Automatic updates on');
      },
    });
    return true;
  }
  if (view === 'addsource') {
    rows.push({ label: 'With your phone', sub: 'paste its address or setup code', fn: openSourcePair });
    rows.push({ label: 'Type the address', sub: 'https://\u2026', fn: openSourceAddress });
  } else if (view === 'srcaddr') {
    var v = $('srcin').value;
    rows.push({
      label: 'Address',
      sub: v || 'press OK to type it',
      fn: function () {
        $('srcin').focus();
      },
    });
    rows.push({ label: 'Add', dim: !v, fn: sourceTyped });
  } else if (view === 'source') {
    var s = sourceSel() || {};
    rows.push({
      label: 'Automatic updates',
      sub: onoff(s.auto),
      fn: function () {
        if (!s.auto) return push('confirm-auto');
        addonDo('/api/sources/auto', { key: s.key, on: false }, 'Automatic updates off');
      },
    });
    rows.push({
      label: 'Remove',
      sub: 'what it installed stays, and is no longer updated',
      fn: function () {
        pop();
        addonDo('/api/sources/remove', { key: s.key }, s.name + ' removed');
      },
    });
  } else if (view === 'program') {
    var p = itemOf('program', ad.sel) || {};
    if (p.update)
      rows.push({
        label: 'Update to ' + p.version,
        sub: p.busy ? 'it was in use at the last try' : p.failed ? 'did not work last time' : '',
        fn: function () {
          pluginOffer(p);
        },
      });
    rows.push({
      label: 'Remove',
      sub: 'takes the program off, keeps its data',
      fn: function () {
        pluginStart('/api/sources/uninstall', { type: 'program', id: p.id }, p.name + ' removed');
      },
    });
  } else if (view === 'addon') {
    var a1 = addonSel() || {},
      u = itemOf('addon', a1.id);
    if (u && u.update)
      rows.push({
        label: 'Update to ' + u.version,
        sub: u.failed ? 'did not work last time' : u.sourceName,
        fn: function () {
          pluginOffer(u);
        },
      });
    rows.push({
      label: a1.enabled ? 'Switch off' : 'Switch on',
      sub: a1.enabled ? 'on' : 'off',
      fn: function () {
        addonDo('/api/addons/' + a1.id + '/enable', { enabled: !a1.enabled }, a1.name + (a1.enabled ? ' off' : ' on'));
      },
    });
    if (!a1.bundled)
      rows.push({
        label: 'Remove',
        sub: 'deletes the add-on, keeps its data',
        fn: function () {
          addonDo('/api/addons/remove', { id: a1.id }, a1.name + ' removed');
        },
      });
  } else pluginList();
  rows.push({ sep: true });
  rows.push({ label: 'Back', fn: pop });
  return true;
}
/* the lines about the add-on, program or source that is open, or about what is asked: under the screen's own line, in full */
function pluginAbout() {
  var lines = [];
  if (view === 'confirm-addon') {
    var o = ad.offer || {};
    lines = ['', (o.name || '') + ' ' + (o.version || ''), tr('Source') + ': ' + (o.sourceName || '')];
    lines = lines.concat(mayDo(o.type === 'addon' ? addonCan(o) : ['anything: a program has full control of this TV']));
  } else if (view === 'addon') {
    var a = addonSel() || {},
      u = itemOf('addon', a.id);
    lines = ['', (a.name || '') + ' ' + (a.version || ''), a.description || ''];
    /* a bundled one gets the whole service (helper/addons.js), whatever its list says */
    var can = a.bundled
      ? ['anything CleanYourTV itself can do: it is part of it']
      : addonCan({ permissions: a.permissions, local: a.local || (u && u.local) });
    if (a.status !== 'failed') lines = lines.concat(mayDo(can));
    if (a.error) lines = lines.concat(['', tr(a.status === 'failed' ? 'It did not start:' : 'Note:'), tr(a.error)]);
  } else if (view === 'program') {
    var p = itemOf('program', ad.sel) || {};
    lines = ['', p.name || '', tr(versionText(p)), p.description || ''];
  } else if (view === 'source') {
    var s = sourceSel() || {};
    lines = ['', s.name || '', (s.host || '') + (s.tokenHint ? ' \u00B7 ' + s.tokenHint : '')];
    if (s.error) lines = lines.concat(['', tr(s.error)]);
  }
  return lines;
}
/* the text above the list (draw() in list.js); false when this view is not one of Plugins' */
function pluginSub() {
  var text = {
    addons: 'Plugins: add-ons and programs installed on their own',
    addon: 'Add-on',
    program: 'Program',
    source: 'Source',
    addsource: 'Add a source',
    'confirm-addon': 'What is installed here is code that runs as root on this TV. Every file is checked against what its source lists.',
    'confirm-source':
      'What is installed from a source runs with full control of the TV (as root), so add only sources of people you trust.',
    'confirm-auto':
      'What is installed from a source runs with full control of the TV (as root). Automatic updates install new versions from there without asking.',
    srcaddr: 'Type the address of the source, starting with https://. A setup code is easier to paste with your phone.',
  }[view];
  if (!text) return false;
  $('sub').textContent = [tr(text)].concat(pluginAbout()).join('\n');
  $('sub').style.whiteSpace = 'pre-line';
  /* draw() ends here for these screens, so the focused row's full text is put under it here */
  var inf = rows[idx] && rows[idx].info;
  if (inf) {
    var head = document.createElement('b');
    head.textContent = inf.t;
    $('info').appendChild(head);
    $('info').appendChild(document.createTextNode(inf.d));
  }
  return true;
}

/* ---- adding a source: typed on the TV, or pasted on the phone page (POST /api/sources/pair) ---- */
function openSourceAddress() {
  $('srcin').value = 'https://';
  push('srcaddr');
}
function sourceAdded() {
  banner('Source added', 'ok');
  view = 'addsource';
  pop();
  pluginLoad().then(function () {
    api('/api/sources/check', {}, 90000).then(pluginLoad, function () {});
  });
}
function sourceTyped() {
  banner('Checking the source\u2026', 'work');
  api('/api/sources/add', { code: $('srcin').value }, 60000).then(
    function (r) {
      if (r.error) return banner(r.error, 'err');
      $('srcin').blur();
      pop();
      sourceAdded();
    },
    function () {
      banner('The service did not answer', 'err');
    }
  );
}
/* keys while the address screen is up (as zipKey); true when the key was used here */
function srcKey(e) {
  var inp = $('srcin'),
    k = e.keyCode;
  if (document.activeElement !== inp) return false;
  if (k === 13 || k === 461 || k === 27) {
    inp.blur();
    if (k === 13) sourceTyped();
    e.preventDefault();
    return true;
  }
  if (k === 38 || k === 40) {
    inp.blur();
    return false;
  }
  setTimeout(function () {
    build();
    draw();
  }, 0);
  return true;
}
function openSourcePair() {
  shareMode = 'source';
  push('share');
  $('share').style.display = 'block';
  $('shareurl').textContent = '';
  $('qrbox').style.visibility = 'hidden';
  $('share').querySelector('h2').textContent = tr('Add a source');
  $('share').querySelector('ol').innerHTML = tr(
    '<li>Phone on the <b>same Wi-Fi</b> as the TV.</li><li>Scan the code with the camera.</li><li>Paste the address or the <b>setup code</b> of the source and tap <b>Add</b>.</li>'
  );
  $('sharemsg').textContent = tr('Preparing\u2026');
  var since = Date.now();
  api('/api/sources/pair', {}).then(
    function (r) {
      if (view !== 'share' || shareMode !== 'source') return;
      if (r.error) {
        pairFailed(r.error);
        return;
      }
      drawQr(r.qr);
      $('qrbox').style.visibility = 'visible';
      $('shareurl').textContent = tr(r.url + '   code ' + r.code);
      $('sharemsg').textContent = tr(
        'The page is open for ten minutes while this screen is. It is not encrypted: what you paste travels over your Wi-Fi.'
      );
      watchSourceAdd(since);
    },
    function () {
      pairFailed('The service did not answer');
    }
  );
}
/* no code to scan: the steps go, and the message says the other way */
function pairFailed(why) {
  $('share').querySelector('ol').innerHTML = '';
  var said = tr(why);
  $('sharemsg').textContent = said.charAt(0).toUpperCase() + said.slice(1) + '. ' + tr('Press Back, then choose Type the address.');
}
function watchSourceAdd(since) {
  setTimeout(function () {
    if (view !== 'share' || shareMode !== 'source') return;
    api('/api/sources').then(
      function (s) {
        if (view !== 'share' || shareMode !== 'source') return;
        if (!(s && s.addedAt >= since)) return watchSourceAdd(since);
        closeShare();
        sourceAdded();
      },
      function () {
        watchSourceAdd(since);
      }
    );
  }, 2000);
}
