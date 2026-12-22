#!/bin/sh
# Linux: 터미널에서 ./uninstall-linux.sh 로 실행합니다.
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
exec /bin/sh "$SCRIPT_DIR/scripts/uninstall-unix.sh" "$@"
