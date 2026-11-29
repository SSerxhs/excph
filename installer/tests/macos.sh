#!/bin/bash
set -eu
base="$(cd "$(dirname "$0")/../macos" && pwd -P)"
bash -n "$base/install-macos.sh"
bash -n "$base/安装.command"
compiled="$(mktemp -t excph-jxa)"
osacompile -l JavaScript -o "$compiled" "$base/Installer.js"
rm -f "$compiled"
fixture="$(mktemp -d -t excph-installer-tests)"
trap 'rm -rf "$fixture"' EXIT
source="$fixture/source with spaces 中文"; root="$fixture/install with spaces 中文"
mkdir -p "$source"
printf '// fixture\n' > "$source/background.js"
printf '{"name":"exCPH 浏览器后端","version":"1.0","background":{"service_worker":"background.js"},"content_scripts":[]}' > "$source/manifest.json"
bash "$base/install-macos.sh" --acquire "$root" "$$"
if bash "$base/install-macos.sh" --acquire "$root" "$$"; then echo 'Concurrent installer accepted.' >&2; exit 1; fi
bash "$base/install-macos.sh" --deploy "$source" "$root" >/dev/null
test -f "$root/browser/background.js"
printf '// upgrade\n' > "$source/background.js"
bash "$base/install-macos.sh" --deploy "$source" "$root" >/dev/null
grep -q upgrade "$root/browser/background.js"
mkdir -p "$fixture/occupied/browser"; echo keep > "$fixture/occupied/browser/user-file.txt"
if bash "$base/install-macos.sh" --deploy "$source" "$fixture/occupied"; then echo 'Unowned directory overwritten.' >&2; exit 1; fi
test -f "$fixture/occupied/browser/user-file.txt"
if bash "$base/install-macos.sh" --deploy "$source" "$source/nested install"; then echo 'Recursive deployment accepted.' >&2; exit 1; fi
ln -s "$fixture/occupied" "$fixture/link"
if bash "$base/install-macos.sh" --deploy "$source" "$fixture/link"; then echo 'Symlink accepted.' >&2; exit 1; fi
bash "$base/install-macos.sh" --release "$root" "$$"
test ! -d "$root/.installer-lock"
echo 'macOS installer checks passed: JXA compilation, deployment, upgrade, ownership, symlinks and locking.'
