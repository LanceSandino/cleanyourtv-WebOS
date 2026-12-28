function build() {
  rows = [];
  if (view === 'share') {
    rows.push({ label: 'Close', fn: closeShare });
    return;
  }
  if (view === 'keys') {
    rows = kRows;
    return;
  }
  if (view === 'notifyhow' || view === 'voicehow') {
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'sonos' || view === 'sonospick') {
    sonosRows();
    return;
  }
  if (HEALTH_VIEWS[view]) {
    healthRows();
    return;
  }
  if (view === 'channel') {
    var cc = (st && st.channel) || '',
      db = ((tst && tst.builds) || [])[0];
    rows.push({
      label: 'Stable releases',
      sub: (cc ? '' : 'selected \u00B7 ') + 'a release a day at most',
      fn: function () {
        setChannel('');
      },
    });
    rows.push({
      label: 'Dev builds',
      sub:
        (cc ? 'selected \u00B7 ' : '') +
        (db
          ? 'every change' +
            (db.build ? ' \u00B7 build ' + db.build : '') +
            (db.published ? ' \u00B7 ' + String(db.published).slice(0, 10) : '')
          : tst && tst.error
            ? String(tst.error)
            : 'every change \u00B7 none published right now'),
      fn: function () {
        setChannel('dev');
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'models') {
    var cur = ((vo || {}).llm || {}).model;
    mdl.forEach(function (x) {
      rows.push({
        label: x.name,
        sub: x.id + (x.price != null ? ' \u00B7 $' + x.price + ' per million words in' : '') + (x.id === cur ? ' \u00B7 selected' : ''),
        fn: function () {
          pickModel(x.id);
        },
      });
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'agents') {
    var ca = ((vo || {}).ha || {}).agent || '';
    rows.push({
      label: 'Default agent',
      sub: 'Home Assistant\u2019s own' + (ca ? '' : ' \u00B7 selected'),
      fn: function () {
        pickAgent('');
      },
    });
    agl.forEach(function (x) {
      rows.push({
        label: x.name,
        sub: x.id + (x.id === ca ? ' \u00B7 selected' : ''),
        fn: function () {
          pickAgent(x.id);
        },
      });
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'voice') {
    var v = vo || {},
      wk = v.job && v.job.state === 'working';
    var vk = (st.keys && st.keys.voice) || '',
      lm = v.llm || {};
    var ha = v.ha || {},
      haOk = !!ha.configured,
      HR = { 'ha-first': 'Home Assistant first, then the AI', 'ha-only': 'Home Assistant only', 'ai-only': 'The AI only' };
    if (!v.installed) {
      rows.push({
        label: 'Install voice',
        sub: wk ? 'installing…' : 'downloads about 80 MB',
        dim: wk,
        fn: function () {
          if (wk) return;
          api('/api/voice/install', {}).then(
            function (x) {
              vo = x;
              build();
              draw();
              voiceRefresh();
            },
            function () {
              banner('The service did not answer', 'err');
            }
          );
        },
      });
    } else {
      rows.push({
        label: 'Listen on the voice button',
        sub: vk ? onoff(v.enabled) : 'learn a button first',
        dim: !vk,
        fn: function () {
          if (!vk) return;
          api('/api/voice/set', { enabled: !v.enabled })
            .then(function (x) {
              vo = x;
              return api('/api/manager/status');
            })
            .then(
              function (s2) {
                st = s2;
                build();
                draw();
              },
              function () {
                banner('The service did not answer', 'err');
              }
            );
        },
      });
      rows.push({
        label: 'Learn the voice button',
        sub: vk ? 'now: ' + vk : 'not learned',
        fn: function () {
          openKeys('voice');
        },
      });
      rows.push({
        label: 'Try it now',
        sub: v.listening ? 'listening…' : 'speak when the card appears',
        dim: v.listening,
        fn: function () {
          if (v.listening) return;
          api('/api/voice/listen', {}).then(
            function (x) {
              if (x.error) banner(x.error, 'err');
              else banner('Speak now…', 'work');
              voiceRefresh();
            },
            function () {
              banner('The service did not answer', 'err');
            }
          );
        },
      });
      rows.push({
        label: 'Switch off LG\u2019s voice assistant',
        sub: onoff(v.suppressLg) + (v.suppressLg && v.enabled && !v.lgPaused ? ' \u00B7 not paused yet' : ''),
        fn: function () {
          api('/api/voice/set', { suppressLg: !v.suppressLg }).then(
            function (x) {
              vo = x;
              build();
              draw();
            },
            function () {
              banner('The service did not answer', 'err');
            }
          );
        },
      });
    }
    rows.push({ sep: true });
    rows.push({
      label: 'Home Assistant (Assist)',
      sub: haOk
        ? ha.url.replace(/^https?:\/\//, '').replace(/\/.*/, '') + ' \u00B7 ' + HR[ha.route]
        : 'not set \u00B7 More > Home Assistant',
      fn: function () {
        if (!haOk) {
          openHa();
          return;
        }
        haTest();
      },
    });
    rows.push({
      label: 'Which answers first',
      sub: HR[ha.route || 'ha-first'],
      fn: function () {
        var o = ['ha-first', 'ha-only', 'ai-only'],
          n = o[(o.indexOf(ha.route || 'ha-first') + 1) % 3];
        api('/api/voice/set', { ha: { route: n } }).then(
          function (x) {
            if (x.error) {
              banner(x.error, 'err');
              return;
            }
            vo = x;
            build();
            draw();
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    rows.push({
      label: 'Assist agent',
      sub: haOk ? ha.agent || 'default' : 'set up Home Assistant first',
      dim: !haOk,
      fn: function () {
        if (haOk) openAgents();
      },
    });
    rows.push({
      label: 'AI chat (OpenRouter)',
      sub: lm.hasKey ? onoff(lm.enabled) + ' \u00B7 ' + lm.model : 'no key set',
      fn: function () {
        if (!lm.hasKey) {
          openPair();
          return;
        }
        api('/api/voice/set', { llm: { enabled: !lm.enabled } }).then(
          function (x) {
            if (x.error) {
              banner(x.error, 'err');
              return;
            }
            vo = x;
            build();
            draw();
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    rows.push({ label: 'Model', sub: lm.model || 'openrouter/auto', fn: openModels });
    rows.push({
      label: 'Send the text to',
      sub: v.url ? v.url.replace(/^(https?:\/\/[^\/]+).*/, '$1') : 'not set · shows a card only',
      fn: function () {
        kText =
          'Set the address of your server (from a shell on the TV):\n\ncurl -X POST localhost:8765/api/voice/set -d \'{"url":"http://server:port/path","token":"optional secret"}\'\n\nThe TV sends: POST, JSON {"text":"..."}, with "Authorization: Bearer <token>" when a token is set. If your server answers with JSON {"text":"..."} (or plain text), the answer is shown as a card. Only the recognised text is sent, never audio.';
        push('voicehow');
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Set up from your phone', sub: 'key, model, server', fn: openPair });
    rows.push({
      label: 'Set up with commands',
      sub: 'for scripts and ssh',
      fn: function () {
        kText = aiHelp();
        push('voicehow');
      },
    });
    rows.push({
      label: 'Forget the conversation',
      fn: function () {
        api('/api/voice/forget', {}).then(
          function () {
            banner('Conversation cleared', 'ok');
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    if (v.installed) {
      rows.push({ sep: true });
      rows.push({
        label: 'Remove voice',
        sub: 'deletes the ' + Math.round((v.bytes || 0) / 1048576) + ' MB download',
        fn: function () {
          api('/api/voice/uninstall', {})
            .then(function (x) {
              vo = x;
              return api('/api/manager/status');
            })
            .then(
              function (s2) {
                st = s2;
                banner('Voice removed', 'ok');
                build();
                draw();
              },
              function () {
                banner('The service did not answer', 'err');
              }
            );
        },
      });
    }
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'notifyapi') {
    rows.push({
      label: 'Accept notifications from the network',
      sub: onoff(napi && napi.enabled),
      fn: function () {
        api('/api/manager/notify-api', { enabled: !(napi && napi.enabled) }).then(
          function (n) {
            napi = n;
            api('/api/manager/status').then(function (s2) {
              st = s2;
              build();
              draw();
            });
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    if (napi && napi.enabled) {
      rows.push({
        label: 'How to send',
        sub: 'address, token, example',
        fn: function () {
          kText =
            'Send a POST request:\nhttp://' +
            napi.ip +
            ':' +
            napi.port +
            '/notify\n\nHeader:\nAuthorization: Bearer ' +
            napi.token +
            '\n\nBody (JSON):\n{"title":"Front door","text":"Someone is at the door","image":"http://…/snapshot.jpg","seconds":15}';
          push('notifyhow');
        },
      });
      rows.push({ label: 'Show as QR code', sub: 'scan with a phone to copy the address and token', fn: openNotifyQr });
      rows.push({
        label: 'New token',
        sub: 'the old one stops working',
        fn: function () {
          api('/api/manager/notify-api', { regenerate: true }).then(function (n) {
            napi = n;
            banner('New token created. Open \u201CHow to send\u201D to see it.', 'ok');
            build();
            draw();
          });
        },
      });
    }
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (offline) {
    // before the setup: a newer package first, then choose, set up, then the extras
    updIdx = 0;
    if (upd) {
      rows.push({ label: 'Update to ' + upd.updateTo, sub: 'recommended first · installed ' + upd.installed, fn: offlineUpdate });
      rows.push({ sep: true });
    }
    rows.push({
      label: 'Debloat LG’s ads and telemetry',
      sub: onoff(setup.debloat),
      fn: function () {
        setup.debloat = !setup.debloat;
        build();
        draw();
      },
    });
    rows.push({
      label: 'Take over the Input key',
      sub: onoff(setup.inputKey),
      fn: function () {
        setup.inputKey = !setup.inputKey;
        build();
        draw();
      },
    });
    rows.push({ sep: true });
    setupIdx = rows.length;
    rows.push({
      label: 'Set up now',
      sub: 'the screen blinks once',
      fn: function () {
        doSetup(false);
      },
    });
    if (forceOffer)
      rows.push({
        label: 'Set up anyway',
        sub: 'untested firmware; a failed start restarts the TV',
        fn: function () {
          doSetup(true);
        },
      });
    rows.push({ sep: true });
    rows.push({ label: 'Check for updates', sub: 'works without the service', fn: offlineCheck });
    rows.push({ label: 'Share log', sub: 'QR code for your phone', fn: openShare });
    rows.push({
      label: 'Fix the picture',
      sub: 'a black picture with only the sound or subtitles: restarts the media services or the TV, its logs kept first',
      fn: function () {
        push('confirm-picture');
      },
    });
    return;
  }
  if (view === 'confirm-home' || view === 'confirm-uninstall') {
    var un = view === 'confirm-uninstall',
      on = !(st.home && st.home.enabled);
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: un ? 'Yes, remove CleanYourTV' : on ? 'Yes, use CleanYourTV as Home' : 'Yes, use LG’s Home',
      sub: un ? 'settings and apps are deleted; the TV restarts' : 'the TV restarts',
      fn: function () {
        api(un ? '/api/manager/uninstall' : '/api/manager/home', un ? {} : { enabled: on }).catch(function () {});
        banner(
          un
            ? 'Removing CleanYourTV… the TV restarts in a moment and LG’s Home comes back.'
            : on
              ? 'Switching to CleanYourTV… the TV restarts in a moment.'
              : 'Switching to LG’s Home… the TV restarts in a moment.',
          'work'
        );
      },
    });
    return;
  }
  if (pluginRows()) return;
  if (view === 'livetv') {
    var lo = st.options.liveTv !== false,
      l2 = lv || {},
      gk = (st.keys && st.keys.guide) || '';
    rows.push({
      label: 'Show Live TV',
      sub: onoff(lo),
      fn: function () {
        opt({ liveTv: !lo });
      },
    });
    rows.push({
      label: 'Playlist',
      sub: l2.configured
        ? l2.channels +
          ' channels' +
          (l2.epg ? ' \u00B7 guide for ' + l2.epg + ' programmes' : '') +
          (l2.state && l2.state !== 'idle' ? ' \u00B7 ' + l2.state : '')
        : 'not set \u00B7 set up from your phone',
      fn: openLivePair,
    });
    rows.push({
      label: 'Refresh playlist and guide',
      sub: l2.error ? String(l2.error).slice(0, 70) : '',
      dim: !l2.configured,
      fn: function () {
        if (!l2.configured) return;
        banner('Refreshing\u2026', 'work');
        api('/api/live/refresh', {}).then(
          function () {
            banner('Refreshing in the background', 'ok');
            setTimeout(liveRefresh, 3000);
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    rows.push({
      label: 'Learn the Guide key',
      sub: lo ? (gk ? 'now: ' + gk : 'not learned \u00B7 LG\u2019s guide stays') : 'Live TV is off',
      dim: !lo,
      fn: function () {
        if (lo) openKeys('guide');
      },
    });
    rows.push({ sep: true });
    rows.push({
      label: 'Clear recent channels',
      fn: function () {
        api('/api/live/state', { op: 'clear' }).then(
          function () {
            banner('Recent channels cleared', 'ok');
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    rows.push({
      label: 'Remove the playlist',
      sub: l2.configured ? '' : 'nothing to remove',
      dim: !l2.configured,
      fn: function () {
        if (l2.configured) push('confirm-live-reset');
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'confirm-live-reset') {
    rows.push({
      label: 'Yes, remove the playlist',
      sub: 'the address, the channel list, the guide and your favourites are deleted',
      fn: function () {
        api('/api/live/reset', {}).then(
          function () {
            banner('Playlist removed', 'ok');
            pop();
            liveRefresh();
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    rows.push({ label: 'No, keep it', fn: pop });
    return;
  }
  if (view === 'inputkey') {
    var hk = st.inputhook || {},
      na = hk.hook && !hk.hook.attached;
    rows.push({
      label: 'Input key opens our Inputs list',
      sub: na ? 'not available on this firmware' : onoff(st.options.inputKey),
      fn: function () {
        opt({ inputKey: !st.options.inputKey });
      },
    });
    rows.push({
      label: 'Learn the Input key',
      sub: st.keys && st.keys.inputIsDefault ? 'default (' + st.keys.input + ')' : 'learned: ' + (st.keys && st.keys.input),
      fn: function () {
        openKeys('input');
      },
    });
    var pk = st.picker || {},
      pkMode = pk.mode || 'overlay',
      PKT = {
        overlay: 'over the running app, ready in the background (instant)',
        ondemand: 'over the running app, started when pressed',
        launcher: 'the launcher\u2019s Inputs list',
      };
    rows.push({
      label: 'Input key shows',
      sub:
        (pk.released ? 'LG\u2019s own list: CleanYourTV is not the Home' : PKT[pkMode]) +
        (pk.reason && !pk.released ? ' \u00B7 ' + pk.reason : ''),
      fn: function () {
        var o = ['overlay', 'ondemand', 'launcher'];
        opt({ pickerMode: o[(o.indexOf(pkMode) + 1) % 3] });
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'home') {
    rows.push({
      label: 'Use CleanYourTV as Home',
      sub: onoff(st.home && st.home.enabled) + ' \u00B7 switching restarts the TV',
      fn: function () {
        push('confirm-home');
      },
    });
    rows.push({
      label: 'Learn the Home key',
      sub: 'optional · ' + (st.keys && st.keys.home ? 'now: ' + st.keys.home : 'not learned'),
      fn: function () {
        openKeys('home');
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  /* Debloat > Check that it works: each group that is on, working or what is not in place (helper/debloatcheck.js) */
  if (view === 'debloatcheck') {
    var dc = dcheck || { groups: [] };
    if (!dc.on) rows.push({ label: 'The debloat is off', fn: null });
    dc.groups.forEach(function (g) {
      var d = DEBLOAT.filter(function (x) {
        return x.id === g.id;
      })[0];
      rows.push({ label: d ? d.label : g.id, sub: g.ok ? 'Working' : 'Not in place: ' + g.notes.join(', '), fn: null });
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  /* App updates: LG's store apps with an update (helper/appupdates.js); each one, or all, updated the way LG's store does it */
  if (view === 'appupdates') {
    var au = aup || { ok: false, apps: [], queued: [], last: [] },
      can = au.apps.filter(function (a) {
        return !a.firmware && !a.blocked;
      });
    if (!au.ok) rows.push({ label: "LG's update list could not be read", sub: au.error || '', tone: 'r', fn: null });
    else if (!au.apps.length)
      rows.push({ label: 'Every app is up to date', sub: 'LG looks for updates at every start and once a day', fn: null });
    if (can.length > 1)
      rows.push({
        label: 'Update all',
        sub: can.length + ' apps, one at a time',
        dim: !!au.updating,
        fn: function () {
          appUpdate({ all: true });
        },
      });
    au.apps.forEach(function (a) {
      var now = !!au.updating && au.updating.id === a.id,
        waiting = au.queued.indexOf(a.id) >= 0,
        off = now || waiting || a.firmware || a.blocked;
      rows.push({
        label: a.title,
        sub:
          (a.version ? a.version + ' · ' : '') +
          (now
            ? 'Updating… ' + (au.updating.step || '')
            : waiting
              ? 'Waiting for the one before'
              : a.firmware
                ? 'Needs newer TV software first (TV updates are blocked to keep root)'
                : a.blocked
                  ? 'LG does not allow this update'
                  : a.required
                    ? 'Update needed before it opens'
                    : 'Update available'),
        dim: off,
        fn: off
          ? null
          : function () {
              appUpdate({ id: a.id });
            },
      });
    });
    if (au.last.length) {
      rows.push({ sep: true });
      au.last
        .slice(-3)
        .reverse()
        .forEach(function (x) {
          rows.push({ label: x.title, sub: x.ok ? 'Updated: ' + x.why : 'Not updated: ' + x.why, tone: x.ok ? 'g' : 'r', fn: null });
        });
    }
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'debloat') {
    DEBLOAT.forEach(function (g) {
      rows.push({
        label: g.label,
        sub: (g.id === 'adapps' && !debloatOn('ads') ? 'Off with Ads' : onoff(debloatOn(g.id))) + ' \u00B7 ' + g.what,
        fn: function () {
          debloatToggle(g.id);
        },
      });
    });
    rows.push({ sep: true });
    var anyOff = DEBLOAT_MAIN().some(function (g) {
      return !debloatOn(g.id);
    });
    rows.push({ label: 'Check that it works', sub: 'looks at the TV now: stubs, daemons, ad servers, settings', fn: openDebloatCheck });
    rows.push({
      label: anyOff ? 'Switch all on' : 'Switch all off',
      fn: function () {
        opt(anyOff ? { debloat: true, debloatOff: [] } : { debloat: false, debloatOff: [] });
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'language') {
    var curL = (st && st.lang) || '';
    var tvName = 'English';
    languages().forEach(function (x) {
      if (x.code === LANG_TV) tvName = x.name;
    });
    rows.push({
      label: 'Automatic',
      sub: (curL ? '' : 'selected \u00B7 ') + 'TV language: ' + tvName,
      fn: function () {
        opt({ lang: '' });
      },
    });
    languages().forEach(function (x) {
      rows.push({
        label: x.name,
        info: { t: x.name, d: x.pct + '%' },
        sub: (curL === x.code ? 'selected \u00B7 ' : '') + x.pct + '%',
        fn: function () {
          opt({ lang: x.code });
        },
      });
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'ha') {
    var h = (vo || {}).ha || {},
      hOk = !!h.configured;
    rows.push({
      label: 'Set up from your phone',
      sub: hOk ? h.url.replace(/^https?:\/\//, '') : 'address and access token',
      fn: openHaPair,
    });
    rows.push({
      label: 'Test the connection',
      sub: hOk ? '' : 'set up Home Assistant first',
      dim: !hOk,
      fn: function () {
        if (hOk) haTest();
      },
    });
    rows.push({ label: 'Cards', sub: 'entities and cameras on Home', fn: openCards });
    rows.push({ sep: true });
    rows.push({
      label: 'Forget Home Assistant',
      sub: hOk ? 'Voice and the cards stop using it' : 'not set up',
      dim: !hOk,
      fn: function () {
        if (hOk) push('confirm-ha-forget');
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'confirm-ha-forget') {
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: 'Yes, forget Home Assistant',
      sub: 'the address and the token are removed from the TV',
      fn: function () {
        api('/api/voice/set', { ha: { clear: true } }).then(
          function (x) {
            if (x.error) {
              banner(x.error, 'err');
              return;
            }
            vo = x;
            banner('Home Assistant forgotten', 'ok');
            pop();
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    return;
  }
  /* Phone remote (helper/remote.js): pair a phone with a QR code, the phones paired (OK removes one), on or off */
  if (view === 'remote') {
    var rd = (rs && rs.devices) || [];
    rows.push({ label: 'Pair a phone', sub: 'shows a code for five minutes', fn: openRemotePair });
    /* the hub (hub/server.js on a computer that stays on): through it the TV can be woken, and the TV need not listen at all */
    if (rs && rs.helper)
      rows.push({
        label: 'Through the hub',
        sub:
          (rs.via === 'hub' ? 'On' : 'Off') +
          ' \u00B7 ' +
          rs.helper.replace(/^http:\/\//, '') +
          (rs.via === 'hub' ? ' \u00B7 ' + (rs.link === 'linked' ? 'linked' : 'connecting\u2026') : ' \u00B7 the TV listens on port 8794'),
        fn: function () {
          api('/api/remote/via', { via: rs.via === 'hub' ? 'tv' : 'hub' }).then(function (r) {
            if (r.error) return banner(r.error, 'err');
            rs = r;
            build();
            draw();
          });
        },
      });
    if (rd.length)
      rows.push({
        label: 'Phone remote',
        sub: rs.on ? 'On' : 'Off',
        fn: function () {
          api('/api/remote/on', { on: !rs.on }).then(function (r) {
            rs = r;
            build();
            draw();
          });
        },
      });
    rd.forEach(function (d) {
      rows.push({
        label: d.name,
        sub: 'paired ' + new Date(d.added).toLocaleDateString() + ' \u00B7 OK removes it',
        fn: function () {
          api('/api/remote/forget', { id: d.id }).then(function (r) {
            rs = r;
            build();
            if (idx >= rows.length) idx = rows.length - 1;
            draw();
          });
        },
      });
    });
    if (!rd.length) rows.push({ label: 'No phone is paired', sub: 'the remote stays off until one is', fn: null });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: remoteBack });
    return;
  }
  if (view === 'cards') {
    var sls = (cs && cs.slots) || [];
    if (!sls.length) rows.push({ label: 'This theme has no places for cards', sub: 'Lock Screen, Bloom and Horizon have them', fn: null });
    sls.forEach(function (sl) {
      var ty = cardTypeOf(sl);
      rows.push({
        label: sl.name,
        sub: ty ? cardTypeName(ty) : 'Empty',
        fn: function () {
          cardSlot = sl;
          push('cardtype');
        },
      });
    });
    rows.push({ sep: true });
    rows.push({
      label: 'Set up from your phone',
      sub: 'names, texts, card options',
      dim: !sls.length,
      fn: sls.length ? openCardsPair : null,
    });
    rows.push({
      label: 'Home Assistant',
      sub: cs && cs.ha ? 'set up' : 'not set up',
      fn: openHa,
    });
    rows.push({ sep: true });
    rows.push({
      label: 'Back',
      fn: function () {
        /* opened from the launcher's Customize > Cards: back to Home, where the cards show what was chosen */
        if (cardsFromHome) {
          cardsFromHome = false;
          api('/api/launch', { id: 'com.webos.app.home' }).catch(function () {});
        }
        pop();
      },
    });
    return;
  }
  if (view === 'zip') {
    var zv = $('zipin').value;
    rows.push({
      label: 'ZIP code',
      sub: zv || 'press OK to type it',
      fn: function () {
        $('zipin').focus();
      },
    });
    rows.push({ label: 'Look it up', dim: !zv, fn: zipGo });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: closeZip });
    return;
  }
  if (view === 'cardtype') {
    var curT = cardTypeOf(cardSlot) || 'none';
    rows.push({
      label: 'Empty',
      sub: curT === 'none' ? 'selected' : '',
      fn: function () {
        setCardType('none');
      },
    });
    ((cs && cs.types) || []).forEach(function (x) {
      rows.push({
        label: x.name,
        sub:
          (curT === x.type ? 'selected' : '') +
          (/^ha-/.test(x.type) && !cs.ha ? (curT === x.type ? ' \u00B7 ' : '') + 'needs Home Assistant' : ''),
        fn: function () {
          setCardType(x.type);
        },
      });
    });
    var wc = cardOf(cardSlot);
    if (curT === 'weather' && wc.type === 'weather') {
      /* the weather card's options, set here without the phone */
      rows.push({ sep: true });
      rows.push({ label: 'Place', sub: wc.place || 'not set \u00B7 type a ZIP code', fn: openZip });
      rows.push({
        label: 'Temperature',
        sub: choiceName('unit', wc.unit),
        fn: function () {
          nextCardOption('unit');
        },
      });
      rows.push({
        label: 'Show',
        sub: choiceName('show', wc.show),
        fn: function () {
          nextCardOption('show');
        },
      });
    }
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'more') {
    rows.push({ label: 'Home Assistant', sub: st.voice && st.voice.ha ? 'set up' : 'not set up', fn: openHa });
    rows.push({
      label: 'Voice',
      sub: st.voice ? (st.voice.installed ? onoff(st.voice.enabled) : 'not installed') : '',
      fn: function () {
        api('/api/voice/status').then(
          function (v) {
            vo = v;
            push('voice');
            if ((v.job && v.job.state === 'working') || v.listening) voiceRefresh();
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    rows.push({
      label: 'Language',
      sub: (function () {
        var n = 'Automatic';
        languages().forEach(function (x) {
          if (x.code === st.lang) n = x.name;
        });
        return n;
      })(),
      fn: function () {
        push('language');
      },
    });
    rows.push({
      label: 'Network notifications',
      sub: onoff(st.notifyApi && st.notifyApi.enabled),
      fn: function () {
        api('/api/manager/notify-api').then(
          function (n) {
            napi = n;
            push('notifyapi');
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    if (so)
      rows.push({
        label: 'Sonos volume on screen',
        sub: onoff(so.enabled),
        fn: openSonos,
      });
    rows.push({ label: 'Plugins', sub: 'add-ons, programs and their sources', fn: openAddons });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'wallpapers') {
    var w = wp || { uploads: 0, immich: {}, total: 0, limits: { uploads: 100 }, bytes: 0 },
      im = w.immich || {},
      ago = function (t) {
        if (!t) return 'never';
        var m = Math.round((Date.now() - t) / 60000);
        return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
      };
    rows.push({
      label: 'Manage from your phone',
      sub: pf ? 'upload photos, configure Immich, add a photo feed' : 'upload photos, configure Immich',
      fn: openWallPair,
    });
    rows.push({ sep: true });
    rows.push({ label: 'Local uploads', sub: w.uploads + ' photos', fn: openWallPair });
    rows.push({
      label: 'Immich',
      sub: !im.configured
        ? 'not connected \u00B7 set up from your phone'
        : im.state === 'syncing'
          ? 'syncing\u2026 ' + (im.done || 0) + ' new'
          : im.photos + ' photos \u00B7 synced ' + ago(im.lastSync) + (im.error ? ' \u00B7 ' + im.error : ''),
      fn: openWallPair,
    });
    rows.push({
      label: 'Total',
      sub: w.total + ' photos \u00B7 ' + Math.round(w.bytes / 1048576) + ' of 150 MB',
      fn: null,
    });
    /* the photo feed is the screensaver's (the photofeed add-on), set up on the same phone page; no rows while it is off */
    var f = pf || {};
    if (pf)
      rows.push({
        label: 'Photo feed',
        sub: f.configured
          ? f.photos + ' photos \u00B7 ' + f.host + ' \u00B7 read ' + ago(f.lastSync) + (f.error ? ' \u00B7 ' + f.error : '')
          : 'for the screensaver \u00B7 not set up \u00B7 set up from your phone',
        fn: function () {
          openWallPair('feed');
        },
      });
    rows.push({ sep: true });
    rows.push({
      label: 'Sync now',
      sub: im.configured ? (im.state === 'syncing' ? 'syncing\u2026' : 'Immich: new and changed photos') : 'connect Immich first',
      dim: !im.configured || im.state === 'syncing',
      fn: function () {
        if (im.configured && im.state !== 'syncing') wallCall('/api/wallpapers/sync', {}, 'Syncing with Immich\u2026');
      },
    });
    rows.push({
      label: 'Picture size',
      sub: w.size === 'hd' ? 'Full HD (1920 px)' : '4K (3840 px)',
      fn: function () {
        wallCall('/api/wallpapers/set', { size: w.size === 'hd' ? '4k' : 'hd' });
      },
    });
    rows.push({ sep: true });
    rows.push({
      label: 'Remove all uploads',
      sub: w.uploads ? '' : 'nothing to remove',
      dim: !w.uploads,
      fn: function () {
        if (w.uploads) push('confirm-wp-uploads');
      },
    });
    if (pf)
      rows.push({
        label: 'Disconnect the photo feed',
        sub: f.configured ? 'its photos leave the TV' : 'not set up',
        dim: !f.configured,
        fn: function () {
          if (f.configured) push('confirm-wp-feed');
        },
      });
    rows.push({
      label: 'Disconnect Immich',
      sub: im.configured ? '' : 'not connected',
      dim: !im.configured,
      fn: function () {
        if (im.configured) push('confirm-wp-immich');
      },
    });
    rows.push({ sep: true });
    rows.push({ label: 'Back', fn: pop });
    return;
  }
  if (view === 'confirm-wp-feed') {
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: 'Yes, disconnect the photo feed',
      sub: 'the token is forgotten and its photos leave the TV; a new setup code is needed to connect again',
      fn: function () {
        api('/api/photofeed/disconnect', {}).then(
          function (r) {
            pf = r;
            banner('Photo feed disconnected', 'ok');
            pop();
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    return;
  }
  if (view === 'confirm-wp-uploads' || view === 'confirm-wp-immich') {
    var upl = view === 'confirm-wp-uploads';
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: upl ? 'Yes, remove all uploads' : 'Yes, disconnect Immich',
      sub: upl ? 'the uploaded photos are deleted from the TV' : 'the key is forgotten and its photos are deleted from the TV',
      fn: function () {
        wallCall(
          upl ? '/api/wallpapers/remove-uploads' : '/api/wallpapers/disconnect',
          {},
          upl ? 'Uploads removed' : 'Immich disconnected'
        );
      },
    });
    return;
  }
  /* Fix the picture: LG's video stuck muted after a start of the TV (picturediag.js); LG's logs are kept, then the media services or
     the TV restart */
  if (view === 'confirm-picture') {
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: 'Restart the media services',
      sub: 'the TV stays on; open the app again afterwards',
      fn: function () {
        api('/api/picture/fix', { media: true }).then(
          function (r) {
            pop();
            banner(r && r.error ? r.error : 'Done. Still black? Restart the TV here.', r && r.error ? 'err' : 'ok');
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    rows.push({
      label: 'Yes, restart the TV',
      sub: "LG's logs are kept on the TV first, to find out why it happens",
      fn: function () {
        api('/api/picture/fix', { restart: true }).then(
          function (r) {
            pop();
            banner(r && r.error ? r.error : 'The TV is restarting. It is back in about two minutes.', r && r.error ? 'err' : 'ok');
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    return;
  }
  if (view === 'confirm-reset') {
    rows.push({ label: 'Cancel', fn: pop });
    rows.push({
      label: 'Yes, reset Home',
      sub: 'dock, top buttons, hidden apps, app order and clock go back to the defaults',
      fn: function () {
        api('/api/config', {}).then(
          function () {
            pop();
            banner('Home is back to the defaults. Open Home to see it.', 'ok');
          },
          function () {
            banner('The service did not answer', 'err');
          }
        );
      },
    });
    return;
  }
  var fe = st.frontend,
    sv = st.service,
    busy = st.job && st.job.state === 'working';
  var uptxt = function (u) {
    return u
      ? 'Update to ' + u + (st.channel ? ' (dev build)' : '')
      : st.checking
        ? 'Checking…'
        : st.checkError
          ? /no release/.test(st.checkError)
            ? 'No release yet'
            : 'Cannot check'
          : 'Up to date';
  };
  // updates, then the settings, then support; the destructive row last. One row for both parts of a release: the service and the
  // launcher are updated together (update-all; the new service installs its release's launcher)
  var rel = st.release && (sv.updateTo || fe.updateTo) ? st.release.version : null,
    /* the day the latest release came out: of the update offered, or of what is installed when it is up to date */
    day = st.release && st.release.date ? releasedOn(st.release.date) : '';
  rows.push({
    label: 'CleanYourTV ' + sv.version,
    sub: (rel ? uptxt(rel) : uptxt(null) + ' \u00B7 launcher ' + fe.version) + (day ? ' \u00B7 ' + day : ''),
    dim: busy,
    fn: rel
      ? function () {
          run('/api/manager/update-all', {});
        }
      : null,
  });
  rows.push({
    label: 'Check for updates',
    dim: busy,
    fn: function () {
      banner('Checking…', 'work');
      /* the banner goes when the answer is in (load(true) keeps a banner, so it stayed on "Checking…" before) */
      api('/api/manager/check', {}).then(
        function (s) {
          banner(s && s.checkError ? 'Cannot check' : '', s && s.checkError ? 'err' : '');
          load(true);
        },
        function () {
          banner('The service did not answer', 'err');
        }
      );
    },
  });
  rows.push({
    label: 'Update channel',
    sub: st.channel ? 'Dev builds' : 'Stable releases',
    dim: busy,
    fn: openChannel,
  });
  /* Home's question about a new version (app/src/js/updateask.js), at most once a day */
  rows.push({
    label: 'Ask on Home about updates',
    sub: onoff(st.options.updateAsk !== false),
    fn: function () {
      opt({ updateAsk: st.options.updateAsk === false });
    },
  });
  /* where updates come from: a warning when it is not this project's repository (D/source can name another) */
  var sec = st.security || {};
  if (sec.source)
    rows.push({
      label: 'Update source',
      sub: sec.source.repo + (sec.source.ours ? '' : ' \u00B7 not this project: updates come from there'),
      fn: null,
    });
  if (fe.previous)
    rows.push({
      label: 'Go back to the previous launcher',
      sub: 'launcher ' + fe.previous + (fe.previousRelease ? ', from ' + fe.previousRelease : ''),
      dim: busy,
      fn: function () {
        run('/api/manager/rollback-frontend', {});
      },
    });
  rows.push({ sep: true });
  rows.push({
    label: 'CleanYourTV as Home',
    sub: onoff(st.home && st.home.enabled),
    fn: function () {
      push('home');
    },
  });
  rows.push({ label: 'Live TV', sub: onoff(st.options.liveTv !== false), fn: openLiveTv });
  rows.push({
    label: 'Wallpapers',
    sub: st.wallpapers ? st.wallpapers.total + ' photos' : '',
    fn: openWallpapers,
  });
  rows.push({ label: 'Cards', sub: 'small widgets on Home', fn: openCards });
  rows.push({ label: 'Phone remote', sub: 'a phone on the Wi-Fi as the remote', fn: openRemote });
  rows.push({
    label: 'Input key',
    sub: st.inputhook && st.inputhook.hook && !st.inputhook.hook.attached ? 'not available' : onoff(st.options.inputKey),
    fn: function () {
      push('inputkey');
    },
  });
  rows.push({
    label: 'Debloat',
    sub: (function () {
      var main = DEBLOAT_MAIN(),
        n = main.filter(function (g) {
          return debloatOn(g.id);
        }).length;
      return n === main.length ? onoff(true) : n ? n + ' of ' + main.length + ' on' : onoff(false);
    })(),
    fn: function () {
      push('debloat');
    },
  });
  rows.push({ label: 'App updates', sub: "LG's store apps, updated here", fn: openAppUpdates });
  rows.push({ label: 'TV health', sub: 'processor, temperature, memory, open ports', fn: openHealth });
  rows.push({
    label: 'More',
    sub: 'Home Assistant, voice, language, network notifications',
    fn: function () {
      sonosLoad();
      push('more');
    },
  });
  /* the Homebrew Channel's telnet server, an open root shell on the network: shown, and switched only when you ask (helper/security.js) */
  if (sec.telnet)
    rows.push({
      label: 'Telnet (Homebrew Channel)',
      sub: sec.telnet.off ? 'Off' : 'On: anyone on the network gets a root shell. OK turns it off at the next start',
      fn: function () {
        api('/api/manager/telnet', { off: !sec.telnet.off }).then(function (r) {
          if (r.error) return banner(r.error, 'err');
          st = r;
          banner(
            r.security && r.security.telnet.off
              ? 'Telnet is off from the next start of the TV'
              : 'Telnet is on from the next start of the TV',
            ''
          );
          build();
          draw();
        });
      },
    });
  /* LG's web inspector (WebAppMgr's DevTools on port 9998, open to the network): closed by default, switched only when you ask; from
     the next start of the TV (helper/security.js, scripts/devtools-close.sh) */
  if (sec.devtools)
    rows.push({
      label: 'LG\u2019s web inspector (port 9998)',
      sub: sec.devtools.closed
        ? sec.devtools.listening
          ? sec.devtools.port && sec.devtools.port !== 9998
            ? 'Not closed: the TV opened it on another port'
            : 'Closed from the next start of the TV (open until then)'
          : 'Closed: nothing on the network reaches it'
        : 'Open: anyone on the network can run code in the TV\u2019s web apps. OK closes it at the next start',
      fn: function () {
        api('/api/manager/devtools', { closed: !sec.devtools.closed }).then(function (r) {
          if (r.error) return banner(r.error, 'err');
          st = r;
          banner(
            r.security && r.security.devtools.closed
              ? 'LG\u2019s web inspector is closed from the next start of the TV'
              : 'LG\u2019s web inspector is open again from the next start of the TV',
            ''
          );
          build();
          draw();
        });
      },
    });
  if (sec.token)
    rows.push({
      label: 'API token',
      sub: sec.token.enforced ? 'Required: only our apps can use the service' : 'Not required yet: our apps have not all sent it back',
      fn: null,
    });
  rows.push({ sep: true });
  rows.push({ label: 'Share log', sub: 'QR code for your phone', fn: openShare });
  rows.push({
    label: 'Reset Home customization',
    fn: function () {
      push('confirm-reset');
    },
  });
  rows.push({
    label: 'Uninstall',
    fn: function () {
      push('confirm-uninstall');
    },
  });
}

/* the debloat's groups (scripts/debloat-stop.sh; preload is the service's own, helper/lgpreload.js); options.debloatOff lists the ones switched off */
var DEBLOAT = [
  { id: 'ads', label: 'Ads', what: 'ad overlays and ad servers' },
  { id: 'adapps', label: "LG's ad service for apps", what: 'admanager; switch it off if an app (HBO Max) will not play' },
  { id: 'tracking', label: 'Viewing tracking (LivePlus)', what: 'acr2, livepick-plus' },
  { id: 'logs', label: 'Telemetry logs', what: 'remotelogger, service-logger, crash and log reports (rdxd, uploadd)' },
  { id: 'suggestions', label: 'Suggestions and nudges', what: 'contentminer, nudge, sportsalarm' },
  { id: 'lan', label: "LG's unused network services", what: 'the print server on port 515 (cups-lpd), IPv6 node information (ninfod)' },
  { id: 'preload', label: 'Stop LG pre-loading apps', what: 'LG Channels, Netflix, YouTube and others; Home stays quick' },
  {
    id: 'lgads',
    label: "LG's ad and promotion settings",
    what: 'home promotions, screensaver ads, tips, sports alerts, Live TV promotions; put back when off',
  },
  { id: 'hbbtv', label: 'HbbTV red-button pages', what: "off, with Do Not Track; broadcasters' extras stop", optIn: true },
  {
    id: 'miner',
    label: "LG's content miner, from the start",
    what: "stopped at every start before it asks LG's servers; LG's picks on Home stop changing",
    optIn: true,
  },
  {
    id: 'lgservers',
    label: "LG's online services",
    what: "LG's servers blocked: LG Channels, LG voice, LG account, ThinQ, sports, shopping, viewing statistics; the app store stays",
    optIn: true,
  },
];
/* an opt-in group (HbbTV, LG's content miner, LG's online services): on only while options.debloatOn lists it */
function debloatOptIn(id) {
  return DEBLOAT.some(function (g) {
    return g.id === id && g.optIn;
  });
}
/* the groups that are on with the debloat unless switched off (not the opt-in ones) */
function DEBLOAT_MAIN() {
  return DEBLOAT.filter(function (g) {
    return !g.optIn;
  });
}
function debloatOn(id) {
  var o = st.options || {};
  if (debloatOptIn(id)) return o.debloat !== false && (o.debloatOn || []).indexOf(id) >= 0;
  return o.debloat !== false && (o.debloatOff || []).indexOf(id) < 0;
}
/* switching the last group off switches the debloat off; one group on while it is off switches it on with only that group */
function debloatToggle(id) {
  var o = st.options || {},
    off = (o.debloatOff || []).slice();
  /* an opt-in group: listed in debloatOn while it is on; switching it on switches the debloat on with only it */
  if (debloatOptIn(id)) {
    var onList = (o.debloatOn || []).filter(function (g) {
      return g !== id;
    });
    if (debloatOn(id)) return opt({ debloatOn: onList });
    if (o.debloat === false)
      return opt({
        debloat: true,
        debloatOn: [id],
        debloatOff: DEBLOAT.filter(function (g) {
          return !g.optIn;
        }).map(function (g) {
          return g.id;
        }),
      });
    return opt({ debloatOn: onList.concat([id]) });
  }
  if (debloatOn(id)) {
    off.push(id);
    return opt(off.length >= DEBLOAT_MAIN().length ? { debloat: false, debloatOff: [] } : { debloatOff: off });
  }
  if (o.debloat === false)
    return opt({
      debloat: true,
      debloatOff: DEBLOAT_MAIN()
        .map(function (g) {
          return g.id;
        })
        .filter(function (g) {
          return g !== id;
        }),
    });
  opt({
    debloatOff: off.filter(function (g) {
      return g !== id;
    }),
  });
}
/* "Released 28 Oct 2026" for a release's day (YYYY-MM-DD), in the TV's language */
function releasedOn(d) {
  var x = new Date(d + 'T12:00:00');
  if (isNaN(x.getTime())) return '';
  var txt = d;
  try {
    txt = x.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  } catch (e) {}
  return t('Released %s').replace('%s', txt);
}
/* App updates: LG's list read when the screen opens; while updates run, only their progress is read again (it does not ask LG) */
var aup = null,
  aupT = null;
function openAppUpdates() {
  banner('Reading LG\u2019s update list\u2026', 'work');
  api('/api/appupdates').then(
    function (r) {
      banner('');
      aup = r;
      push('appupdates');
      appRefresh();
    },
    function () {
      banner('The service did not answer', 'err');
    }
  );
}
function appShow() {
  if (view !== 'appupdates') return;
  build();
  if (idx >= rows.length) idx = 0;
  draw();
}
function appRefresh() {
  clearTimeout(aupT);
  if (!aup || !(aup.updating || (aup.queued && aup.queued.length))) return;
  aupT = setTimeout(function () {
    if (view !== 'appupdates') return;
    api('/api/appupdates/state').then(
      function (s) {
        aup.updating = s.updating;
        aup.queued = s.queued;
        aup.last = s.last;
        appShow();
        if (s.updating || s.queued.length) return appRefresh();
        /* all done: LG's list once more, so an updated app leaves it */
        api('/api/appupdates').then(function (r) {
          aup = r;
          appShow();
        });
      },
      function () {
        appRefresh();
      }
    );
  }, 3000);
}
function appUpdate(b) {
  api('/api/appupdates/update', b).then(
    function (r) {
      if (r.error) return banner(r.error, 'err');
      aup.updating = r.updating;
      aup.queued = r.queued;
      aup.last = r.last;
      appShow();
      appRefresh();
    },
    function () {
      banner('The service did not answer', 'err');
    }
  );
}
/* Debloat > Check that it works */
var dcheck = null;
function openDebloatCheck() {
  banner('Checking\u2026', 'work');
  api('/api/debloat/check').then(
    function (r) {
      banner('');
      dcheck = r;
      push('debloatcheck');
    },
    function () {
      banner('The service did not answer', 'err');
    }
  );
}
