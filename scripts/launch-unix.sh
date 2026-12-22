#!/bin/sh
# Shared macOS/Linux bootstrap for the one-click launchers.
# Finds Node.js 22+ even when launched by double-click with a minimal PATH,
# and offers to install it when it is missing.
set -u

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || exit 1
cd "$ROOT" || exit 1

NODE_INSTALL_DIR="$HOME/.local/share/xdl/node"
PATH="$HOME/.local/bin:$HOME/.volta/bin:$HOME/.asdf/shims:$HOME/.nodenv/shims:$HOME/.local/share/mise/shims:$HOME/.fnm/aliases/default/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export PATH

node_major() {
  [ -x "$1" ] || return 1
  "$1" -p "process.versions.node.split('.')[0]" 2>/dev/null
}

find_node() {
  if command -v node >/dev/null 2>&1; then
    candidate=$(command -v node)
    major=$(node_major "$candidate" || true)
    if [ -n "$major" ] && [ "$major" -ge 22 ] 2>/dev/null; then
      printf '%s\n' "$candidate"
      return 0
    fi
  fi
  for candidate in \
    "$NODE_INSTALL_DIR/bin/node" \
    "$HOME/.volta/bin/node" \
    "$HOME/.local/bin/node" \
    "$HOME/.fnm/aliases/default/bin/node" \
    "$HOME"/.nvm/versions/node/*/bin/node \
    "$HOME"/.fnm/node-versions/*/installation/bin/node \
    "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node \
    "$HOME"/.asdf/installs/nodejs/*/bin/node \
    "$HOME"/.nodenv/versions/*/bin/node \
    /opt/homebrew/bin/node \
    /usr/local/bin/node; do
    major=$(node_major "$candidate" || true)
    if [ -n "$major" ] && [ "$major" -ge 22 ] 2>/dev/null; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

ask_yes_no() {
  while :; do
    printf "%s [Y/n] " "$1"
    if ! IFS= read -r answer; then
      echo ""
      return 1
    fi
    case "$answer" in
      ""|y|Y|yes|YES|Yes|네|예|ㅇ) return 0 ;;
      n|N|no|NO|No|아니오|아니요) return 1 ;;
      *) echo "y 또는 n을 입력해 주세요." ;;
    esac
  done
}

install_node_tarball() {
  os_name=$(uname -s)
  case "$os_name" in
    Darwin) node_os="darwin" ;;
    Linux) node_os="linux" ;;
    *)
      echo "이 OS에서는 Node.js 자동 설치를 지원하지 않습니다."
      return 1
      ;;
  esac
  arch=$(uname -m)
  case "$arch" in
    arm64|aarch64) node_arch="arm64" ;;
    x86_64|amd64) node_arch="x64" ;;
    *)
      echo "지원하지 않는 CPU 아키텍처입니다: $arch"
      return 1
      ;;
  esac

  if command -v curl >/dev/null 2>&1; then
    fetch_url() { curl -fsSL "$1" -o "$2"; }
  elif command -v wget >/dev/null 2>&1; then
    fetch_url() { wget -q "$1" -O "$2"; }
  else
    echo "curl 또는 wget이 없어 Node.js를 자동으로 내려받을 수 없습니다."
    return 1
  fi

  if command -v shasum >/dev/null 2>&1; then
    verify_sha256() { (cd "$1" && printf '%s  %s\n' "$2" "$3" | shasum -a 256 -c - >/dev/null 2>&1); }
  elif command -v sha256sum >/dev/null 2>&1; then
    verify_sha256() { (cd "$1" && printf '%s  %s\n' "$2" "$3" | sha256sum -c - >/dev/null 2>&1); }
  else
    echo "SHA-256 검증 도구가 없어 Node.js 자동 설치를 중단합니다."
    return 1
  fi

  base="https://nodejs.org/dist/latest-v22.x"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/xdl-node.XXXXXX") || return 1
  stage=""
  cleanup() {
    [ -n "$stage" ] && rm -rf "$stage"
    [ -n "$tmp" ] && rm -rf "$tmp"
  }

  echo "Node.js 배포본 정보를 확인하는 중..."
  if ! fetch_url "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"; then
    echo "Node.js 배포 서버에 연결하지 못했습니다."
    cleanup
    return 1
  fi

  line=$(grep -E "node-v[0-9][0-9.]*-${node_os}-${node_arch}\.tar\.gz$" "$tmp/SHASUMS256.txt" | head -n 1 || true)
  expected=${line%% *}
  file=${line##* }
  if [ -z "$line" ] || [ "$expected" = "$line" ] || [ -z "$file" ]; then
    echo "이 OS/CPU에 맞는 Node.js 배포본을 찾지 못했습니다."
    cleanup
    return 1
  fi

  echo "Node.js를 내려받는 중... ($file)"
  if ! fetch_url "$base/$file" "$tmp/$file"; then
    echo "Node.js 다운로드에 실패했습니다."
    cleanup
    return 1
  fi
  if ! verify_sha256 "$tmp" "$expected" "$file"; then
    echo "다운로드한 파일의 SHA-256 검증에 실패해 설치를 중단했습니다."
    cleanup
    return 1
  fi

  stage="${NODE_INSTALL_DIR}.tmp.$$"
  rm -rf "$stage"
  if ! mkdir -p "$stage"; then
    echo "Node.js를 설치할 폴더를 만들지 못했습니다: $stage"
    cleanup
    return 1
  fi
  echo "Node.js 압축을 푸는 중..."
  if ! tar -xzf "$tmp/$file" -C "$stage" --strip-components=1; then
    echo "Node.js 압축을 풀지 못했습니다."
    cleanup
    return 1
  fi
  if [ ! -x "$stage/bin/node" ]; then
    echo "압축을 푼 폴더에서 node 실행 파일을 찾지 못했습니다."
    cleanup
    return 1
  fi
  if ! mkdir -p "$(dirname "$NODE_INSTALL_DIR")"; then
    echo "Node.js 설치 폴더를 만들지 못했습니다: $NODE_INSTALL_DIR"
    cleanup
    return 1
  fi
  rm -rf "$NODE_INSTALL_DIR"
  if ! mv "$stage" "$NODE_INSTALL_DIR"; then
    echo "Node.js를 $NODE_INSTALL_DIR 로 옮기지 못했습니다."
    cleanup
    return 1
  fi
  stage=""
  cleanup
  return 0
}

NODE_BIN=$(find_node || true)

if [ -z "$NODE_BIN" ]; then
  echo ""
  echo "Node.js 22 이상이 필요합니다."
  if [ ! -t 0 ]; then
    echo "https://nodejs.org/ko/download 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요."
    exit 1
  fi
  echo ""

  if [ "$(uname -s)" = "Darwin" ]; then
    BREW_BIN=""
    for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
      if [ -x "$candidate" ]; then
        BREW_BIN="$candidate"
        break
      fi
    done
    if [ -n "$BREW_BIN" ] && ask_yes_no "Homebrew로 Node.js를 지금 설치할까요?"; then
      echo "Homebrew로 Node.js를 설치합니다... (몇 분 걸릴 수 있습니다)"
      if "$BREW_BIN" install node; then
        hash -r 2>/dev/null || true
        NODE_BIN=$(find_node || true)
      fi
    fi
  fi

  if [ -z "$NODE_BIN" ]; then
    if ask_yes_no "Node.js 22 LTS를 $NODE_INSTALL_DIR 에 자동으로 내려받아 설치할까요?"; then
      if install_node_tarball; then
        NODE_BIN="$NODE_INSTALL_DIR/bin/node"
        echo "Node.js 설치가 완료되었습니다: $NODE_INSTALL_DIR"
      fi
    fi
  fi

  if [ -z "$NODE_BIN" ]; then
    echo ""
    echo "Node.js 설치를 건너뛰었거나 완료하지 못했습니다."
    echo "https://nodejs.org/ko/download 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요."
    printf "Enter 키를 누르면 창이 닫힙니다..."
    read -r _ || true
    exit 1
  fi
fi

NODE_DIR=$(dirname "$NODE_BIN")
PATH="$NODE_DIR:$PATH"
export PATH

"$NODE_BIN" scripts/launch.mjs "$@"
status=$?
if [ "$status" -ne 0 ] && [ "$status" -ne 130 ] && [ "$status" -ne 143 ]; then
  echo ""
  printf "오류로 종료되었습니다 (코드 %s). Enter 키를 누르면 창이 닫힙니다..." "$status"
  read -r _ || true
fi
exit "$status"
