#!/bin/sh
# Adds "Console" to your desktop's app launcher (no sudo). Runs the launcher as a normal app:
# fullscreen (F11 for a window), Guide = Home. On Hyprland apps keep running behind Home.
#   ./install-app.sh            install
#   ./install-app.sh --remove   uninstall
DIR="$(dirname "$(readlink -f "$0")")"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICONS="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps"
if [ "$1" = "--remove" ]; then
  rm -f "$APPS/console-launcher.desktop" "$ICONS/console-launcher.svg"
  update-desktop-database "$APPS" 2>/dev/null; echo "Removed Console from the app launcher."; exit 0
fi
command -v electron >/dev/null || echo "Warning: electron is not on PATH (Arch: pacman -S electron)."
mkdir -p "$APPS" "$ICONS"
cp "$DIR/assets/console.svg" "$ICONS/console-launcher.svg"
cat > "$APPS/console-launcher.desktop" <<EOT
[Desktop Entry]
Type=Application
Name=Console
GenericName=Media console
Comment=Couch-friendly launcher for streaming apps and games, made for a controller
Exec=$DIR/run.sh
Icon=console-launcher
Categories=AudioVideo;Video;Game;
Keywords=tv;media;stremio;youtube;steam;controller;
StartupWMClass=console-launcher
Terminal=false
EOT
update-desktop-database "$APPS" 2>/dev/null
echo "Installed: look for \"Console\" in your app launcher."
