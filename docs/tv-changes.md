# What it changes on the TV

Only the takeover of Home, the debloat's stubs and `/etc/hosts` lines and the copy of LG's WebAppMgr start script without its web
inspector are applied in RAM at boot, as mounts. Everything else is stored in
the writable partitions listed below and stays after a reboot until you uninstall. Nothing under `/usr`, `/etc` or the firmware
is modified on disk, and a reboot without the boot scripts brings LG's Home back.

The optional voice download (about 80 MB) is stored in `/media/developer/cleanyourtv/voice` and stays until **Remove voice** or the
uninstall. Optional features contact other services only when you switch them on; see [Security](security.md).

## Files

| Where | What |
|---|---|
| `/media/developer/cleanyourtv/` | The service (`helper.js` and modules), the launcher (`app/`), scripts, `config.json`, `usage.json`, the backup of the original state in `backup/`, downloaded themes in `themes/`, the weather card's last answers in `weather.json`, Live TV data in `live/`, the optional voice download in `voice/` |
| `/media/developer/apps/usr/palm/applications/` | The apps `com.cleanyourtv.manager`, `.picker` and `.notify` |
| `/media/developer/apps/usr/palm/services/com.cleanyourtv.manager.service/` | The installed package contents |
| `/var/lib/webosbrew/init.d/` | Boot scripts `10-cleanyourtv-home` and, with debloat on, `15-cleanyourtv-debloat` (links into the folder above) |
| `/home/root/.config/lginputhook/keybinds.json` | Our binds for the Input key (and the voice key); other binds are left alone |
| `/media/developer/cytv-setup.log` | The setup log |

## At boot

1. The Homebrew Channel runs the boot scripts in `/var/lib/webosbrew/init.d/`.
2. `10-cleanyourtv-home` starts the service, closes LG's web inspector (port 9998) unless that is switched off: a copy of LG's
   `/etc/systemd/system/scripts/webapp-mgr.sh` without `--remote-debugging-port=9998` (`/tmp/cleanyourtv-webapp-mgr.sh`) is
   **bind-mounted** over it and WebAppMgr is restarted once, before Home is taken over, on webOS 25 and newer (see
   [Security](security.md#what-this-changes-on-a-tv)).
   With the debloat on it starts the debloat at once (step 3). Then, unless `/media/developer/cleanyourtv/DISABLE` exists, it
   replaces LG's Home. How
   depends on LG's Home app as it came with the TV (`helper/tvprofile.js`, `homeTakeover`; see
   [what differs between webOS versions](tested-tvs.md#what-differs-between-webos-versions)):

    - **LG's Home is a flutter or web app** (webOS 24 and newer): a directory holding the launcher is **bind-mounted** over LG's Home
      app (`/usr/palm/applications/com.webos.app.home`). Its `appinfo.json` is derived from this TV's own stock Home, so nothing of
      LG's is shipped. The system app manager (`sam`) then reads the new Home: first without a restart (`rescan-home.sh`: the UI
      language is set to the bare language, `it-IT` to `it`, for a moment and back, and `sam` scans every app folder again when it changes;
      the picture of an HDMI input stays), and only where `sam` still reports LG's Home after that, by restarting it. A file
      `home-rescan-off` in the service folder skips the first step. If the TV loses power during that moment, the next boot puts the
      language back (`locale-ui.restore`); while that file is still there (the settings service was not ready), the boot restarts `sam` instead of rescanning.
      On some TVs LG's AirPlay service crashes on that language change, and LG then reboots at the next power-off instead of going to
      standby. So the crash report of that one service, made after the change, is removed from `/tmp/var/log/reports/librdx` (in RAM);
      any other crash report stays.
    - **LG's Home is a native program** (webOS 5 to 23): `home-standin.sh` is **bind-mounted** over that program (its path comes from
      the stock Home's `appinfo.json`, usually `/usr/bin/com.webos.app.home`) and LG's running Home is stopped once. LG's Home
      manifest stays in place and the app manager is not restarted: it starts the stand-in whenever Home is launched. The stand-in
      asks `webapp-mgr` to open the launcher directory as `com.webos.app.home` and tries to register with the app manager as Home,
      so the Home key shows the open launcher again. If the launcher is not open in `webapp-mgr` within 30 seconds, the stand-in is
      removed and LG's Home comes back until the next reboot. A file `/media/developer/cleanyourtv/home-method` holding `mount`
      makes such a TV use the first way. The way that worked is kept in `home-takeover`, so the next boots mount the stand-in first,
      before anything else starts, and LG's Home is on the Home key for a shorter time after a boot. When LG's app manager restarts
      (it can when the TV goes to standby), the stand-in closes the launcher and ends, so the new app manager starts Home afresh. The
      watchdog also checks that the TV, when on, has something in front: if not, it sets Home up again, and after two tries brings
      LG's Home back until the next reboot. It also closes the launcher when the app manager has Home running without the stand-in.

   Whenever the app manager is restarted on a TV with LG's native Home or on webOS before 7 (the first way when its rescan does not
   take, or the setup registering our extra apps), the services that talk to it (`eim`, `webapp-mgr`, `preload-manager`,
   `memorymanager`, those the TV has) are restarted after it (`after-sam.sh`). Without that, apps stopped opening, an HDMI input lost its picture and HDMI-CEC control
   stopped (issues 14, 23 and 24). Each step is written to `/tmp/cleanyourtv-boot.log`, which **Share log** includes.
   On webOS 26 (SDK 11) with the flutter or web Home, the same hook restarts `arccontroller` and `umediaserver` after the app manager,
   if they run. On an OLED65C35LA HDMI ARC to the soundbar stayed silent although the right output was chosen and the controller was
   running, and restarting that controller brought the sound back (issue 21, found by karim7878). On a 50NU850BPSA `umediaserver` lost
   its subscription to the app manager's foreground apps, so every video app showed a black screen (pull request 73). On webOS 25 (SDK 10)
   with the flutter or web Home it restarts `videooutputd` and then `umediaserver` (issue 122: on an OLED65B2RLA a video app now and then
   played with a black picture after the takeover, because the media services had no foreground app; restarting those two brought picture
   and sound back). The ARC controller is left alone there; eARC keeps working. Other webOS 25 TVs were fine without it, so a file
   `after-sam-services` in `/media/developer/cleanyourtv/` replaces the list on one TV (an empty file switches it off; updates leave it).
   When the rescan of the first way works, the app manager is not restarted and none of these services are restarted at boot.
3. The debloat, if it is on, runs as soon as the boot scripts start (about 45 seconds after the TV starts, on a webOS 25 TV), before
   LG's activity manager starts its ad and tracking services, and once more when LG's boot is done (LG's `/tmp/boot-done`, about
   85 seconds). See [Debloat](debloat.md).

Every bind mount lives in RAM. A reboot without the boot scripts, or the Homebrew Channel's failsafe mode, leaves LG's Home and
WebAppMgr as they were.

## While it runs

On webOS 25, while the service runs:

- With **Sonos volume on screen** and **Hide LG's volume bar** on, while the sound goes to the soundbar, it keeps
  `com.webos.surfacemanager.json` (`{"volumeOSD":false}`) in the country folders of LG's configuration layer in RAM,
  `/var/run/tvconfig/rmm/<country>/` (a record in `/tmp/cleanyourtv-lgconfig.json`) and asks LG's configuration service to read its
  settings again, so LG's volume bar stays away. See [Sonos volume on screen](sonos.md#lgs-own-volume-bar).
- With the debloat group **Stop LG pre-loading apps** on, it tells LG's preload manager not to pre-load the apps it would (all but Home
  and the Homebrew Channel's), with the preload manager's own call; that is held in its memory (the list in
  `/tmp/cleanyourtv-lgpreload.json`). See [Debloat](debloat.md#lgs-pre-loading).

A restart of the TV clears both.

## Processes and ports

| What | Port |
|---|---|
| The service (`node helper.js`), running as root | `127.0.0.1:8765` |
| The input hook, injected into LG's input service (`lginput2`; other input processes only on firmware without it) | none |
| Short-lived pages (Live TV pairing, share log, voice setup) and the optional notification endpoint | [Security](security.md#what-this-changes-on-a-tv) |

## What the uninstall removes

The apps, the boot scripts, the Input-key and voice-key binds, the debloat changes and the folder
`/media/developer/cleanyourtv` (with `--keep-config`, the settings and usage history stay). The TV then restarts with LG's Home.
