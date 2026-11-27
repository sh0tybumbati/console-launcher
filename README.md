# Console Launcher

A couch-friendly, controller-driven launcher for Linux. Apps appear as a vertical crate of
record sleeves; pick one with the d-pad and it opens fullscreen. Built with Electron, plus a
small Python service that turns any gamepad into a virtual keyboard and mouse so every app
is controllable, and gives you a Guide button that returns you home from anywhere.

## Features
- Vertical record-sleeve shelf with ambient colour glow, spinning vinyl and UI sounds
- YouTube TV embedded in the launcher; other web apps open fullscreen in Chromium (Widevine)
- Native apps: Stremio Enhanced (auto-fullscreen), Steam Big Picture, RetroArch
- Settings: show/hide/reorder apps, volume, audio output, sounds, clock, cursor speed
- Power menu: restart, shut down, exit to desktop
- Guide button (or Select+Start) closes the running app and returns to the launcher

## Run
    ./run.sh

Requires: `electron`, `python3`, `chromium` (for web apps), `xdotool` (Stremio fullscreen),
`wpctl` (volume), `nmcli` (network status). Your user needs read access to `/dev/input`
(`input` group) and `/dev/uinput` for the controller service.

## Boot into it
    sudo ./install-session.sh --autologin

Adds a "Console" GDM session running the launcher on labwc, and optionally enables autologin.

## Configure
- `apps.json` defines the shelf. Web apps need `url` + `partition`; native apps use `cmd`.
- User preferences live in `~/.config/console-launcher/settings.json`.
- Controller button codes are at the top of `guide-service.py` (written for an Xbox-style pad).

## Controller map
d-pad / left stick = arrows, A = Enter, B = Esc, X = Space, Y = F, LT / RT = volume down / up,
right stick = mouse, RB / R3 = left click, LB = right click, Guide = home.
