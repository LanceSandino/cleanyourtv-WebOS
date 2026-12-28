# Sonos volume on screen

When the TV's sound goes to a Sonos soundbar, over HDMI ARC/eARC or an optical cable, LG's own volume display shows no number: the
volume is the soundbar's, not the TV's. This option shows the soundbar's volume as a small bar with the number over whatever is on
screen, each time it changes, whether it was changed with the TV's remote, the Sonos app or the buttons on the bar. Meanwhile LG's
own bar, which has no number to show, is hidden (on webOS 25; see [LG's own volume bar](#lgs-own-volume-bar)).

It is **off by default** and it **only reads** the volume. Nothing in it can change the volume, mute or any other setting of the
speaker.

It ships as a bundled add-on, **Sonos volume**: **More** > **Add-ons** switches it off as a whole (after a restart), and its row
under **More** goes with it. LG's own volume bar comes back.

## Switch it on

In the manager app: **More** > **Sonos volume on screen** > **Show the Sonos volume**.

| Row                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Show the Sonos volume** | On or off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Speaker**               | **Automatic** (the default) follows the only Sonos soundbar on the network (Playbar, Playbase, Beam, Arc, Ray or Amp), or the only Sonos player when there is just one. Once a soundbar has been followed it is remembered, and only that soundbar is followed from then on: when it misses a search (asleep, just after the TV wakes), it is asked first at the address where it last answered, then searched for, then looked up by its network card's address in the TV's own neighbour table (a Sonos player's id contains that address), and never swapped for another speaker that answered. Choosing the row searches the network and lists every player with its room and model, so you can choose one; that is needed when there are several soundbars. |
| **Place on screen**       | Top left (the default), top right, bottom left or bottom right. Picture notifications keep their own place; the volume shows beside them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Hide LG's volume bar**  | On by default: while **Show the Sonos volume** is on and the TV's sound goes to the soundbar (HDMI ARC/eARC or optical), LG's own volume bar stays away, so only this bar shows. Off: both show. On a TV where this was not tried it says _not available on this TV_.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Now**                   | What it reads now: the volume and whether it is muted, or why it cannot follow the speaker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The bar appears for three seconds after the last change, only while the TV's screen is on and its sound goes out to an external
device. With the TV's own speakers LG shows its own volume, so the bar stays away. Muting shows the bar with a crossed-out speaker.

## LG's own volume bar

With the sound on a soundbar, LG still shows its own volume bar when the remote's volume keys are pressed, only without a number.
On webOS 25, LG's surface manager draws that bar only while one of LG's settings, `com.webos.surfacemanager.volumeOSD` in LG's
configuration service (configd), is not `false`, and it follows that setting while the TV runs. **Hide LG's volume bar** sets it to
`false`, and only while it applies:

- The service writes one small file, `com.webos.surfacemanager.json` holding `{"volumeOSD":false}`, into each country folder of
  configd's layer _TV Region Manager Options_, `/var/run/tvconfig/rmm/<country>/`, which is in RAM and outranks LG's built-in
  settings. Then it asks configd to read its settings again (`luna://com.webos.service.config/reconfigure`), as LG itself does at
  every start. No file of LG's is changed, nothing is mounted, and it never replaces or removes a file it did not write (it keeps a
  record in `/tmp/cleanyourtv-lgconfig.json`). Version 1.6.19 used `/var/run/tvconfig/remote/`, which configd turned out to read only
  at boot, before that folder exists; the service removes that old file.
- It removes the file again (and asks configd to read again) as soon as the option, or **Show the Sonos volume**, is switched off,
  or the TV's sound goes anywhere but HDMI ARC/eARC or optical: the TV's speakers, headphones or a Bluetooth speaker then get LG's
  bar as usual. The sound output is looked at every 20 seconds.
- The remote's volume and mute keep working as before; only LG's bar on screen (and its mute icon) stays away. While the soundbar is muted, a small
  struck-through speaker stays in a top corner (the one the bar does not use) until the sound comes back. A restart of the TV
  brings LG's bar back by itself; the service hides it again once it runs.

By hand, from a shell on the TV:

```sh
cat /var/run/tvconfig/rmm/*/com.webos.surfacemanager.json   # {"volumeOSD":false} while LG's bar is hidden
rm /var/run/tvconfig/rmm/*/com.webos.surfacemanager.json && \
  luna-send -n 1 -w 15000 -f luna://com.webos.service.config/reconfigure '{}' </dev/null   # LG's bar back until the service hides it again
```

## How it works

1. **The remote's volume keys, over HDMI.** With the sound on HDMI ARC/eARC, the soundbar reports its new volume to the TV by
   itself about a tenth of a second after each press of the remote's volume or mute key (HDMI-CEC's _Report Audio Status_). A small
   program of the service, `cytv-cec`, listens for those reports in the kernel's monitor mode, which can send nothing on the HDMI line
   and leaves LG's own HDMI control as it was; it runs while the option is on. That is the soundbar's real number, without the
   network, and it works for any soundbar that reports its volume, Sonos or not (_Now_ adds _over HDMI_). For a few seconds after such
   a report the network's readings are left out, so a late event from the speaker cannot move the bar back.
2. **Finding the speaker.** The service asks the local network which Sonos players there are (SSDP, the way the Sonos app finds them)
   and reads each one's description: its id, room and model. The chosen speaker is saved by its id, so it is found again when its
   address changes.
3. **Following the volume (the Sonos app, the bar's buttons).** The service reads the current volume and mute (UPnP `GetVolume` and `GetMute` on port 1400 of the
   speaker) and subscribes to the speaker's volume events. From then on the speaker tells the TV about each change, at once. The
   subscription is renewed every 15 minutes and dropped when the option is switched off.
4. **When the events do not arrive.** If no event reaches the TV within eight seconds (a firewall between the two, for example), the
   service reads the volume once a second instead, and only while the screen is on.
5. **Showing it.** A change starts the hidden notify app (the one that shows [picture notifications](notifications.md)) with the
   new volume. It does not take the remote, and the remote's volume and mute keys do not close it. Starting that app takes 1 to 3
   seconds on webOS 25, so its window is kept ready there, empty and transparent: the service opens it a minute after the TV started
   and again after standby, on every app and HDMI input, and looks every 15 seconds whether it is still there. While it is open, the
   page waits on the service for the next change (a request on the TV's own loopback address, with the same token as the other
   apps), and the service answers it as soon as the volume changes: the bar moves at once, without starting the app again. Only one
   start of the app runs at a time; changes that come meanwhile show as the latest value. A press while the
   screen or the soundbar is just waking (after LG's screensaver, a film, a change of input) is looked at again for about two
   seconds, so it shows once they are there. If the TV closes the window three times in ten minutes, it is left closed until the TV
   wakes again, and a change then starts the app. Below webOS 25 the window could take the remote, so it is not kept ready: it opens
   with the first change, stays for ten minutes over an app, and closes with the bar over an HDMI input. While the option is off
   nothing waits, and a waiting page is told to stop when the option is switched off or the screen is off.

No Sonos account, no internet and no Sonos app are involved: everything stays on your local network.

## When it does not show

- **Now** says _No Sonos speaker found_: the TV and the speaker must be on the same network (the same Wi-Fi or LAN, no guest network
  in between). **Speaker** > **Search again**.
- **Now** says _several speakers: choose one_: there are several soundbars; choose yours under **Speaker**.
- **Now** shows the volume, but nothing appears on screen: check that the TV's sound output is the soundbar (LG's **Sound Out**
  setting), and that the volume really changes on the speaker.
- **Now** says _No Sonos speaker found · the remote's volume is read over HDMI_: the remote's keys still show the bar (over HDMI);
  only changes made in the Sonos app need the speaker on the network.
- **Now** says _read every second_: the speaker's events do not reach the TV. It still works, a little later than with events.

The service log (`/tmp/cleanyourtv-helper.log` on the TV) has a line for each step, starting with `sonos:`. Each change that is
shown adds one line with where its time went, in milliseconds since the change reached the TV:

```text
sonos: bar 24 (event): checks 35 ms, wake 36 ms, shown 52 ms
sonos: bar 31 (poll, 2 more merged): checks 140 ms, launch 141 ms, shown 1630 ms
```

`event` or `poll` says how it arrived (a poll reads once a second, so the change itself may be up to a second older); `checks` is when
the TV's screen and sound output were known (0 to 1 ms when they had been read within the last minute); `wake` means it was handed to the open bar, `launch` that the notify app
was started for it (`wake, no answer, launch`: the open bar did not take it, so it was started); `shown` is when the bar said it showed
it (`-`: it never said, for example because its window closed); `merged` counts the changes that came before it went out. These lines
are written only while the option is on, to the log in RAM, nothing to the TV's flash.

## For developers

The code is the bundled add-on `helper/addons-bundled/sonos/`. `hdmivolume.js` runs `native/cec/cytv-cec` (C source beside it; `sh native/build.sh` rebuilds it static for the TV's 32-bit
ARM in a Debian container and writes `native/SHA256SUMS`, which the tests check) and turns its lines into readings. `service.js` holds the search, the subscription and the event port; `notify/app` draws the bar (`kind: "volume"`, launched only
by the service itself); `lgvolume.js` hides and shows LG's bar, on the TVs `helper/tvprofile.js` allows (`lgVolumeBar`). Service API, on `127.0.0.1:8765`:

| Endpoint                                                     | Purpose                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/sonos/status`                                      | On or off, the chosen speaker (`null`: automatic), the speaker followed, the place, `hideLg` and `lgBar` (LG's own bar: `shown`, `hidden` or `unsupported`), the state (`off`, `searching`, `listening`, `not found`, `error`), `events` or `polling`, the volume and mute, `hdmi` (the soundbar's reports over HDMI: `off`, `starting`, `listening`, `stopped`, or `unsupported` on a TV without a CEC line) |
| `POST /api/sonos/find`                                       | Searches the network (about three seconds); answers `{speakers: [{id, name, model, theater}]}`                                                                                                                                                                                                                                                                                                                |
| `POST /api/sonos/set` `{enabled, speaker, position, hideLg}` | Changes the settings; `speaker` is an id from the last search, or `""` for automatic                                                                                                                                                                                                                                                                                                                          |
| `GET /api/sonos/wait?since=<n>`                              | For the open notify app: answered as soon as there is a change newer than `n` (the volume bar's launch parameters with its `seq`), `{idle: true}` after 30 s without one (with `stay`, the seconds to stay open, where the window is kept ready), `{stop: true}` while the option is off or after a wait with the screen off                                                                                                                                                          |

The tests (`tools/test/sonos.test.js`) run against stand-in players on the computer, and check that every request a player receives
is a search, a description, `GetVolume`, `GetMute` or a subscription.
