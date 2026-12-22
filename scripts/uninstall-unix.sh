#!/bin/sh
# Shared macOS/Linux uninstaller for XDownloader.
#
# Removes only the items the user confirms. System-wide packages (Node.js/npm,
# yt-dlp, ffmpeg) may be used by other programs, so each one is opt-in and
# nothing is removed without an explicit "y".
set -u

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || exit 1
cd "$ROOT" || exit 1

NODE_INSTALL_DIR="$HOME/.local/share/xdl/node"
TMP_BROADCAST_DIR="${TMPDIR:-/tmp}/xdl-broadcasts"

say() {
  printf '%s\n' "$*"
}

ask_yes_no() {
  while :; do
    printf "%s [y/N] " "$1"
    if ! IFS= read -r answer; then
      echo ""
      return 1
    fi
    case "$answer" in
      ""|n|N|no|NO|No|아니오|아니요) return 1 ;;
      y|Y|yes|YES|Yes|네|예|ㅇ) return 0 ;;
      *) echo "y 또는 n을 입력해 주세요." ;;
    esac
  done
}

remove_path() {
  if [ -e "$1" ] || [ -L "$1" ]; then
    if rm -rf -- "$1"; then
      say "  삭제됨: $1"
    else
      say "  삭제 실패: $1 (권한을 확인해 주세요)"
    fi
  fi
}

run_remove() {
  label="$1"
  shift
  if "$@"; then
    say "  $label 완료"
  else
    say "  $label 실패 — 직접 제거해 주세요."
  fi
}

say "XDownloader 제거 도우미"
say "서버가 실행 중이라면 먼저 해당 터미널 창에서 Ctrl+C로 종료해 주세요."
say ""

if ask_yes_no "앱 폴더의 npm 패키지(node_modules), 빌드 캐시, Broadcast 임시 파일을 삭제할까요?"; then
  for path in \
    "$ROOT/node_modules" \
    "$ROOT/.tanstack" \
    "$ROOT/.vercel" \
    "$ROOT/.nitro" \
    "$ROOT/dist" \
    "$ROOT/build" \
    "$ROOT/coverage" \
    "$TMP_BROADCAST_DIR"; do
    remove_path "$path"
  done
fi
say ""

if [ -d "$NODE_INSTALL_DIR" ]; then
  if ask_yes_no "런처가 $NODE_INSTALL_DIR 에 설치한 Node.js/npm을 삭제할까요?"; then
    remove_path "$NODE_INSTALL_DIR"
    rmdir "$HOME/.local/share/xdl" 2>/dev/null || true
  fi
  say ""
fi

BREW_BIN=""
for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  if [ -x "$candidate" ]; then
    BREW_BIN="$candidate"
    break
  fi
done
if [ -z "$BREW_BIN" ] && command -v brew >/dev/null 2>&1; then
  BREW_BIN=$(command -v brew)
fi

if [ -n "$BREW_BIN" ]; then
  if "$BREW_BIN" list --versions node >/dev/null 2>&1; then
    if ask_yes_no "Homebrew로 설치된 Node.js/npm을 제거할까요? (다른 프로그램이 쓰고 있다면 n)"; then
      run_remove "Homebrew Node.js 제거" "$BREW_BIN" uninstall node
    fi
    say ""
  fi

  for tool in yt-dlp ffmpeg; do
    if "$BREW_BIN" list --versions "$tool" >/dev/null 2>&1; then
      if ask_yes_no "Homebrew로 설치된 ${tool}를 제거할까요? (다른 프로그램이 쓰고 있다면 n)"; then
        run_remove "Homebrew $tool 제거" "$BREW_BIN" uninstall "$tool"
      fi
    fi
  done
  say ""
fi

if [ "$(uname -s)" = "Linux" ]; then
  SUDO=""
  if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  fi

  remove_linux_tools() {
    manager_name="$1"
    installed_list="$2"
    shift 2
    if [ -z "$installed_list" ]; then
      return
    fi
    tools_display=$(printf '%s' "$installed_list" | sed 's/^ //')
    if ask_yes_no "${manager_name}로 설치된 ${tools_display}를 제거할까요? (다른 프로그램이 쓰고 있다면 n)"; then
      if [ -n "$SUDO" ] || [ "$(id -u)" -eq 0 ]; then
        # Word splitting is intentional: installed_list has plain package names.
        # shellcheck disable=SC2086
        run_remove "${manager_name} 도구 제거" $SUDO "$@" $installed_list
      else
        say "  sudo가 없어 자동 제거하지 못했습니다. 직접 제거해 주세요: $* $installed_list"
      fi
    fi
    say ""
  }

  if command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
    installed=""
    for tool in yt-dlp ffmpeg; do
      if dpkg -s "$tool" >/dev/null 2>&1; then
        installed="$installed $tool"
      fi
    done
    remove_linux_tools "apt" "$installed" apt-get remove -y
  elif command -v dnf >/dev/null 2>&1 && command -v rpm >/dev/null 2>&1; then
    installed=""
    for tool in yt-dlp ffmpeg; do
      if rpm -q "$tool" >/dev/null 2>&1; then
        installed="$installed $tool"
      fi
    done
    remove_linux_tools "dnf" "$installed" dnf remove -y
  elif command -v pacman >/dev/null 2>&1; then
    installed=""
    for tool in yt-dlp ffmpeg; do
      if pacman -Q "$tool" >/dev/null 2>&1; then
        installed="$installed $tool"
      fi
    done
    remove_linux_tools "pacman" "$installed" pacman -R --noconfirm
  elif command -v zypper >/dev/null 2>&1 && command -v rpm >/dev/null 2>&1; then
    installed=""
    for tool in yt-dlp ffmpeg; do
      if rpm -q "$tool" >/dev/null 2>&1; then
        installed="$installed $tool"
      fi
    done
    remove_linux_tools "zypper" "$installed" zypper --non-interactive remove
  fi
fi

say "참고:"
say "- 브라우저에 저장된 쿠키/최근 링크 기록은 브라우저의 사이트 데이터에서 직접 삭제해 주세요."
say "  (주소: http://127.0.0.1:8080)"
say "- 프로그램 폴더 자체는 자동 삭제하지 않았습니다. 더 이상 필요 없으면 이 폴더를 삭제하세요:"
say "  $ROOT"
say ""
say "제거 도우미가 끝났습니다."
