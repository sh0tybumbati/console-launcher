#!/bin/sh
# .deb/.rpm post-remove: undo after-install.sh (the app files are already gone, so this is inline).
# Skip on upgrades: dpkg passes "upgrade", rpm passes the number of versions still installed.
case "$1" in upgrade|1|2) exit 0 ;; esac
rm -f '/usr/bin/${executable}' /usr/share/wayland-sessions/console.desktop /usr/share/xdg-desktop-portal/console-portals.conf \
      /etc/udev/rules.d/70-console-launcher.rules /etc/modules-load.d/console-launcher.conf
udevadm control --reload 2>/dev/null || true
