#!/bin/sh
# Installs the "Console" login session (labwc + launcher) for SDDM, GDM, greetd, LightDM or any
# display manager that reads /usr/share/wayland-sessions.
#   sudo ./install-session.sh               add the session
#   sudo ./install-session.sh --autologin   ...and boot straight into it
#   sudo ./install-session.sh --uninstall   remove the session and the autologin it added
set -e
DIR="$(dirname "$(readlink -f "$0")")"; USER_NAME="${SUDO_USER:-$USER}"
ENTRY=/usr/share/wayland-sessions/console.desktop
SDDM_CONF=/etc/sddm.conf.d/zz-console-autologin.conf   # read last, so it beats e.g. Omarchy's autologin.conf
SDDM_THEME_CONF=/etc/sddm.conf.d/zz-console-theme.conf
SDDM_THEME=/usr/share/sddm/themes/omarchy-sessions
LIGHTDM_CONF=/etc/lightdm/lightdm.conf.d/50-console-autologin.conf
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }

dm() {   # which display manager is enabled
  for d in sddm gdm greetd lightdm; do
    systemctl is-enabled "$d.service" >/dev/null 2>&1 && { echo "$d"; return; }
  done
  echo none
}

if [ "$1" = "--uninstall" ]; then
  rm -f "$ENTRY" "$SDDM_CONF" "$SDDM_THEME_CONF" "$LIGHTDM_CONF"; rm -rf "$SDDM_THEME"
  [ -f /etc/gdm/custom.conf ] && sed -i '/^# console-launcher$/,+2d' /etc/gdm/custom.conf
  [ -f /etc/greetd/config.toml ] && sed -i '/^# console-launcher begin$/,/^# console-launcher end$/d' /etc/greetd/config.toml
  echo "Removed the Console session."; exit 0
fi

command -v labwc >/dev/null || { echo "labwc is not installed (Arch: pacman -S labwc)."; exit 1; }
command -v electron >/dev/null || echo "Warning: electron is not on PATH; the launcher will not start."
for t in wlopm swayidle; do command -v $t >/dev/null || echo "Optional: install $t (screen off / idle detection in the session)."; done
id -nG "$USER_NAME" | grep -qw input || echo "Note: add $USER_NAME to the 'input' group for the controller service (usermod -aG input $USER_NAME)."

cat > "$ENTRY" <<EOT
[Desktop Entry]
Name=Console
Comment=Couch-friendly media console
Exec=$DIR/session/console-session
Type=Application
DesktopNames=Console
EOT
echo "Installed the Console session ($ENTRY)."

# Omarchy's login theme has no session picker (it always starts Omarchy). Install a copy that adds
# one, still defaulting to Omarchy, and select it in our own drop-in so Omarchy's files stay untouched.
if [ "$(dm)" = sddm ] && [ -d /usr/share/sddm/themes/omarchy ]; then
  rm -rf "$SDDM_THEME"; mkdir -p "$SDDM_THEME"
  cp "$DIR"/session/sddm-theme/* "$SDDM_THEME"/
  for f in /usr/share/sddm/themes/omarchy/*.png; do ln -sf "$f" "$SDDM_THEME"/; done   # follow Omarchy's artwork
  printf '[Theme]\nCurrent=omarchy-sessions\n' > "$SDDM_THEME_CONF"
  echo "Login screen: use the arrow keys (or click the arrows) under the password box to pick Omarchy or Console."
else
  echo "Pick it from your login screen's session menu."
fi

[ "$1" = "--autologin" ] || exit 0
case "$(dm)" in
  sddm)
    mkdir -p /etc/sddm.conf.d
    printf '[Autologin]\nUser=%s\nSession=console\nRelogin=false\n' "$USER_NAME" > "$SDDM_CONF"
    echo "SDDM will log $USER_NAME into Console at boot ($SDDM_CONF)." ;;
  gdm)
    mkdir -p /var/lib/AccountsService/users
    printf '[User]\nSession=console\n' > "/var/lib/AccountsService/users/$USER_NAME"
    sed -i '/^# console-launcher$/,+2d' /etc/gdm/custom.conf
    sed -i "s/^\[daemon\]/[daemon]\n# console-launcher\nAutomaticLoginEnable=True\nAutomaticLogin=$USER_NAME/" /etc/gdm/custom.conf
    echo "GDM will log $USER_NAME into Console at boot." ;;
  greetd)
    sed -i '/^# console-launcher begin$/,/^# console-launcher end$/d' /etc/greetd/config.toml
    if grep -q '^\[initial_session\]' /etc/greetd/config.toml; then
      echo "greetd already has an [initial_session]; set its command to $DIR/session/console-session yourself."; exit 1
    fi
    printf '# console-launcher begin\n[initial_session]\ncommand = "%s/session/console-session"\nuser = "%s"\n# console-launcher end\n' \
      "$DIR" "$USER_NAME" >> /etc/greetd/config.toml
    echo "greetd will start Console for $USER_NAME at boot." ;;
  lightdm)
    mkdir -p /etc/lightdm/lightdm.conf.d
    printf '[Seat:*]\nautologin-user=%s\nautologin-session=console\n' "$USER_NAME" > "$LIGHTDM_CONF"
    getent group autologin >/dev/null && usermod -aG autologin "$USER_NAME"
    echo "LightDM will log $USER_NAME into Console at boot ($LIGHTDM_CONF)." ;;
  *) echo "Unknown display manager: set up autologin into the 'console' session by hand."; exit 1 ;;
esac
echo "Undo with: sudo $0 --uninstall"
