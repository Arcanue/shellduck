#!/usr/bin/env bash
# Legacy (tmux) screenshot of the classic games, kept for old notes. Use scripts/harness/run.sh
# instead: it needs no tmux, impersonates real terminals and checks the terminal restore.
#
# Runs the built classic CLI (dist/cli.js) in a detached tmux session, sends keys, prints the screen.
#
#   scripts/snap.sh <session-name> <game-id|menu> [delay-seconds] [-- key ...]
#
# Keys are tmux send-keys names (Enter, Up, Down, Left, Right, Space, Escape, or literal text).
# Each key is followed by a short pause. Set COLS/ROWS to change the terminal size (default 100x34).
# Uses an isolated CLAUDE_GAME_HOME / SUDOCADE_HOME (and SUDOCADE_NO_WINDOWS=1) so your real scores, config
# and desktop windows are untouched.
# Set DIST to a build output dir other than ./dist (e.g. when several builds run in parallel).
set -euo pipefail
sess="$1"; name="cg-snap-$1"; game="$2"; delay="${3:-1}"; shift 3 || shift $#
[[ "${1:-}" == "--" ]] && shift
cols="${COLS:-100}"; rows="${ROWS:-34}"
root="$(cd "$(dirname "$0")/.." && pwd)"
home="${TMPDIR:-/tmp}/claude-game-snap-home-$sess"
dist="${DIST:-$root/dist}"
mkdir -p "$home"
arg=""; [[ "$game" != "menu" ]] && arg="$game"
tmux kill-session -t "$name" 2>/dev/null || true
tmux new-session -d -s "$name" -x "$cols" -y "$rows" \
  "env CLAUDE_GAME_HOME=$home SUDOCADE_HOME=$home SUDOCADE_NO_WINDOWS=1 TERM=xterm-256color node $dist/cli.js $arg"
sleep "$delay"
for k in "$@"; do tmux send-keys -t "$name" "$k"; sleep "${KEY_DELAY:-0.15}"; done
sleep "${SETTLE:-0.4}"
tmux capture-pane -t "$name" -p ${COLOR:+-e}
[[ -n "${KEEP:-}" ]] || tmux kill-session -t "$name" 2>/dev/null || true
