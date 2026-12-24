# The Shellduck hub

Phase 1 turns the engine from Phase 0 into the product: one hub window that lists the games, shows
every Claude Code and Codex session with its state, plays one game at a time beside a sessions
sidebar, and jumps to a session's own terminal when it needs you. This document is the contract
between the Phase 1 builders. The types live in `src/hub/contracts/`; where this text and the code
disagree, the code wins and this text gets fixed.

Inputs: `docs/DECISIONS.md` and `docs/architecture/engine.md`. "Synthesis" and "research" below are
working papers that are not part of this repository.

## 1. Goals and non-goals

Goals:

- `ducky` (or `/play` in Claude Code, `!ducky` in Codex) opens the hub, or brings the running one
  to the front, in well under a second. There is at most one hub per user.
- Sessions from Claude Code and Codex appear within ~2 s of a state change, with the six states of
  §5 and the waiting reason ("permission to use Bash").
- From the hub, `J` (or a click) focuses the session's terminal as precisely as the terminal allows,
  and says how precise it was (◉ exact · ◎ tab · ○ window · △ app only), or gives directions.
- Every game runs inside the hub. Engine games share the window with the sidebar; a classic
  entry (a child process, `DUCKY_CLASSIC_IDS`) takes the whole window.
- macOS, Linux and Windows; the terminals of the synthesis §5 matrix; no tmux required (tmux is
  used when present).

Non-goals: a Ports shelf (O9), an internet relay (O5), auto-opening windows on agent events (removed
with the legacy tmux split).

## 2. Processes

```text
 Claude Code session                Codex session                    Any shell
 ───────────────────                ─────────────                    ─────────
 Shellduck mod (in-process)             hooks (sh, ~5 ms)                `ducky`
   │ writes sessions/claude-*.json    │ writes inbox/*.evt             │
   │ `/play` → ducky open             │ `!ducky` → ducky open          │
   ▼                                  ▼                                ▼
 ┌──────────────────────────── <home> (0700) ──────────────────────────────┐
 │ sessions/  inbox/  run/hub.sock|pipe  run/hub.json  config.json  log/   │
 └─────────────────────────────────────────────────────────────────────────┘
   ▲ watch + rescan 2 s         ▲ NDJSON over the endpoint (focus/open/status)
   │                            │
 ┌─┴────────────────────────────┴───────────────────────────────────────────┐
 │ Hub process: `ducky hub` in its own terminal window                       │
 │  main thread: services (sessions, IPC server, windows) + shell (React UI) │
 │  engine game host (sim + render) · output writer worker (engine.md §4)    │
 └──────────────────────────────────────────────────────────────────────────┘
   │ focus chain (argv only, via CommandRunner)
   ▼
 tmux · osascript · kitten @ · wezterm cli · gdbus · hyprctl/swaymsg/niri · wt · open -b
```

- **Hub** (`ducky hub`): the only long-lived process. It binds the endpoint (the bind is the
  singleton lock), writes `run/hub.json`, runs the session registry, the IPC server and the UI.
- **`ducky open`** (short-lived client): connect → focus, else launch a window and wait, else run
  the hub inline (§7).
- **Writers** never read what they write back and never wait: the Claude mod writes records
  in-process; Codex hooks and Claude's fallback hooks write inbox events. On macOS and Linux the
  Codex hooks run the sh shim (`sh <plugin>/bin/ducky-report`); on Windows they run
  `<plugin>\bin\ducky-report.cmd`, which starts the Node writer `ducky-report.mjs` beside it.
  `ducky report` is the CLI's own Node writer, for hooks that cannot run either. Every writer stays silent when
  `DUCKY_INTERNAL` (or the legacy classic games' `CLAUDE_GAME_INTERNAL`) is set: Shellduck's own
  AI-opponent processes, `isInternalAgentEnv`, which both markers set. Writers that
  cannot run Node resolve the home with the canonical sh snippet `DUCKY_HOME_SH` (home.ts, tested
  against `resolveDuckyHome`), never their own variant.
- **The mod's mailbox.** The mod has no sockets, so the hub talks to it through files only: it
  reads the mod's record, and on a jump it may leave a raise request in `run/raise/` that the mod
  polls (§6).
- **Children**: a classic game runs as `ducky classic <id>` on the hub's TTY while the hub's
  terminal session is suspended (§9.4). Window adapters run short commands through the
  CommandRunner (argv arrays, timeouts, never a shell string).

### Threads

The engine's model holds (engine.md §4): the main thread runs input, the fixed-step simulation and
drawing; the output writer worker encodes and writes frames. The hub adds only work that is async
I/O on the main thread (fs.watch, socket accept, child processes), all of it off the frame path:

| Work | Where | Budget |
| --- | --- | --- |
| Game step + draw into the game slot | main, engine loop | engine budgets (engine.md §8) |
| UI commit + layout + paint | main, after input or a state change, at most once per frame | ≤ 4 ms at 160×50 |
| Session file and inbox reads | main, async fs, batched per rescan | never inside a frame |
| `claude agents --json` | child process every 3 s while the window is focused and the Sessions screen or the play sidebar shows (DEC-11, §5) | 2 s timeout |
| Focus chain | child processes, after the game is paused | 6 s total (FOCUS_CHAIN_BUDGET_MS) |
| Frame encode + write | writer worker | engine.md |
| Leaving: close the socket, stop the session registry, flush settings, library and log | main, after the terminal is restored | 3 s for all of it (HUB_EXIT_DRAIN_MS), then the process ends |

**Leaving.** The terminal is restored first; the clean-up after it only waits on the file system.
`drainWithin` (`src/hub/exit-drain.ts`) runs the steps in order under one limit, stops waiting at
the limit and logs which step it gave up on (`exit waited 3004 ms: ipc 12 ms, sessions gave up
(limit 3000 ms); not waited for: settings, library`). `runHub` then ends the process through
`hardExit` (`src/commands/hub.ts`): on POSIX an `execve` of `/bin/sh -c 'exit N'`, because
`process.exit()` waits for a thread-pool thread that is inside a system call and a stalled disk
would hold the process for good. On Windows, and where `process.execve` is missing, it is
`process.exit()`.

## 3. Files (`<home>`)

`<home>` is `~/.ducky` on macOS, `${XDG_STATE_HOME:-~/.local/state}/ducky` on Linux,
`%LOCALAPPDATA%\ducky` on Windows, or an absolute `DUCKY_HOME` (tests always set one). Directories
are 0700, files 0600, the launcher 0700. Contract: `home.ts` (`duckyPaths`, `HOME_DIRS`).

| Path | Writer | Reader | Contract |
| --- | --- | --- | --- |
| `run/hub.sock` (Unix) / `\\.\pipe\shellduck-<hex8>` (Windows) | hub (bind) | clients | `hubEndpoint`; Linux prefers `$XDG_RUNTIME_DIR/ducky/hub.sock`; over 103/107 bytes → `/tmp/ducky-<uid>/<hex8>.sock` |
| `run/hub.json` | hub (atomic, after bind; removed on exit) | clients | ipc.ts `HubInfo` (a fresh token per start, versions, the hub's terminal from its environment; no tty) |
| `run/launch-hub.lock` | `ducky open` (O_EXCL) | `ducky open` | home.ts `LaunchClaim`, stale after 15 s (Windows 30 s) or a dead pid |
| `sessions/<agent>-<id>.json` | mod (source 'mod'); hub for hook and reconciled records, and over a mod's record in two cases (DEC-10, §5) | hub, `ducky status`, `ducky report` (exists check) | sessions.ts `SessionRecord` |
| `inbox/<epoch-s>-<pid>-<agent>-<event>.evt` | sh hook shim, `ducky-report.cmd` → `ducky-report.mjs` (Windows), `ducky report` | hub (folds, then deletes; `INBOX_LIMITS`) | inbox.ts (headers + `minimalHookPayload`: only the fields the hub reads) |
| `pending/` | hook shim | hook shim | permission markers (sessions builder) |
| `run/raise/<agent>-<id>.json` | hub (on a jump only) | that session's mod (polls 1 s, deletes, posts `$.ui.notify`) | raise.ts `RaiseRequest`, stale after 15 s |
| `config.json` | hub (`src/hub/home` settings store: debounced, atomic) | hub, `ducky open` (`hub.terminal`) | settings.ts `HubSettings` v1 |
| `store/`, `saves/<game>.json` | hub | hub | profile, stats, Continue shelf |
| `store/duck.json` | hub | hub | `src/hub/duck/model.ts` `DuckFile` v1: name, breed, XP, `coins`, `cosmetics { owned, equipped }` (`ui.md`, Shop) |
| `bin/ducky-hub` (`.cmd` on Windows) | `ducky setup`, `ducky open` (refresh, and before an upgrade restart) | new hub windows | launcher: re-runs itself (the file as it is now) while the hub exits 75 (restart) |
| `log/hub.log` (+ `.1`…`.3`) | hub | humans, `ducky doctor` | home.ts `LOG_POLICY`, `redact` (no tokens, no payloads) |

Atomic writes: temp file `.<name>.<pid>.<nonce>.tmp` in the same directory, write, fsync (hooks may
skip it), chmod, rename over the target (`AtomicWriter`, `atomicTempPath`). Readers ignore names
matching `TEMP_FILE_PATTERN` and anything they cannot parse.

Private directories: the home, `run/`, `$XDG_RUNTIME_DIR/ducky` and the `/tmp/ducky-<uid>` socket
fallback are checked with `lstat` + `privateDirProblems` (owned by this uid, no group/other bits,
not a symlink) before the hub binds or a client connects. A failed check means "do not use it": the
client reports `denied`, the hub refuses to start and says why. On Windows `%LOCALAPPDATA%` is
per-user by ACL and modes are not checked.

## 4. IPC (protocol v1)

NDJSON over the endpoint; one request per connection is the common case. Every request has
`{ v, id, token, op }`; the hub answers `{ v, id, ok: true, result }` or
`{ v, id, ok: false, error: { code, message } }`. Lines are at most 64 KiB. Contract: `ipc.ts`.

| Op | Fields | Result | Used by |
| --- | --- | --- | --- |
| `hello` (frozen) | `client`, `version` | `HelloResult` (hubVersion, protocol, pid, upgrade) | doctor, tests |
| `focus` | `from`, `session?`, `game?` | `FocusReply` (precision, game slot, directions) | `ducky open` |
| `open` | `game`, `from`, `session?` | `FocusReply` (`started`, `replaced`) | `ducky open --game` |
| `pause` | `reason?` | `{ game }` | tests, future clients |
| `status` | | `StatusReport` | `ducky status` |
| `subscribe` | `topics` (sessions, game, hub) | `{ topics }`, then `HubEvent` lines | future: status bars |
| `sessions-changed` | `agent?`, `session?` | `{}` | reserved: nothing sends it in Phase 1 (DEC-8); the hub relies on fs.watch and the 2 s rescan |
| `restart` (frozen) | `reason`, `clientVersion?` | `{ restarting, saved }` | `ducky open` after an upgrade |
| `quit` (frozen) | `force?` | `{ quitting }` | tests, a future `ducky quit` |

Errors: `bad-request`, `too-large`, `unauthorized`, `version-mismatch`, `unknown-op`,
`unknown-game`, `busy`, `shutting-down`, `internal`. Messages are safe to print.

Auth: Node has no peer credentials, so the token in `run/hub.json` (0600, 64 hex digits from
`HUB_TOKEN_BYTES` random bytes, **new at every hub start**) plus the 0700 directory is the
authentication. Compare with `crypto.timingSafeEqual`. The hub also chmods a Unix socket 0600 after
binding. A Windows pipe name is global and guessable: libuv binds with
`FILE_FLAG_FIRST_PIPE_INSTANCE`, so the hub cannot share a squatted name, and the bind does not take
"the name is in use" for "a hub runs" either: it asks the listener with one `hello` that carries a
fixed token no hub has (`src/hub/ipc/bind.ts`). A hub answers `unauthorized`; anything that does not
speak the protocol, or accepts connections and answers nothing while no running hub is on record,
makes the hub fail loudly with what it found. Nothing secret is sent in that probe,
and a client that reaches a squatter can leak only a dead hub's token. Tokens never appear in logs,
`--json` output, messages or errors (`redact`, `redactText`).

Limits (`IPC_LIMITS`): at most 64 connections and 16 subscribers, 64 requests per connection, a
first line within 2 s, lines of 64 KiB. Session lists in `status` replies and `sessions-changed`
events go through `capSessionSummaries` (display order kept, `truncated: true` when cut; counts
always cover everything), built with `toSessionSummary`, which cleans text again because a reply may
be printed in a terminal.

Versioning: `v` is the protocol major. A hub refuses other majors with `version-mismatch`, except
for the frozen ops, so any client can always say hello, restart or quit an old hub. A client newer
than the hub (semver, `compareVersions`) asks an idle hub to `restart`: the client first rewrites
the launcher for itself (`installHubLauncher`), the hub saves and exits 75, the launcher re-executes
its own (rewritten) file, so the new `ducky hub` runs in the same window, and the client focuses
it. A shutting-down or vanishing hub is waited for once, up to one deadline. A hub with a
live game answers `busy` and keeps running; the client says the update waits. The launcher restarts
at most `LAUNCHER_RESTART_LIMIT` (3 in 60 s) times, counted across its re-executions
(`DUCKY_HUB_RESTARTS`, digits only, unset before the hub runs), then prints why and stops.

`focus` shows a live or paused game as it is, still paused (O3), and marks the asking session seen.

## 5. Sessions

Contract: `sessions.ts`, `inbox.ts`, `session-registry.ts`.

States, in display priority: **needs-permission > needs-input > error > done (unseen) > working >
idle > gone**. `done` shows as `idle` once seen or after 15 min. Waiting states sort oldest first
(blocked longest), active ones newest first.

**Gone** (DEC-1): a session whose agent exited (an `end` event, or a dead `agentPid`) stays listed
for `SESSION_TIMING.goneHideMs` (10 min), dimmed, ranked last and labelled `gone`. It is never a `J`
target and is not counted in "needs you" or "working". After that it is hidden and its file is
deleted. The Sessions screen, the play sidebar and `ducky status` all follow this rule.

Sources (plug-ins, `SessionSource`):

| Source | Agents | How | Notes |
| --- | --- | --- | --- |
| `claude-files` | claude | `sessions/claude-*.json` from the mod; fs.watch + 2 s rescan | precise (source 'mod') |
| `hook-inbox` | codex, claude (fallback) | folds `inbox/*.evt` in mtime order, writes records (source 'hook') | sh hook ~5 ms; prints `{}` (nothing for PermissionRequest) |
| `claude-agents` | claude | `claude agents --json` every 3 s, only while the hub window is focused **and** the Sessions screen or the play sidebar (panel or strip) is on screen; one run at once when focus comes back with one of them shown; never while unfocused; the header strip alone does not start it (DEC-11) | read-only, spends no tokens; adds missed sessions |
| liveness | all | `agentPid` + `agentStart` checked; dead → `gone` (source 'reconcile'); a jump resolves a session's agent from its hook parent first when no pass has yet | guards pid reuse |

Merging (`shouldReplace`, `mergeRecord`): a newer `seq` wins; `gone` always wins; a lower-ranked
source (mod 3 > hook 2 > reconcile 1) replaces a higher one only after `SOURCE_DEFER_MS` (120 s) of
silence. So the mod's files are not the mod's alone (DEC-10, a documented exception): the hub writes
the final `gone` record when a mod-reported agent dies, and a hook record takes over a mod's file
after 120 s with no word from the mod. Fields a
terse report lacks (tty, pid, target, title) are kept. Records are validated on read
(`validateSessionRecord`): ids are file-safe, strings are cleaned (`cleanText`: controls, bidi
overrides, zero-width and tag characters, lone surrogates) and capped, the environment is cut to
`TERMINAL_ENV_KEYS`.

Ordering hook events: a folded event's `seq` is `inboxEventSeq` (the writer's `ts=` in ms, else the
file's mtime, else the name's second), and `foldSeq` gives a same-second event that is later in
fold order `existing.seq + 1`, so "permission → tool" inside one second does not get dropped by
"equal seq never replaces".

Hook payloads (inbox.ts): writers read at most `INBOX_PAYLOAD_LIMITS[event]` of stdin and write
only what the hub reads (`minimalHookPayload`, mirrored by the sh and Node shims): the session id,
`cwd`, the permission's `tool_name`, and a notification's type and message, each checked and
capped (`HOOK_FIELD_LIMITS`). Prompts, tool input and output and the last assistant message never
reach the disk. A field a shim cannot copy exactly (an escape in it) is left out. They add
`session=` / `cwd=` headers when they know them; `parseInboxEvent` still recovers `session` and
`cwd` from an older cut body (`looseSessionId` / `looseCwd`, `truncated`). Payloads are never
logged. `INBOX_LIMITS` bounds the directory (512 files per scan, junk deleted after a minute,
everything after a day), and writers add nothing while `writerMaxFiles` (1000) events wait (no hub
emptying it). Overlapping refreshes of a source are coalesced (`serializeRuns`), so an event is
folded once. `ducky report` stops reading stdin after 1.5 s.

`ducky status` without a hub uses the sessions module's `readSessionSnapshot` (`ReadSessionSnapshot`):
read-only, it folds the inbox in memory and writes nothing. The registry is built from
`SessionRegistryDeps` (paths, runner, writer, a `Registry<SessionSource>`, the window chain's
`focus`).

Hook events → states (`hookEventState`): start → idle, prompt/tool → working, permission →
needs-permission, notify → needs-permission or needs-input (by `notification_type`), stop → done,
error → error, interrupt → idle, end → gone.

## 6. The jump chain

Contract: `windows.ts`. A jump pauses the game (`session-jump`), then runs the adapters in layer
order, each layer sorted by `order`:

```text
multiplexer (tmux pane)  →  terminal API (osascript Ghostty/iTerm2/Terminal.app, kitten @,
wezterm cli, gdbus Ghostty/Konsole, wt)  →  compositor (hyprctl, swaymsg, niri, wmctrl/xdotool,
GNOME Window Calls, kdotool)  →  app activation (open -b, AppActivate)  →  ask the session
(the mod raises its own window: Claude only)  →  directions ("It is in Alacritty, window 'api'")
```

- A multiplexer success does not stop the chain: tmux selects the pane and hands the next layer
  the tmux client's tty and env (`FocusResult.next`), so the terminal layer raises the right window.
- Any other success stops it. A failure moves on; a permission failure is remembered
  (`PermissionHint`) and shown once with its fix.
- The best precision reached is the result (`summarizeJump`), shown with the ◉ ◎ ○ △ markers; below
  'window' the directions are shown too. A working target is cached on the record and revalidated
  (pid start time, tty) before reuse.
- The same chain raises the hub itself on `/play` (`focusSelf`, self-targeted, so no macOS
  Automation prompt from inside the same terminal app) and opens the hub window (`openWindow`,
  terminal and app layers only; the `hub.terminal` setting picks one, D3).
- Adapters never run a shell string, never run without a timeout, and are tested only through an
  injected CommandRunner with recorded fixtures (`testing.ts createFakeRunner`, with `platform:
  'win32'` to enforce the Windows argv rules). No adapter test touches a real window.
- **Untrusted values.** Everything from a session record is attacker-influenced (any process of the
  user can write `sessions/`; titles and `waitingFor` quote model output). Terminal variables go
  through `terminalEnvArg` (known formats such as `%12` for `TMUX_PANE`, else no leading `-`, no
  controls), ttys through `isSafeTtyPath`, titles used in compositor selectors through `escapeRegex`.
  AppleScript gets values only through `on run argv`; PowerShell scripts are constants and get values
  through environment variables (`$env:DUCKY_ARG_…`); arguments after `wt` go through `escapeWtArgs`
  (wt splits at `;` in any shell). A value that fails a check is skipped, never passed.
- **The service.** `src/hub/windows` implements `WindowChain`: `adapters` (a `Registry<WindowAdapter>`),
  `detectAll`, `focus` (jumps), `focusSelf` (IPC `focus`), `openWindow` (`ducky open`, honouring
  `hub.terminal`). Every method resolves, never rejects.
- **The session layer** (Claude only today): the adapter writes `run/raise/<agent>-<id>.json`
  (raise.ts) and reports `notified: true`; the mod polls its own file every second, deletes it and
  calls `$.ui.notify` from its own terminal, whose click focuses the exact tab in Ghostty, iTerm2 and
  kitty with no permission prompt. The shell then says "Claude posted a notification in its tab".
- **A new hub window's environment** comes from `hubWindowEnv`: it removes the asking agent's
  variables (`CLAUDECODE`, `CODEX_THREAD_ID`, …) and the invoking window's identity (`TMUX`,
  `KITTY_WINDOW_ID`, …; `HUB_ENV_SCRUB`) and adds `DUCKY_HUB=1`, so the hub never mistakes itself
  for the session that ran `/play`.

## 7. `ducky open`

Contract: `open.ts` (pure state machine `openTransition`; the ipc builder writes the driver).

```text
connect (150 ms) ──answers──▶ focus|open ──reply──▶ done (focused)
   │                              │ hub older + idle ──▶ restart ──▶ wait ≤ 5 s ──▶ focus (no 2nd restart)
   │ absent/refused               │ busy ──▶ focus as is ("update waits")
   │ (timeout: a hung hub → fail; denied → fail)
   ▼
 --here? ──yes──▶ run hub inline *
   │ no
 remote (SSH)? ──yes──▶ run hub inline *
   │ no
 claim launch lock ──lost──▶ wait for the other launcher's socket (≤ 8 s; Windows 20 s)
   │ won
 open window via adapters ──failed──▶ release claim, run inline *
   │ opened
 poll every 100 ms ≤ 8 s (Windows 20 s) ──connected──▶ release claim, focus|open ──▶ done (launched)
   │ timeout
 release claim, run inline *

 * only when interactive; otherwise fail with OPEN_NO_TERMINAL_MESSAGE (exit 1)
```

`--from` defaults from the environment (`CODEX_THREAD_ID` → codex, `CLAUDECODE=1` → claude, else
shell); `--session` defaults to the agent's session id. Output: one line, or one JSON `OpenResult`
with `--json`. Exit codes: 0 on success, 1 on failure, 2 on bad arguments, the inline hub's own
code after running inline.

"Run inline" needs a terminal. `OpenContext.interactive` (stdin and stdout are TTYs) is required:
Codex's `!ducky` captures output without a TTY and the Claude mod starts `ducky open` detached with
no stdio, so for them every "run here" branch ends instead with `OPEN_NO_TERMINAL_MESSAGE` (exit 1),
releasing the launch claim first. Over SSH (`isRemoteSession`; Linux with a forwarded display
excepted) no window can reach the user, so after a failed connect the hub runs here at once.

Zero-token rule: `/play` is a mod command (`immediate`, returns `{}`), so it never makes a model
request; `!ducky` adds only its own output (a few tokens) to the next turn. So `ducky open` prints
one short line, and for agent callers that line is fixed wording: it never quotes window titles,
session titles or directions, which could carry injected text into the model's context.

## 8. The hub app

Contracts: `app.ts`, `keymap.ts`, `settings.ts`, `catalog.ts`.

- **Screens**: how they look, move and answer keys is in `ui.md`; this section covers what is behind
  them. A route is `{ section, path }`. The section ids are the old ones (`games`, `sessions`,
  `multiplayer`, `profile`, `providers`, `settings`); what the player sees are the seven tabs
  (`HUB_TABS`, keys 1–7: `profile` has two, My Duck and Trophies). A page inside a tab is a longer path: `games []` is Home, then `['shelf', id]`, `['game', id]` and
  `['game', id, 'opponent' | 'trophies' | 'help']`. The router keeps a bounded back stack; Esc at Home
  asks to quit. `state.leftOn` remembers which button a screen was left by, so Esc lights it again.
- **First run**: `intro` in the hub's options shows the splash, then the egg sequence while there is no
  duck (`screens/onboarding.ts`). `DUCKY_INTRO=0` skips both.
- **Overlays**: help (`?`/F1), search (`/` or Ctrl+K), confirm dialogs. The pause menu is not an
  overlay of the shell: the engine game host draws it inside the game viewport. F1 is hub-global
  (`HUB_ACTIONS.helpAnywhere`, in `PLAY_SAFE_ACTIONS`): it opens help over a running game (which
  pauses behind it) and never resumes one.
- **Toasts**: top right, 4 s, at most 3; needs-you toasts stay while the user plays (setting).
- **Alerts beyond the toast** (DEC-9): at the *loud* level the hub rings its own terminal: with "desktop
  notification when the hub is in the background" on and the window unfocused it writes the best
  notification sequence the terminal supports (OSC 99, then 777, then 9), else BEL; while a classic
  game owns the terminal, BEL only (`src/hub/sessions/alerts.ts`). Where the terminal shows none, the
  system does: PowerShell on Windows (`windows/win-notify.ts`), `notify-send` on Linux
  (`windows/linux-notify.ts`; not over SSH, and BEL when it fails).
- **Jump keys** (DEC-2): `J` in the hub and in the pause menu; while a game runs, the play-safe `F3`
  (`HUB_ACTIONS.jumpAnywhere`) pauses the game first and then jumps to the session that needs the
  player most, or toasts "No session needs you right now."; the play hint row shows `F3 Jump` only
  while someone waits. A click on a sidebar row jumps at once.
- **Game slot**: idle | running | paused, one game at a time. Launching another game saves the live
  one to Continue first (`reduceGameSlot` reports it as `displaced`); opening the game already in
  the slot keeps it as it is. A Continue save is consumed only once the resumed game is on screen.
  A click that launches a game is not also a click in it (the display drops a game press within
  `MULTI_CLICK_MS` of the UI press). A real-time game that got too small mid-play comes back in its
  pause menu.
- **Sidebar while playing (O4)**: strip | panel | hidden (default panel; the layout narrows it to the
  strip when the game needs the room, and the hint row names the strip icon under the pointer), F2
  cycles (`nextSidebarPreference`). One
  authority for the split: the shell calls the engine's `playLayout(size, engineSidebarSetting(pref),
  minGame)` and places the game slot, the sidebar and the hint row at exactly those rects (absolute
  boxes); the slot rect yoga reports is then the same one the host gives `GameSession.setViewport`.
  The layout hides the sidebar before it would force the "make it bigger" card. A click on a session
  row (or a strip icon) sends `session.jump`; keys keep going to the game (see input routing below).
- **Pause menu**: the shell builds it as an engine `PauseOverlay` (`createHubPauseOverlay(bus)` from
  `src/hub/app`; the host passes it to `startGameSession`). Five rows (`pauseRows`): Resume · Restart
  (R) · Sessions › · Options › · Exit game (Q). Sessions says who needs you and opens the list of who is
  there: Enter jumps, the last row is the Sessions tab. Options has the sound (M), Keys (`?` or F1),
  Settings (`,`) and the last game (Tab). Esc, ← or a click on the title goes back a page
  (`PauseOverlay.back`); from the first one it closes the menu. The letters work on every page, and so
  do J (whoever needs you most), 2 and the digits of the tabs. Exit game always keeps the run (it waits
  under Continue); leaving without it is a command of the palette. In a match with a friend there is no
  Restart, and Give up asks once. Rows send their `HubCommand`.
- **Jumping while playing**: `session.jump` → the host pauses with `session-jump` **and opens the
  pause menu**, notifies `jump.started`, runs the jump, notifies `jump.result` (precision, directions,
  `notified`). When the user comes back (a click, or `/play` from any session: an IPC `focus` →
  `ipc.focus` notice) the shell shows the play screen with the same game paused on Resume (O3).
  `game.resume` clears every hub pause reason.
- **Sizes**: below 60×20 the hub asks for a bigger window; from there up every screen works. `roomy`
  (≥ 100×36, `src/hub/app/ui/sizes.ts`) decides between the large and the small form of a screen.
  `demoSlot` there is the slot a game's demo gets on its page (at most 116×45 cells). Game accents go
  through the theme (`themedAccent`): pulled towards `text.primary` until they read.
- **Catalog**: `src/games/catalog.ts HUB_GAMES`: every game with neutral taglines, marked engine
  or classic; Home shows the shelves Continue, Favorites, Party, Arcade, Action, Board and Puzzle.
- **Input routing** (`routeHubInput`, keymap.ts), the one rule the host applies to every event:
  keys → the hub-global action when allowed (while a game has focus only the play-safe ones, F1, F2
  and F3: `PLAY_SAFE_ACTIONS`),
  else the game while it has focus, else the UI's focus chain and the engine contexts (`global`,
  `nav`, `hub`, `picker`, …). Mouse → a captured drag stays with its receiver; an open overlay takes
  everything; inside the game slot → the game (slot-local cells); anywhere else (sidebar, hint bar,
  chrome) → the UI. Focus, resize and visibility → everyone.
- **Commands and notices**: the shell sends `HubCommand`s on the bus (`createHubBus`), the host
  answers with `HubNotice`s; `hub.show` (pause menu → Sessions/Settings) is handled by the shell's
  router. The shell gets everything through `HubServices` (fakes in tests): catalog, sessions,
  settings, bus, `library` (favourites, recent, Continue, bests: `GameLibrary`, implemented by the
  host over `store/` and `saves/`), `themes` (a `Registry<Theme>`), `windows` (adapters and their
  detection, for Settings).
- **Plug-ins (O11)**: `HubRegistries` = the engine's registries (games, themes, terminal profiles,
  audio sinks, providers) + `windowAdapters` + `sessionSources`. Built-ins register exactly as a
  plugin would.
- **Settings** v1 (`config.json`): theme, hub.terminal, start section, sidebar default, mouse,
  whether the opponent talks (`opponents.talk`, on unless turned off; engine.md, "Table talk"), reduce motion, notifications per state, preview dwell, and "Attract mode after" (Never / 30 s /
  90 s / 5 min: the idle attract reel of synthesis §4.4, DEC-19). Parsing never throws, keeps
  unknown keys, migrates 0.2 configs, and never rewrites a file from a newer build.
- **Terminals it refuses** (DEC-22): on a passive terminal (`TERM=dumb` and the other Tier D
  consoles) `ducky hub` and `ducky open --here` print one plain line and exit 1 without writing a
  single escape sequence.
- **Composition root** (`src/hub/main.ts`, `ducky hub`): home and log → the IPC server, bound
  first, before anything touches the terminal (the bind is the singleton check: a second hub asks
  the first to focus and exits) → registries and the window chain; the hub's own window target
  (`resolveSelfTarget`) resolves in the background and `focusSelf` waits for it → settings, library
  (`library.ts`), session registry → terminal session and display (`display.ts`: one frame =
  UI paint, game and preview into their slots, overlays back on top, one present) → catalog
  (`catalog.ts`), preview host (`preview.ts`), classic runner, game host (`game-host.ts`) → bus
  wiring, alerts, IPC handler (`ipc-handler.ts`) → render the shell. Everything after the bind runs
  inside one try/finally, so a failure there (a terminal that cannot go raw) still closes the
  socket and returns 1. Shutdown first answers new requests `shutting-down` (`beginClose`), ends a
  classic child (`ClassicRunner.close`: SIGTERM once, however often close is called, SIGKILL after
  1.5 s; the child restores what it set and exits 128 + the signal (`src/app/run.tsx`
  `installRestore`), and the runner then writes its defensive teardown whatever the child reported,
  because a closing hub never hands the terminal back to its own screen),
  saves the live game to Continue, then disposes the presenter before restoring the terminal. A
  stopped hub's process ends at most `HUB_EXIT_BACKSTOP_MS` later even if a handle leaked. A TTY
  stdin that fails (EIO) or ends is a hang-up (the SIGHUP path). Exit codes: 0, 1, 75 (restart for
  an upgrade), 76 (another hub answered and took the request; 0 instead in a `--window` hub), and
  128+n after a signal, with n from a fixed table (`signalExitCode`: SIGHUP 129, SIGINT 130, SIGQUIT
  131, SIGTERM 143, SIGBREAK 149), the same on every platform; `runInline` reports other signals
  that killed a child as 128 + the platform's number.

## 9. The UI host and composition

Contract: `ui.ts`. `src/tui` is our own React 19 host on react-reconciler 0.34 with yoga-layout 3.2,
painting into the engine's Surface. No Ink, no DOM.

### 9.1 Host elements

`ducky-box` (flex container, border, title, bg fill, overlay layer, scrim, focus scope),
`ducky-text` (text runs, nested spans, wrap/truncate), `ducky-surface` (a reserved slot),
`ducky-scroll` (controlled vertical scroll), `ducky-input` (one-line text field). `src/tui` wraps
them as typed components. Colours are theme token paths (`'text.primary'`, `'players.0'`) resolved
at paint time (`resolveColorRef`), so a theme switch is one repaint.

### 9.2 Focus and hit testing

- Focusable elements form a Tab order inside the innermost focus scope; a click on a focusable
  element focuses it; focus is restored when an overlay closes.
- Keys go: hub-global keymap → game slot (if running and focused) → the focused element's `onKey`,
  then the keymaps of it and its ancestors, then the section context, `nav`, `global`.
- Mouse events hit-test the topmost interactive element (overlays first) and bubble. A click inside
  a running game's slot goes to the game in slot-local cells. Hover needs any-motion tracking, which
  the host enables only while some element wants hover (`wantsHover`).

### 9.3 Slots: how game viewports and previews compose with the chrome

```text
frame:  UiRoot.paint(root)      chrome, lists, sidebar; slot interiors untouched (only when dirty)
        game host → root.view(slots.get('game'))       engine game frame (own rate)
        demo runner → root.view(slots.get('preview'))  attract demo of the selected game
        UiRoot.paintOverlays(root)  overlay cells that overlap a slot, re-applied (no React)
        presenter.present(root)  one diff, one write
```

- React never renders inside a slot and never runs per game frame. A game frame costs the game's
  own draw plus the presenter's diff; the UI repaints only when its state changes.
- The slot rect comes from layout (`UiPaintResult.slots`). When it changes the host calls
  `GameSession.setViewport(rect)` (or restarts the demo at the new size).
- The preview starts after the 600 ms dwell; reduce motion shows a still title card instead.
- A demo's frames have a time budget (`src/engine/game/demo.ts`): step plus draw within 2 ms a
  frame for a slot of up to 1024 cells, and in proportion to the slot's area above that (60×36:
  4.2 ms). The hub times a frame as the smaller of its wall time and the process's CPU time over it
  (`previewCostClocks`), so agents keeping the machine busy do not count against the preview (wall
  time alone on Windows, whose CPU clock ticks every 15.6 ms). When 6 of the last 24 frames are over,
  the demo is first drawn at 8 fps (the same share of a second then pays for a costlier frame); over
  budget at 8 fps too, the slot shows the title card and the demo tries again after 20 seconds
  (twice as long after each fallback in a row, 5 minutes at most). Each step writes one line to
  `hub.log` (`preview: <game> demo over its frame budget, …`). A new run starts at the demo's own
  rate again.
- Overlays over a running game pause it (`overlay`) except toasts, which never pause; closing one
  leaves the game paused in its pause menu. Overlays over the picker pause its preview too, and
  closing them resumes it. Preview frames should stay within `FRAME_BUDGETS.hubIdle` (4 KB, DEC-13)
  **on average** (a picture over 60×36 cells gets its share more, 8 KB at most); one frame may carry a whole repaint of the slot (title card to demo and back, a
  change of sky, the dim under a game-over card), up to 20 bytes for each cell of the slot
  (`previewByteBudget` in `src/hub/preview.ts`). The presenter does not enforce it:
  `src/hub/game-host.preview-budget.test.ts` and the gate tool `scripts/gate/c7-budget.mts` hold every
  engine game's preview to the same rule, in the largest slot a game's page gives (`demoSlot` in `src/hub/app/ui/sizes.ts`) at 120×40, 160×48 and 200×60.
  To stay inside it, a demo's colours are reduced to 5 bits a channel before each frame goes out
  (`PREVIEW_RGB_BITS`, `previewDisplay`; `Surface.recolor` over the slot): most of a preview frame
  is colour codes, about 18 bytes for each changed cell when every cell of a gradient has its own
  colour, and neighbours that share one send the code once. Cloud Hopper in the tall 60×36 slot of
  a 200×60 window averaged about 4.8 KB a frame at 8 bits and 3.6 KB at 5 (worst 15 seconds: 5.1
  and 3.9 KB). Games in play keep all 8 bits. Hidden and unfocused hubs simply pause, so there is
  no separate hidden budget. A press or
  wheel on UI drawn over the game (a toast) goes to the UI (`UiRoot.hitTest` is not the game slot);
  a toast over a running game shows ↗ (click to jump) instead of `J`, which the game owns then.
- Overlays stay on top of slots: slot owners repaint their rect every frame, so after each slot paint
  the host calls `UiRoot.paintOverlays(root)` while `overlaysOverSlots()` is true. That re-applies
  the overlay boxes' cells from the last UI paint (no React, no layout). Frame order: UI paint (when
  dirty) → game slot → preview slot → `paintOverlays` → present.

### 9.4 Classic games

A classic game is `ducky classic <id>` run as a child on the hub's TTY. The host pauses the UI,
calls `TerminalSession.suspend()` (restores the terminal), spawns the child with inherited stdio,
waits for it to exit, then `resume()`s and repaints. The sidebar and IPC keep running in the
background (a `focus` request during a classic game still raises the window). The preview of a
classic game is its title card. When a port lands, its catalog entry turns into an engine entry
with the same id.

**Known gap against O4:** while a classic game owns the TTY there is no sidebar and no jump by
click; needs-you alerts wait (and ring the bell) until it exits. That is why the sidebar requirement
is met only for engine games, and why porting (Snake and Tic-Tac-Toe in Phase 1, the rest in Phases
2–3) is the fix. Showing the sidebar beside a classic game would need a terminal emulator in the hub
(a pty child rendered into the slot); it is not planned.

With the ports stream every built-in game runs on the engine, so the hub lists no classic game by
default. `DUCKY_CLASSIC_IDS=<id,id,...>` (read once at start, `hubBuiltins()` in
`src/games/catalog.ts`) lists those built-in games as classic entries again (their old Ink version
through `ducky classic <id>`): how the classic hand-over is still tested (hub harness tests,
`scripts/gate/c3-classic.mts`, `c6-classic.mts`) and how a port can be compared with its original.
It is a test and comparison switch: nothing sets it in an install. Unset, the catalog is exactly
`HUB_GAMES`.

## 10. Commands

| Command | Route | Owner file | Notes |
| --- | --- | --- | --- |
| `ducky`, `ducky --here` … | `open` | `src/commands/open.ts` | bare `ducky` = `/play` |
| `ducky open [game] [--game] [--from] [--session] [--here] [--json]` | `open` | `src/commands/open.ts` | §7 |
| `ducky hub [--game] [--section] [--from] [--session] [--window]` | `hub` | `src/commands/hub.ts` | what the launcher runs; `--window` only marks a hub that `ducky open` started in its own window (DEC-20) |
| `ducky status [--json]` | `status` | `src/commands/status.ts` | works without a hub (reads files) |
| `ducky report <agent> <event>` | `report` | `src/commands/report.ts` | hook fallback; always exits 0, prints `{}` |
| `ducky setup claude|codex` | `setup` | `src/commands/setup.ts` | other `setup` forms stay legacy until removed |
| `ducky classic <id>` | `classic` | `src/commands/classic.ts` | internal |
| `ducky play <engine game>`, `doctor`, `term-reset` | unchanged | | Phase 0 |
| `ducky <command> --help`, `ducky help <command>` | `help` (`topic`) | `src/commands/dispatch.ts` `commandHelp` | every command above, and the legacy CLI's `settings`, `config`, `uninstall` and `desktop` (also for `launcher` and `plugin`): a request for help never reaches the legacy CLI, where `uninstall --help` would uninstall |
| `ducky <game> --help`, `ducky play <game> --help` | `help` (`game`) | `src/commands/dispatch.ts` `gameHelp` | that game's own usage: the options of an engine game, one line for a classic game |

Each command module exports `run<Name>(args, ctx: CommandContext): Promise<number>`; dispatch
imports a module only when its command runs. Every command in the table is implemented. Every other
command line still goes to the legacy CLI.

## 11. Import rules

Checked by `src/hub/contracts/layers.test.ts` (and the engine's own `src/engine/layers.test.ts`).
Outside the engine, the engine is imported only through `src/engine/index.ts`, a layer's
`index.ts`, or `src/engine/contracts/`.

| Code | May import |
| --- | --- |
| `src/hub/contracts` | itself, `src/engine/contracts`; no packages, no Node built-ins, no `process`, `Date.now`, `Math.random` |
| `src/tui` | itself, hub contracts, the engine's public entry points; `react`, `react-reconciler`, `yoga-layout`, `scheduler` |
| `src/hub/app` (shell) | itself, `src/tui/index.ts`, `src/tui/pixel/index.ts`, hub contracts, engine entry points, `src/games/catalog.ts`; `react` |
| `src/hub/{ipc,home,windows,sessions}` | each other, hub contracts, engine entry points; Node built-ins |
| `src/hub/main.ts`, `src/hub/*.ts`, `src/hub/classic` | anything above (integration) |
| `src/commands/{open,status,report,setup,classic}.ts` | hub contracts, `src/hub/{ipc,home,windows,sessions}` entry points (`index.ts`), engine entry points; loaded lazily by dispatch, so `ducky open` never loads the engine's render or input layers |
| `plugin/**` (the Claude mod) | nothing at run time: the mod has no Node, so the plugins builder bundles the pure contracts it needs (`sessions.ts`, `raise.ts`, `text.ts`, `home.ts` path rules) into the mod file at build time |

## 12. Testing

- **Contracts**: pure unit tests beside each file (`src/hub/contracts/*.test.ts`).
- **Temp home**: every test that touches files sets `DUCKY_HOME` to a fresh temp directory (and
  `HOME` when a code path reads it); nothing touches the real `~/.ducky`, `~/.claude` or `~/.codex`.
- **Fake runner**: adapters, `claude agents` reconciliation and `ducky open` run against
  `createFakeRunner` fixtures recorded from real tools (stdout of `osascript`, `hyprctl -j clients`,
  `kitten @ ls`, `claude agents --json`). No test opens, focuses or moves a real window.
- **IPC**: the real endpoint in a temp home (a Unix socket on macOS and Linux, the named pipe on
  Windows), two processes where it matters (singleton, stale socket, restart exit 75). The suites
  are written to run on every platform; on Windows only the tests of things that do not exist there
  are skipped (file modes, symbolic links, a file in the socket's place, POSIX signals: each file's
  header lists them), and the `.cmd` launcher has its own win32-only suite (`under cmd.exe` in
  `src/hub/home/launcher.test.ts`, RT-04). The suites have run on a Windows 11
  machine (Windows Terminal 1.25), and CI runs the unit tests on Windows on every push.
- **UI**: `src/tui` renders into an offscreen Surface (`toText()` golden tests); the shell is tested
  with fake `HubServices`.
- **Harness**: whole-hub scenarios through `scripts/harness/run.sh` (pty, impersonated terminals,
  recordings rendered to text/HTML/PNG): launch, browse, play with the sidebar, F2, a fake session
  turning needs-permission (an inbox file dropped into the temp home), `J`, resize across the
  breakpoints, classic game hand-over and return. Never run the TUI on the agent's own stdout.
  The `windows-terminal` profile is Windows Terminal as a Linux program sees it under WSL
  (`WT_SESSION`, no `COLORTERM`, no XTVERSION); the native Windows console has no pty here, so
  that path stays with the unit tests above.
- **Determinism**: game code keeps Phase 0's rules (no `Math.random`/`Date` in step).
- **Where harness tests live**: each builder keeps its harness scenarios beside its own code
  (`*.harness.test.ts` driving `src/engine/testing`), never in a shared scenario folder, so parallel
  builders never edit the same file. Whole-hub scenarios belong to the integrator: they are
  `src/hub/hub.harness.test.ts` (boot on four profiles and three sizes, all sections by key and
  click, preview paused when unfocused, settings kept across restarts) and
  `src/hub/hub-play.harness.test.ts` (three engine games, pause menu, F2, Exit game, sessions
  changing while playing, a sidebar click that pauses and jumps, classic hand-over, `ducky open`
  finding the one hub). Helpers are in `src/hub/testing/hub-harness.ts`; set `DUCKY_SHOTS=<dir>` to
  keep a PNG of every checkpoint.
- **No real windows, ever**: the hub picks the fake runner (`src/hub/fake-runner.ts`) whenever
  `DUCKY_NO_WINDOWS=1`, `DUCKY_FAKE_RUNNER=<file>` (records every command as NDJSON) or `VITEST`
  is set. Only `ps` passes through to the real runner.
- **Classic hand-over with no classic game left**: tests and gates set `DUCKY_CLASSIC_IDS` (section
  9.4) to list ported games as classic entries.
- **sh parity**: `home.test.ts` runs `DUCKY_HOME_SH` in the real `/bin/sh` and compares it with
  `resolveDuckyHome` (skipped on Windows); hook shims embed that snippet unchanged.

## 13. Cross-platform matrix

| Concern | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Home | `~/.ducky` | `$XDG_STATE_HOME/ducky` | `%LOCALAPPDATA%\ducky` |
| Endpoint | `run/hub.sock` (≤ 103 B) | `$XDG_RUNTIME_DIR/ducky/hub.sock` (≤ 107 B) | `\\.\pipe\shellduck-<hex8>` |
| Launcher | `bin/ducky-hub` (sh) | `bin/ducky-hub` (sh) | `bin\ducky-hub.cmd` |
| Open hub window | Ghostty/iTerm2/Terminal.app AppleScript, kitty, WezTerm, Alacritty, Rio, Warp (tab config), `open -n -b`; editors, Tabby and Hyper: another terminal | `ghostty +new-window`, kitty, WezTerm, Alacritty, foot, Konsole, GNOME Terminal/Ptyxis, xterm, xdg-terminal-exec, and one row each for the terminals that can only open a window (`adapters/linux-openers.ts`) | `wt -w shellduck --size <cols>,<rows> new-tab` (160x48, or what fits the screen), else conhost |
| Raise hub | AppleScript self-focus, iTerm2 StealFocus, `open -b` | Ghostty D-Bus `present-surface`, compositor by app id/title | `wt -w shellduck focus-tab` |
| Focus a session | tmux, Ghostty/iTerm2/Terminal.app by tty, kitty, Warp by its session link, WezTerm pane + app, else the app (the copy the session runs in) | tmux, kitty, WezTerm, Konsole D-Bus, Hyprland/sway/niri, X11 wmctrl, GNOME extension, KDE kdotool | the window the agent's process runs in and, in Windows Terminal, its tab by title (UI Automation; the window alone when two tabs share a title); editors: the app; tmux (WSL) |
| Codex hooks | sh shim | sh shim | `bin\ducky-report.cmd` → `ducky-report.mjs` (Node, `"async": true`, stdin capped by time and size) |
| Running other programs | argv only | argv only | argv only; `.cmd`/`.bat` never as `argv[0]` (`validateArgv(argv, 'win32')`); through `cmd.exe` only with `cmdArgProblems`-clean arguments; `wt` arguments through `escapeWtArgs`; PowerShell values in env vars |
| Clean child env (`cleanEnvFor`) | PATH, HOME, locale, TMPDIR | + D-Bus, DISPLAY/XAUTHORITY/WAYLAND, compositor sockets | PATH, PATHEXT, SystemRoot, ComSpec, profile dirs, TEMP |
| Endpoint safety | 0700 dir + 0600 socket + token | same (`privateDirProblems` on the `/tmp` fallback) | first-instance pipe + per-start token |
| Claude status | mod (in-process) | mod | mod |
| Permissions | Automation prompt only when the sender is a different app | none (compositor may downgrade to "urgent") | none |

**Which terminal it is, on Linux.** The variables say too little there: Xfce Terminal, QTerminal and
others set nothing, COSMIC Terminal sets `ALACRITTY_WINDOW_ID`, and one terminal started from another
inherits its variables. So on Linux the process tree decides (`procinfo.ts` `LINUX_PROCESSES`, by `ps -o
comm=`, at most 15 characters), and `envOnTerminal` corrects the variables before an adapter reads them:
for the hub's own window (`self.ts`), a jump (`chain.ts` `enrich`) and the terminal a new hub window opens in
(`invokingPids`: `ducky open` itself, then `CLAUDE_PID`, because `/play` detaches it). Inside tmux and over
SSH the tree leads elsewhere, so the variables decide.

A terminal no list names still gets its jump: `ancestorsOf` gives the processes above the session, nearest first,
and the first that owns a window is the terminal (`ownerPids`, `chooseSessionWindow`). A terminal that is known but
whose process owns no window is looked for by its app id.

**What only the real programs told.** `kdotool` refuses to run without `KDE_SESSION_VERSION` (now in `cleanEnvFor`),
and its `search --pid` lists every window unless `--all` is given. An Electron app owns a hidden 200x200 X11 window
besides its real one: `xdotool get_desktop_for_window` fails for it and prints 0, while for a window on every desktop
it fails and prints -1. `xdotool windowactivate` succeeds for a window that stays hidden, so a jump looks at
`getactivewindow` afterwards. `xdg-terminal-exec` picks Warp when it is the first one installed, and Warp exits with an
error when it gets a command: on Linux `spawnWindow` watches a new terminal for 600 ms (`watchMs`) and the next one is
tried, at most three in a row (`MAX_EXITED_WINDOWS`), because after that it is the hub that does not start.

**How the Linux rows were checked.** Process names, app ids, titles, `$TERM` and the replies to the probe were
recorded from the real programs, and each opener's command line was run: 20 terminals of Arch Linux (December
2026) and 15 of Debian 13, in containers under X11 with openbox, and under headless Sway where the terminal runs
on Wayland. Each went through the whole way: open the hub from it, cover it, `ducky open` again, jump to the session.
`terminals-linux.test.ts` and the personas in `engine/term/testkit.ts` hold what they said.

A second round (2026-12-24) added the desktops and the programs that cannot open a window themselves. KDE Plasma (KWin
6.8.4 with `kdotool` 0.3.0), GNOME Shell 51.2 (with Window Calls) and niri 26.04 ran without a screen. On each: foot,
Alacritty, kitty, Konsole, GNOME Terminal, GNOME Console, Ptyxis, Sakura, elementary Terminal, cool-retro-term. VS Code,
Code - OSS, VSCodium, Cursor, Devin and Tabby ran on X11 and all three, Hyper on X11, KDE and GNOME, Yakuake on KDE,
Guake, Zutty and xterm on X11 and through Xwayland, Tilda, Zed, Warp, Wave, Black Box, Termit, pterm and xiterm+thai on
X11. Not covered: JetBrains IDEs (their first start asks a person to accept an agreement), Ghostty and the editors as
Wayland programs on KDE (they draw nothing there without a graphics card, with or without Shellduck; the editors were
run through Xwayland instead), what the games look like in Hyper, and anything a person has to see or feel, such as
sound and how a held key plays.

## 14. Ownership for the Phase 1 parallel build

| Builder | Owns | Starts |
| --- | --- | --- |
| lead / contracts | `src/hub/contracts/**`, `docs/architecture/hub.md`, `package.json` + lockfile, `tsdown.config.ts`, `tsconfig*.json`, `.github/**`, `src/main.ts`, `src/commands/{router,dispatch,io}.ts`, `src/games/catalog.ts` | first |
| tui | `src/tui/**` | after contracts |
| shell | `src/hub/app/**` | after tui |
| ipc | `src/hub/ipc/**`, `src/hub/home/**`, `src/commands/open.ts`, `src/commands/status.ts`, `scripts/launcher/**` | after contracts |
| windows | `src/hub/windows/**` | after contracts |
| sessions | `src/hub/sessions/**`, `src/commands/report.ts` | after contracts |
| plugins | `plugin/**` (one plugin for Claude Code and Codex: `.claude-plugin/plugin.json` + `.codex-plugin/plugin.json`), `plugin-codex/**` (the tiny Codex hooks plugin, D1), `.claude-plugin/marketplace.json`, `src/commands/setup.ts`, `claude-plugin/**` (legacy: migrate, then remove), the legacy tmux split / auto-open / snooze code in `src/core/**`, `src/app/**`, `src/cli.tsx` (remove; legacy games must keep working) | after contracts |
| games | `src/games/snake/**`, `src/games/tic-tac-toe/**` (new engine modules beside the legacy files), `src/hub/classic/**`, `src/commands/classic.ts` | after contracts |
| integrate (later) | `src/hub/main.ts`, `src/hub/*.ts` (top level), `src/commands/hub.ts`, `README.md`, glue anywhere | last |

Pieces that cross builders, and who builds them (so nobody waits and nobody doubles up):

| Piece | Builder | Where | Used by |
| --- | --- | --- | --- |
| Real `CommandRunner` (argv, timeouts, `validateArgv(argv, platform)`, `cleanEnvFor`) | windows | `src/hub/windows/runner.ts` | sessions, ipc (`ducky open`) |
| `WindowChain` + every adapter, including the session-layer adapter that writes raise requests | windows | `src/hub/windows/**` | sessions (jump), integrate (self-focus), ipc (open window) |
| `AtomicWriter`, launch claim, private-dir checks, log writer (`redact`, `redactText`, rotation) | ipc | `src/hub/home/**` | everyone who writes under the home |
| Settings file store + one-shot settings reader | ipc | `src/hub/home/**` | shell (interface only), `ducky open` |
| Launchers (`bin/ducky-hub`, `bin\ducky-hub.cmd` via `quoteCmdArg`, `LAUNCHER_RESTART_LIMIT`) | ipc | `scripts/launcher/**`, written by `src/hub/home` | new hub windows |
| `SessionRegistry`, built-in sources, liveness, `readSessionSnapshot` | sessions | `src/hub/sessions/**` | integrate, `ducky status` |
| sh hook shim (embeds `DUCKY_HOME_SH`, writes `minimalHookPayload`'s fields and `session=`/`cwd=`), the mod (records, `/play`, raise-request watcher) | plugins | `plugin/**`, `plugin-codex/**` | Codex, Claude |
| Themes beyond `duck` (O10: claude-ember, codex, gameboy, r36s-dark, high-contrast) | tui | `src/tui/themes/**`, exported from `src/tui/index.ts` | integrate registers them in `HubRegistries.themes` |
| Hub pause menu (`createHubPauseOverlay(bus)`, rows from `pauseRows`) | shell | `src/hub/app/**` | integrate (passes it to `startGameSession`) |
| `HubServices` wiring, `GameLibrary` over `store/` + `saves/`, `HubRegistries`, `HubCatalog.unavailable`, input routing with `routeHubInput`, frame order with `paintOverlays`, the hub's own terminal facts for `HubInfo` / `SelfTarget`, classic hand-over | integrate | `src/hub/main.ts`, `src/hub/*.ts` | — |

Changes to a contract go through the lead: ask, do not edit `src/hub/contracts` yourself. If you
need a type the contracts lack, add a local type in your own directory, use it, and report the
change you want.

## 15. Contract index

| File | What |
| --- | --- |
| `home.ts` | home resolution (and `DUCKY_HOME_SH`), endpoint rules, path layout (`run/raise`), modes, `privateDirProblems`, atomic write contract, launch claim, log policy, `redact` / `redactText` |
| `runner.ts` | `CommandRunner` (argv + timeout, detached spawn, which), result helpers, Windows batch rules (`isWindowsBatch`, `cmdArgProblems`, `quoteCmdArg`), `cleanEnvFor` |
| `windows.ts` | precision, `WindowAdapter`, targets, chain order and stop rules, `JumpResult`, `WindowChain`, `hub.terminal` setting, `hubWindowEnv`, `escapeWtArgs` |
| `raise.ts` | raise requests: the hub → mod "post a notification from your own tab" file |
| `sessions.ts` | `SessionRecord` v1, states and priority, env whitelist, merge rules, validation, display helpers, `terminalEnvArg`, `isSafeTtyPath`, `DUCKY_INTERNAL` |
| `text.ts` | `cleanUntrustedText`, `isSafeArgValue`, `escapeRegex` |
| `inbox.ts` | inbox file names and format, headers, payload limits, loose recovery, `inboxEventSeq` / `foldSeq`, hook events → states |
| `session-registry.ts` | `SessionSource` plug-ins, `SessionRegistry`, `SessionRegistryDeps`, `ReadSessionSnapshot` |
| `ipc.ts` | protocol v1: requests, results, errors, events, `HubInfo`, limits, `toSessionSummary` / `capSessionSummaries`; re-exports `ipc-wire.ts` |
| `ipc-wire.ts` | line cap, NDJSON line splitting, package version comparison |
| `open.ts` | `ducky open` arguments, source inference, `isRemoteSession`, the state machine (interactive / remote) |
| `app.ts` | sections, router, overlays, toasts, game slot, sidebar, breakpoints, commands/notices, pause menu, `GameLibrary`, `HubServices`, `HubRegistries` |
| `bus.ts` | `createHubBus` |
| `keymap.ts` | hub-global keymap (F2, Ctrl+K), play-safe actions, `routeHubInput` |
| `ui.ts` | UI host API: host elements, props, colour refs, `UiRoot` (with `paintOverlays`) |
| `catalog.ts` | hub catalog entries (engine / classic), shelves, validation |
| `settings.ts` | settings v1, defaults, parse, migrations, patches, `SettingsStore` |
| `testing.ts` | `createFakeRunner` |

## 16. Security and privacy checklist

Every builder checks its part against this list (synthesis §3.12, DECISIONS.md engineering rules).

- **Secrets.** Never read `~/.codex/auth.json`, Claude credentials, keychains or `.env`. Hook
  writers copy only `TERMINAL_ENV_KEYS`. Children started with `cleanEnv` get `cleanEnvFor` only, so
  API keys in the hub's environment never reach `osascript`, `hyprctl` or `claude agents`.
- **Tokens.** The hub token is new at every start, lives only in `run/hub.json` (0600) and in
  memory, and is compared in constant time. Logs go through `redact` / `redactText`; no token, hook
  payload or prompt text is ever logged, printed or put in `--json`.
- **Endpoints.** Unix: 0700 directory checked with `privateDirProblems`, socket chmod 0600. Windows:
  first-instance pipe, per-user `%LOCALAPPDATA%`. Every request is validated (`parseRequest`), lines
  are capped at 64 KiB, connections and subscribers are capped (`IPC_LIMITS`).
- **Untrusted text.** Session titles, `waitingFor`, cwd, window titles and hook payload strings are
  cleaned with `cleanUntrustedText` (controls, bidi overrides, invisible and tag characters) before
  they are stored, printed or logged; the engine Surface drops controls and bidi overrides again when
  painting. Agent callers of `ducky open` never see untrusted text.
- **Untrusted values to programs.** argv only; `terminalEnvArg`, `isSafeTtyPath`, `escapeRegex`;
  AppleScript `on run argv`; PowerShell values in env vars; `escapeWtArgs`; no batch files as
  programs on Windows; `cmdArgProblems` for anything that must pass through cmd.exe.
- **Sizes.** Hook stdin read up to `INBOX_PAYLOAD_LIMITS`, bodies reduced to the fields the hub reads (`minimalHookPayload`), at most 256 KiB read per event
  file, `INBOX_LIMITS` on the directory, `REPORT_STDIN_TIMEOUT_MS` on `ducky report`, IPC lines 64
  KiB, session lists capped to one line.
- **Focus.** Only a user action in the hub (or `/play`) moves focus. Raise requests are written only
  on a jump and carry no command. Hooks never run AppleScript, terminal control or audio.
- **Zero tokens.** `/play` is an immediate mod command (no model request); `!ducky` adds one short,
  fixed line to Codex's next turn; tests and CI never call a model (D9).
