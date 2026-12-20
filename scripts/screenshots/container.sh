#!/bin/bash
set -euo pipefail

trap 'chown -R "$OWNER" /out' EXIT
rm -rf /run/systemd/seats
mkdir -p /run/dbus
dbus-daemon --system --fork

UUID="notification-configurator@exposedcat"
BUILD="$(mktemp -d)"
EXTENSIONS="$HOME/.local/share/gnome-shell/extensions"

tar -C /src --exclude=node_modules --exclude=dist --exclude=.git \
  --exclude=./screenshots -cf - . | tar -C "$BUILD" -xf -
cd "$BUILD"
npm ci --no-audit --no-fund --loglevel=error
npx tsc
cp -r metadata.json schemas dist
glib-compile-schemas dist/schemas
bash scripts/compile-locales.sh "$UUID"

mkdir -p "$EXTENSIONS"
rm -rf "${EXTENSIONS:?}/$UUID"
cp -r dist "$EXTENSIONS/$UUID"
cp -r /src/scripts/screenshots/unsafe-mode@screenshots "$EXTENSIONS/"

export XDG_RUNTIME_DIR
XDG_RUNTIME_DIR="$(mktemp -d)"
chmod 700 "$XDG_RUNTIME_DIR"
export SCHEMA_DIR="$EXTENSIONS/$UUID/schemas"

dbus-run-session -- python3 /src/scripts/screenshots/scenes.py
