#!/bin/sh
# Rasterizes resources/*.svg to the PNGs @capacitor/assets expects.
# Uses headless Chrome so no ImageMagick/rsvg dependency is needed.
set -eu

cd "$(dirname "$0")/.."
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
[ -x "$CHROME" ] || CHROME="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
[ -x "$CHROME" ] || { echo "Chrome/Brave not found; install one or supply PNGs by hand." >&2; exit 1; }

shoot() {
  svg="$1"
  out="$2"
  size="$3"
  transparent="$4"
  page="$(mktemp -d)/icon.html"
  {
    printf '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:%spx;height:%spx;overflow:hidden;background:%s}svg{display:block;width:%spx;height:%spx}</style>' \
      "$size" "$size" "$([ "$transparent" = "1" ] && echo transparent || echo '#f3efe6')" "$size" "$size"
    cat "$svg"
  } >"$page"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars \
    --default-background-color="$([ "$transparent" = "1" ] && echo 00000000 || echo fff3efe6)" \
    --window-size="$size,$size" --screenshot="$out" "file://$page" >/dev/null 2>&1
  echo "wrote $out"
}

shoot resources/icon.svg resources/icon.png 1024 0
shoot resources/icon-foreground.svg resources/icon-foreground.png 1024 1
shoot resources/icon-background.svg resources/icon-background.png 1024 0
shoot resources/splash.svg resources/splash.png 2732 0
