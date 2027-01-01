# The Sudocade engine

How `src/engine` is put together: layers, the path a key press takes to become pixels, which thread
does what, terminal tiers, budgets, and who builds which part in the Phase 0 parallel build.

Sources of truth, in order: `docs/DECISIONS.md` (owner and lead decisions; overrides everything),
the contracts in `src/engine/contracts/` (types and the pure helpers next to them), then this
document. "Synthesis" and "research" below are working papers that are not part of this repository. When this document and a contract disagree, the contract wins and this document is
the bug.

## 1. Goals and non-goals

- **Phase 0 goal:** `sudocade play cloud-hopper` runs standalone and passes the gate in synthesis §2:
  ≤10% of one core at 30 fps and 120×40 in Ghostty; no artifacts in Ghostty, kitty, Terminal.app,
  Alacritty or WezTerm; input-to-photon ≤1 frame; terminal restored after a crash and `kill -9`;
  works on a TTY handed over from Claude Code; an SFX trigger sounds within 50 ms (Phase 2 audio).
- **Our own engine** (D2): no Ink, no OpenTUI. React 19 renders only hub chrome, through our own
  reconciler host onto the same Surface (Phase 1). Games never go through React.
- **Pure TypeScript** on Node ≥22.12, no native addons, no install scripts. Bun is a smoke-tested
  secondary runtime: no `bun:*` and no `node:ffi` in core.
- **Not in Phase 0:** hub chrome, audio, LAN, kitty graphics presenter, Windows ConPTY tuning. Their
  contracts exist now (audio sinks, providers, registries, `repaint: 'full'`, win32-input-mode), so
  Phase 0 code does not have to change shape when they land.

## 2. Layers

```text
 src/games/<id>/engine.ts      GameModule implementations (pure logic + render into a view)
 src/ui, src/hub (Phase 1)     React chrome host, widgets, screens
 src/commands                  `sudocade play`, `sudocade doctor`, `sudocade term-reset` (lazy, through src/engine/index.ts)
──────────────────────────────────────────────────────────────────────────────────────────────
 src/engine/index.ts the public API: contracts plus what an embedder needs from each layer
 src/engine/app      composition root: the standalone runner, viewport/sidebar layout, doctor
                     report, bench, default theme (the launcher generator is src/hub/home/launcher.ts)
 src/engine/game     game host: runs a GameModule in a viewport, demos, events → audio/progress
 src/engine/rollback rollback netcode: input timeline, prediction and rollback session, wire format,
                     sync-test, simulated network (Phase 4); a LAN host plugs a link into it
 src/engine/fixed    deterministic Q16.16 maths for real-time netplay games: scalars, angles, vectors,
                     collision, grid raycast, state hash (Phase 4)
 src/engine/loop     Clock, fixed-step loop, pause reasons, adaptive quality ladder
 src/engine/term     TTY session: raw mode, probe, caps cache, modes, signals, teardown
 src/engine/input    stdin decoder, held keys (Tier B inference), keymap router, hit registry
 src/engine/render   Surface, glyph measure, quantizer, CellPresenter, writer worker
 src/engine/util     tiny shared helpers (notImplemented, assertNever, createRegistry)
 src/engine/contracts  types + pure helpers every layer codes against (no I/O, no state)
```

Import rules (enforced by `src/engine/layers.test.ts`):

| Module | May import |
|---|---|
| `contracts/` | other contract files only |
| `util/` | `contracts/` (the types it implements, such as `Registry`) |
| `input/`, `render/`, `loop/` | `contracts/`, `util/` (`input/schemes/` holds the Tier B control schemes) |
| `fixed/` | `contracts/` (the Q16.16 basics live in `contracts/fixed.ts`) |
| `rollback/` | `contracts/`, `util/` (it sees a game only as a `GameModule` or a four-method `RollbackSim`; `app/` and `testing/` wire it) |
| `term/` | `contracts/`, `util/`, `input/` (the one decoder also parses probe replies) |
| `game/` | `contracts/`, `util/`, `loop/` (never the terminal or the presenter: it sees a `GameDisplay` and an `InputSource`) |
| `app/` | every engine layer: it wires the real terminal, presenter, input and loop to the game host |
| `src/games/<id>/` | `contracts/`, `util/` and `fixed/` only, plus its own files. Never `term/`, `render/` internals or Node APIs. |
| `src/commands/` | `src/engine/index.ts` and the catalog, loaded with `import()` so `sudocade --version` never loads the engine |

Why games see only contracts: the same module must run in the game host, in attract mode inside a
picker preview, in replay tests with a fake Surface, and (later) on a LAN peer. Anything a game needs
from the outside arrives through `GameOpts`, `InputCtx`, `RenderCtx` (theme tokens, cosmetic time,
reduced motion), the `Surface` view and the seeded `Rng`; everything it tells the outside leaves as
`GameEvent`s (sound cues, music, scores, achievements, results). Games never hold an `AudioPort`.

**Everything is pluggable** (O11) through registries (`contracts/registry.ts`, implemented by
`util/createRegistry`): games (`GameCatalogEntry`, keyed by `meta.id`), themes (`Theme`, open
`ThemeId`), terminal adapters (`TerminalProfile`: quirks and allowlists the probe cannot learn),
audio sinks (`AudioSinkProvider`) and AI opponents (`OpponentProvider`, `contracts/provider.ts`).
Built-ins register the same way plugins do.

## 3. Data flow

```text
 terminal ──bytes──► stdin (raw mode)
                        │
                        ▼
                 input/ decoder ── TermReply ──► term/ (probe, late caps upgrades)
                        │                └──────► presenter.acknowledge()  (DSR fence `CSI 0 n`)
                        │ InputEvent
                        ▼
                 input/ router ── focus, resize, visibility ──► loop pause reasons, viewport
                        │  synthesizes 'click' (with double/triple count) from down+up on one target
                        │  keymap (context chain) → ActionIds; hit registry → clicks on chips/rows
                        ├──────────────► hub chrome (Phase 1)
                        ▼
                 ActionTracker (per receiver): held / pressed / released per action, PointerState
                        ▼
                 game.input(ev, ctx) → I | null       game.sample(ctx) → I | null  (per step)
                        │                                   │
                        └────────────► input queue ◄────────┘
                                          │  (SeatInput<I>[] in seat, then arrival order)
                                          ▼
   loop/ FixedStepLoop ── step(frame) ──► game.step(state, inputs, frame)   ← pure, deterministic
                       └─ render(alpha, frame, now) ─► game.render(state, view, RenderCtx)
                                          │  view = root.view(viewport); a view cannot reach its root
                                          │  chrome draws sidebar / hint bar into other views
                                          ▼
                              render/ RootSurface (Uint32Array, damage per row)
                                          │
                                          ▼
                    render/ CellPresenter: diff dirty spans vs front buffer, SGR de-dup,
                    encode into a free SAB slot:  CSI ?2026h … frame … CSI ?2026l CSI 5n
                                          │  publish (ReadySlot, Wake++, notify)
                                          ▼
                    writer worker: fs.writeSync(1, slot) ──► terminal
```

A frame, in order, on the main thread:

1. Wake at the deadline (`setTimeout` to an absolute time; see §5).
2. Drain decoded input (already parsed as stdin chunks arrived) into the ActionTracker.
3. Run 0–5 fixed steps (`maxCatchUpSteps`). Before each: `sample(ctx)` for the local seat, then
   `tracker.endStep()`. After each: `events.drain(state)` (cues to audio, results to progression).
4. If `ready()` says no (the presenter has a fence out), skip rendering this tick; when that fence's
   ack arrives, the host calls `loop.requestRender()` so the next frame does not wait a full period.
5. Otherwise draw: game into its view, chrome into its views, then `presenter.present(root)`.
6. Feed `FrameStats` (bytes, encode ms, fence latency) to the quality ladder.

## 4. Threads

| Thread | Owns | Never does |
|---|---|---|
| **main** | stdin, decoder, router, loop, simulation, drawing, diff + encode | blocking writes to fd 1 once the writer runs |
| **writer worker** | fd 1: `fs.writeSync` of published frames and raw bytes | parsing, drawing, timers |
| audio worker (Phase 2) | synth, mixer, the OS sink child | touching the TTY |
| compute worker (Phase 2+) | bot search (chess, negamax), provider children | touching the TTY |

Why a writer worker: on POSIX, Node's TTY writes are synchronous. When the terminal is slow to read
(a large frame, a busy GPU, SSH), the write blocks the main thread and input stalls with it. Report 05
§3.2 measured 3–4 ms per frame on the main thread versus 0.5 ms with a worker.

**Protocol** (`contracts/present.ts`): three frame slots in a SharedArrayBuffer plus an `Int32Array`
control block. Main encodes into a Free slot, marks it Ready and bumps `Wake`; the worker takes the
Ready slot (Writing), writes it, frees it, stores `LastWritten` and `notify`s. If main publishes again
before the worker started, it reclaims the Ready slot and the newer frame replaces the older one
(latest frame wins). Three rules make that safe:

- **Superseding never loses changes.** Frames are diffs, so a replacement is diffed against the
  screen as it will be when the worker gets to it, re-scanning the replaced frame's damage.
- **Raw bytes ride in slots.** Mode changes, titles and notifications (`writeRaw`) become the prefix
  of the next published slot (a raw-only slot when no frame is due); a reclaimed slot keeps its
  prefix. After `init`, shared mode sends no messages at all: a worker blocked in `Atomics.wait`
  could not receive them, and a second channel could reorder bytes against frames.
- **Fences are matched from shared memory.** `acknowledge()` reads `LastWritten`, because the
  terminal's `CSI 0 n` can arrive before the worker's `written` message. A superseded frame's fence
  never went out and is never counted.

Where SharedArrayBuffer is unavailable, `frame`/`raw`/`close` messages carry transferred buffers in
order (`transport: 'transfer'`). On Windows under ConPTY the presenter repaints every row
(`repaint: 'full'`, O6), because cell diffs can leave stale fragments there. Windows Terminal 1.25 and
later is the exception: it answers the kitty keyboard query, and then gets diffs, the GPU budget and
the full glyph set like a macOS GPU terminal (`TerminalQuirks.whenKitty`).

**Who may write fd 1:**
- Before the presenter exists (probe, entering the alternate screen): `term/` through `TermIO.write`.
- While the presenter exists: only the writer worker. Everyone else calls `presenter.writeRaw`.
- `TerminalSession.attachWriter(presenter)` routes the session's own mode switches and titles
  through `writeRaw` while the worker owns fd 1.
- During shutdown (`app/play.ts`, and the hub later): `presenter.dispose()` with no argument (the
  worker finishes the slot it is writing and exits), then `attachWriter(undefined)`, then `restore()`
  writes the teardown straight to the TTY. `dispose(teardown)` instead publishes the teardown as the
  last slot (then `Closing = 1`), for callers that must not write fd 1 themselves. In an emergency
  (uncaught exception, fatal signal) `restore()` calls `abortSync()` (`Closing = 2`, waits up to
  ~50 ms for an in-progress write), then writes the teardown itself. `restore()` before `enter()`
  writes nothing: the screen never changed.
- `RawWriter` has no flush. Before a SIGTSTP stop the session queues the teardown and a DA1 sentinel
  through the writer, keeps raw mode on, and stops when the sentinel is answered: by then the
  teardown is written and parsed, and every reply in flight (frame fences) was read instead of
  echoing at the prompt. A terminal that never answers is stopped after `SUSPEND_WAIT_MS` (300 ms).

## 5. Time

- `Clock.at(deadline, cb)` is `setTimeout` to an absolute deadline, recomputed every frame from
  `performance.now()`. Never `setInterval` (drifts), never a spin (100% CPU on Bun), never
  `Atomics.wait` for pacing (wakes 3–5 ms late on macOS). Measured p99 lateness: 1.1 ms on Node,
  2.0 ms on Bun.
- Fixed step at `meta.simHz`; elapsed time is clamped to 250 ms per wake and at most 5 steps run per
  wake, so a sleep or a debugger pause is not replayed. Render gets `alpha` for interpolation and
  `now` for cosmetic animation. `highPrecision` (fighters only, while focused) spins the last ~1 ms
  to each deadline.
- Pause reasons (`focus`, `hidden`, `menu`, `overlay`, `session-jump`, `too-small`, `net-wait`,
  `host`) stack; the loop runs only when none holds. Focus loss (1004) also releases every held key.
- Idle: when `game.idle(state)` is true (turn-based, waiting on a move) the loop stops waking until
  input or `requestRender()`. A hub with no preview should cost about 0% CPU.

## 6. Determinism

- `step()` uses only its arguments and its state. No `Math.random`, `Date`, `performance.now`, I/O,
  or iteration over network-arrival order. Randomness is `createRng(state.rng)` (sfc32, state in the
  game state; `contracts/rng.ts`).
- Timers inside the state count frames, not milliseconds.
- Real-time netplay games (Phase 4+) also avoid `Math.sin`/`cos`/`pow`/`exp`, whose results the
  spec leaves to the implementation. `contracts/fixed.ts` provides Q16.16 `fixedMul`/`fixedDiv`/
  `fixedSqrt` (exact, int32 wrap, no NaN) and table-driven `fixedSin`/`fixedCos`/`fixedAtan2` with
  4096 angle units per turn; the tables are built at load with exact-rounded operations only and
  pinned by a golden hash. `src/engine/fixed/` builds on them (vectors, collision, grid raycast, the
  state hash): its BigInt tables are built lazily and from integers only. Node and Bun must agree on
  it bit for bit: `scripts/gate/realtime-hash.mts` (the fixed-point workload) and
  `scripts/gate/realtime-match-hash.mts` (the recorded Wake Riders matches) print one line each, and
  `scripts/gate/realtime-g3.mts` runs both under both runtimes and compares them.
- Everything that changes is in the state, cosmetic effects included (or derived in `render` from
  `frame` and `ctx.timeMs`). `init` and `step` never read peer-relative seat fields (`kind`,
  `provider`, `name`).
- **Rollback snapshots** (`snapshot`/`restore`): canonical bytes (equal states, equal bytes), whole
  state including RNG and pending events, at most `MAX_SNAPSHOT_BYTES` (64 KiB, one reliable LAN
  message), valid only for the same `simAbi`. `restore` range-checks everything (bytes can come from
  a peer). `hash` is optional: the host falls back to `hash32(snapshot(state))`. `codec.neutral` is
  the input predicted before a peer's first input arrives.
- **Events under rollback:** the host drains after every step, re-simulated ones included; a cue plays
  the first time its (frame, cue) appears, and scores, stats, achievements and results apply only
  once their frame is confirmed.
- `meta.simAbi` changes whenever a replay or a peer on the old version would diverge. The golden
  vectors in `rng.test.ts` pin the RNG; changing them means bumping every game's `simAbi`.
- **Control schemes** (`GameModule.controls`, `input/schemes/`): a real-time game declares which of
  Hold, Latch, Cruise and Turn-in-place it offers; the host wraps the module for one session
  (`bindControls` or `withControls`) and `step`'s input sampler reads `ctx.controls`. The default
  follows the terminal (Hold where key releases are reported, a tap scheme where they are not) and
  the `controls` setting overrides it, globally and per game. The pause menu says in one line how
  the scheme in use plays (`schemeHelp`), never its name.
- **A view the mouse turns** (`controls.mouse.look`): the host asks for plain pointer motion (1003), in
  pixels (1016) where the terminal confirms them, only while such a game is played; everything else
  gets clicks and drags. `input/schemes/look.ts` turns the motion into `ctx.controls.lookX` per step.
  Terminals cannot hold the pointer, so three rules keep it honest: a push outwards into the strip at
  the window's edge goes on turning, past the view too, and any other movement ends that; a pointer left there stops after
  one turn; and with `'sideways'` (a level view) a stroke up or down turns nothing, though a finger on
  a trackpad always drifts. A horizontal swipe turns too and has no edge. The player's speed, or drags
  only, is `controls.lookSensitivity` and `controls.mouseLook` in the settings.
- **Screens that are not play** (`GameModule.screenKeys`): a game with a setup card, a menu or a
  first card names the keys of that screen, and the key bar of `sudocade <game>` shows them in place of
  the play keys.
- **Rollback in a LAN match** (`rollback/`): the host passes `createMatch` to `startGameSession`,
  wrapping `createRollbackMatch`; the session keeps peers alive while paused (`poll`) and says goodbye
  at the end (`close`). `syncTestGame` (every frame rolled back and replayed) is the test every
  netplay game passes for 10,000 frames.
- Solo games may size the world from the viewport (`GameOpts.viewport`, `onViewport`). Netplay games
  must not: peers' windows differ.

### Table talk

In a match against the bot, Claude or Codex the opponent says something now and then, in a speech bubble
beside its picture. It is decoration, on the drawing side of the line above: worked out from the state,
never part of it, and no move waits for it. A match is the same byte for byte with it and without it
(the one exception is a game with bubbles of its own, below).

- **The game says what happened.** `GameModule.talk(state, seat)` (`contracts/talk.ts`) is a pure,
  optional hook that returns the newest moment as a `TalkCue`: an `id`, a `mood`, a few `lines` to pick
  from with the words to fill in, `big` when it always deserves a line, and `thinking` lines with a `{n}`
  in them while that seat has the move. It is asked after steps and may not keep anything in the state.
  An `id` never comes back within a match: one that does is taken for a move taken back. A line must be
  true of the position, and must not give away what the player cannot see.
- **The host picks the words.** One talker (`app/talk.ts`) for `sudocade <game>` and the hub: never the same
  line twice in a row, silence after most small moves, always a line for a big one, letters typed out,
  and, once a wait is longer than a second, thinking lines that change every few seconds while their
  number climbs. It asks for frames only while something of this moves, so a waiting board still costs
  nothing. With reduced motion the words are there at once and nothing counts. Nobody talks in a preview
  or a demo, or while the pause menu is open.
- **The game draws it.** `RenderCtx.talk` is what is being said. `util/talk-bubble.ts` draws it into a rect
  the layout keeps free: `drawTalk` (picture and bubble, sized to the rect, down to one line or nothing)
  and `drawTalkLabel` (words on a flat label, for a game whose picture fills the view). What does not
  fit is left out by whole sentences. The characters are those of the hub's Rivals page
  (`util/rival-art.ts`). Chess, Four in a Row, Tic-Tac-Toe, Rock Paper Scissors, Hangman, Splat Standoff,
  Bread Lobbers and Pond Push do this.
- **A friend on the Wi-Fi** talks for themselves (`tableFor` with a `friend`): their duck sits where the
  bot does, silent until they use the quick chat, and moved by the same cues. Those come from this
  computer's own picture of the match, so nothing about them is sent and none can tell a secret. Two
  messages of the session carry the rest (`src/net/session/wire.ts`, since lobby version 2):
  - `duck`: stage, breed, and an item id for each place where it wears something. Sent after the hello and
    when it changes, at most every 2.5 s. An item the other build does not have is not drawn; a breed or a
    place it does not know, and an id that cannot be one, are left out.
  - `say`: a match id and the number of a `QUICK_SAYS` entry. An unknown number is let pass.

  Against a bot the game waits while the quick chat card is open (`holding()` in `game/session.ts`): the
  card may lie over what moves. A match with a friend goes on under it. Under the match's own cards the
  words of both stand on a row of their own below the card (`talkUnderCard`, `hub/app/match-card.ts`),
  because the picture there is dim and the card may cover its bubbles.

  Neither message touches the game, its clocks, its hashes or how it ends. They have an allowance of their own
  (`chatPerSec`): what is over it is dropped unread, and `Table.hear` lets through less than that.
  In a pause and under the match's own cards both can talk; who has the pause menu open sees the last
  thing said when it closes. To a computer that does not answer nothing is sent, so nothing arrives in
  one burst later. Words about a match count until the next one starts, so "Good game!" gets through
  after the end; whoever has closed the end card reads it at the table. With an older Sudocade there are no
  ducks and no chat (DECISIONS UI-13).
- **A game with bubbles of its own** says so with `GameModule.quip`: the provider's words become an input
  of its seat right after the move, and are drawn (and saved) as that game draws its own. Quack Bluff.
- **Claude and Codex choose their own words.** The answer to a move request carries `say` beside
  `choiceId`: one line of at most 80 characters, in the same request, about twenty tokens more. It is
  asked for only when the game shows it and the player wants it (Settings, Playing, Opponent talks).
  It is cleaned like every text from outside (`spokenLine` in `providers/prompt.ts`) and shown with the
  move it came with. A missing, empty, long or odd line never costs the move; the game's own lines
  fill in.

## 7. Terminal tiers

Derived in `contracts/caps.ts` (`deriveTier`), from the probe (DA1 sentinel, DECRQM, XTVERSION,
kitty flags query; 250 ms locally, 1500 ms over SSH or a multiplexer) and the environment.

| Tier | Rule | Typical terminals | What players get |
|---|---|---|---|
| **A** | truecolor + key release events + SGR mouse with motion + DEC 2026 (a reply, or no reply from an allowlisted GPU terminal) | Ghostty, kitty, foot, iTerm2 ≥3.5.5, Windows Terminal ≥1.25, Konsole ≥26.08, VS Code | everything: real holds, 60 fps option, hover |
| **B** | 256 or 24-bit colour + SGR mouse | Terminal.app, GNOME/VTE, WezTerm default, tmux, zellij | holds inferred from auto-repeat; tap/latch/impulse schemes for real-time games (D4) |
| **C** | anything else that answered, and terminals a profile caps there (`TerminalQuirks.maxTier`) | old xterm, the Linux console, screen, unknown terminals over SSH | palette art, ASCII glyph tier, 15–20 fps |
| **D** | no DA1 reply, `TERM=dumb`, or no TTY at all | dumb terminals, pipes, CI | on a TTY: keyboard-only turn-based games that declare `minTier: 'D'`; without a TTY: CLI output only |

Glyph tiers (`deriveGlyphTier`): **G0** ASCII (Tier D or ambiguous-wide terminals), **G1** box
drawing, half blocks and quadrants, **G2** plus sextants/braille drawn by the terminal itself,
**G3** plus reliable emoji widths. Pixel modes follow (`availablePixelModes`): `cell` always; `half`
and `quadrant` from G1; `sextant` and `octant` from G2 and only where the terminal draws them. Icons
and markers use `TieredGlyph` + `pickGlyph` so every glyph has an ASCII form. Facts a probe cannot
learn (tofu, sync without a DECRQM reply, truecolor without `COLORTERM`, DCS safety) come from
`TerminalProfile`s in the terminal registry, not from code paths per terminal.

Terminal.app draws block glyphs from its font, short of the top of the cell. There
(`UnicodeCaps.blocksLeaveTopGap`) the encoder turns `▀` into `▄` with the colours swapped and `█` into a
coloured space. Games keep drawing `▀`; use quadrants and `▌ ▐` for details, not for whole pictures.

Keyboard: kitty flags **15** (1|2|4|8) during games, **1** while a text field has focus (typed text
then arrives as plain UTF-8, so IME and dead keys work), popped on exit. Game-mode presses carry no
text; `keyText(ev)` derives it from the shifted key, so text chords like `?` still match. Where kitty
is missing but win32-input-mode (9001) works (Windows Terminal before 1.25, ConPTY hosts), game mode
turns 9001 on instead, which also reports key releases. On Windows, stdin must be in VT input mode
(`vtInput`); without it there is no mouse and no release events. Ctrl+C is always key `c` + Ctrl,
never SIGINT. Mouse: SGR 1006 always when tracking; 1003 motion only while hover or mouse-look
matters; 1016 pixels only when the cell size is known (re-derived on every resize, since a font zoom
changes it). Mouse events carry per-report deltas (`dx`/`dy`, `dpx`/`dpy`) and coalesced wheel
`notches`; pastes over 64 KiB are cut and flagged `truncated`. Focus 1004, bracketed paste 2004,
in-band resize 2048, theme reports 2031. Never send DCS (or APC) to Terminal.app, conhost, screen or
the Linux console.

**Teardown** (`contracts/terminal.ts`, `TEARDOWN_SEQUENCE`): pop kitty flags while still on the
alternate screen, switch every mode off (win32-input-mode included), reset SGR and cursor, pop the
title, leave the alternate screen, cooked mode. It is safe to send to any terminal in any state.
Its `CSI ? 2026 l` makes frame counters that split on DEC 2026 see one extra (empty) frame end at
exit; the harness accounts for it. After a `kill -9` nothing runs in the process, so recovery is
outside it: `sudocade term-reset` writes the sequence and runs `stty sane` (closing its own stdio on
exit, because Node restores the termios it saw at startup, which after a kill are the dead game's
raw settings), and the POSIX launcher (`scripts/launcher/sudocade-hub.sh`, generated by
`src/hub/home/launcher.ts`, the one launcher generator) does the same whenever the hub dies from a signal it could not handle. On a
kitty-protocol terminal `term-reset` cannot be typed after a kill: the pushed flags make the shell
receive every key, Enter included, as `CSI … u`. There the recovery is the terminal's own reset or a
new tab, or running through the launcher (it passes its arguments on, so `sh sudocade-hub.sh play
cloud-hopper` is guarded too). Phase 0 does not yet run `sudocade play` under a guard parent by
itself: a parent cannot see its child stop under job control, so Ctrl+Z would need the child to stop
the whole process group first.

**Repaint channel.** After `resume()` (or a SIGCONT the app did not ask for) the session emits a
visibility event and then a `ResizeEvent` with the current size. Hosts treat every `ResizeEvent` as
"repaint everything": resize the root and the presenter (which invalidates), re-split the window,
then `GameSession.setViewport`. The game session itself only requests a render on resize.

## 8. Budgets

| Context | fps (default / max) | Bytes per frame (target / hard cap) |
|---|---|---|
| Local GPU terminal | 30 / 60 | 64 KB / 200 KB |
| No or unreliable sync (VS Code, Warp, WT before 1.25, Konsole, VTE) | 30 / 30 | 48 KB / 120 KB |
| Terminal.app | 30 / 30 | 32 KB / 80 KB |
| tmux, zellij | 30 / 30 | 32 KB / 64 KB |
| SSH | 20 / 20 | 16 KB / 32 KB |
| conhost, Linux console, screen, mosh | 15 / 15 | 8 KB / 16 KB |
| Hub idle with a preview | ≤15 | ≤4 KB on average (a repaint of the preview slot at most; the hub draws previews with 5 bits a colour channel to hold it), ≤400 M instructions a second with the page around it (the costliest demo takes 285, about 20 mW, 3 to 10% of a core depending on which one the system picks) |
| Hub unfocused or hidden | none: the preview pauses, the hub draws only what changes (DEC-13) | |

Per frame on an M-series Mac at 160×48: **sim ≤1 ms, raster ≤1 ms, encode ≤0.5 ms** (a preallocated
buffer, no per-frame garbage). These live in code as `FRAME_BUDGETS` (`caps.ts`) and
`STAGE_BUDGET_MS` (`present.ts`).

**Adaptive ladder** (`QualityLadder`, `loop/ladder.ts`): a frame is under pressure when its fence
comes back later than the frame period, when encoding or the write takes too long, or when it
**carries more bytes than the byte target**. With `downThreshold` such frames among the last
`windowFrames`, the ladder steps down one rung: fps first (60 → 30 → 20 → 15), then pixel
resolution (octant → sextant → quadrant → half, only the modes the game draws in), then colour depth
(24-bit → 5-bit RGB, and only on the ssh and slow budgets → 256: a dimmed picture turns grey in the cube).
Pressure has to last 700 ms (`sustainMs`): a screenshot or Mission Control stops a window for a moment and
costs nothing. A slow encode is a busy computer and only lowers the fps. Every step is in `hub.log` with
its reason. It climbs back one rung after sustained headroom, and waits longer after
every climb that did not hold.

- **The byte target is a rate.** `bytesPerFrame` is what a frame may carry at the budget's fps
  (64 KB at 30 fps on a local GPU terminal). A frame over it is pressure even when the terminal
  keeps up: a fast local terminal acknowledges 130 KB frames in time, and the same game then stalls
  on a slower one. At a slower rung a frame may carry proportionally more (`frameTarget`: twice the
  bytes at half the rate, never more than `hardCapBytes`), so a window too large for 30 fps settles
  at 20 or 15 fps in full colour instead of walking down to 256 colours. A few large frames in a row
  (a crash flash, a menu opening) are not pressure.
- **The byte target is also a cap on one frame.** The app tells the presenter the target of the
  rung it runs at (`Presenter.setFrameCap`, from `frameTarget`). A fenced diff frame that would be
  larger is cut at row boundaries: the encoder measures the frame first, sends the rows that fit
  (rows held back last time first, then every second row, so a cut repaint looks interlaced for
  one frame rather than torn in the middle), and the presenter sends the rest when the terminal
  acknowledges, about half a frame later. `FrameStats.deferredRows` says how many rows waited; the
  session reports such a frame to the ladder as load. Full repaints, forced frames and unfenced
  frames are never cut, and one row larger than the cap is sent whole. Measuring costs 4–7% of the
  encode time and changes no byte of a frame that fits.
- **Round trip or bytes.** Fence latency is about `rtt + bytes / throughput`. The ladder fits that
  line to recent frames (`estimateLink`); when the round trip alone fills the frame period (SSH, a
  terminal slow to answer DSR), fewer bytes cannot help, and it takes fps steps only.
- **In the hub** the rung reaches the screen through `createQualityLink` (`src/hub/quality.ts`): the
  ladder of the game in the slot sets the presenter's colour depth and the surface's pixel mode
  (`HubDisplay.setQuality`), and the hub's own screens get the terminal's best back when no engine
  game draws. A frame the hub owes while a fence never comes back is sent by a 100 ms timer
  (`HUB_OWED_RETRY_MS`).

**Backpressure:** at most one DSR fence in flight; while it is out, `LoopHooks.ready()` returns false
and the loop skips rendering (counted in `LoopStats.skippedRenders`) instead of queueing bytes.

## 9. Surface

One `Uint32Array`, five words per cell: GLYPH (code point or grapheme-pool ref), FG, BG,
UNDERLINE colour, META (attributes incl. underline style, WIDE/CONT flags, OSC 8 link id). The exact
layout, invariants (wide pairs, no control characters, no TRANSPARENT in cells, damage on every
write) and paint rules are in the header of `contracts/surface.ts`; the presenter depends on them.

Games always draw into `root.view(viewport)`: a clipped sub-surface with its own origin (O4: the
sessions sidebar takes part of the window). Chrome, sidebar and game share the one root without
copying, and a view has no handle to its root or storage, so a game cannot draw outside its view or
resize the screen. A view below the game's `minCols × minRows` never reaches the game; the host
draws a "make it bigger" card instead.

Edge rules: a wide glyph cut by a view edge (either side, or `maxWidth`) becomes a space in its
visible half, so scrolled text never leaves stale halves; lone zero-width code points are never
stored. `underlineColor`, like `attrs` and `link`, resets when a write leaves it undefined, so
visually equal cells are equal words. `restyle(rect, style)` changes colours and attributes but not
glyphs (hover, selection, scrims); `recolor(rect, map)` passes the colours of cells someone else
drew through a pure function and marks only the cells it changed (the hub reduces a preview's
colours with it); `copyFrom(source, x, y)` copies cells between surfaces that share
a grapheme pool and link table (transitions, Continue-shelf thumbnails). `SurfaceCaps.cellPx` gives
the cell aspect for raycasters.

## 10. Testing

| Level | Tool | Owner |
|---|---|---|
| Contract helpers (colour, RNG, fixed point, keymap, key text, tiers, validation, registry) | vitest, `src/engine/contracts/*.test.ts`, `src/engine/util/*.test.ts` | lead |
| Layer units (decoder byte streams, surface ops, encoder output, loop with a manual clock) | vitest, colocated | each layer owner |
| Renderer replay | presenter bytes → `@xterm/headless` 6 → compare the emulated screen with the Surface | render |
| End to end | `scripts/harness/` (pty + `@xterm/headless`) scenarios | harness |
| Performance | `sudocade doctor --bench` / `npm run bench` | render + term |

Never run the app on an agent's own stdout; use the harness or headless tests.

## 11. Ownership for the Phase 0 parallel build

Each builder edits only the paths it owns. Shared files change only through the lead. A contract
change is proposed to the lead with the reason; additive changes are preferred, and every consumer is
updated in the same change.

| Builder | Owns | Implements (contracts) | Delivers |
|---|---|---|---|
| **Lead / foundation** | `src/engine/contracts/**`, `src/engine/util/**`, `src/main.ts`, `src/commands/{router,dispatch,io}.ts`, `src/games/catalog.ts`, `package.json`, lockfile, `tsdown.config.ts`, `tsconfig*.json`, `.github/**`, `docs/architecture/**` | all contracts | contract fixes, catalog entries, integration, CI |
| **term** | `src/engine/term/**`, `src/commands/doctor.ts` | `TermIO`, `TerminalSession`, `TerminalCaps`, built-in `TerminalProfile`s (uses `deriveTier`, `deriveGlyphTier`, `FRAME_BUDGETS`) | Node TermIO (incl. Windows VT input), fingerprint + profiles + probe + cache, mode push/pop (kitty or 9001), `attachWriter`, signal and SIGTSTP handling, teardown on every exit path, launcher teardown print, `sudocade doctor [--json]` |
| **input** | `src/engine/input/**` | `InputDecoder`, `HeldKeysTracker`, `ActionTracker` + `PointerState`, `HitRegistry`, keymap routing (uses `chordMatchesKey`, `chordMatchesMouse`, `keyText`, `hintsFor`) | decoder for kitty CSI u, win32-input-mode, legacy xterm, SGR mouse (+1016, deltas, wheel coalescing), focus, paste (size cap), in-band resize, all probe replies; hold inference; click synthesis with multi-click counts; router; recorded-stream tests |
| **render** | `src/engine/render/**` | `RootSurface`/`Surface`, `GraphemePool`, `LinkTable`, `GlyphMeasure`, `QuantizerFactory`, `Presenter` (+ `RawWriter`), writer protocol | surface ops incl. views, edge rules, `restyle`/`recolor`/`copyFrom` and pixel blits, quantizers, CellPresenter (diff and full repaint), writer worker (superseding, raw-in-slot, fence matching), replay tests, `--bench` measurements |
| **loop + game host** | `src/engine/loop/**`, `src/engine/game/**`, `src/commands/play.ts` | `Clock`, `FixedStepLoop`, `QualityLadder`, game session | system and manual clocks, fixed step, pause/idle, `ready()` backpressure, ladder, game host with viewport + too-small card, `RenderCtx`, event drain, demo runner (bot, replay, custom, title card), `sudocade play` wiring |
| **harness** | `scripts/harness/**` | — | pty host, emulator-backed sessions, snapshots, recordings, restore and frame scenarios (see its README) |
| **cloud-hopper port** | `src/games/cloud-hopper/engine.ts`, `meta.ts` and new files beside it (+ tests) | `GameModule` | engine module reusing `logic.ts`; fixed world width (today `setView` makes the sim depend on window width); keymap; bot demo. Legacy `index.tsx` keeps working. Catalog entry (`{ meta, load }`) sent to the lead. |

Dependencies between builders: everyone codes against `contracts/` from day one, so work proceeds in
parallel. `term/` consumes the decoder through the `InputDecoder` interface and tests with a fake;
the game host and `sudocade play` integrate last. The Cloud Hopper port can unit-test `step`/`render`
against any `Surface` implementation and needs the real one only for end-to-end runs.

## 12. Deviations from the research, and why

- The game host takes a `GameDisplay` (surface, present, backpressure) and an `InputSource` instead of
  a terminal session: the hub composes chrome and the sidebar around the same session, and tests
  drive it without a terminal. `app/play.ts` is the one place that wires real ones.
- Host actions ('game.pause', 'game.quit') may be bound in a game's own keymap (Cloud Hopper's `q`):
  the host resolves them first (`gameHostActionFor`), so they show in the game's hint chips and remap
  like game keys while the game never needs a way to end its own session.
- `GameEvent` adds `best` (a seat passed its personal best mid-run) and `GameEvents.cueFallbacks`
  (the kit cue to play for each namespaced game cue until it has its own patch; forwarded as
  `CueOptions.fallback`).
- `step(state, inputs, frame)` takes `SeatInput<I>[]` (input plus seat) and the frame number, not
  bare `I[]`: with a bot or a remote seat in the same match the game must know whose input it is,
  and frame-counted timers need the frame.
- `bot(state, player, level, rng)` receives a host-owned RNG and may return null: bots need
  randomness that stays in sync on both LAN peers, and "do nothing this step" is a valid move.
- `PlayMode` has no couch mode (O5). Seats are local, bot, provider or remote.
- `GameMeta` adds `tagline`, `pacing`, `minCols`/`minRows` and optional `accent` and `icon` for the
  picker and the too-small card. `GameModule` adds optional `keymap`, `sample`, `idle`, `onViewport`,
  `codec`, `hash`, `publicState`, `titleCard` and `deserialize`, each needed by the host, netcode or
  a provider; `validateGame` checks that the members a feature needs come together.
- `render(state, view, ctx)` takes a `RenderCtx` (alpha, frame, local seat, mode, theme tokens,
  cosmetic time, reduced motion) instead of a bare alpha: games need the theme and a time base for
  cosmetic animation without importing the engine or reading a clock.
- Kitty flags for text fields are **1**, not 1|16 (synthesis §1 row 4): the kitty spec leaves flag 16
  undefined without flag 8, and 1|8|16 would turn every keystroke into an escape sequence for nothing.
- `DemoSpec` adds a `'replay'` kind (seeded recordings) beside `'bot'`, `'custom'` and `'static'`, so
  attract mode can open with a scripted highlight without a custom loop.
- `minTier: 'D'` is allowed for keyboard-only turn-based games (the Linux console can play Tic-Tac-Toe).
- `GameCatalogEntry` carries the game's whole `meta` (from a small `meta.ts`), not just id and title:
  the picker filters by tier, modes and size before loading any game code.
- Contracts the research named but did not shape now exist: `fixed.ts` (deterministic maths),
  `provider.ts` (§3.6, with `PROVIDER_TIMEOUT_MS`), `registry.ts` (O11), audio sinks (`audio.ts`).
