#!/bin/bash
set -eu
base="$(cd "$(dirname "$0")" && pwd -P)"
operation="$1"; shift
root_path() {
    [ -n "$1" ] && [ "$1" != / ] && [ ! -L "$1" ] || { echo '无效的安装目录。' >&2; exit 1; }
    mkdir -p "$1"
    (cd "$1" && pwd -P)
}
child_path() {
    [ "$(dirname "$2")" = "$1" ] && [ ! -L "$2" ] || { echo '安装路径越界或包含链接。' >&2; exit 1; }
    if [ -d "$2" ] && [ -n "$(find "$2" -type l -print -quit)" ]; then echo '安装产物中不能包含链接。' >&2; exit 1; fi
}
case "$operation" in
    --acquire)
        root="$(root_path "$1")"; owner="$2"
        case "$owner" in ''|*[!0-9]*) exit 1;; esac
        lock="$root/.installer-lock"
        child_path "$root" "$lock"
        if [ -d "$lock" ]; then
            old="$(cat "$lock/pid" 2>/dev/null || true)"
            case "$old" in ''|*[!0-9]*) echo '安装锁无效，请检查安装目录。' >&2; exit 1;; esac
            if kill -0 "$old" 2>/dev/null; then echo '另一个安装器正在运行。' >&2; exit 1; fi
            rm -f "$lock/pid"; rmdir "$lock"
        fi
        mkdir "$lock"; printf '%s' "$owner" > "$lock/pid"
        ;;
    --release)
        root="$(root_path "$1")"; lock="$root/.installer-lock"
        child_path "$root" "$lock"
        if [ -f "$lock/pid" ] && [ "$(cat "$lock/pid")" = "$2" ]; then rm -f "$lock/pid"; rmdir "$lock"; fi
        ;;
    --deploy)
        [ ! -L "$1" ] || { echo '安装源不能是链接。' >&2; exit 1; }
        source="$(cd "$1" && pwd -P)"; root="$(root_path "$2")"
        folded_source="$(printf '%s' "$source" | tr '[:upper:]' '[:lower:]')"
        folded_root="$(printf '%s' "$root" | tr '[:upper:]' '[:lower:]')"
        case "$folded_root" in "$folded_source"|"$folded_source"/*) echo '安装目录不能位于安装源内部。' >&2; exit 1;; esac
        case "$folded_source" in "$folded_root/browser"|"$folded_root/browser/"*) echo '安装源与目标目录不能重叠。' >&2; exit 1;; esac
        [ -z "$(find "$source" -type l -print -quit)" ] || { echo '安装源中不能包含链接。' >&2; exit 1; }
        /usr/bin/osascript -l JavaScript "$base/Installer.js" --validate-browser "$source" >/dev/null
        destination="$root/browser"; child_path "$root" "$destination"
        if [ -e "$destination" ] && [ ! -f "$destination/.excph-installer-owned" ]; then echo '目标 browser 目录不是安装器创建的。' >&2; exit 1; fi
        stage="$(mktemp -d "$root/browser-stage-XXXXXXXX")"
        backup="$root/browser-backup-$(basename "$stage")"
        child_path "$root" "$stage"; child_path "$root" "$backup"
        committed=0
        cleanup() {
            if [ "$committed" = 0 ] && [ -d "$backup" ] && [ ! -e "$destination" ]; then child_path "$root" "$backup"; mv "$backup" "$destination"; fi
            if [ -d "$stage" ]; then child_path "$root" "$stage"; rm -rf "$stage"; fi
            if [ "$committed" = 1 ] && [ -d "$backup" ]; then child_path "$root" "$backup"; rm -rf "$backup"; fi
        }
        trap cleanup EXIT
        cp -R "$source/." "$stage/"
        printf 'exCPH\n' > "$stage/.excph-installer-owned"
        if [ -d "$destination" ]; then child_path "$root" "$destination"; mv "$destination" "$backup"; fi
        mv "$stage" "$destination"; committed=1
        printf '%s\n' "$destination"
        ;;
    *) echo '未知安装步骤。' >&2; exit 1;;
esac
