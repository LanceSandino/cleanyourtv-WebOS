# The manager app

**CleanYourTV** in LG's app list sets up, updates and removes everything. The left side of the screen explains the focused row.

![Manager app](screenshots/manager.jpg)

| Row | Function |
|---|---|
| CleanYourTV | The installed release (and launcher); updates the service and the launcher together when a newer release is out. |
| Check for updates | Asks GitHub for the latest release. The row above it shows the day that release came out. |
| Update channel | Follow the stable releases or the [dev builds](managing.md#dev-builds). |
| Ask on Home about updates | On: Home asks when a newer version is out, at most once a day. Off: updates are only found here. |
| Update source | Where updates and themes come from: this project's repository. Another one (a file on the TV can name one) shows a warning. |
| Go back to the previous launcher | Appears after a launcher update; names the launcher and the release it came with. |
| CleanYourTV as Home | **Use CleanYourTV as Home** (LG's Home or ours; the TV restarts) and the optional **Learn the Home key**. |
| Wallpapers | Your own photos behind Home: the phone page (uploads and Immich), counts, **Sync now**, **Picture size**, **Remove all uploads** and **Disconnect Immich**. See [Wallpapers](wallpapers.md). |
| Cards | A card for each place of the theme (Lock Screen, Bloom, Horizon), the phone page for their names, texts and options, and a link to Home Assistant; see [Cards](launcher.md#cards). |
| Live TV | **Show Live TV** (off hides it in the launcher and Inputs list and leaves the Guide button to LG), the **Playlist** (set up from your phone with a QR code and a 6-digit code), **Refresh playlist and guide**, **Learn the Guide key**, **Clear recent channels** and **Remove the playlist**. See [Live TV](live-tv.md). |
| Input key | The takeover switch, **Learn the Input key**, **Input key shows** (the Inputs list over the running app, ready in the background or started when pressed, or the launcher's own list). See [The Input key](input-key.md). |
| Debloat | The groups of the [debloat](debloat.md) (ads, LG's ad service for apps, viewing tracking, telemetry logs, suggestions, LG's unused network services, LG's pre-loading of apps, LG's ad and promotion settings, and HbbTV, LG's content miner from the start and LG's online services, off unless you switch them on), each on or off, **Check that it works** and **Switch all on** / **Switch all off**. |
| Phone remote | Pair a phone as the TV's remote (a QR code), the phones paired (OK removes one), on or off. See [Phone remote](remote.md). |
| App updates | The apps from LG's store that LG has an update for (LG looks at every start and once a day), each with its version: OK updates one, **Update all** updates them one after the other, as LG's store does (from LG's servers, with the TV's own sign-in). The app on screen is not updated (close it first); an app that needs newer TV software first is listed but not offered, since the TV's software updates are blocked to keep root; an update not done in ten minutes is cancelled. The last results are listed below. |
| Telnet (Homebrew Channel) | Shows whether the Homebrew Channel's telnet server (an open root shell for anyone on your network) is off, and switches it from the next start of the TV, only when you choose. |
| LG's web inspector (port 9998) | On by default: WebAppMgr starts without its web inspector, which LG opens to the whole network with no password. Shows whether it is closed (or closed only from the next start), and switches it from the next start of the TV, only when you choose (off for a developer's `ares-inspect`). See [Security](security.md#what-this-changes-on-a-tv). |
| API token | Whether the service requires its token from pages yet: once all our apps have sent it back, only they can use the service. |
| TV health | The processor per core (with each core's clock), temperature, memory and swap, free space of `/var`, `/tmp` and `/media/developer`, the flash's wear, the Wi-Fi signal and traffic, how long the TV has been up and this service's own use, read every 2.5 s while the screen is shown. **Top processes** (by processor and by memory, read every 5 s while shown), **Open ports and services** (every port that listens, who holds it, whether the network can reach it and how it is guarded, in green, amber or red; our parts, boot scripts and watchdog; LG's programs the debloat stops) and **LG's running services**, read only when opened. See [What is open on the TV](security.md#what-is-open-on-the-tv). |
| More | **Home Assistant**: its address and long-lived access token (set up from your phone), **Test the connection** and **Forget Home Assistant**; Voice and the Home Assistant cards use it. **Language**: the language of every screen, Automatic (the TV's) or one of the translations with how complete it is; see [Translations](https://github.com/LanceSandino/cleanyourtv-WebOS/tree/dev/i18n). **Voice**: optional; installs the speech recogniser (about 80 MB), learns the voice button, tries it, sets where the text goes (see [Voice](voice.md)). **Network notifications**: switch, address, token (also as a QR code for a phone) and an example for sending [picture notifications](notifications.md) from other devices. **Sonos volume on screen**: shows a Sonos soundbar's volume over any app when it changes, the speaker (automatic or from a search), the place on screen and whether LG's own volume bar is hidden meanwhile; see [Sonos volume on screen](sonos.md). **Plugins**: the add-ons and programs on the TV (on, off or failed, with the reason), switching one off or on, removing an installed one, installing from this project's catalog or your own sources after a confirm that says where it comes from and what it may do, updating, and the sources with their automatic updates; see [Plugins and sources](sources.md). |
| Share log | A QR code that opens a masked diagnostic report on a phone, with a **Copy** button. |
| Fix the picture | For a black picture with only the sound or the subtitles in every app: LG's logs are kept on the TV, then **Restart the media services** (the TV stays on) or **Yes, restart the TV**. See [Troubleshooting](troubleshooting.md). |
| Reset Home customization | Puts the launcher's dock, top buttons, hidden apps, app order and clock back to the defaults, after a confirmation. The theme stays. |
| Uninstall | Removes everything and restarts the TV. |

![TV health: the processor per core, temperature, memory, swap and storage, with the focused row explained on the left](screenshots/tv-health.jpg)

## When the service is not running

The manager works without the service for two things: checking for a newer package and installing it, so a broken service can
be repaired from the TV. It follows the same **Update channel** as the service: on the dev channel it offers the dev build's package.
**Set up now** starts from the options that are already saved (Input key, Debloat), so setting up again does not switch them back
on.

## Share log

**Share log** opens a short-lived page on your local network (port 8768 or higher, a random address, ten minutes). Scan the
QR code with a phone on the same network. It works even when the service is not running, so it can also report a failed setup.

The report is **masked**: addresses, MAC addresses and URL paths are replaced, and the values of `token`, `key`, `password`,
`pass`, `secret` and `apikey` are removed. It holds the TV model and firmware, the versions, LG's stock Home app, the mounts and
boot scripts, whether our apps are registered, your options, the remote key codes seen by the input hook, the service status, the
setup log, the last lines of the service log and the input hook log. Attach it to bug reports.
