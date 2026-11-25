#!/bin/sh
exec electron --ozone-platform=wayland --enable-features=UseOzonePlatform "$(dirname "$(readlink -f "$0")")"
