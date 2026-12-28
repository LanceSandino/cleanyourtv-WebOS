# Service API

The service runs as root on `127.0.0.1:8765` and answers JSON. It is what the launcher, the manager and the other apps use, and
you can call it from a shell on the TV (for example over SSH).

!!! note "Who may call it"
    Requests from web pages with an `http(s)` origin are refused, so a page opened in the TV's browser cannot drive the service.
    Local apps and scripts (no `Origin` header) are accepted.

| Endpoint | Purpose |
|---|---|
| `GET /api/apps` | Installed apps, config, usage, version |
| `POST /api/launch` `{id, params}` | Launch an app |
| `GET /api/inputs` | HDMI inputs and their state |
| `GET /api/search?q=<words>` | Search on Home: `{q, groups: [{id: "have" \| "search" \| "try", items: [{app, appTitle, title?, sub?, launch: {id, params}}]}]}`: the titles in Home's rows, the apps that search themselves with the words, and the libraries to look in (Plex, Stremio, the add-ons') when no app has it; nothing is asked of any server ([Search](launcher.md#search)) |
| `GET /api/search/where?q=<words>` | Where to watch: `{q, on, groups: [{id: "where", items: [{title, year, kind, offers: [{provider, name, offer, price, currency, app?, appTitle?, launch?: {id, params}, exact?}]}]}]}`, asked of Plex's catalogue, Disney+, your Plex server, Stremio's catalogue and the add-ons that have a library; `on: false` and nothing asked when Customize > Search switched it off ([Search](launcher.md#search), [Security](security.md#search)) |
| `GET /api/running`, `POST /api/running/close` `{id}` or `{all: true}` | The running apps the launcher can close, and closing them (only listed apps; never Home or CleanYourTV's own apps) |
| `POST /api/notify` | Picture notification (on the network: `POST :8767/notify` with the token) |
| `GET /api/sonos/status`, `POST /api/sonos/find`, `/set` `{enabled, speaker, position, hideLg}`, `GET /api/sonos/wait?since=<n>` (the open volume bar's long poll) | The Sonos soundbar's volume on screen (read only); answered by the bundled add-on `sonos` (404 while it is off); see [Sonos volume on screen](sonos.md) |
| `GET /api/voice/status`, `POST /api/voice/install`, `/uninstall`, `/set`, `/listen`, `/ask`, `/forget`, `/ha-test`, `/ha-agents`; `/pair` `{only?: "ha"}` | Optional voice function and AI chat |
| `GET /api/theme/list`, `POST /api/theme/set`, `/revert` | Themes for the home screen; see [Themes](themes.md) |
| `POST /api/cards/status`, `/set` `{slot, type}`, `/place` `{slot, zip}`, `/option` `{slot, key, value}`, `/pair` `{stop?}`, `/weather` `{lat, lon, unit}`, `/ha` `{ids}`, `/ha/toggle` `{id}`; `GET /api/cards/ha/camera/<camera.id>` | Cards: the phone page for their options, the weather card's weather (Open-Meteo, kept 30 minutes), Home Assistant states (kept 20 seconds), switching an entity, a camera's picture; see [Cards](launcher.md#cards) |
| `GET /api/wallpapers/status`, `/list`, `/photo/<u\|i>/<id>`; `POST /api/wallpapers/set` `{size}`, `/pair`, `/sync`, `/remove-uploads`, `/disconnect` | Wallpapers: the photo library, the phone page and the Immich sync; see [Wallpapers](wallpapers.md) |
| `GET /api/live/status`, `/api/live/channels`, `/api/live/epg` | Live TV data |
| `POST /api/live/settings`, `/api/live/refresh`, `/api/live/reset` | Live TV setup |
| `GET /api/manager/status` | Versions, updates, options, hook state |
| `GET /api/manager/notice`, `POST` `{asked: true}` or `{skip: key}` | The update Home should ask about now: `{version, installed, key}`, or `{version: ""}` when there is none, it was asked in the last 20 hours, or that version is not wanted |
| `GET /api/appupdates` | LG's store apps with an update: `apps` (`id`, `title`, `version`, `required`: LG wants it before the app opens, `firmware`: needs newer TV software, `blocked`), `updating`, `queued`, `last` (the results). Read from LG's own list (pkgUpdate statusAll) when asked |
| `POST /api/appupdates/update` | `{"id": "..."}` or `{"all": true}`: queued and installed one at a time as LG's store installs them (pkgInstall install); never the app on screen; cancelled after ten minutes |
| `GET /api/appupdates/state` | `updating`, `queued`, `last`, without asking LG (read while updates run) |
| `GET /api/metrics` | TV health: CPU per core (`busy` %, `null` on the first reading: measuring), clock, temperature, memory and swap, free space, eMMC wear, Wi-Fi (dBm, bytes/s), uptime and the service's own use (`self`). One reading per 2 s, shared; read in the service from `/proc` and `/sys`, never the load average |
| `GET /api/metrics/processes?n=8` | The top processes by CPU (two looks 2 s apart) and by memory |
| `GET /api/metrics/exposure` | The ports that listen (`loopback` or `LAN`, the program, `what`, `how` and `tone`: `g`, `a` or `r`), our parts, boot scripts, watchdog and LG's programs the debloat stops; kept 30 s. See [What is open on the TV](security.md#what-is-open-on-the-tv) |
| `GET /api/metrics/services` | LG's running systemd services (kept a minute) |
| `GET /api/addons`, `/api/addons/catalog`; `POST /api/addons/install` `{id}`, `/remove` `{id}`, `/api/addons/<id>/enable` `{enabled}`; `/api/addons/<id>/...` | Add-ons: the ones on the TV, this project's catalog, installing (every file checked against its SHA-256), removing, switching; the rest is answered by the add-on; see [Add-ons](development/addons.md) |
| `GET /api/sources`; `POST /api/sources/add` `{code}`, `/remove` `{key}`, `/auto` `{key, on}`, `/check`, `/install` `{type, id, source}`, `/uninstall` `{type, id}`, `/pair` `{stop}` | The owner's sources and everything on offer (`sources` with host, token hint and `auto`; `items` with type, installed and offered version, `update`, `failed`, `busy`; `working`; `last`). `/install` and `/uninstall` answer at once; poll the state. They are refused while CleanYourTV is updating itself, and `/api/manager/update-service` then fails its job while one runs. A source's address, token and certificate are never returned; see [Plugins and sources](sources.md) |
| `GET /api/version` | The service's version |
| `GET /api/tv` | What the service found out about this TV and the decisions that follow from it (Input key mode, notification window, tested firmware) |
| `GET /api/service` | The service's version, its Node.js version and which parts are running (a part that failed to load is listed with the reason) |

## Examples

```sh
# launch an app
curl -X POST localhost:8765/api/launch -d '{"id":"com.palm.app.settings"}'

# show a picture notification without a token (from the TV itself)
curl -X POST localhost:8765/api/notify -d '{"title":"Hello","text":"From a shell","seconds":8}'

# the service version and updates
curl -s localhost:8765/api/manager/status
```

See the pages for [Live TV](live-tv.md), [Picture notifications](notifications.md) and [Voice](voice.md) for their bodies.
