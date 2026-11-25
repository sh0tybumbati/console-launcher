#!/bin/sh
# Run with sudo. Adds a "Console" login session and (optionally) autologin via GDM.
set -e
DIR="$(dirname "$(readlink -f "$0")")"; USER_NAME="${SUDO_USER:-$USER}"
cat > /usr/share/wayland-sessions/console.desktop <<EOT
[Desktop Entry]
Name=Console
Comment=Console-style launcher
Exec=labwc -S $DIR/run.sh
Type=Application
EOT
echo "Installed 'Console' session. Pick it from the gear icon on the GDM login screen."
if [ "$1" = "--autologin" ]; then
  mkdir -p /var/lib/AccountsService/users
  printf '[User]\nSession=console\nXSession=console\n' > /var/lib/AccountsService/users/$USER_NAME
  sed -i '/^\[daemon\]/,/^\[/{/AutomaticLogin/d}' /etc/gdm/custom.conf
  sed -i "s/^\[daemon\]/[daemon]\nAutomaticLoginEnable=True\nAutomaticLogin=$USER_NAME/" /etc/gdm/custom.conf
  echo "Autologin enabled for $USER_NAME. Revert by removing those lines from /etc/gdm/custom.conf."
fi
