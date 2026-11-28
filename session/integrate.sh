#!/bin/sh
# Registers the Console desktop for the .deb/.rpm packages (a source checkout uses install-session.sh). Run as root.
#   integrate.sh install <path to console-session> [<path to console-launcher to link into /usr/local/bin>]
#   integrate.sh remove
set -e
HERE=$(dirname "$(readlink -f "$0")")
case "$1" in
install)
  SESSION=$2; LAUNCHER=$3
  [ -n "$SESSION" ] || { echo "usage: $0 install <console-session> [console-launcher]" >&2; exit 2; }
  chmod 755 "$SESSION" "$HERE/integrate.sh" 2>/dev/null || true
  mkdir -p /usr/share/wayland-sessions /usr/share/xdg-desktop-portal /etc/udev/rules.d /etc/modules-load.d
  cat > /usr/share/wayland-sessions/console.desktop <<EOT
[Desktop Entry]
Name=Console
Comment=Controller-driven TV desktop
Exec=$SESSION
TryExec=$SESSION
Type=Application
DesktopNames=Console
EOT
  install -m 644 "$HERE/console-portals.conf" /usr/share/xdg-desktop-portal/console-portals.conf
  install -m 644 "$HERE/70-console-launcher.rules" /etc/udev/rules.d/70-console-launcher.rules
  echo uinput > /etc/modules-load.d/console-launcher.conf
  modprobe uinput 2>/dev/null || true
  { udevadm control --reload && udevadm trigger --sysname-match=uinput; } 2>/dev/null || true
  if [ -n "$LAUNCHER" ]; then mkdir -p /usr/local/bin; ln -sf "$LAUNCHER" /usr/local/bin/console-launcher; fi
  ;;
remove)
  rm -f /usr/share/wayland-sessions/console.desktop /usr/share/xdg-desktop-portal/console-portals.conf \
        /etc/udev/rules.d/70-console-launcher.rules /etc/modules-load.d/console-launcher.conf
  [ -L /usr/local/bin/console-launcher ] && rm -f /usr/local/bin/console-launcher
  udevadm control --reload 2>/dev/null || true
  ;;
*) echo "usage: $0 install <console-session> [console-launcher] | remove" >&2; exit 2 ;;
esac
