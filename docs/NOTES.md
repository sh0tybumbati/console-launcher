# Notes and next steps

## Updates for installed builds (not built yet)
A git checkout updates itself (`updater.js`). Installed builds (AppImage, .deb/.rpm, Windows installer,
.dmg) report "unsupported" for now. The plan:

- Use `electron-updater` with the GitHub Releases provider. `.github/workflows/build.yml` already publishes
  releases, with the `latest*.yml` files the updater reads, when a `v*` tag is pushed. AppImage and Windows
  update themselves; .deb/.rpm would ask for an admin password (pkexec).
- **Decision needed:** the updater must download without logging in. Either make this repo public, or keep
  it private and publish installers to a separate public repo (e.g. `sh0tybumbati/console-releases`): set
  `build.publish` to that owner/repo and give the workflow a token with write access to it. Never ship a
  GitHub token inside the app.
- **macOS:** self-updating needs a signed app (Apple Developer account). Without one, show "Update
  available" and open the release page instead.

## Untested
- **Windows:** never run. Only the helper's embedded C# was compile-checked (`mcs -langversion:5`) when it was written;
  nothing else has been checked. That covers `native/win-helper.ps1` (controller, volume, audio outputs, display),
  `native/win-bluetooth.ps1` (not even syntax-checked), `platform/win32/`, and the Stremio install paths in
  `apps.json`, which are guesses.
- **macOS:** never run (`platform/darwin/`, the Gamepad API fallback in `index.html`).
- **Linux:** the session and app mode run headless (labwc, wtype, grim), including a packaged build
  (`electron-builder --linux dir`). Not yet tried on real hardware: logging into the session, a real
  controller in it, Wi-Fi joining, Bluetooth pairing, `wlopm`/`swayidle`, suspend, controller batteries,
  and the .deb/.rpm install scripts.

## Known gaps
- On Linux the Wi-Fi password is passed to `nmcli` as a command-line argument, so other local users could
  briefly see it in `ps`. Low risk on a single-user TV box; `nmcli --ask` over stdin would fix it.
- GNOME on Wayland: changing the resolution isn't supported (no command-line tool). On Hyprland the
  desktop owns monitor settings, so Display is read-only there.
- macOS: the controller only works while Console is in front.
- Builds aren't code-signed, so SmartScreen and Gatekeeper warn on first launch.
- Vertical shelf at 1280×720: the sleeve above the selected one covers the CPU/GPU/Wi-Fi part of the top bar.
