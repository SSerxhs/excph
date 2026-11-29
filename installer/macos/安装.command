#!/bin/bash
set -eu
base="$(cd "$(dirname "$0")" && pwd -P)"
if [ "${1:-}" = --check ]; then
    exec /usr/bin/osascript -l JavaScript "$base/Installer.js" --check "$base"
fi
exec /usr/bin/osascript -l JavaScript "$base/Installer.js" "$base"
