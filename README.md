# Console Launcher

A couch-friendly, controller-driven media console. On Linux it can be the whole desktop (a "Console"
login session) or an app on your normal desktop; on Windows and macOS it runs as an app. Apps appear as
a crate of record sleeves; pick one with the d-pad and it opens fullscreen. Built with Electron, plus a
small controller service (Python on Linux, PowerShell on Windows) that turns any gamepad into a virtual
keyboard and mouse so every app is controllable, and gives you a Guide button that returns you home.

## Features
- Vertical record-sleeve shelf with ambient colour glow, spinning vinyl and UI sounds
- YouTube TV embedded in the launcher; other web apps open fullscreen in Chromium (Widevine)
- Native apps: Stremio Enhanced (auto-fullscreen), Steam Big Picture, RetroArch
- Settings: display (resolution, refresh rate, scale; in the Console session, with a 15 s
  keep-or-revert check, saved per screen), show/hide/reorder apps, Wi-Fi (scan, join with the on-screen keyboard, forget),
  Bluetooth (pair controllers and headsets, connect, remove), volume, audio output, sounds, clock, cursor speed
- Power menu: sleep, restart, shut down, sign out / quit
- Guide button (or Select+Start) closes the running app and returns to the launcher

## Updates
The launcher updates itself from this repo. It runs `git fetch` 20 s after start and every 6 h after that,
shows an "Update available" badge, and lists the new commits under Settings → Software update.
Press A there to install: it fast-forwards and restarts the launcher. With "Install updates
automatically" on, it installs on its own, but only while you are on the home screen. A copy with
local edits or local commits is never touched; update it with git yourself.

## Run
    ./run.sh

Requires: `electron`, `python3`, `chromium` (for web apps), `xdotool` (Stremio fullscreen),
`pactl` (volume; PipeWire's `pipewire-pulse` provides it), `nmcli` (network status). Your user needs read access to `/dev/input`
(`input` group) and `/dev/uinput` for the controller service.

Volume (triggers, Settings) goes to the output you actually hear: when the default output is a DSP
filter such as Omarchy's equalizer, it changes the speakers or headphones underneath, like the desktop's
volume keys do.

## Run it as an app on your desktop
    ./install-app.sh           # adds "Console" to your app launcher (no sudo); --remove to undo

Or start `./run.sh` from anywhere (Roost, a terminal, a keybinding). Only one copy runs; starting it
again brings the running one forward. It opens fullscreen; F11 switches to a window.
On **Hyprland** (e.g. Omarchy) it works like the session: Guide goes home and the app keeps running
behind it, apps are focused and made fullscreen with `hyprctl`. On other desktops Guide closes the app.

## Console session (Linux desktop environment)
The launcher can be the whole desktop: a "Console" login session runs it on the
[labwc](https://labwc.github.io) compositor with its own config in `session/labwc/`.

    sudo pacman -S labwc                 # or your distro's package
    sudo ./install-session.sh            # adds "Console" to the login screen
    sudo ./install-session.sh --autologin  # boot straight into it (SDDM, GDM or greetd)
    sudo ./install-session.sh --uninstall

In the session:
- Apps open fullscreen with no window borders, panels or desktop shortcuts.
- **Guide goes home without closing the app.** The shelf marks it *Running*: A resumes it, Y closes it,
  and Guide on the home screen also resumes it. Opening a different app closes the running one.
  Web apps are paused while you are home.
- The launcher is supervised (`session/supervisor`): it restarts after a crash and after an update,
  and *Power → Sign out* ends the session. Logs: `~/.local/state/console-launcher/launcher.log`.
- **Screen off and sleep:** Settings → *Screen off after* (default 15 min) and *Sleep after* (default never).
  Anything playing sound, a controller press, or (with `swayidle`) keyboard/mouse counts as activity.
  The press that wakes the screen is swallowed, so it doesn't also open something. Power → Sleep suspends.
  Optional: `sudo pacman -S wlopm swayidle`. With `wlopm` the TV really switches off (without it the
  screen just goes black), and with `swayidle` the keyboard and mouse count too.
- Keyboard escape hatches: Super+Esc = home, Ctrl+Alt+T = terminal, Ctrl+Alt+Backspace = leave.

How it raises itself: Wayland gives apps no way to bring their own window forward, so the controller
service presses F13 on its virtual keyboard and `rc.xml` binds F13 to "raise the window titled Console".
Without the controller service it falls back to `wtype`.

Outside the session (e.g. run from your normal desktop) Guide closes the app as before.

### Testing the session without logging out
Run it headless and drive it with `wtype` / screenshot it with `grim`:

    XDG_RUNTIME_DIR=/tmp/ct WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 CONSOLE_NO_PAD=1 \
      CONSOLE_DEBUG=1 CONSOLE_APPS=/path/to/test-apps.json ./session/console-session
    # then with XDG_RUNTIME_DIR=/tmp/ct WAYLAND_DISPLAY=wayland-0: wtype -k Return; grim shot.png

`CONSOLE_NO_PAD` skips the controller service (its uinput devices would land in your real desktop),
`CONSOLE_APPS` swaps the shelf, `CONSOLE_DEBUG` copies the UI's console to the log.

## Windows and macOS
The same launcher runs as a fullscreen app (`--windowed` for a window, F11 toggles). Apps close when you go
home; there's no session or multitasking there. Settings has volume, audio output, Wi-Fi and Bluetooth on
both, and resolution/refresh rate on Windows (it lasts while Console runs; Windows' own setting comes back
when you quit).
- **Windows:** `native/win-helper.ps1` reads Xbox (XInput) pads, maps them to keys and mouse like on Linux,
  and handles Guide (or Back+Start) and the trigger volume. Nothing to install. Turn off Settings › Gaming ›
  "Open Xbox Game Bar using this button on a controller", or Guide opens the Game Bar too.
  Ctrl+Alt+H, or `console-launcher --home`, also goes home.
- **macOS:** no system-wide controller access without a signed helper, so the controller works while Console
  is in front (Gamepad API); Ctrl+Alt+H goes home from other apps. Optional: `brew install blueutil`
  (Bluetooth pairing) and `brew install switchaudio-osx` (audio output).
- Neither has been run on real hardware yet; see `docs/NOTES.md`.

## Installers
`.github/workflows/build.yml` builds Linux (AppImage, .deb, .rpm), Windows (installer + portable) and macOS
(universal .dmg) installers. Run it from the Actions tab, or push a `v*` tag to attach them to a draft
release. Locally: `npm ci` then `npm run dist:linux` (or `dist:win`, `dist:mac` on those systems). The .deb
and .rpm also add the Console login session. Installed builds don't self-update yet (that needs a decision,
see `docs/NOTES.md`); a git checkout does.

## Configure
- `apps.json` defines the shelf. Web apps need `url` + `partition`; native apps use `cmd`, or `cmds` (the
  first one installed wins) with an optional `install` recipe. `"win32"`, `"darwin"` or `"linux"` keys
  override fields on that OS, and `"platforms": ["linux"]` limits an app to some OSes. Put your own copy in
  the data folder below to change the shelf without editing the repo.
- Preferences live in `settings.json` in the data folder: `~/.config/console-launcher` (Linux),
  `%APPDATA%\console-launcher` (Windows), `~/Library/Application Support/console-launcher` (macOS).
- Controller button codes are at the top of `native/linux-pad.py` (written for an Xbox-style pad).
- The OS-specific parts live in `platform/linux`, `platform/win32` and `platform/darwin`.

## On-screen keyboard
Tap **Select** to open or close it, anywhere. While it is up the pad drives the keyboard:
d-pad moves, A types, B deletes, X is space, Y is shift (twice for caps lock), LB/RB move the text cursor,
Start is Enter, and Select or Guide closes it. A `#+=` key switches to symbols.
Text goes straight into web apps and the launcher. Native apps get it as key presses from the controller
service's virtual keyboard (US layout), so that part needs the Console session.

## Controller map
d-pad / left stick = arrows, A = Enter, B = Esc, X = Space, Y = F, LT / RT = volume down / up,
right stick = mouse, RB / R3 = left click, LB = right click, Guide = home (or hold Menu for a second),
Select = on-screen keyboard. Controller batteries show in the top bar when the driver reports them
(wireless Xbox via xpadneo, DualSense/DualShock; wired pads have none).
