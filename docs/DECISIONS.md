# Sudocade: decisions of record

Settled from 2026-12-18 on. The research reports and phase notes that comments in the code quote ("research 04 §5.3", "synthesis §4.4") were working papers and are not part of this repository.

## Owner decisions (do not re-ask)

| # | Topic | Decision |
|---|---|---|
| O1 | Agents | Support **Claude Code and Codex CLI**. Opponent providers are switchable (Local / Claude / Codex) behind the `OpponentProvider` interface, so more providers can be added later. |
| O2 | Hub window | `/play` (Claude) or `!sudocade` (Codex) opens **one** separate terminal window running the hub, or focuses it if it is already open. **No tmux.** Only one game is live at a time. |
| O3 | Sessions | The hub tracks every Claude/Codex session on the machine. **Picking one jumps to that session's terminal window** and pauses the game. `/play` from any session comes back to the same paused game. The hub is not a multiplexer. |
| O4 | **Sessions sidebar during play** | While a game runs, a **collapsible sidebar** stays visible next to the game viewport. It lists every session with live status (needs you / working / done / idle). A click or a key jumps to the session. It collapses to a thin icon strip, or hides, when the window is too small. Games render into a **viewport sub-rect**, never assuming they own the full window. |
| O5 | LAN | **Two computers on the same network** (auto-discovery + pairing code). No couch mode and no internet relay for now; keep the protocol relay-ready. |
| O6 | Platforms | **macOS, Linux (including Omarchy/Hyprland) and, since 2026-12-23, Windows 11 (Windows Terminal) are supported**; CI tests Windows on every push. What follows was the rule until then. **Windows is deferred** (owner, 2026-12-20). The Windows code that exists (named-pipe IPC, Windows Terminal windows, PowerShell helpers, non-sh hook writers) stays and must keep compiling and passing its tests. Nobody starts new Windows-specific work, Windows is not part of any phase gate, and a missing or unverified Windows behaviour is recorded as "deferred: Windows", not fixed. |
| O7 | Music | Code-synthesized SFX and procedural music ship with the game. An optional pack of ElevenLabs tracks can sit on top; its prompts and settings live in the repo so every track can be regenerated. That pack is **not MIT** and not in this repo. |
| O8 | Duck | Leveling unlocks **cosmetics plus small solo-only perks** (never in multiplayer). |
| O9 | Ports shelf | **None.** Built-in games only. Ignore every "Ports" item in the research. |
| O10 | Look | A **new duck-yellow / pond-teal default theme**, plus switchable themes: Claude orange (today's "Ember"), Codex, Game Boy green, R36S dark, high contrast. |
| O11 | Ambition | "As crazy as possible, as expandable as possible, as stable as possible." Extra features are welcome. Everything is pluggable: games, providers, terminal adapters, themes, audio sinks. |
| O12 | Originality | New games are **original**: genre mechanics only, with no names, characters, art, music, levels or look from existing games. |
| O13 | The city game is back | **Puddleton Caper, the city game, is built** (2026-12-22; this reverses the decision of 2026-12-20 to drop it). Top-down city, original duck town, characters and jobs (O12 applies in full). |
| O14 | Terminals first, on macOS | **macOS only for now** (owner, 2026-12-22): no new Linux-specific work, as well as no Windows work (O6). The code for both stays, compiles and keeps its tests. In exchange, **every common macOS terminal is supported**: Ghostty, Alacritty, iTerm2, kitty, WezTerm, Terminal.app, Warp, Rio, the VS Code family and the others in the README's table. |
| O15 | The hub's look | The first hub showed too much at once (2026-12-22). The redesign: different screens for different things, the egg as its own first-run sequence and never on the home page, games grouped in sections you open, real animations, few words. The rules are in `docs/architecture/ui.md` and bind every new screen. |
| O16 | Achievements | **Every game has achievements** (owner, 2026-12-22), shown on the game's page and under My Duck. A new game ships with its own list; a test fails without one. |

## Lead decisions (from the synthesis's open list)

| # | Topic | Decision |
|---|---|---|
| D1 | Codex entry | `!sudocade` is the zero-model-token entry, because Codex plugins cannot add slash commands (verified in the 0.175 source). Status comes from plugin hooks once the user trusts them. The Codex hooks live in **their own tiny plugin directory**, so changes to the Claude side never trigger Codex re-trust. |
| D2 | Stack | TypeScript (strict) on **Node ≥22.12** (CI: 22.12.0, 24, 26 + a Bun smoke test). **Our own engine** in `src/engine`. React 19 is used only for hub chrome, through our own reconciler host. No Ink and no OpenTUI. Build with tsdown. npm package **`sudocade`**, binary **`sudocade`**. Homebrew and compiled binaries come later. |
| D3 | Hub terminal | Default: the terminal that ran `/play`. Override with the `hub.terminal` setting. |
| D4 | Tier B terminals | Tap/latch/impulse control schemes for real-time games. Because LAN means one player per computer, Tier B players can still play real-time LAN games with degraded controls. |
| D5 | Flagship order | 1.0 includes Splat Standoff (paintball-genre duel). After that: Wake Riders (proves the deterministic core), then Beak Brawl (fighter) and Featherstorm (raycaster FPS). Puddleton Caper follows (O13). The Featherstorm vertical slice lands early, in Phase 4. |
| D6 | Originality fixes | Every classic gets a look, a name and tuning of its own (O12). |
| D7 | Names | Product "Sudocade", since 2027-01-02. "Shellduck" from 2026-12-23, "Ducky Games" before that (a French studio had that name, and DIGITAL DUCKY and PLAYDUCKY are game trademarks). The command, the npm package and the plugins are `sudocade` too; the old command `ducky` ended with the rename. The first start copies the old home (`ducky`) to the new one and leaves the old one as it is (`src/hub/home/import-old.ts`). Labels nobody sees keep their old words, so that saves, friends and trophies stay valid: the `ducky/…` labels of the Wi-Fi protocol and its services, and the trophy keys `ducky/<id>`. The duck is named by the player at hatch (default suggestion "Pip"); the Beak Brawl fighter gets a different name. Game titles are working titles. |
| D9 | AI spend | The Local bot is the default opponent. Default models are the smallest fast ones (Claude Haiku, the smallest Codex model). Token use is shown per match in Providers. Never spend model tokens in tests or CI. |
| D10 | Migration and scope | Import `~/.claude-game` progress, rebasing XP to the new curve and keeping the level. LAN only. |

## Phase 1 audit decisions (2026-12-20)

Settled by the lead during the Phase 1 audit. The ones that change what a player sees are
recorded here, the others in `docs/architecture/hub.md`.

| # | Topic | Decision |
|---|---|---|
| DEC-2 | Jump while playing | A play-safe `F3` jumps to the session that needs you most: the game pauses first; with nobody waiting a toast says "No session needs you right now." `Esc` then `J` keeps working. The play hint row shows `F3 Jump` only while someone waits. |
| DEC-3 | Sound | No sound chip, no `m`/mute binding, help row or palette command in Phase 1; they return with the Phase 2 audio engine. |
| DEC-4 | Header duck | The header shows the duck sprite and its name only: no level, XP bar or XP numbers until Phase 2. The Profile skeleton keeps its labelled "Phase 2" level preview. |
| DEC-5 | Real Claude in classic games | Hidden in classic games launched from the hub; real-model opponents come back with the Phase 2 provider layer. The direct legacy CLI (`sudocade chess` …) may keep it as an explicit, labelled opt-in. The hub never calls the local engine "Claude". |
| DEC-7 | Hub restart on upgrade | No automatic deferred restart. The message says the hub updates the next time Sudocade opens with no game running; a game with nothing to save (ready or game-over screen) does not block a restart. |
| DEC-19 | Attract reel | Built in Phase 1 (synthesis §4.4); Settings offers "Attract mode after" Never / 30 s / 90 s / 5 min. |
| DEC-22 | Passive terminals | `sudocade hub` and `sudocade open --here` refuse to start on `TERM=dumb` and other Tier D terminals with one plain line and exit 1, writing no escape sequences. |

## Redesign decisions (2026-12-22)

Made by the lead under O15. `docs/architecture/ui.md` has the rules that follow from them.

| # | Topic | Decision |
|---|---|---|
| UI-1 | Shape | A handheld console, not a dashboard: no tabs, no permanent header, no panes. Home is a row of shelves over a pond; everything else is one Enter away and Esc leads back. |
| UI-2 | Names | Player words, not system words: Friends (was Multiplayer), Rivals (was Providers), My Duck (was Profile), Trophies (achievements). |
| UI-3 | First run | Splash, then the egg you hatch, its name, its breed, the look of the hub, the agents it found, and Home. Each is a screen with one button, and Esc goes one step back. `SUDOCADE_INTRO=0` skips it (tests, scripts). |
| UI-4 | Enter plays | On a game's page the lit button is Play, so a game is three presses from Home. Options, help and trophies are pages, not dialogs. |
| UI-5 | Shortcuts stay, unseen | `1`-`6`, `/`, `Ctrl+K`, `J`, `G`, `f`, `m` still work everywhere they did. The hint row names four keys at most; `?` has them all. |
| UI-6 | Replaces | DEC-4 (header duck) and the parts of DEC-3 about the sound chip: there is no header any more. DEC-2, DEC-5, DEC-7, DEC-19 and DEC-22 stand. |
| UI-7 | 256 colours | A terminal with 256 colours gets a pond of its own: colours picked by hue from what it has, a solid ground under words, nothing dimmed. Terminal has 24-bit colour only since macOS 26, so this is what many Macs show. |
| UI-8 | Playing a friend | A match opens on the game's own screen on both computers, never on a text board. No computer is trusted with the other's secret, the host included. A match is never saved, and only its own menu gives it up. Tables seat two for now. |
| UI-9 | Tabs | It was hard to tell where you were (2026-12-23). Replaces the "no tabs" of UI-1 and the dock on Home: one row of seven tabs on top of every hub screen, the current one lit. `1`-`7` follow their order, so Rivals is 6 and Settings 7. |
| UI-10 | The duck shop | Cosmetics for the duck, bought with coins that every game pays beside its XP (2026-12-23). A page inside My Duck, not a tab. Coins come only from playing, by the rules of the XP and about a third of it: never for money, no chance, no timers. The first thing costs 15 (two or three games), the crown 600. Buying puts it on at once and nothing asks twice, because nothing is lost: what is bought stays. A duck from before gets 10 coins for each level it has, once. |
| UI-11 | The pause menu | The old menu held too much (2026-12-23). Five rows, and what there is more of is one step in, on a page of the same card (Sessions, Options). One way out, Exit game, and it always keeps the run; a run is only thrown away by the palette's "Exit … without saving" or by New game. Giving up a match asks once. |
| UI-12 | Talking to a friend | In a match over the Wi-Fi both computers show both ducks, and both players talk with the quick chat, also in a pause and under the end card. What travels is a number from a fixed list, never text, so nobody can write anything on another person's screen. A duck is its stage, its breed and the ids of what it wears. |
| UI-13 | Old and new Sudocade | The two messages for that made the lobby version 2. Version 1 stays allowed: the two builds agree on the lower one, and an older Sudocade is not sent what it would hang up on. That match has no ducks and no chat, and is otherwise the same. The friend handshake compares its token for equality, so it names the oldest version a build speaks (`lobby-1`), not the newest. |
| UI-14 | Chess and Merge Up in their first colours | Old and new were compared side by side and the old colours won for these two (2026-12-23): the wooden board, the ember tiles. Colours only, on the new layouts, held to the same contrast tests; below truecolor the nearest colours of the terminal's own palette. Four in a Row keeps its green board. |
| UI-15 | What a match pays | XP and coins follow who won. A tally of rounds (`scores` beside a `winner`, or a draw) is never a personal score: it neither cancels the pay of a loss nor makes a "best" (`soloScore` in `src/hub/duck/rules.ts`). A run that pays nothing says why, except in Zen mode and when it was given up. |
| UI-16 | Tokens need a yes | Every way into a match that spends tokens (Play, Space, Continue, `/play`, a restart of the hub) stops at the Opponent page unless the launch carries the rival whose cost was just on screen (`agreed`). The game host checks it at the launch and once more where the rival sits down (`begin`), against the save it really loaded, so neither a screen nor a provider that became ready in between can skip it. |
| UI-17 | Easy first | A review's beginner model lost most of its first matches at Normal (2026-12-23). A new install starts the built-in bot at Easy; a strength somebody chose, for all games or for one, stays. The same strength seats the bots of games without rivals to choose, of `sudocade play`, and the bot that stands in for a rival who cannot start. Nothing adapts by itself. |
| UI-18 | One click | Rows that only lead somewhere or flip a switch act on the first click (Settings, Trophies, Friends). Rows whose lit state shows something beside the list keep "light, then open": the shelf's demo, the rival, the shop's fitting, a session's question. |
| UI-19 | Quit asks only when something is lost | The player's own Quit first writes the live run and tries again for any save that would not write (at most `QUIT_SAVE_WAIT_MS`). Only when one still cannot be written does it ask, with Stay lit. Signals, a closed window and a restart of the hub never ask. |

## Engineering rules

- Pure, deterministic `step()`: no `Math.random`, `Date` or wall clock in game simulation. Seeded RNG; fixed point for real-time netplay games.
- The hub is the single writer of persistent state. Writes are atomic (temp file + rename) and every file is versioned.
- Hooks are tiny and return in milliseconds. They never run AppleScript, audio or terminal control.
- Never read `~/.codex/auth.json`, Claude credentials or any secret. Never use `--bare` or `--dangerously-bypass-hook-trust`.
- No native addons and no install scripts. Pure JS/WASM only.
- Every phase ends playable, typechecked and tested (`npm run typecheck && npm test`).
