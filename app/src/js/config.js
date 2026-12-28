/* ---------- config (edited in the launcher, saved through the helper) ---------- */
function saveCfg() {
  api('/api/config', cfg).catch(function () {
    toast(t('Could not save the settings. Try again in a moment.'), true);
  });
  store();
  rebuild();
  WALL.sync(); /* a changed Wallpapers setting (on, off, the interval) takes effect at once, not only the next time Home opens */
  SAVER.sync(); /* the same for the Screensaver */
}
function isHidden(id) {
  return (cfg.hidden || []).indexOf(id) >= 0;
}
/* how many apps the dock shows: the number chosen in Customize > Dock, else the theme's own; never more than fit the screen at the
   theme's tile size (TH.dockMax) */
function dockN() {
  var n = cfg.dockN;
  return n >= 1 && n % 1 === 0 ? Math.min(n, TH.dockMax) : TH.dockN;
}
function dockIds() {
  var by = {};
  apps.forEach(function (a) {
    by[a.id] = a;
  });
  var ids = (cfg.dock && cfg.dock.length ? cfg.dock : DEFAULTS.dock).filter(function (i) {
    return by[i] && !isHidden(i);
  });
  /* a theme with room for more apps than the saved dock: the most used apps fill the rest (the saved dock is not changed) */
  if (ids.length < dockN())
    apps
      .filter(function (a) {
        return !a.input && a.id.indexOf('__') !== 0 && !isHidden(a.id) && ids.indexOf(a.id) < 0;
      })
      .sort(byOrder)
      .slice(0, dockN() - ids.length)
      .forEach(function (a) {
        ids.push(a.id);
      });
  return ids.slice(0, dockN());
}
function setDock(ids) {
  cfg.dock = ids.slice(0, dockN());
  saveCfg();
}
/* Customize > Dock > Number of apps: 0 is Automatic (the theme's number). The saved dock stays as it is, so with a smaller number its
   last apps stand in the rows below, and a larger one brings them back */
function setDockN(n) {
  if (n) cfg.dockN = n;
  else delete cfg.dockN;
  saveCfg();
}
/* an app put into the dock or taken out of it changes the number with it: a free place would be filled again at once with the most used
   app (dockIds), often the one just taken out */
function resizeDock(ids) {
  cfg.dockN = ids.length;
  setDock(ids);
}
function hideApp(id) {
  cfg.hidden = (cfg.hidden || []).concat(id);
  cfg.dock = dockIds().filter(function (i) {
    return i !== id;
  });
  saveCfg();
}
function unhideApp(id) {
  cfg.hidden = (cfg.hidden || []).filter(function (i) {
    return i !== id;
  });
  saveCfg();
}
function topbar() {
  return cfg.topbar ? cfg.topbar : DEFAULTS.topbar;
}
/* Live TV is optional (manager > Live TV): off hides every entry, the saved layout is kept for when it is switched on again */
function liveOn() {
  return !(cfg.options && cfg.options.liveTv === false);
}
function shownBar() {
  return liveOn()
    ? topbar()
    : topbar().filter(function (o) {
        return o.action !== 'live';
      });
}
function byOrder(a, b) {
  if (cfg.sort !== 'alpha') {
    var d = (usage[b.id] || 0) - (usage[a.id] || 0);
    if (Math.abs(d) > 1e-9) return d > 0 ? 1 : -1;
  }
  return a.title.localeCompare(b.title);
}
function title(id) {
  for (var i = 0; i < apps.length; i++) if (apps[i].id === id) return apps[i].title;
  return id;
}
/* an app installed on this TV (in the service's app list) */
function hasApp(id) {
  for (var i = 0; i < apps.length; i++) if (apps[i].id === id) return true;
  return false;
}

/* ---------- actions ---------- */
function act(e) {
  var a = e._a;
  if (a && a.watch) return launch(a.watch.launch.id, a.watch.launch.params); /* Continue watching: opened where it is */
  if (a) {
    if (!a.sys) {
      e.classList.add('launching');
      setTimeout(function () {
        e.classList.remove('launching');
      }, 4000);
    }
    return launch(a.id);
  }
  var o = e._o || {};
  if (o.action === 'card') return cardAct(e);
  if (o.action === 'customize') return customizeMenu();
  if (o.action === 'live') return LIVE.enter();
  if (o.action === 'inputs') return inputsPicker();
  if (o.action === 'search') return SEARCH.show();
  if (o.app) launch(o.app, o.params);
}
