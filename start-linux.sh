#!/bin/sh
# Linux: 파일 관리자에서 더블클릭(또는 "실행")하거나 터미널에서 ./start-linux.sh 로 실행합니다.
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
exec /bin/sh "$SCRIPT_DIR/scripts/launch-unix.sh" "$@"
