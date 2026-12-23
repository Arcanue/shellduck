#!/usr/bin/env bash
# Legacy (tmux) colour PNG of the classic games. Use scripts/harness/run.sh instead (it writes a PNG
# too, with no tmux). Same arguments as snap.sh, plus OUT=<file.png>.
#
#   OUT=/tmp/menu.png scripts/shot.sh <session-name> <game-id|menu> [delay-seconds] [-- key ...]
#
# Needs tmux and chromium (or google-chrome). Prints the PNG path.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="${OUT:-${TMPDIR:-/tmp}/claude-game-shot-$1.png}"
cols="${COLS:-100}"; rows="${ROWS:-34}"
html="${out%.png}.html"
COLOR=1 "$root/scripts/snap.sh" "$@" | node "$root/scripts/ansi2html.mjs" > "$html"
browser="$(command -v chromium || command -v google-chrome || command -v chromium-browser)"
# 15px font → ~9px wide cells, 18px rows; pad generously and let the page background fill the rest.
w=$((cols * 9 + 40)); h=$((rows * 18 + 36))
"$browser" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --window-size="$w,$h" --screenshot="$out" "file://$html" >/dev/null 2>&1
echo "$out"
