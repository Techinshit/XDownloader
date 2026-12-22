#!/bin/sh
# macOS: Finder에서 더블클릭하면 제거 도우미를 실행합니다.
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
exec /bin/sh "$SCRIPT_DIR/scripts/uninstall-unix.sh" "$@"
