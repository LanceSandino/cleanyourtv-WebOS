# Plugins and sources

**More** > **Plugins** in the manager app shows what is installed on the TV beside CleanYourTV itself, and what else can be installed:

- **add-ons**: parts of the service, loaded by CleanYourTV ([Add-ons](development/addons.md));
- **programs**: anything else, such as a server program or an app package, installed by a script it brings.

They come from this project's catalog, and from **sources** you add yourself. A source is a list that someone publishes on an https
server, much like a tap in Homebrew.

!!! warning "Only sources of people you trust"
    What is installed from a source runs with full control of the TV (as root). Checking each download against the list protects
    against a damaged or swapped file, not against a source that means harm.

## Adding a source

**More** > **Plugins** > **Add a source…**, then:

- **With your phone**: scan the code and paste the source's address or setup code. The page is served by the TV on port 8793, needs
  the code shown on the TV, and closes with the screen (at most after ten minutes, and after the eighth wrong code).
- **Type the address** with the remote's keyboard.

You can give:

| What | Example |
|---|---|
| The https address of the folder that holds `index.json` | `https://raw.githubusercontent.com/example/plugins/HEAD/addons` |
| A repository on GitHub (its `addons` folder is read) | `https://github.com/example/plugins` |
| A setup code, for a server that asks for a token or has a certificate of its own | `cysrc1.…` |

The TV reads the list first and adds nothing when there is none. It takes at most 8 sources. A source that calls itself
CleanYourTV is shown with its server's name instead.

A setup code is `cysrc1.` followed by base64url JSON `{"u": "https://…", "t": "<token>", "ca": "<root certificate, base64 DER>"}`.
`u` may have a path, `t` is sent as `Authorization: Bearer <token>`, and `ca` (optional) is then the only certificate trusted for that
server. With a token or a certificate, redirects are not followed. The code is a secret: the TV keeps it in `config.json` (readable by
root only) and shows only the host and the token's last four characters.

## Installing and updating

Choose a plugin under its source and confirm. A newer version shows as "0.4.1, update to 0.4.2". An update comes only from the source
the plugin was installed from. **Remove** on a source leaves what it installed; adding the same address again takes it up again.

**Automatic updates** are off until you switch them on for a source. Then, two minutes after the service starts and every six hours,
new versions of what you installed from it are installed. Nothing new is ever installed by itself. A program is left alone while it
says it is busy or one of its apps is in front. A version that did not work is not tried again automatically; you can try it yourself.

While something is being installed or removed, CleanYourTV does not update itself: the update is refused with a message (a package
installed by another app is applied afterwards). While CleanYourTV updates itself, nothing is installed or removed.

When an update of CleanYourTV fails and it goes back to a version from before sources, your sources are set aside in
`backup/sources.json` (readable by root only), because that version would give their tokens to the launcher page. They come back by
themselves with the next version that knows sources.

## Making a source

A source is a folder served over https:

```
addons/
  index.json          written by tools/addon-index.js
  catalog/hello/      an add-on: addon.json and its files
  programs.json       your list of programs
  programs/demo-1.0.0.tgz
```

`programs.json`:

```json
{
  "name": "Example",
  "programs": [
    {
      "id": "demo",
      "name": "Demo",
      "version": "1.0.0",
      "description": "A small server.",
      "apps": ["com.example.app"],
      "archive": "programs/demo-1.0.0.tgz"
    }
  ]
}
```

Run `node tools/addon-index.js addons` in a checkout of this repository. It writes `addons/index.json`:

```json
{
  "name": "Example",
  "addons": [],
  "programs": [
    {
      "id": "demo",
      "name": "Demo",
      "version": "1.0.0",
      "description": "A small server.",
      "apps": ["com.example.app"],
      "archive": "programs/demo-1.0.0.tgz",
      "sha256": "<64 hex characters>",
      "size": 1234
    }
  ]
}
```

`id` is lower-case letters, digits and hyphens (2 to 32), `version` is `x.y.z`, `apps` (at most 6) are the ids of the apps that use the
program, and an archive is at most 200 MB. Unpacked it may hold 5000 files, and reading stops at the archive's end block.

### The control script

A program's archive (`.tgz`, plain files and folders only: a link or a path with `..` refuses it) holds a file `control` at its top
and whatever it needs:

```sh
tar -czf programs/demo-1.0.0.tgz -C demo control server
```

The TV runs it as `sh control <command>` in the unpacked folder:

| Command | What it does | Time limit |
|---|---|---|
| `busy` | exit 0: in use now, do not update or remove | 10 s |
| `install` | put the new version in place | 180 s |
| `check` | exit 0: the new version runs (asked every 3 s) | 60 s in all |
| `rollback` | put back what was there before `install` | 120 s |
| `remove` | take the program off | 120 s |

The environment holds only `PATH`, `CYTV_PROGRAM_ID`, `CYTV_PROGRAM_VERSION` and `CYTV_PROGRAM_DATA`, a folder of the program's own
that stays across updates and removal. When `install` or `check` fails, `rollback` runs. `install`, `check` and `rollback` have the whole
unpacked archive; afterwards only `control` is kept, so `busy` and `remove` must not need other files of the archive. `busy` is asked of
the version installed now.

An install cut off by a restart is dealt with at the next start: the script that is still running is ended (with its process group),
then `rollback` runs, and the version counts as one that did not work.

A small example:

```sh
#!/bin/sh
D="$CYTV_PROGRAM_DATA"
case "$1" in
  busy) [ -f "$D/playing" ] ;;
  install)
    [ -f "$D/server" ] && cp "$D/server" "$D/server.before"
    cp server "$D/server" && chmod +x "$D/server" && { "$D/server" >/dev/null 2>&1 & echo $! > "$D/pid"; } ;;
  check) kill -0 "$(cat "$D/pid")" ;;
  rollback)
    [ -f "$D/pid" ] && kill "$(cat "$D/pid")"
    if [ -f "$D/server.before" ]; then mv "$D/server.before" "$D/server"; "$D/server" >/dev/null 2>&1 & echo $! > "$D/pid"
    else rm -f "$D/server" "$D/pid"; fi ;;
  remove) [ -f "$D/pid" ] && kill "$(cat "$D/pid")"; rm -f "$D/server" "$D/pid" ;;
esac
```

A program that should start with the TV sets that up itself in `install` (for example a script in
`/var/lib/webosbrew/init.d/`) and takes it away in `remove`. The example's `install` does not stop an old server that still runs;
yours should.
