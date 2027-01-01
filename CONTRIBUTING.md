# Contributing to Sudocade

Thanks for helping! The most fun way to contribute is to **add a game**. New games are written for
the Sudocade engine (`src/engine`) and run inside the hub; the older Ink games ("classic games")
still work and are described at the end.

```bash
npm install
npm run dev                 # run from source (tsx): src/main.ts (`sudocade`; opens or runs the hub)
npm run dev -- play snake   # one engine game in this terminal, no hub
npm run typecheck           # tsc: root, tsconfig.engine.json, -p plugin and -p tests/plugin
npm test                    # vitest: src/, scripts/ and tests/plugin/ (not plugin/tests)
npm run build               # dist/ (the npm CLI) + plugin/game/{sudocade,cli}.mjs + plugin/hooks/register.js
npm run test:plugin         # the Claude Code mod: bundle check, kit tests, manifests (needs the claude CLI)
```

`npm run test:plugin` runs `node plugin/scripts/build-mod.mjs --check` (the committed
`plugin/hooks/register.js` matches `plugin/src`), `claude plugin test plugin` (the kit tests in
`plugin/tests/*.test.ts`, run by Claude Code's own runner), and `claude plugin validate .` and
`claude plugin validate plugin`. It reads nothing from your Claude account and spends no tokens. The
plugin's vitest tests (fakes for the mod API, the hook writer under `sh`/`dash`/`bash`, manifests)
live in `tests/plugin/` and run with `npm test`.

## How the app fits together

```
src/
  main.ts            `sudocade` entry: open, hub, play, status, setup, doctor, report, classic, …
  commands/          command routing (pure, unit-tested) and each command's implementation
  engine/            the terminal engine (docs/architecture/engine.md): contracts, input, render,
                     loop, term, game host, app runner, and the pty test harness (testing/)
  tui/               the hub's widget toolkit on the engine
  hub/               the hub (docs/architecture/hub.md): composition root (main.ts), shell UI
                     (app/), sessions, windows (jump-to-session adapters), IPC, home, classic hand-over
  games/<id>/        one folder per game; engine games have meta.ts + engine.ts
  games/catalog.ts   ENGINE_GAMES (engine games, loaded lazily) and HUB_GAMES (what the hub lists)
  games/index.ts     the classic (Ink) games, for `sudocade classic <id>` and the legacy CLI
  cli.tsx, app/, ui/, core/, ai/   the legacy Ink CLI and its kit (classic games only)
plugin/              the `sudocade` plugin: Claude Code mod (/play, session status) + Codex manifest
plugin/game/         the bundled `sudocade` the plugin runs (built by `npm run build`, committed)
plugin-codex/        the `sudocade-codex` plugin: Codex status hooks (`bin/sudocade-report`, `.cmd` on Windows)
.claude-plugin/      marketplace.json, so this repo installs as a local plugin marketplace (docs/install.md)
scripts/harness/     the pty harness: run any TUI in a fake terminal, screenshot it, check the restore
scripts/gate/        whole-app checks and measurements (scripts/gate/README.md)
tests/plugin/        vitest tests for the plugins
```

Sessions reach the hub as small JSON files under the Sudocade home (the Claude Code mod writes them;
Codex hooks run `sudocade-report`). **A game does not need to do anything for this:** the hub pauses
it when the player jumps to a session, and resumes it when they come back.

## Adding an engine game

Copy the shape of an existing port. **`src/games/tic-tac-toe/`** is the small turn-based example,
**`src/games/snake/`** the real-time one, **`src/games/cloud-hopper/`** the pixel-rendered one.

```
src/games/my-game/
  meta.ts              GameMeta: id, title, tagline, kind, pacing, players, modes, minTier,
                       minCols/minRows, simAbi, saveVersion, accent, icon. Imports only contracts.
  engine.ts            `export default defineGame({ meta, init, step, render, input, demo, … })`
  logic.ts             pure rules, no I/O (and its logic.test.ts)
  module-keymap.ts     actions, default keys, mouse, and the input type
  module-save.ts       Continue saves (serialize / deserialize), when the game can be suspended
  bot.ts               the built-in bot (easy, normal, hard), for demos and versus play
  demo.ts              the attract preview (DemoSpec)
  surface-render.ts    drawing into a Surface
  golden.ts            pinned replays (see below)
  engine.test.ts, surface-render.test.ts, demo.test.ts, my-game.harness.test.ts
```

1. **`meta.ts`**: a `GameMeta` and a `*_SIM_ABI` string. Bump the ABI whenever a recorded replay
   would play out differently (rules, world size, seeding, input order).
2. **`engine.ts`**: a `GameModule` (`src/engine/contracts/game.ts`). The simulation is
   deterministic in `(seed, options)` and steps at `meta.simHz`; `render` never changes the state and
   draws every cell it owns; `idle()` returns true when nothing changes without input, so the host
   stops ticking (CPU about 0). Timers count frames, never the clock.
3. **The demo** (`demo: DemoSpec`): what the picker plays in the preview box. `{ kind: 'bot' }`
   plays your bot; `'custom'` gives you full control (Snake scripts its opening); `'static'` shows the
   title card only. Keep a preview frame small: the hub's budget is `FRAME_BUDGETS.hubIdle`
   (4 KB per frame).
4. **The title card** (`titleCard(view, ctx)`, optional): drawn before the demo starts and on still
   previews. Without it the host draws `meta.title` and `meta.icon` in the accent colour.
5. **The catalog**: import your meta in `src/games/catalog.ts`, append
   `{ meta, load: () => import('./my-game/engine.js').then((m) => m.default) }` to `ENGINE_GAMES`,
   and add `engineHubEntry(engineEntry('my-game'), { controls: '…' })` to `HUB_GAMES`. The loader
   checks that the loaded module's `meta.id` matches.
6. **Golden replays**: `golden.ts` plays fixed seeds with your bot and pins the state hash every 10
   simulated seconds (copy `src/games/snake/golden.ts`, with `checkGolden()` and `printGolden()`).
   Add the module to `GOLDEN_SETS` in `scripts/harness/sim-golden.ts`, so CI checks it under Node and
   Bun (`npx tsx scripts/harness/sim-golden.ts`, `bun scripts/harness/sim-golden.ts`). Re-pin only
   together with an ABI bump.
7. **Layers**: from `engine.ts` and `meta.ts` a game may import only `src/engine/contracts`,
   `src/engine/util` and its own folder. `src/engine/layers.test.ts` checks every catalog entry.
8. **Tests**: rules in `logic.test.ts`; determinism, saves and the demo through the module; the
   renderer at the sizes in `meta`; and one harness test that plays it in a pty (below).

### Rules of thumb

- **Size:** the game gets the hub's play area (the terminal minus the header and the sessions
  sidebar). It must work at `meta.minCols`×`meta.minRows` and look good at 80×24; scale up when
  there is room. Below the minimum the host shows a "make the window bigger" card for you.
- **Keys:** declare actions in the keymap; the hub owns Esc (pause menu), F1 (help) and F3 (jump to
  the session that needs you). Support arrows **and** WASD/hjkl where it fits. Terminals send no
  key-up events by default, so design movement around presses and repeats, not holds.
- **Mouse:** clicks should work wherever it makes sense (the hub is fully mouse-driven).
- **Glyphs and colour:** use the tiered glyphs and palettes from the contracts so the game degrades
  on 256-colour, 16-colour and monochrome terminals (`meta.minTier`).

## Testing the UI: only through the harness

Never run the TUI on the terminal you are working in, and never test by hand-driving a real window.
`scripts/harness/` runs any command in a pseudo-terminal that answers like a real terminal (Ghostty,
kitty, iTerm2, Terminal.app, Alacritty, WezTerm, xterm, or a `dumb` one), sends keys and mouse
events, renders the screen as text, HTML and PNG, and checks that the terminal was restored. It is
Python 3.9 standard library plus Node; no native modules. See `scripts/harness/README.md`.

```bash
npm run build
scripts/harness/run.sh --cols 120 --rows 36 --check-restore --sudocade "hub --game snake" \
  --keys "wait 2s; key space; wait 1s; key esc; wait 500ms; mark paused; key ctrl+c; wait 300ms; key ctrl+c; expect-exit 5s"
scripts/harness/run.sh --profile terminal-app --sudocade "play my-game" --keys "wait 2s; key space; wait 1s"
```

In vitest use `spawnPty` (`src/engine/testing/pty.ts`) and the hub helpers in
`src/hub/testing/hub-harness.ts`. Every run gets a temporary `HOME` and `SUDOCADE_HOME` and
`SUDOCADE_NO_WINDOWS=1`, so no test touches your real config or opens, focuses or closes a real window.
Look at the PNGs when you change something visible.

Every pty test starts sudocade from source (`node --import tsx src/main.ts`, or `src/cli.tsx` for a
classic game), so `npm test` needs no build and never runs against a stale `dist/`.

### Timing checks (`SUDOCADE_PERF`)

Wall-clock budgets are not part of `npm test`: on a busy machine they fail for no reason. Four tests
run only when you ask for them, on a quiet machine:

```bash
SUDOCADE_PERF=1 npx vitest run src/tui/testing/perf.test.ts      # chrome render, layout and paint budgets at 160x48
SUDOCADE_PERF=1 npx vitest run src/hub/hub.harness.test.ts       # input-to-paint p95 of a section switch (16 ms)
```

`SUDOCADE_PERF_SLACK=<factor>` multiplies the budgets in `perf.test.ts` (default 1, or 2 when `CI` is
set), for a slower machine. The frame and CPU numbers of the Phase 1 gate come from
`scripts/gate/c7-budget.mts` (see `scripts/gate/README.md`), not from these tests.

## Continuous integration

`.github/workflows/ci.yml` runs on every push, on Ubuntu (Node 22.12.0, the `engines` floor, and 26)
and macOS (24): `npm ci --ignore-scripts`, `npm run typecheck`, the unit tests (from source, so
nothing is skipped for a missing build), `npm run build`, then checks that the committed bundles match
the sources (`build-mod --check` and `git diff --exit-code` on `plugin/game` and
`plugin/hooks/register.js`: **commit the rebuilt bundles with your change**), and smoke-tests the
built CLI (`--version`, `list`, `status --json` and `open --json --from codex` with a temporary home
and no windows) and the built hub, `sudocade play` and the plugin bundle in the pty harness (start, draw,
quit, terminal restored). A Bun job runs the built binaries, every game's golden replays and a hub
smoke under the pty harness.

A Windows job checks the types, builds and runs the unit tests; it has no pty, so nothing is played there.

The window tests (`*.harness.test.ts`) run only when started by hand (Actions, CI, "Run workflow"). They play
in real time, so run them on your own computer before a change to the engine, the hub or a game: `npm
test` includes them.

`npm run test:plugin` needs the `claude` CLI and is not run in CI: run it before you change `plugin/`.

## Original games only

Games in a familiar genre are welcome. Copies of a specific commercial game (its name, characters,
art, music, levels or exact tuning) are not. Give your game its own theme, names, numbers and levels,
and draw every sprite yourself.

## Classic games (legacy)

The games not yet ported (Token Muncher, Byte Runner, Block Drop, Chess, Four in a Row, Sudoku,
Merge Up, Bug Sweeper, Rock Paper Scissors, Hangman) are React + Ink apps from the 0.2 CLI. The hub
lists them and runs each one full-window as a child process (`sudocade classic <id>`), keyboard only,
in its own colours. New games should target the engine; this section is for fixing or porting a
classic game.

```
src/games/my-game/
  index.tsx        React (Ink) component + `export const game: GameDef`
  logic.ts         pure rules / AI, no React, no I/O
  logic.test.ts    vitest tests for logic.ts
```

A classic game is registered in `src/games/index.ts` with cover art in `src/app/art.ts` (5 lines,
18–26 columns, single-width characters only), and listed in the hub with a `CLASSIC(…)` entry in
`src/games/catalog.ts`.

```ts
export const game: GameDef = {
  id: 'my-game',            // also the CLI arg: `sudocade classic my-game`
  title: 'My Game',
  icon: '◆',                // ONE single-width glyph (no emoji)
  color: '#5FC4C4',         // accent color
  category: 'arcade',       // 'arcade' | 'board' | 'puzzle' | 'quick'
  tagline: 'One short line.',
  description: '1–3 sentences for the menu preview.',
  controls: '←→ move · space jump',
  vsClaude: false,
  component: MyGame,        // receives { onExit }
};
```

| Import | What it is |
| --- | --- |
| `GameFrame` (`ui/components`) | Standard screen: border, title, right-side stats, centered content, key hints footer. |
| `Stat`, `KeyHints`, `GradientText`, `Spinner`, `ResultPanel` | Small building blocks and the win/lose card. |
| `OpponentSelect` | Pre-game screen for versus games (the built-in engine at Easy/Normal/Hard). |
| `Grid`, `makeBuffer`, `drawText` (`ui/Grid`) | Fast renderer for a 2D buffer of coloured cells (arcade games, big boards). |
| `BlockText` (`ui/BlockFont`) | Big 5-row block letters with a gradient. |
| `useGameLoop(tick, fps, running)`, `useGameInput(handler, enabled)` | Fixed-rate loop and input that pause with the app. Use these, not raw `useInput`. |
| `useFrame(ms)`, `useInterval`, `useGameArea()` | Animation tick, interval, and the `{columns, rows}` available. |
| `colors`, `mix`, `formatDuration` (`ui/theme`) | Palette (hex) and helpers. |
| `recordScore`, `recordResult`, `getRecord` (`core/scores`) | Personal bests and win/loss records. |

- `q`/Esc returns (call `onExit`); `r` restarts on the game-over screen; real-time games pause on `p`.
- Only single-width characters inside grids; no emoji (their width varies between terminals).
- An Ink `<Text>` cannot contain a `<Box>`. For more than ~20 changing elements, draw into a cell
  buffer and render it with `<Grid>`.
- "Real Claude" (a `claude -p` opponent in the legacy CLI's versus games) is opt-in, legacy-CLI only,
  and spends the player's Claude quota. The hub never offers it (Phase 1 plays the built-in engines).
- Test a classic game the same way: `scripts/harness/run.sh --sudocade "classic my-game" …`.
  (`scripts/snap.sh` and `scripts/shot.sh` are the old tmux helpers, kept for the legacy CLI only.)
