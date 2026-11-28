#!/bin/sh
# .deb/.rpm post-install (electron-builder fills in the ${...} names).
APP='/opt/${sanitizedProductName}'
ln -sf "$APP/${executable}" '/usr/bin/${executable}'
chmod 4755 "$APP/chrome-sandbox" 2>/dev/null || true     # Chromium sandbox without unprivileged user namespaces
sh "$APP/resources/session/integrate.sh" install "$APP/resources/session/console-session"
command -v update-desktop-database >/dev/null && update-desktop-database -q /usr/share/applications || true
