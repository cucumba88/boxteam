#!/usr/bin/env bash
# Renders the Telegram 4K bands (1040x140, 2x of the 520x70 design) from
# band.html with headless Chrome or Brave (macOS fonts: Arial Black).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$(cd "$here/../../src-tauri/assets" && pwd)/telegram"
browser="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
[ -x "$browser" ] || browser="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
render() {
  local name="$1" extra="$2"
  local html="$tmp/$name.html"
  if [ -n "$extra" ]; then
    sed "s|<!--EXTRA-->|<span class=\"x\">$extra</span>|" "$here/band.html" > "$html"
  else
    cp "$here/band.html" "$html"
  fi
  "$browser" --headless=new --disable-gpu --hide-scrollbars \
    --force-device-scale-factor=2 --window-size=520,70 \
    --screenshot="$out/$name.png" "file://$html" >/dev/null 2>&1
}
mkdir -p "$out"
render band-4k ""
render band-4k-dv "DOLBY VISION"
render band-4k-hdr10plus "HDR10+"
ls -l "$out"
