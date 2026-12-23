/* ---------- the question about an update ---------- */
/* When a newer CleanYourTV is out, Home asks: Later, Update now, or never for this version. The service looks for updates after the TV
   starts and twice a day (helper/updates.js) and says at most once a day that it is time to ask (/api/manager/notice), so this only
   looks whether there is something to ask, once a minute, and only while Home is in front and nobody is using it: never over a menu,
   Live TV, Search or the screensaver. The switch is in the manager, More > Ask on Home about updates. */
var UPDATEASK = (function () {
  var busy = false;
  function free() {
    return (
      !document.hidden && !stack.length && !LIVE.on && !SAVER.active() && !WALLPICK.open() && !SEARCH.open() && Date.now() - lastKey > 3000
    );
  }
  function look() {
    if (busy || !free()) return;
    api('/api/manager/notice').then(
      function (n) {
        if (n && n.version && !busy && free()) ask(n);
      },
      function () {}
    );
  }
  function ask(n) {
    /* asked now: not again until tomorrow, however the menu is closed */
    api('/api/manager/notice', { asked: true }).catch(function () {});
    openMenu(t('CleanYourTV %s is ready').replace('%s', n.version), [
      {
        note: t('You have %s. The TV stays on; Home opens again by itself when it is done, in a minute or two.').replace('%s', n.installed),
      },
      { label: t('Later'), sub: t('asks again tomorrow'), fn: function () {} },
      {
        label: t('Update now'),
        fn: function () {
          install(n);
        },
      },
      {
        label: t('Not this version'),
        sub: t('asks for the next one'),
        fn: function () {
          api('/api/manager/notice', { skip: n.key }).catch(function () {});
        },
      },
    ]);
  }
  /* the manager's own Update. The service restarts during it, so an answer that does not come is no error; Home is loaded again when
     the launcher changed too, which ends this */
  function install(n) {
    var until = Date.now() + 300000;
    busy = true;
    toast(t('Updating CleanYourTV to %s...').replace('%s', n.version));
    function end(text, err) {
      busy = false;
      toast(text, err);
    }
    function follow() {
      if (Date.now() > until) return end(t('The update did not finish. Open the CleanYourTV app to see why.'), true);
      api('/api/manager/status').then(function (s) {
        var job = (s && s.job) || {};
        if (job.state === 'error') return end(t('The update did not finish. Open the CleanYourTV app to see why.'), true);
        if (job.state !== 'working' && s.service && !s.service.updateTo && !s.frontend.updateTo && s.release)
          return end(t('CleanYourTV %s is installed.').replace('%s', n.version));
        setTimeout(follow, 3000);
      }, again);
    }
    function again() {
      setTimeout(follow, 3000);
    }
    api('/api/manager/update-all', {}).then(again, again);
  }
  setInterval(look, 60000);
  return { look: look };
})();
