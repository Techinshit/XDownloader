#!/bin/sh
# macOS: Finder에서 더블클릭하면 Terminal 창이 열리고 웹이 실행됩니다.
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
exec /bin/sh "$SCRIPT_DIR/scripts/launch-unix.sh" "$@"
