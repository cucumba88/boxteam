#!/usr/bin/env bash
# Renders the Telegram 4K bands (1040x140, 2x of the 520x70 design) from
# band.html, and the season finale lettering (684x592, transparent) from
# finale.html, with headless Chrome or Brave (macOS fonts: Arial Black, Avenir
# Next Condensed). "render.sh finale" renders only that lettering, and
# "render.sh request" only the fulfilled request one (request.html).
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
render_request() {
  "$browser" --headless=new --disable-gpu --hide-scrollbars \
    --default-background-color=00000000 \
    --force-device-scale-factor=2 --window-size=342,146 \
    --screenshot="$out/request-title.png" "file://$here/request.html" >/dev/null 2>&1
}
render_finale() {
  "$browser" --headless=new --disable-gpu --hide-scrollbars \
    --default-background-color=00000000 \
    --force-device-scale-factor=2 --window-size=342,296 \
    --screenshot="$out/finale-title.png" "file://$here/finale.html" >/dev/null 2>&1
}
mkdir -p "$out"
if [ "${1:-}" = "request" ]; then
  render_request
  ls -l "$out"
  exit
fi
if [ "${1:-}" != "finale" ]; then
  render band-4k ""
  render band-4k-dv "DOLBY VISION"
  render band-4k-hdr10plus "HDR10+"
fi
render_finale
[ "${1:-}" = "finale" ] || render_request
ls -l "$out"
