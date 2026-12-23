# Updating and uninstalling

## Updating

Open **CleanYourTV**. The **CleanYourTV** row updates both parts of the latest GitHub release together, the **service** (the
background part) and the **launcher** (the home screen), each checked against its SHA-256 file. The two have their own version
numbers (for example release 1.6.18 with launcher 1.5.13); the row shows the release, and the launcher's below it.

- **Home asks by itself** when a newer version is out: **Later** (it asks again the next day), **Update now**, or **Not this
  version** (it asks again when there is a newer one). The TV looks for updates a minute after it starts and every twelve hours after
  that. The question comes only on Home, when nobody is pressing keys and no menu, Live TV, search or screensaver is open, never over
  an app. **More** > **Ask on Home about updates** in the CleanYourTV app switches it off.
- The service is updated first; once it runs, it installs the launcher of the same release. It does that by itself too after an
  update from the Homebrew Channel or `ares-install`, but only while Home or this app is in front (installing a launcher brings Home
  forward), and only once for each release, so a launcher put back by hand stays.
- A launcher that does not start is replaced by the previous one, and a service that does not start by the previous files.
- **Go back to the previous launcher** returns to the launcher that was installed before this one, and names the release it came
  with (for launchers installed from 1.6.18 on). It is the previous *installed* launcher: before 1.6.18 a service updated alone
  could leave the launcher several releases behind, so this could be an older one.
- Before the setup, the app offers a newer package by itself.
- Running the [install command](install.md#1-install-the-manager-app) again also updates.
- An update from the [Homebrew Channel](install.md#from-the-homebrew-channel) (or `ares-install`) installs the package only; the
  service notices the new package within about four minutes and takes it into use, as an update from the app does. A version whose
  start failed once is not tried again.

## Update channel

**Update channel** in the manager app chooses where updates come from.

| Channel | What it follows |
|---|---|
| **Stable releases** | The latest published release, made by hand from reviewed changes on `dev`. This is the default. |
| **Dev builds** | Every change, as soon as it is on the `dev` branch: for people who want fixes early or are asked to try one. |

### Dev builds

All work lands on the `dev` branch. Every push to it builds the package (`.github/workflows/dev-build.yml`) and publishes it as
the **pre-release** named `dev`, replacing the one before. When a release is made, the release workflow turns what is on
`dev` into the next stable release. The stable updater never sees pre-releases.

| | |
|---|---|
| Follow the dev builds | **Update channel** > **Dev builds** (it shows the commit and date), then install with the **CleanYourTV** row. Expect updates several times a day. |
| Back to the stable releases | **Update channel** > **Stable releases**. The stable release is offered again, also when it is older than the dev build. |
| Install from scratch | `ssh root@<tv-ip> 'curl -fsSL https://raw.githubusercontent.com/LanceSandino/cleanyourtv-WebOS/main/install.sh \| CYTV_CHANNEL=dev sh'`. The manager then follows the dev builds. |
| Same version number | A dev build records its commit in a `BUILD` file, so a newer push of the same version is still offered. |
| Old test builds | Before service 1.6.9 every branch had its own test build (`test-<branch>`). A TV that followed one follows the dev builds now. |

!!! warning "A dev build can be less finished than a release"
    It is checked against its SHA-256 file like any release, but nobody has signed it. See [Security](security.md#dev-builds).

## Switching between LG's Home and the launcher

Switching restarts the TV (about a minute).

| Action | How |
|---|---|
| Use LG's Home | **CleanYourTV as Home** off in the manager app. |
| Use the launcher again | **CleanYourTV as Home** on, from LG's app list. |
| Over SSH | `touch /media/developer/cleanyourtv/DISABLE; reboot` for LG's Home, `rm /media/developer/cleanyourtv/DISABLE; reboot` for ours. |
| Failed boot | The Homebrew Channel's failsafe mode skips all boot scripts; reboot again. A boot that went down while Home was being replaced (a power cut, or the script killed with `kill -9`) shows LG's Home once (the service still runs); the next boot replaces it again. |

While LG's Home is selected the service still runs, so the manager app and the Input key keep working.

## Uninstalling

**Uninstall** in the manager app, or over SSH:

```sh
sh /media/developer/cleanyourtv/uninstall.sh
```

`--keep-config` keeps your settings and usage history, and `--no-reboot` restores LG's Home right away instead of restarting the TV. Uninstalling removes the apps, boot scripts and Input-key bind and
restarts the TV, which then starts with LG's Home. See [What it changes on the TV](tv-changes.md) for what is removed.
