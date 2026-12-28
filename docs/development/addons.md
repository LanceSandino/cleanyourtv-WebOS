# Add-ons

An add-on is a part of the service that is loaded, switched off, installed and removed on its own. The loader is `helper/addons.js`,
taken from upstream (lasharor/cleanyourtv-WebOS) and narrowed to this fork's rules. On the TV's pages they are called **plugins**
([Plugins and sources](../sources.md) is the page for owners). Plex, Sonos and the photo feed are add-ons that ship with the
package; anything of the owner's own that is not for everyone stays out of this repository and comes from a source the owner adds
on the TV (D-20261228-3).

What is in, and what is not:

- In: the loader, a small ctx per add-on, bundled add-ons that keep old API paths, installing and removing from this fork's catalog
  (every file checked against its SHA-256, and checked again at every start), the manager's **More > Plugins** screen and
  `tools/addon-index.js`.
- Also from a source the owner adds on the TV ([Plugins and sources](../sources.md)): the same `index.json` and `catalog/<id>/` layout,
  read with the source's token or certificate. An installed add-on remembers its source and is updated only from there; the manager calls
  the screen **Plugins**.
- Not taken from upstream: pages of add-ons and the launcher's "book" (Home as page 1, the number and colour keys, the Home key bound
  while a page shows), upstream's add-on repositories (the fork has its own sources, D-20261228-1), photo sources, scenes and tools
  that add-ons provide, the Guide key for an add-on, upstream's catalog add-ons, Live TV and the Android box as add-ons, AI agents,
  translations and themes. Live TV stays in the core.

## Where they are

| Place | What |
|---|---|
| `helper/addons-bundled/<id>/` (the package; `addons-bundled/` beside the service files on the TV) | Add-ons that ship with CleanYourTV. They cannot be removed. They may keep answering old API paths (`routes`) and take their switch from an existing option (`enabledOption`). `scripts/bootstrap.sh` copies the folder and keeps it in `backup/service-prev.tgz` for a rollback. |
| `/media/developer/cleanyourtv/addons/<id>/` | Installed from the catalog or a source. `addons/.installed/<id>.json` records the version, the source and the SHA-256 of every file. |
| `/media/developer/cleanyourtv/addon-data/<id>/` | What an add-on stores (`ctx.dataDir`); kept when it is removed. |
| `addons/catalog/<id>/` and `addons/index.json` (this repository) | The catalog. `node tools/addon-index.js` writes the index with a SHA-256 for every file; a test fails when it is out of date. The TV reads it from the repository the updates come from (`updates.repo()`, this fork), on `main` or the branch `/media/developer/cleanyourtv/source` names, as it reads the themes. |

## The manifest

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "minService": "1.6.69",
  "kind": "service",
  "description": "One sentence for the manager.",
  "entry": { "service": "service.js" },
  "permissions": ["net.fetch"]
}
```

- `id`: lower-case letters, digits and hyphens, 2 to 32, starting with a letter; the folder name. The loader's own words (`catalog`,
  `install`, `remove`, `update`, ...) are refused.
- `kind` is `service`: Node code that runs as root in the service. A `page` add-on is refused (the fork's launcher has no pages for them).
- `entry.service` exports `create(ctx)` and returns `{ handle(req, res, path, body), start(), stop() }` (each optional); `path` is
  what follows `/api/addons/<id>`. An add-on that opens a port or sets a timer returns `stop()`; when `start()` throws, the loader
  calls `stop()` and switches the add-on off for this run.
- `permissions`: `net.fetch` (`ctx.fetch`, the service's `fetch.js`, for other machines: never the TV itself, under any name or
  redirect, neither by a loopback or link-local address nor by one of its own addresses on the network; other addresses on the
  home network are allowed), `net.local` (`ctx.fetch` for programs on the TV, only `http://127.0.0.1:<port>` on the ports in `local`, no redirects),
  `notify` (`ctx.notify(body)`), `luna` (below), `config.own` (kept for upstream's manifests; every add-on has its own settings).
- `local`: 1 to 4 ports, never below 1024 and never the service's own 8765. The manager shows them before an install.
- `process`: the name of the program on the TV the add-on belongs to; TV health then says whether it runs, and names its ports.
- `provides`, `apps`, `tint`: what it gives the core (below).
- `routes` and `enabledOption` are for bundled add-ons only and are dropped for an installed one. `routes` are old API paths:
  `"/api/sonos/"` (everything below it) or `"/api/sonos"` (that path and everything below it); the add-on's `handle` gets the whole
  path. A path the core still answers wins over a route, because the loader is the last part of the service.
- The service must run on Node.js 12.21 (webOS 22, the fork's floor); `tools/test/service.test.js`, ESLint, the type check and
  Prettier check `helper/addons-bundled/**/*.js` as they check `helper/*.js`.

### The ctx

| Member | What it is |
|---|---|
| `id`, `dir`, `dataDir` | The add-on's id, its folder and its data folder (made at load). |
| `settings.get()`, `settings.set(obj)` | Its settings in `config.json` under `addons.<id>.settings`, written with `config.update('addon:<id>')`. The launcher never gets `addons` (`helper/apps.js`). |
| `log(line)` | A line in the service log, prefixed with the id. |
| `proc`, `util` | The TV's `/proc` (the tests move it); `lanIp`, `randomInt`, `mkdirp`. |
| `fetch`, `notify`, `luna` | Only with the permission. |

There is no `exec` and nothing of the other parts of the service. This is a convention, not a sandbox: the code runs in the service.
That is why an installed add-on comes only from the fork's catalog, where every file is pinned by hash and was reviewed in a pull
request, or from a source the owner of the TV added there after a warning. A **bundled** add-on is part of the package: it gets the service's own ctx (`config`, `luna`, `profile`, `feature`, ...) as
well, so the core's code can move into one without being rewritten.

### What an add-on can give the core

`"provides": ["watch", "where"]` with `"apps": ["com.example.shows"]` (at most 6 app ids) and `"tint": "120,150,255"` (the colour of
its cards). The object `create(ctx)` returns then also has:

| Member | What it gives |
|---|---|
| `watch.items()` | Cards for [Continue watching](../launcher.md#continue-watching) under its apps: `[{key, group, title, sub, img, progress, next, whole, who, launch: {id, params}}]`, at most 20. `group` (`<word>:<name>`) is what Home keeps when a card is removed, so it must stay the same from version to version; `next`: not started, it comes next; `whole`: removing it removes the whole show; `progress` 0 to 1. `launch.id` must be one of `apps`. `img` is an address: https, or its own program on the TV. |
| `watch.now(app)` | What plays in that app now, for the phone remote: `{show, season, episode, title, state: "playing" \| "paused"}` or `null`. |
| `watch.link()`, `unlink()`, `status()` | An account linked with a code, listed in Customize > Continue watching: `link()` gives `{code, url}`, `status()` `{linked, server, state, code, url, error}` (never a key). |
| `where.search(words, {country(), installed(app)})` | Titles for [Where to watch](../launcher.md#search): `[{title, year, kind: "movie" \| "series", main, open: {params}, offers: [{provider, name, offer, price, currency, link, apps, launch: {params, exact}}]}]`. `offer` is `subscription`, `free`, `library`, `catalogue`, `rent`, `buy` or `other`; `apps` (some of its own) says which app opens it, else the service's app is looked up by `provider`; `main`: from a catalogue of where things are, listed first; `open`: the title's page in its own apps. |
| `where.key(installed)` | Its state as a short text, when it changes the answers for the same words (they are kept 10 minutes). |

The core asks `addons.providers('watch')` (or `'where'`) each time, so an add-on switched on, off, installed or removed is noticed at
once. It checks everything it gets (texts, sizes, apps, addresses), waits 9 to 10 seconds at most, and leaves out what fails.
`ctx.changed()` says the cards have changed. Installed add-ons come before the ones that ship with the package.

### Calls to LG's services

```json
"permissions": ["luna"],
"luna": [{ "uri": "luna://com.webos.audio/getVolume" }, { "uri": "luna://com.webos.service.iepg/getChannelList", "as": "com.webos.service.iepg" }]
```

`ctx.luna(uri, payload, {wait})` makes only calls that begin with a listed address, as the app that entry names (the add-on cannot
choose one), with a wait of at most 20 seconds; any other call gets `{returnValue: false}`. At most 8 entries. The index lists the
addresses, the manager shows them before an install, and an install is refused when the downloaded `addon.json` asks for another kind,
other permissions or other calls than the index.

## Install, and what is checked

1. `POST /api/addons/install {id, source}` reads the `index.json` of that source, or of the fork's catalog (at most 256 KB) and the add-on's entry: its version, kind, permissions, luna
   calls and a SHA-256 for every file (at most 60 files, 2 MB each; a path with `..`, a leading `/` or a backslash drops the entry).
2. Each file is downloaded into `addons/.staging-<id>/` and compared with its hash; one that differs refuses the whole install and
   the staging folder is removed.
3. `addon.json` is checked as the loader checks it and must match the index (id, version, kind, permissions, luna calls); the service
   file must be there.
4. The record `addons/.installed/<id>.json` is written, then the folder is moved into place. An older version is moved aside first
   (`addons/.old-<id>/`, its record beside the new one as `.installed/<id>.json.old`). The new one starts at once, also as an update:
   the old version is stopped and its code dropped, and when the new one does not start the old one is put back
   (`{rolledBack: true}`). The old one is deleted only when the new one's files verify. A write that fails (a full disk) puts it
   back at once; after a power cut it comes back at the next start, or before the next install of that add-on, when the new one is
   missing or does not verify. An add-on is only updated from the source it came from, also one that no longer loads.
5. At every start, before any of its code is read, an installed add-on's folder must hold exactly the files of its record, each with
   its hash, and no link (the folder itself neither). A file changed, added or missing, or a folder put there by hand, keeps it from
   loading (`failed`, with the reason) and it cannot be switched on. Remove it and install it again.

One install runs at a time, and an add-on cannot be removed while it is being installed. Remove calls the add-on's `stop()` before its folder goes; its code stays in memory until the service
restarts (`restartNeeded`).

To try an add-on of your own on a TV, put it in `helper/addons-bundled/` of a test build or in the catalog of a branch named in
`/media/developer/cleanyourtv/source`; a folder copied by hand into `addons/` does not run.

## API

| Request | Reply |
|---|---|
| `GET /api/addons` | `{addons: [{id, name, version, kind, description, permissions, luna, enabled, status, error, bundled}], paused}`; `status` is `running`, `off`, `paused` or `failed` |
| `GET /api/addons/catalog` | `{addons: [{id, name, version, description, kind, permissions, luna, local, source, sourceName, installed, bundled, taken, update}], errors}`: one entry per add-on and place; `taken`: the id is installed from another source |
| `POST /api/addons/install {id, source}` | `{id, version}` or `400 {error, rolledBack?}`; `source` is a source's key, none is the fork's catalog |
| `POST /api/addons/remove {id}` | `{id, restartNeeded}`; the data folder stays; a bundled add-on cannot be removed |
| `GET /api/addons/<id>` | One add-on |
| `POST /api/addons/<id>/enable {enabled}` | Stored in `config.json` (`addons.<id>.enabled`, or the option of `enabledOption`); `restartNeeded` when the service part must start or stop (not for an add-on switched by an option, which stays loaded) |
| `/api/addons/<id>/...` and a bundled add-on's `routes` | Answered by the add-on's `service.js` while it runs (404 otherwise) |

Every request goes through `helper/server.js` like any other: loopback only, our apps' origin with the per-install API token
(`helper/apitoken.js`), or a program on the TV.

## How the core reaches an add-on

`ctx.feature('addons').module(id)` is the service part of a running add-on, or `null`. A part of the core that used to call another
part directly asks for the add-on there and does nothing when it is `null` (switched off, failed, paused). The add-on never reaches
into the core except through its ctx. `ctx.feature('sonos')` gives the running add-on of that id when no part of the core has the name.
A bundled add-on that is off, paused or failed at a start may undo what an earlier run left on the TV: its `service.js` may export
`tidy(ctx)` (Sonos gives LG's volume bar back).

## Recovery

Create `/media/developer/cleanyourtv/DISABLE-ADDONS` (or `addons/DISABLE`) and restart the service: no add-on loads, bundled ones
neither, and each shows as `paused`. Remove the file to get them back.
