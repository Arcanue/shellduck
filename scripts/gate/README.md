# Phase 1 gate tools

The whole-app measurements, kept so they can be re-run after a change. Each
script drives the built hub (or `sudocade open`) through the pty harness (`scripts/harness/`,
`spawnPty`) and writes a JSON result (plus screenshots for some) into `$SUDOCADE_GATE_OUT`
(default `$TMPDIR/sudocade-gate`).

## Safety

- **Never on your own terminal.** Every app run is inside a harness pty that impersonates a terminal
  profile. Nothing is drawn on the terminal you run the script from.
- **A throwaway home per run.** `lib.mts` `makeHome()` makes one temp dir holding `HOME`,
  `SUDOCADE_HOME` and `CLAUDE_GAME_HOME`, and deletes it afterwards. It also sets `SUDOCADE_INTRO=0`, so the
  hub opens on Home without the splash and the egg (`first-run.mts` is the one that leaves it out). Your real `~/.sudocade`, `~/.claude`,
  `~/.codex`, shell files and `PATH` are never read or written.
- **No real windows.** Every hub and `sudocade open` runs with `SUDOCADE_NO_WINDOWS=1` and
  `SUDOCADE_FAKE_RUNNER=<file>`: window commands are answered "failed" and recorded, nothing is opened,
  focused or queried; only `ps` runs for real. Two entries replace the runner on purpose and still
  start nothing: `open-entry.mts` (its "window" is a detached harness pty) and `hub-scripted.mts`
  (a scripted runner that pretends Ghostty 1.4 answered; every spawn is refused).
- **No model tokens.** No script starts Claude Code, Codex or `claude -p`. The hub's
  `claude agents --json` reconciliation goes to the fake runner (c7 counts the calls).
- **Signals only to what the script started:** hubs whose pid it reads from its own temp home's
  `run/hub.json`, and `sleep` processes it spawns as stand-in agents.

## The way through the hub

`src/hub/testing/hub-nav.ts` knows the hub's screens, for these scripts (through `lib.mts`) and for the
harness tests (through `hub-harness.ts`): `waitForHome`, `playGame` (the search: `/`, the title, Enter),
`openGamePage` (Home, the shelf, the game's page with its demo), `inGame`, `pauseGame`, `leaveGame`,
`showContinue`, `hatchDuck`, `quitHub`. When a screen changes, change it there. Three things to know:

- A new screen ripples in over the old one for about a third of a second. `settled(app, pred)` waits
  until it stands; look at a whole screen, or click on it, only then.
- Titles of shelves and pages are drawn, not written. `lineWords(s)` gives the words of a frame without
  its picture.
- `playGame` starts from any screen, and the game returns there. Start it from its page to look at the page
  again after Save & return.

## Running

From the repo root, after `npm run build` (the scripts measure `dist/` unless told otherwise).
macOS or Linux with `python3` (3.9+); Chrome is optional (PNGs).

```sh
npm run typecheck && npm test && npm run build
export SUDOCADE_GATE_OUT=$TMPDIR/sudocade-gate        # optional

npx tsx scripts/gate/first-run.mts ghostty 120x40,60x20                  # the first run: splash, egg, Home
npx tsx scripts/gate/c1-open.mts                                         # criterion 1
npx tsx scripts/gate/c2-sections.mts ghostty,kitty,wezterm,terminal-app 80x24,120x40,160x48
npx tsx scripts/gate/c2-breakpoints.mts ghostty                          # criterion 2
npx tsx scripts/gate/c3-engine.mts ghostty 120x40
npx tsx scripts/gate/c3-classic.mts ghostty                              # criterion 3
npx tsx scripts/gate/c4-sessions.mts ghostty
npx tsx scripts/gate/c4-gone.mts
npx tsx scripts/gate/c4-jump.mts                                         # criterion 4
python3 scripts/gate/c5-hook.py 200                                      # criterion 5 (hook writer)
npm run test:plugin                                                      #   (needs the claude CLI)
npx tsx scripts/gate/c6-exits.mts ghostty,kitty,wezterm,terminal-app 2   # criterion 6
C6PATHS=crash npx tsx scripts/gate/c6-exits.mts ghostty,kitty 20         #   the crash path alone
npx tsx scripts/gate/c6-classic.mts ghostty,kitty,terminal-app 4         # 4 runs of each signal case
npx tsx scripts/gate/c7-budget.mts ghostty 120x40                        # criterion 7
npx tsx scripts/gate/c7-budget.mts ghostty 160x48
npx tsx scripts/gate/c7-budget.mts ghostty 200x60                        # the largest demo
npx tsx scripts/gate/c7-budget.mts terminal-app 120x40
```

Settings (environment):

| Variable | Default | Meaning |
| --- | --- | --- |
| `SUDOCADE_GATE_OUT` | `$TMPDIR/sudocade-gate` | where results, `.txt` screens, `.html` and `.png` go |
| `SUDOCADE_GATE_DIST` | `<repo>/dist` | the build to measure (e.g. a build made in a copy of the repo) |
| `SUDOCADE_GATE_SOURCE` | unset | `1`: run `sudocade` from source (`node --import tsx src/main.ts`); c7 then cannot time `present()` |
| `C2TAG`, `ALLPNG` | | c2-sections: result name; `1` = a PNG of every section on every profile |
| `C6PATHS`, `C6TAG` | `q,ctrl+c,term,hup,crash`, `all` | c6-exits: which exit paths; result name |
| `C7_WINDOW_MS` | `15000` | c7-budget: length of each measuring window |

## The files

| File | Criterion | What it measures |
| --- | --- | --- |
| `lib.mts` | | shared helpers (and those of `hub-nav.ts`, see above): temp homes with the fake runner, `sudocade open` as a child, restore and echo checks, CPU from `ps`, result files. `cleanup()` keeps the hub's log in the output folder when the hub was slow to leave (`hub-<tag>-slow-exit.log`) or never finished leaving (`hub-<tag>-unfinished.log`; runs that kill the hub on purpose leave one too) |
| `first-run.mts` | | a fresh home without `SUDOCADE_INTRO=0`: the splash stands alone and goes by itself, the egg opens after three taps, the name and the other questions lead to Home, the duck is on disk; a second start goes straight to Home; a key skips the splash and does nothing else; the same at 60×20 and with animations off (the splash does not wait, nothing moves) |
| `c1-open.mts` + `open-entry.mts` | 1 | `sudocade open`: launch through a stand-in window (a detached harness pty running the real launcher argv), focus of a running hub, five opens at once, kill -9 and the stale socket, `--here`, the no-window fallback, kill -9 inside the launcher |
| `c2-sections.mts` | 2 | the five sections by digit key, then the six buttons of Home by click and back again (Esc and the bar by turns), per profile and size; exit, restore, echo, violations |
| `c2-breakpoints.mts` | 2 | one hub resized through 14 sizes: Home and a game's page are whole at each (every section, the demo, the key row), the demo moves, and a window that is too small says so |
| `c3-engine.mts` | 3 | each engine game: the demo on its page animates (fps, bytes), Enter plays over the key row, Esc pauses, `s` saves to Continue |
| `c3-classic.mts` | 3 | the ten classic games from the search and alone (`sudocade classic <id>`): launch, back, restore (all ten run on the engine now: the gate sets `SUDOCADE_CLASSIC_IDS` so the hub lists their old Ink versions as classic entries) |
| `c4-sessions.mts` | 4 | latency from a Claude record or a Codex hook event (the real sh writer) to the Sessions screen and the column beside a game; priority order; liveness; a jump from the column through the fake chain; `sudocade open` back to the paused game |
| `c4-gone.mts` | 4 | a dead agent turns gone; old gone records are dropped and deleted; stale done shows idle |
| `c4-jump.mts` + `hub-scripted.mts` | 4 | a jump to an exact Ghostty tab in the real `runHubMain` with a scripted runner (nothing runs) |
| `c5-hook.py` | 5 | the Codex hook writer under `/bin/sh`, `/bin/dash`, `/bin/bash`: time, output, file mode, nothing private written |
| `c6-exits.mts` + `crash-preload.mjs` | 6 | restore on every exit path (q, Ctrl+C twice, SIGTERM, SIGHUP, an injected crash), idle and mid-game; exit codes; save |
| `c6-classic.mts` | 6 | a classic game under the hub ended by SIGTERM, SIGHUP or Ctrl+C: restore, no child left (sets `SUDOCADE_CLASSIC_IDS` like c3-classic) |
| `realtime-g1.mts` | Phase 4 G1 | Wake Riders from its page in the hub at 80×24, 120×40 and 200×60: live demo, a match against bots, pause menu with the control scheme, save to Continue, Continue in a new hub |
| `realtime-g2.mts` | Phase 4 G2, G5 | sync-test for 10,000 frames; four simulated peers on rough links (latency, 10% loss, jitter, 90 ms stalls) for a whole match and for 10,000 frames of the soak; rollback bounds and work per frame (no pty) |
| `realtime-g3.mts` + `realtime-hash.mts`, `realtime-match-hash.mts` | Phase 4 G3 | Node and Bun agree on the fixed-point workload and on the recorded Wake Riders matches (needs `bun` on PATH) |
| `realtime-g4.mts` | Phase 4 G4 | Terminal.app (no key releases) versus Ghostty: tap steering, the scheme the menu names; Settings > Playing > Controls and C in the pause menu persist to config.json |
| `realtime-g5.mts` | Phase 4 G5 | `c7-budget.mts`'s measuring for Wake Riders (demo, race, pause menu) with Cloud Hopper as the CPU baseline |
| `c7-budget.mts` + `perf-preload.mjs`, `perf-hooks.mjs` | 7 | per phase: hub CPU and `work` (macOS: millions of instructions and cycles per second, share of CPU time on performance cores, milliwatts, from `src/engine/testing/work-counters.ts`; compare `mInstructionsPerSec` between builds, because CPU % moves with the core the scheduler picks), frames, bytes per frame (avg, p95, max) against the preview rule (4 KB on average, a slot repaint at most) and the play budget (no frame over the frame cap in force: 64 KiB at the 30 fps rung, which the run must stay on; 200 KiB hard cap; `framesHeldToCap` counts the repaints sent over two frames), `present()` time, `claude agents --json` calls; including a demo under the help sheet and Sessions unfocused; an idle screen (Home, Sessions, Settings, My Duck) stays under 4 KB a frame on average. Exits 1 and lists the broken rules in `failures` when a phase breaks its rule, when a preview that should move sends under 4 frames a second, or when a paused preview sends any |
| `ports-g1.mts` | ports G1, G2 | every classic game from its page: the demo animates inside its budget, play, keys and a click, pause menu, `s` saves, Continue on Home names it, Enter resumes, and the resumed game saved again holds the same state (restore identity); restore on quit. `ports-g1.mts <profile> <WxH> [ids]` |
| `ports-g3.mts` | ports G3 | per ported game: golden replays to their pinned hashes, contrast on every theme, determinism, sims run with `Math.random`, `Date.now` and `performance.now` made to throw |
| `ports-g4.mts` | ports G4 | originality checks: no banned names in code or hub text, Block Drop's pond and palette, Four in a Row's board colours, Token Muncher's own boards |
| `ports-g5.mts` | ports G5 | the versus ports against the bot at easy, normal and hard, and whole matches through `candidates()` / `publicState()` only |
| `ports-g6.mts` | ports G6 | `c7-budget` per game, one hub each: preview CPU (3 %), bytes per frame, play frame cap. CPU % moves with the core the scheduler picks: compare `mInstructionsPerSec` |

Criterion 8 is `npm run typecheck && npm test && npm run build` plus the CI smoke steps
(`.github/workflows/ci.yml`).

## What they cannot tell

The harness impersonates each terminal's replies and key encoding, not its rendering, speed or
window system. Real windows (Ghostty, Terminal.app, Windows Terminal), real agents (`/play`,
`!sudocade`, Codex hooks trust) and the look in each terminal are checked by hand.

## Phase 2 core (stream p2-core)

| File | Criterion | What it measures |
| --- | --- | --- |
| `p2-core-dist.mts` | G1-G5 | the built `dist/` hub in the harness pty with the recording audio sink and the fake `claude` and `codex` (tests/providers): hatch, cues for moves, none for a demo, mute persisting, the opponents of a game after the real probes, a whole Tic-Tac-Toe round against the fake Claude, Save & return, the restart, `sudocade doctor audio\|providers --json`, no provider process left. Runs at 80x24, 120x40 and 200x60, with `SUDOCADE_MUSIC_DIR=none` (no music pack, whatever this machine built). `npx tsx scripts/gate/p2-core-dist.mts [profile] [WxH]` |
| `p2-core-suites.mts` | G1-G6 | runs the harness suites that prove each criterion, one criterion at a time, two workers, a JSON result per criterion; G4 adds `scripts/music/cpu-budget.mts`. `npx tsx scripts/gate/p2-core-suites.mts [G1,G3]` |

## macOS terminals (stream terminals)

```sh
npx tsx scripts/gate/terminals-mac.mts                          # 16 profiles x 160x48, 80x24, four at a time, about 45 s
npx tsx scripts/gate/terminals-mac.mts warp,jetbrains 80x24     # some of them
```

| File | What it measures |
| --- | --- |
| `terminals-mac.mts` | per terminal profile and size: `sudocade doctor terminal --json` names the terminal, its tier, colours and key releases; the hub starts, the five sections and Home show, Snake starts, moves, pauses, saves and returns, the hub quits. Fails on a violation (something that terminal prints as text), a piece of an escape sequence on any screen or after the exit, 24-bit colour or the kitty keyboard sent to a terminal without them (or missing on one with them), a frame over the terminal's hard cap or more frames a second than its budget, a terminal not restored, a nonzero exit. What it knows about the hub's screens is the `HUB` object near the top: change that when the UI changes. `TM_JOBS` (4 at most), `TM_PNG=all` (PNGs at every size) |

It proves what Sudocade sends to each terminal, not how that terminal draws it. Which window opens and
what a jump reaches is tested in `src/hub/windows/terminals-mac.test.ts`, with a simulated Mac.

## Party-games gate (stream party-games: Bread Lobbers, Quack Bluff, Pond Push, Splash Arena)

Same safety rules as above (harness pty, throwaway HOME and SUDOCADE_HOME, no window, no model tokens).
`npm run build` first for the two hub tools; the other two run from source.

```sh
npx tsx scripts/gate/party-games-hub.mts ghostty 80x24,120x40,200x60     # G1 + G2: live demo, play, pause, save, continue
npx tsx scripts/gate/party-games-play.mts 80x24,120x40,200x60 easy,normal,hard   # G1: whole matches, every level, keys and mouse (PARTY_JOBS=3)
npx tsx scripts/gate/party-games-sim.mts                                   # G2 to G5: the proving tests, grouped by criterion
npx tsx scripts/gate/party-games-budget.mts ghostty 120x40                 # G5: hub demo and play budgets with the four games (also 200x60)
```

| Tool | Criterion | What it measures |
| --- | --- | --- |
| `party-games-hub.mts` | G1, G2 | each game from its page (Enter or a click on Play), its demo animates, play by keys and by mouse, Esc pause menu, Save & return, Continue lists it and opens it again, exit restores the terminal |
| `party-games-play.mts` | G1, G5 | each game's own `dev-play` (the module and host `sudocade play` and the hub run) played to the end of a match against a bot of each level, by keys and by mouse; frame bytes after the first full paint; exit code and restore |
| `party-games-sim.mts` | G2 to G5 | determinism and golden replays, save and restore, contrast on every theme, hidden information, LAN class seams, bytes and CPU per frame (the same vitest files `npm test` runs, grouped) |
| `party-games-budget.mts` | G5 | per game: the demo on its page (average frame, slot-repaint peak, at most 400 M instructions a second) and play in the hub (no frame over the cap in force, 64 KiB target, hard cap), with `present()` time |
