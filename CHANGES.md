# Changes in this fork

Change log for LanceSandino/cleanyourtv-WebOS (a fork of lasharor/cleanyourtv-WebOS), from version 1.6.79 on. What changed before is in
the release notes and the commits; upstream's own history is in its commits and release notes.

```yaml
id: CU-20261228-01
type: feature
title: "Choose how many apps the dock shows"
description: "Customize > Dock > Number of apps: Automatic (the theme's own number) or 1 to as many tiles as the theme's dock fits
  (theme.js dockMax). The number is dockN in the launcher's settings (helper/apps.js, 1 to 8); apps that no longer fit go to the rows
  below. Add to dock makes the dock one longer and Remove from dock one shorter; before, the place of a removed app was filled at once
  with the most used app, often the same one, so removing did nothing to see."
impact: medium
affected_modules: ["app/src/js/config.js", "app/src/js/theme.js", "app/src/js/menus.js", "helper/apps.js", "helper/config.js", "docs/launcher.md"]
related_tests: ["tools/test/launcher.test.js (the number kept, shortened, lengthened, limited to what fits)"]
commit_ref: "feature/plugins (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T05:30:00Z"
```

```yaml
id: CU-20261228-02
type: feature
title: "Add-ons from several places, updated without a restart, with programs on the TV by port"
description: "helper/addons.js installs an add-on from the fork's catalog or from a source (ctx.feature('sources').all()), keeps the
  source in its record and updates it only from there. An update stops the old version, drops its code and starts the new one; when
  that fails the old one is put back (rolledBack). New permission net.local with the list local: ctx.fetch may ask
  http://127.0.0.1:<port> on those ports only, without redirects; net.fetch no longer reaches the TV itself under any name. The index
  carries local, and an install is refused when the downloaded addon.json asks for other ports."
impact: high
affected_modules: ["helper/addons.js", "helper/helper.js", "tools/addon-index.js", "docs/development/addons.md"]
related_tests: ["tools/test/addons.test.js (updates, rollback, sources, local ports)"]
commit_ref: "feature/plugins (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T05:35:00Z"
```

```yaml
id: CU-20261228-03
type: refactor
title: "Continue watching, Where to watch, Search, the phone remote and TV health ask the add-ons; Plex is an add-on"
description: "An add-on gives cards and what plays now (mod.watch) and titles (mod.where) for the apps its manifest lists
  (addons.providers); the core knows none of them by name. Everything it gives is checked: texts, sizes, only its own apps, pictures
  over HTTPS or from its own program on the TV, a time limit, and one that fails leaves the others. GET /api/watch/rows also gives
  sources (name, title, apps, tint, account), from which the launcher names and colours the cards and lists a switch per add-on
  (watch.off in place of a switch for one app). TV health names the programs and ports of add-ons from their manifests. Plex moves to
  helper/addons-bundled/plex (same settings, same requests). The built documentation in site/
  (in .gitignore, but still tracked and two months old) is removed; the Documentation workflow builds it."
impact: high
affected_modules: ["helper/watch.js", "helper/where.js", "helper/search.js", "helper/remote.js", "helper/exposure.js", "helper/apps.js",
  "helper/statuspage.js", "helper/addons-bundled/plex/", "app/src/js/watch.js", "app/src/js/menus.js", "manager/src/js/health.js"]
related_tests: ["tools/test/watch.test.js", "tools/test/where.test.js", "tools/test/search.test.js", "tools/test/remote.test.js",
  "tools/test/metrics.test.js", "tools/test/watchlinks.test.js", "tools/test/launcher.test.js", "tools/oldchrome.js"]
commit_ref: "feature/plugins (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T06:00:00Z"
```

```yaml
id: CU-20261228-10
type: refactor
title: "Sonos volume is a bundled add-on"
description: "helper/sonos.js, lgvolume.js and hdmivolume.js moved to helper/addons-bundled/sonos/ (service.js and helpers, addon.json with
  routes /api/sonos/). API paths, config.sonos and behaviour are unchanged; it now starts after every core part and can be switched
  off in More > Add-ons (after a restart), where its row under More goes. stop() closes the event port, timers and subscription and
  gives LG's volume bar back without saving Sonos as off. Because a service restart does not run stop(), addons.js asks a bundled
  add-on that is not running to tidy() (LG's bar hidden by the run before is given back). Without picture notifications the add-on is
  listed as failed. bootstrap.sh removes the old copies of the moved files and, on a rollback, the bundled add-ons before the archive is
  unpacked, so an older service never runs a part and an add-on of the same thing. tools/i18n.js and build-pages.js read helper/ with
  its folders."
impact: medium
affected_modules: ["helper/addons-bundled/sonos/", "helper/helper.js", "helper/addons.js", "scripts/bootstrap.sh", "manager/src/js/sonos.js",
  "manager/src/js/menu.js", "tools/build-pages.js", "tools/i18n.js", "docs/sonos.md"]
related_tests: ["tools/test/sonos.test.js (stop() keeps the setting, unsubscribes and closes the port, gives LG's bar back; tidy();
  no notify)", "tools/test/addons.test.js (shipped addon.json, tidy only when not running)", "tools/test/scripts.test.js (old copies
  removed, rollback)", "tools/test/api.test.js (recorded replies unchanged; only the parts list)", "tools/test/hdmivolume.test.js"]
commit_ref: "feature/plugins-sonos-photo (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T06:00:00Z"
```

```yaml
id: CU-20261228-11
type: refactor
title: "The photo feed is a bundled add-on"
description: "helper/photofeed.js moved to helper/addons-bundled/photofeed/service.js (addon.json with routes /api/photofeed/); API paths,
  config.photoFeed, the cache folder and behaviour are unchanged. The picture check is helper/imagetype.js, so wallpapers.js and the
  feed do not require each other. stop() ends its timers and keeps the setup. Without the add-on Wallpapers has no feed photos, the
  phone page no Photo feed tab, the launcher gets photoFeed {photos: 0, off: true} and leaves the Photo feed... row out, and the
  manager's Wallpapers screen no feed rows."
impact: medium
affected_modules: ["helper/addons-bundled/photofeed/", "helper/imagetype.js", "helper/wallpapers.js", "helper/apps.js", "helper/helper.js",
  "app/src/js/menus.js", "manager/src/js/menu.js", "manager/src/js/screens.js", "scripts/bootstrap.sh", "docs/screensaver.md"]
related_tests: ["tools/test/photofeed.test.js (stop())", "tools/test/wallpapers.test.js and tools/test/apps.test.js (without the add-on)",
  "tools/test/api.test.js (the launcher never gets the feed token or address)", "tools/test/addons.test.js (shipped addon.json)"]
commit_ref: "feature/plugins-sonos-photo (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T06:00:00Z"
```

```yaml
id: CU-20261228-20
type: feature
title: "Sources: your own lists of add-ons and programs"
description: "helper/sources.js (part 'sources', /api/sources) keeps up to 8 sources (config.json sources, never sent to the launcher, in a
  reply or in a log), added by https address, GitHub repository or setup code cysrc1 (helper/setupcode.js), from a phone page on port
  8793 or typed. addons.js reads their add-ons; helper/programs.js installs programs through the control script of their archive
  (busy, install, check, rollback, remove; a cut-off install is rolled back at the next start), unpacked by helper/untar.js, which
  refuses links and paths outside the folder. Read 2 minutes after the start and every 6 hours; automatic updates are per source, off
  until switched on, only for what is installed from it, and never retry a version that did not work. fetch.js keeps a pinned
  certificate when it also refuses the TV's own addresses (it dropped it before)."
impact: high
affected_modules: ["helper/sources.js", "helper/sourcespage.js", "helper/programs.js", "helper/untar.js", "helper/setupcode.js",
  "helper/exec.js", "helper/fetch.js", "helper/addons.js", "helper/helper.js", "helper/apps.js", "helper/exposure.js"]
related_tests: ["tools/test/sources.test.js", "tools/test/api.test.js", "tools/test/addons.test.js", "tools/test/fetch.test.js"]
commit_ref: "feature/plugins-sources"
author: "Lance Sandino"
timestamp: "2026-12-28T05:51:48Z"
```

```yaml
id: CU-20261228-21
type: feature
title: "Manager: More > Plugins, with sources, updates and adding a source"
description: "manager/src/js/plugins.js (the Add-ons screens moved there): installed add-ons and programs, what the catalog and the
  sources offer with source and version, updates, removing, the sources with Automatic updates, Check now, Remove and Add a source
  (phone page or typed). A confirm says that what a source installs runs as root before the first source and before automatic updates."
impact: medium
affected_modules: ["manager/src/js/plugins.js", "manager/src/js/menu.js", "manager/src/js/list.js", "manager/src/js/screens.js",
  "manager/src/js/input.js", "manager/src/js/share.js", "manager/src/js/help.js", "manager/src/js/core.js", "manager/src/index.html",
  "manager/src/css/manager.css", "i18n/en.json"]
related_tests: ["tools/test/plugins-page.test.js", "tools/test/pages.test.js"]
commit_ref: "feature/plugins-sources"
author: "Lance Sandino"
timestamp: "2026-12-28T05:51:48Z"
```

```yaml
id: CU-20261228-22
type: feature
title: "tools/addon-index.js lists a source's programs"
description: "A source folder's programs.json ({name, programs} or a list) is written into index.json with each archive's size and
  SHA-256; the fork's own index is unchanged."
impact: low
affected_modules: ["tools/addon-index.js"]
related_tests: ["tools/test/sources.test.js", "tools/test/addons.test.js"]
commit_ref: "feature/plugins-sources"
author: "Lance Sandino"
timestamp: "2026-12-28T05:51:48Z"
```

```yaml
id: CU-20261228-23
type: docs
title: "Docs: plugins and sources"
description: "docs/sources.md (adding one, the trust warning, making a source, the control script), with docs/api.md, docs/security.md,
  docs/manager.md, docs/development/addons.md and AGENTS.md."
impact: none
affected_modules: ["docs/sources.md", "docs/api.md", "docs/security.md", "docs/manager.md", "docs/development/addons.md",
  "AGENTS.md", "zensical.toml"]
related_tests: []
commit_ref: "feature/plugins-sources"
author: "Lance Sandino"
timestamp: "2026-12-28T05:51:48Z"
```

```yaml
id: CU-20261228-24
type: fix
title: "Sources: the pairing limits hold for open connections, and a cut-off install is ended before it is rolled back"
description: "The phone page's code, its 8 tries and its 10 minutes belong to one pairing: its connections are cut when it ends. A source cannot
  be named CleanYourTV. A program's install that was cut off by a restart has its script ended first, is rolled back and is not tried
  again by itself; its record is written before its marker goes. CleanYourTV does not update while a plugin is being installed or removed,
  nor the other way round. The unpacker stops at the archive's end block and limits extended headers."
impact: high
affected_modules: ["helper/sources.js", "helper/programs.js", "helper/exec.js", "helper/untar.js", "helper/updates.js", "helper/selfupdate.js", "helper/manager.js"]
related_tests: ["tools/test/sources.test.js"]
commit_ref: "feature/plugins (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T07:20:00Z"
```

```yaml
id: CU-20261228-25
type: fix
title: "Add-ons: an update that was cut off brings the version before back"
description: "The old folder and its record are kept until the new one verifies, and come back at the next start or install (also on a full disk).
  Remove is refused while that add-on is being installed. An add-on that no longer loads stays tied to its source. Requests that may not
  reach the TV itself are refused for its own network addresses too. A rollback to a service from before sources sets them aside in
  backup/sources.json (root only) until a version that knows them is back. The script tests are in three files."
impact: high
affected_modules: ["helper/addons.js", "helper/fetch.js", "scripts/bootstrap.sh", "scripts/jtool.js"]
related_tests: ["tools/test/addons.test.js", "tools/test/fetch.test.js", "tools/test/scripts.test.js", "tools/test/scripts-boot.test.js", "tools/test/scripts-screen.test.js"]
commit_ref: "feature/plugins (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T07:20:00Z"
```

```yaml
id: CU-20261228-26
type: fix
title: "Plugins screens: what a plugin may do and why something failed are shown in full"
description: "The question before an install, a plugin's page and a source's page show the source, every permission in plain words and the reason of
  a failure beside the list, where nothing is cut off; the first row that does something has the focus. A failed pairing says what to do
  next. Customize > Dock > Number of apps says why the numbers stop and what became of a number the theme has no room for."
impact: low
affected_modules: ["manager/src/js/plugins.js", "manager/src/css/manager.css", "app/src/js/menus.js"]
related_tests: ["tools/test/plugins-page.test.js", "tools/test/launcher.test.js"]
commit_ref: "feature/plugins (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T07:20:00Z"
```

```yaml
id: CU-20261228-30
type: test
title: "The tests' fixed ports are outside the range Linux gives to outgoing connections"
description: "The phone pages and the service listened on 38765 and 38791 to 38794 in the tests; an outgoing connection could hold one of them, and
  the dev build then failed in cards.test.js. They are 18765 and 18791 to 18794 now.
  Three checks of sources.test.js that need Linux's /proc are skipped, and say so, where there is none."
impact: none
affected_modules: ["tools/test/lib.js", "tools/test/api.test.js", "tools/test/sources.test.js"]
related_tests: ["tools/test/cards.test.js", "tools/test/api.test.js"]
commit_ref: "feature/test-ports (the commit that adds this entry)"
author: "Lance Sandino"
timestamp: "2026-12-28T07:10:00Z"
```
