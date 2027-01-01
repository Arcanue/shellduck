# Terminal harness

Agents and CI must never run the app on their own stdout. This harness runs any command inside a
real pseudo-terminal that impersonates a chosen terminal emulator. It types scripted input, records
every byte with timestamps, and shows you what the app drew: as text, as HTML, or as a PNG that
you (or an agent, with an image reader) can look at. A vitest helper drives the same machinery from
tests.

It replaces `scripts/shot.sh` and `scripts/snap.sh`, which need tmux.

```sh
npm run build
scripts/harness/run.sh --cols 100 --rows 34 --name snake \
  --keys "wait 1.2s; key right; wait 300ms; key down; wait 400ms" --scale 2 \
  -- node dist/cli.js snake
```

That prints the screen (framed, with row numbers), the paths of `snake.ndjson` (the recording),
`snake.txt`, `snake.html` and `snake.png` (in `$TMPDIR/sudocade-harness/` unless you pass `--out`),
then the numbers and the restore check:

```text
duration     5.02 s
bytes out    4334.4 KB (in 6 B, 0 replies)
frames       137 (sync), 28.1 fps, 0 fences
bytes/frame  avg 31.6 KB, p95 32.9 KB, max 33.0 KB
cpu          1.810 s (user 1.741, sys 0.070) = 36.1% of a core
max rss      262.3 MB
exit         code 0
restore      ok
```

## Why this shape

- **A real pty, without native addons.** `node-pty` is a native addon, which DECISIONS.md bans.
  Python's standard library has `pty`, `termios` and `fcntl`, and `python3` (3.9 or later) is on
  macOS and on the GitHub macOS and Ubuntu runners. So `ptyrun.py` owns the pty and does
  everything that must happen in real time: replies, input timing and signals. The rest is
  TypeScript: replay, screens, assertions, HTML and the CLIs.
- **A terminal that answers.** Apps probe the terminal: DA1, DECRQM, XTVERSION, the kitty
  keyboard query, OSC colours, CSI 14/16/18 t, and DSR frame fences. A bare pty never answers, so
  the app would fall back to its lowest tier, or stall waiting for a fence. `ptyrun.py` answers
  every query the way the chosen terminal does, in order, and remembers which modes the app set.
  It then encodes keys and mouse events the way that terminal would, given what the app asked for.
- **Nothing hidden.** All state is inferred from the app's own output, as a terminal does. There
  is no side channel into the app, so a test sees what a user would see.
- **Faithful process model.** The command runs as the foreground job of its own session, as under
  a shell. So SIGTSTP really stops it, SIGWINCH comes from the kernel on resize, and closing the
  "window" hangs it up the way Ghostty does.

## Layout

```text
scripts/harness/
  ptyrun.py        the pty host (Python 3.9 stdlib only): profiles, replies, input DSL, recording
  test_ptyrun.py   its unit tests (also run by src/engine/testing/ptyrun.test.ts)
  run.sh, run.mjs  one command: run + text + HTML + PNG + stats (src/engine/testing/cli.ts)
  screen.mjs       replay a recording: screen at any moment, stats, frames, restore check, HTML/PNG
  shot.mjs         HTML or recording -> PNG with headless Chrome
src/engine/testing/
  pty.ts           spawnPty(): the vitest helper (drives ptyrun.py in --control mode)
  expect.ts        expectRegion, expectSameRegion, expectText, expectRestored, expectNoViolations
  screen.ts        HeadlessScreen / ScreenSnapshot over @xterm/headless (text, cells, colours)
  replay.ts        replay a recording to a mark, a frame or a time
  recording.ts     NDJSON events, frames (DEC 2026 or bursts), stats
  modes.ts         mode tracker (alt screen, cursor, mouse, paste, kitty stacks, SGR, title stack)
  restore.ts       "was the terminal restored?" over the recorded output
  html.ts          screen -> standalone HTML (block elements drawn as rectangles, not glyphs)
  chrome.ts        headless Chrome screenshots (optional)
  run.ts, cli.ts   runScenario() and the three CLIs
  fixtures/probe-app.mjs   a tiny full-screen app that logs every byte it reads (for the tests)
```

`.mjs` launchers load the TypeScript through `tsx`, so nothing needs building except the app under
test.

## run.sh

```text
scripts/harness/run.sh [options] -- <command…>
scripts/harness/run.sh [options] --sudocade "<args>"     (node <dist>/main.js <args>)

  --cols N --rows N      terminal size in cells (default 120x40)
  --px WxH               text-area size in pixels (default: cells x the profile's cell size)
  --profile NAME         ghostty (default), kitty, iterm2, terminal-app, terminal-app-26, alacritty,
                         wezterm, warp, rio, tabby, hyper, vscode, cursor, windsurf, zed, jetbrains,
                         windows-terminal (as seen from WSL), xterm-256, dumb
  --keys DSL             input script, e.g. "wait 1s; key down; key enter; wait 500ms"
  --keys-file FILE       input script from a file
  --out DIR --name NAME  where the outputs go (default $TMPDIR/sudocade-harness/<from the command>)
  --env KEY=VALUE        extra environment (repeatable)
  --no-isolate           use the real SUDOCADE_HOME / CLAUDE_GAME_HOME (default: a fresh temp dir)
  --dist DIR             build output for --sudocade (default ./dist)
  --at POINT             screen to show: auto (default), end, mark:<label>, frame:<n>, time:<ms>
  --end HOW              after the script: term (default), wait, hangup, kill
  --timeout SECONDS      hard limit (default 120)
  --no-png --scale N     skip the PNG / device scale factor (default 1)
  --expect TEXT          exit 1 unless the screen shows TEXT (repeatable)
  --check-restore        exit 1 unless the terminal was restored at exit
  --expect-no-escapes    exit 5 if the app writes any ESC byte (default for --profile dumb)
  --allow-escapes        never flag ESC bytes, even for --profile dumb
  --json                 print the result as JSON instead of the report
```

After your keys, the script waits until the app has been quiet for 250 ms (at most 3 s) and puts
a `final` mark there. `--at auto` shows that mark, so the screenshot is what the user saw
just before the run ended, not the main screen after teardown. Then `--end` stops the app:
SIGTERM by default, then SIGKILL after 3 s. The exit status is ptyrun's (see below), or 1 when
`--expect` or `--check-restore` fails.

Isolation is on by default. The app gets an empty temp `SUDOCADE_HOME` and `CLAUDE_GAME_HOME`, plus
`SUDOCADE_NO_WINDOWS=1`, so a run never touches real progress or opens, focuses or queries desktop
windows (the hub's window commands go to a recording fake runner; `SUDOCADE_FAKE_RUNNER=<file>` also
writes what it would have run to that file, one JSON line each). The temp home is deleted
afterwards. (`CLAUDE_GAME_NO_LAUNCH` is no longer set: nothing has read it since the legacy
launcher, `src/core/launcher.ts`, was removed.) The whole-hub vitest scenarios use
`src/hub/testing/hub-harness.ts` (`makeHubHome`, `startSudocade`, `expectCleanExit`), which sets the
same variables plus a temp `HOME` and `SUDOCADE_INTRO=0`. How a test gets from screen to screen (the
search, a game's page, the pause menu) is in `src/hub/testing/hub-nav.ts`, shared with `scripts/gate/`.

A fresh home makes the hub open with the splash and the egg. To start on Home, set `SUDOCADE_INTRO=0`
(`--env SUDOCADE_INTRO=0`).

A Tier D terminal (`--profile dumb`, `TERM=dumb`: Emacs shell, IDE consoles) prints escape
sequences as text, so with that profile every output chunk that carries an ESC byte is recorded as
an `escape` violation and the run exits 5. Use it to prove a command degrades to plain lines:

```sh
scripts/harness/run.sh --profile dumb --no-png --end wait --sudocade hub    # exit 1, one plain line, no ESC
```

More examples with the current Ink app:

```sh
# The menu as Terminal.app would show it, checked for leftovers at exit.
scripts/harness/run.sh --profile terminal-app --check-restore --name menu -- node dist/cli.js

# Play a little, pause, look at the screen as JSON (lines, stats, restore) without a PNG.
scripts/harness/run.sh --cols 100 --rows 34 --no-png --json \
  --keys "wait 1s; key up; wait 200ms; key left; wait 200ms; key p; wait 300ms" \
  -- node dist/cli.js snake

# Shrink the window mid-game (SIGWINCH), then close it the way a user would.
scripts/harness/run.sh --cols 100 --rows 34 --end hangup \
  --keys "wait 1s; resize 60x20; wait 500ms; mark small" --at mark:small -- node dist/cli.js snake

# The new engine, once built: node dist/main.js play cloud-hopper
scripts/harness/run.sh --sudocade "play cloud-hopper" --keys "wait 2s; key space; wait 1s"

# The Phase 1 hub, isolated (temp SUDOCADE_HOME, SUDOCADE_NO_WINDOWS): open on Snake, play, pause
# (the pause menu at mark:paused), Ctrl+C asks, Ctrl+C confirms; exit 0 and the restore checked.
scripts/harness/run.sh --cols 120 --rows 36 --check-restore --sudocade "hub --game snake" \
  --keys "wait 2s; key space; wait 1s; key esc; wait 500ms; mark paused; key ctrl+c; wait 300ms; key ctrl+c; expect-exit 5s"
```

## screen.mjs and shot.mjs

A recording holds everything, so any moment can be looked at later without running the app
again:

```sh
R=$TMPDIR/sudocade-harness/snake.ndjson
node scripts/harness/screen.mjs $R --at mark:final --box     # the screen as text, framed
node scripts/harness/screen.mjs $R --at frame:-1 --json      # lines, cursor, buffer as JSON
node scripts/harness/screen.mjs $R --stats --frames          # numbers, then one line per frame
node scripts/harness/screen.mjs $R --restore                 # what the app left behind
node scripts/harness/screen.mjs $R --at time:1500 --png /tmp/at-1500ms.png --scale 2
node scripts/harness/shot.mjs $R --at frame:10 -o frame10.png
node scripts/harness/shot.mjs snake.html                     # any page from --html
```

Replay points: `end` (everything; for a run that quit, that is the main screen again), `auto`
(the `final` mark if it came before the exit, else the last frame, else the end), `mark:<label>`,
`frame:<n>` (from 0; negative counts from the end) and `time:<ms>`.

The PNG comes from headless Chrome. The harness looks for `$CHROME`, then the macOS app bundles
(Chrome, Chromium, Canary), then `google-chrome`/`chromium` on `PATH`, and runs it with a throwaway
profile. Without Chrome the HTML is still written and the tools say where it is (shot.mjs exits 0).
The HTML is self-contained, so you can open it in any browser.

## The vitest helper

```ts
import { expectRegion, expectRestored, expectNoViolations, spawnPty, replay } from '../engine/testing/index.js';

const app = await spawnPty(['node', 'dist/cli.js', 'snake'], {
  cols: 100, rows: 34, profile: 'ghostty',
  env: { CLAUDE_GAME_HOME: tmpHome, SUDOCADE_HOME: tmpHome, SUDOCADE_NO_WINDOWS: '1' },
});
try {
  const screen = await app.waitForText('STATS');            // ScreenSnapshot
  expect(screen.buffer).toBe('alternate');
  expectRegion(screen, { x: 3, y: 0, width: 11, height: 1 }, 'claude-game');
  await app.key('down');                                    // or press/release/hold/type/paste/raw
  await app.click(10, 5);                                   // zero-based cell, like the engine's events
  await app.resize(80, 24);
  await app.mark('after-resize');
  await app.signal('TERM');                                 // TERM, KILL, TSTP, CONT, HUP, INT…
  expect((await app.waitForExit()).code).toBe(0);
  expectRestored(app.recording);                            // throws with the problems and the output tail
  expectNoViolations(app.recording);                        // e.g. DCS sent to Terminal.app
  expect(app.stats().cpu!.pctOfCore).toBeLessThan(50);
  const then = await replay(app.recording, { mark: 'after-resize' });
} finally {
  await app.close();                                        // hangs up if still running; waits for the host
}
```

- `spawnPty(argv, { cols, rows, px, profile, env, keepEnv, cwd, record, replyDelayMs, timeoutMs,
  tapMs, escapes })` resolves once the job runs. `record` also writes the NDJSON to a file.
  `escapes: 'forbid'` flags every ESC byte as a violation on any profile (the default for `dumb`);
  `'allow'` turns that off.
- `waitFor(pred)`, `waitForText(text | RegExp, { region, timeoutMs })`, `waitForIdle(quietMs)`,
  `waitForEvent(pred)` and `waitForExit()`. Waits only judge whole frames: while the app is inside
  a DEC 2026 update, the screen is a torn frame a real terminal would not show
  (`snapshot().inSyncUpdate`). On timeout they throw `HarnessTimeoutError`, whose message
  includes the framed screen (and `.screen` holds it).
- `run(dsl)` sends any DSL command (below). The other methods are typed wrappers around it.
- `events`, `recording`, `output()`, `stats()` and `restore()` read the run so far.
- `ScreenSnapshot` has `lines`, `text()`, `cell(x, y)` (chars, width, fg/bg, bold, dim, italic,
  underline, inverse, strikethrough, overline), `region(rect)`, `contains()`, `find()`, `cursor`,
  `cursorVisible`, `buffer` and `modes`.
- `src/engine/testing/legacy-app.test.ts` is a complete example against the Ink app. The
  `pty.test.ts` cases show each feature against the probe fixture.

Tests that use the pty should be skipped with `describe.skipIf(!ptySupported())` (Windows has no
pty here). Replay-based tests (`parseRecording` + `replay`) run everywhere.

## ptyrun.py

```text
python3 scripts/harness/ptyrun.py [--cols 120 --rows 40] [--px WxH] [--profile ghostty]
    [--record FILE|-] [--script DSL | --script-file FILE | --control]
    [--end term|wait|hangup|kill] [--grace 3] [--timeout 120] [--reply-delay MS]
    [--env K=V]… [--keep-env] [--cwd DIR] [--tap-ms 30] [--repeat-delay-ms 250] [--repeat-hz 30]
    [--expect-no-escapes | --allow-escapes] [--list-profiles] -- command [args…]
```

It writes the recording to stdout by default, as NDJSON (see "Recording format"). `--control`
reads `{"id": 1, "cmd": "<dsl>"}` lines from stdin, answers each with an `ack` or `error` event,
and hangs the app up when stdin closes. The TS helper uses this mode.

Exit status: 0 done; 2 usage or script error; 3 a `waitfor` or `expect-exit` failed; 4 the command
could not be started; 5 the app wrote an ESC byte to a terminal that cannot show escapes
(`--expect-no-escapes`, on by default for `--profile dumb`); 130 interrupted.

### Input DSL

Commands are separated by newlines or `;`. `#` starts a comment. Strings may be "quoted", with
`\n \r \t \e \xHH \u{…}` escapes. Durations are `500`, `500ms` or `1.5s`.

| Command | What it does |
| --- | --- |
| `wait <dur>` | let time pass (output is read and queries are answered meanwhile) |
| `idle <quiet> [max <dur>]` | wait until no output for `<quiet>` (default max 10 s) |
| `waitfor <text> [<dur>]` | wait until `<text>` appears in the output (escape sequences stripped; default 10 s; exit 3 if not) |
| `key <key>…` | tap keys: press, then release `--tap-ms` later |
| `press`, `release`, `repeat <key>` | one key event (release and repeat reach only apps that asked for them: kitty flag 2, win32-input-mode) |
| `hold <key> <dur>` | press, auto-repeat like a held key (after 250 ms, at 30 Hz), release |
| `type <text> [<per-char delay>]` | type characters as key taps |
| `paste <text>` | paste (bracketed when the app enabled 2004; newlines become CR as in real terminals) |
| `raw <text>` | exact bytes |
| `click <col> <row> [left\|middle\|right] [x2] [shift] [ctrl] [alt]` | zero-based cell |
| `mouse down\|up\|move <col> <row> [button]`, `drag <c1> <r1> <c2> <r2>`, `scroll up\|down\|left\|right <col> <row> [n]` | mouse, in the encoding the app enabled (SGR 1006, SGR-pixels 1016, or X10) |
| `resize <cols>x<rows> [<wpx>x<hpx>]` | new size: SIGWINCH from the kernel, plus the 2048 in-band report when enabled |
| `signal <name>` | to the job's process group: TERM, KILL, TSTP, CONT, INT, HUP, … |
| `focus in\|out` | focus report (when 1004 is on) |
| `mark <label>` | a labelled point in the recording (after all output so far) |
| `hangup` | close the window: SIGHUP (and SIGCONT) to the job; later input and replies are dropped |
| `expect-exit [<dur>]` | wait for the job to exit (exit 3 if it does not) |

Keys: `a`, `A`, `?`, `enter`, `esc`, `tab`, `backspace`, `space`, arrows, `home`, `end`,
`pageup`, `pagedown`, `insert`, `delete`, `f1`–`f35`, the keypad (`kp0`–`kp9`, `kpenter`, …),
modifier keys (`leftshift`, …), media keys. Modifiers: `ctrl+`, `alt+`, `shift+`, `super+`, for
example `ctrl+c` or `shift+tab`. A key the active encoding cannot express (`f13` in legacy mode,
say) is a script error, not silent garbage.

Encodings follow what the app enabled:

- **Legacy xterm** bytes by default.
- **Kitty CSI u** once the app pushes flags (`CSI > flags u`). This follows the spec and kitty's
  own encoder, for flags 1, 2, 4, 8 and 16, with one stack per screen as in kitty and Ghostty.
- **win32-input-mode** (`CSI ? 9001 h`) on profiles that support it.

### Profiles

| Profile | Impersonates | Notable |
| --- | --- | --- |
| `ghostty` | Ghostty 1.4 (Tier A) | kitty keyboard and graphics, 2026, 1016, 2031, 2048, 9001 |
| `kitty` | kitty 0.51 (Tier A) | kitty keyboard and graphics, 2026, 1016, 2031, 2048 |
| `iterm2` | iTerm2 3.7 (Tier A) | kitty keyboard and graphics, 2026, 1016, 2031, 2048 |
| `terminal-app` | macOS Terminal.app (Tier B) | 256 colours, no DECRQM, no kitty; DCS and APC are printed as text, so the host records them as **violations** |
| `terminal-app-26` | Terminal.app on macOS 26 and later (Tier B) | as above with 24-bit colour |
| `warp` | Warp (Tier A) | kitty keyboard, 2026; DECRQM answers 2026 and nothing else |
| `rio` | Rio 0.5 (Tier A) | kitty keyboard and graphics, 2026, 2027; no 1016, 2031, 2048 |
| `vscode` | VS Code 1.152 (Tier A) | xterm.js 6.1 beta: kitty keyboard, 2026, 1016, 2031 |
| `cursor`, `windsurf` | Cursor, Windsurf (Tier B, best guess) | an older xterm.js: 2026, 1016; no kitty, no XTVERSION |
| `tabby` | Tabby 1.0 (Tier B) | xterm.js 6.0: 2026, 1016; no kitty, no XTVERSION, no window reports |
| `hyper` | Hyper 3.4 (Tier B) | xterm.js 5.3: as Tabby, without 2026 |
| `zed` | Zed (Tier B) | alacritty_terminal: 2026; no kitty, no XTVERSION, no DCS replies, no 16t |
| `jetbrains` | JetBrains IDEs (Tier B) | JediTerm: answers DA1, DA2 and colours only; DECRQM and APC show as text, so they are **violations** |
| `alacritty` | Alacritty 0.17 | kitty keyboard, 2026; no XTVERSION, no DCS replies, no 16t |
| `wezterm` | WezTerm (Tier B by default) | kitty keyboard off, 2026, 1016, 2027 permanently set |
| `windows-terminal` | Windows Terminal 1.25 as a Linux program sees it under WSL (Tier A) | `WT_SESSION` and no `COLORTERM`, kitty keyboard, 2026, 9001, 2027 permanently set; no XTVERSION, no DCS replies. The native Windows console (no `TERM`, console API input) is **not** modelled: that path has only unit tests with fakes |
| `xterm-256` | XTerm 390 | 256 colours, DECRQM, XTVERSION, DCS; no kitty, no 2026 |
| `dumb` | `TERM=dumb` (Tier D) | answers nothing; **any ESC byte** is an `escape` violation and the run exits 5 (`--allow-escapes` turns that off) |

The comment above each newer profile in `ptyrun.py` says which source its replies were read from and
which are a guess. `terminal-app` stands for macOS before 26.

`--list-profiles` prints every field: DA1, XTVERSION, modes, colours, cell size and environment.
Each profile sets its terminal's `TERM`, `TERM_PROGRAM`, `COLORTERM` and so on. The harness first
removes the variables that would reveal the terminal it runs in, or CI: `TERM*`, `COLORTERM`,
`KITTY_*`, `GHOSTTY_*`, `TMUX*`, `SSH_*`, `CI`, `GITHUB_ACTIONS`, `NO_COLOR`, `FORCE_COLOR`,
`CLAUDECODE` and more. CI matters because Ink stops drawing incrementally when it sees `CI`.
`--keep-env` turns the scrubbing off.

Replies follow what the app did. DECRQM reports a mode as the app last set it, and CPR reports
the cursor position, which the host tracks itself (including wide characters and wrapping).
DECRQSS reports the last SGR, quantized to 256 colours on 256-colour profiles. OSC 10/11 replies
use the same terminator as the query (BEL or ST). `--reply-delay 80` simulates SSH latency.

### Process model

```text
ptyrun.py (pty master, replies, input, recording)
 └─ session leader (setsid, controlling tty; plays the shell)
     └─ the command: foreground process group of the pty
```

- **Signals** go to the job's process group. SIGTSTP really stops it: the job is not in an
  orphaned group, where the kernel would discard the signal. The leader reports `stopped` and
  `running` (resumed) states, plus the exit status with `wait4` rusage (user and system CPU
  seconds, max RSS) for the job alone.
- **Hangup** works like closing a Ghostty window. The leader sends SIGHUP (and SIGCONT) to the
  job, and the pty stays open until the job exits or `--grace` runs out, then SIGKILL. macOS sends
  no SIGHUP when a master closes. Also, a Node app reading a closed tty may never run its SIGHUP
  handler, so the order matters.
- **If the host dies** (a test runner SIGKILLs it), a pipe that only the host holds closes. The
  leader then hangs up the job and kills it 2 s later, so no app outlives its harness. The leader
  never holds the host's stdio, so the caller sees the host's pipes close at once.

## Recording format

The recording is NDJSON: one JSON object per line, in order. `t` is milliseconds since start.
Bytes are base64 in `b64`.

| `type` | Fields | Meaning |
| --- | --- | --- |
| `start` | `v` (1), `argv`, `profile`, `cols`, `rows`, `wpx`, `hpx`, `fg`, `bg`, `term`, `time` | first line |
| `out` | `b64` | bytes the app wrote |
| `in` | `b64`, `what` | bytes typed into the app (`what`: e.g. `press ctrl+c`) |
| `reply` | `b64`, `what` | the terminal's answer to a query (`da1`, `kitty-flags`, `decrqm`, …) |
| `resize` | `cols`, `rows`, `wpx`, `hpx` | the window changed size |
| `signal` | `name` | a signal was sent to the job |
| `state` | `state` (`stopped` / `running`), `signal` | the job stopped or resumed |
| `mark` | `label` | a point named by the script |
| `violation` | `what` (`dcs`, `apc`, `escape`, …), `detail` | the app sent something this terminal would print as garbage (`escape`: the first 20 output chunks that carry an ESC byte while escapes are forbidden) |
| `note` | `level`, `msg` | host warnings and errors |
| `hangup` | | the window was closed |
| `exit` | `code`, `signal`, `cpu` {`user`, `sys`}, `maxrss` (bytes), `error`? | the job exited |
| `end` | `outBytes` | last line |
| `ack`, `error` | `id`, `msg` | control-mode answers (live sessions only) |

A truncated last line (the host was killed mid-write) is ignored by the reader.

**Frames.** When the app uses DEC 2026, a frame ends at each `CSI ? 2026 l` that closes an open
update. Nested brackets, as Ink writes them (`h h … l l`), count once, because a terminal presents
once. A lone `l`, which teardown sends to close a crashed update, is not a frame. Without 2026,
output bursts separated by 8 ms or more count as frames. `stats` reports frames, fps,
bytes/frame (avg, p50, p95, max), DSR fences (`CSI 5 n`), CPU and RSS.

## Phase 0 gate: what to check, and how

1. **Restore.** For normal quit, Ctrl+C, SIGTERM, SIGHUP (`hangup`), an uncaught exception, and
   `kill -9` followed by the launcher's teardown, check `expectRestored(recording)` (or
   `run.sh --check-restore`). It verifies: back on the main screen, cursor visible, no mouse,
   focus, paste or 2048 reporting, kitty flags popped on both screens (and before leaving the
   alternate screen), SGR reset, title stack balanced.
2. **Frames.** Use `stats().frameMethod === 'sync'`, and check that `fences` keeps up with
   `frames` when the engine paces with DSR. Replay `{ frame: n }` for fixed-frame snapshots.
3. **Budgets.** Assert on `stats().bytesPerFrame.p95`, `fps` and `cpu.pctOfCore`.
4. **Tiers.** With `profile: 'terminal-app'`, `expectNoViolations(recording)` proves no DCS or APC
   was sent. Replies are absent exactly as on the real terminal. With `profile: 'dumb'` it proves
   no escape byte was written at all (Tier D gets plain lines only).
5. **Resize.** `resize(cols, rows)` below the minimum, `waitForText('bigger')`, grow back, then
   compare regions with `expectSameRegion`.

## Limitations

- **POSIX only.** Windows has no pty here. A ConPTY host is Phase 8 work. Pty tests skip on
  Windows; replay tests do not.
- **`waitfor` in the DSL is best-effort.** It looks at the output with escape sequences stripped,
  so text drawn out of order, or split by cursor moves, may not match. The TS
  `waitForText` looks at the emulated screen and has no such problem.
- **CPR is approximate.** The host's cursor tracking handles printing, wrapping, wide characters
  (string-width rules) and common cursor moves. It does not handle scroll regions, origin mode or
  tab stops. Apps that use CPR only to detect width quirks get correct answers.
- **Cell widths** follow the `string-width` package (as the engine's layout does). A real terminal
  can disagree on some emoji and ambiguous-width characters.
- **Pixel mouse (1016)** reports the pixel at the centre of the cell, 1-based like SGR cell
  coordinates (the engine's decoder subtracts the 1).
- **Graphics.** Kitty graphics queries get `OK`, but images are not drawn in screenshots.
  Screenshots show the cell grid only.
- **Chrome is optional.** Without it you get text and HTML, but no PNG.
