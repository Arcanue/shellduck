# Changelog

## 0.3.0-alpha.0 (unreleased): Shellduck

### Linux (2026-12-24)
- **Shellduck plays in the terminals of Linux.** `/play` opens the hub in a window of the terminal you typed it in, a
  second `/play` brings it back to the front, and a jump raises the window the session runs in: foot, kitty,
  Ghostty, Alacritty, Konsole, WezTerm, Rio, Contour, GNOME Terminal and Console, the terminals of Xfce,
  MATE, LXDE, LXQt, COSMIC and Deepin, Tilix, Terminator, Terminology, xterm, urxvt and st. Settings › Window lists
  the ones you have.
- Shellduck knows the terminal by the program itself, also when it says nothing of its own or `$TERM` was changed.
- xterm, urxvt and st show full pictures in 24-bit colour; xterm could be held at 16 colours before.
- Alerts can show as desktop notifications in every terminal (through `notify-send` where the terminal has none).
- `ducky doctor` describes the terminal on Linux too, and says what to install when a desktop cannot raise windows.
- Jumps work on KDE Plasma with `kdotool`; before, `kdotool` never got what it needs to start.
- Jumps work in VS Code, Cursor, Windsurf (Devin), Tabby, Hyper and other Electron apps on X11, and in terminals Shellduck has never heard of.
- When a terminal cannot start, the hub opens in the next one instead of giving up. Warp as the default terminal no longer
  stops `/play`.
- A jump on X11 no longer says it worked when the window stayed hidden.

### Windows (2026-12-23)
- **Shellduck plays on Windows 11.** The hub opens in a Windows Terminal window of its own, sized to your
  screen, and a jump goes to the exact tab a session runs in. Games run at a steady pace with full pictures
  (Windows Terminal 1.25 or later), alerts show as Windows notifications, and Claude Code and Codex are
  found when npm installed them.
- `ducky setup ... --add-to-path` works on Windows, and `ducky doctor` describes the terminal there.

### A new name (2026-12-23)
- **Ducky Games is now Shellduck.** A shell is what a terminal runs, the shelduck is a real duck, and yours
  hatches from an egg. Your duck, saves, coins, friends and the `ducky` command stay as they are; `shellduck`
  starts it too. The plugins are now `ducky@shellduck` and `ducky-codex@shellduck`: remove the
  `ducky-games` marketplace once and run `ducky setup` again.

### After two reviews (2026-12-23)
- **Every saved game is kept.** A run you leave is there again under Continue, one for each game; a new
  save no longer pushes out an old one.
- **No match spends tokens unasked.** Starting, continuing or `/play`-ing a match against Claude or
  Codex goes by the page that says what it costs, unless you were just there.
- **Losses pay.** A lost match brings its XP and coins also without a round won, and a run that earns nothing says
  why. A first win against somebody is no longer called a new best.
- **An easier first evening.** The built-in bot starts at Easy on a new install. Cloud Hopper's first gaps
  are wider, Quack Bluff starts with three ducks and three dice, Puddleton Caper's chases let go
  sooner, and Beak Brawl's lesson ends in a fight instead of an empty room. Runs of Cloud Hopper and Puddleton
  Caper saved by an earlier build cannot be continued.
- **Keys and clicks do what they say.** `Space` on a shelf plays at once. `Tab` in a text field goes to
  the button beside it. `Esc` on a page opened from the pause menu leads back to the game. One click opens a
  row in Settings, Trophies and Friends. Turning on Wi-Fi play in Settings shows what others will see first.
- **A resized window never freezes.** Now and then, when a window changed its size twice within a few
  milliseconds, the picture stood still until the next resize.
- **The empty Sessions page always reads.** A firefly could drift behind a letter there and hide it for a moment.
- **A crash leaves a cleaner prompt.** On a busy computer a few stray characters could be left behind.
- **Quitting loses no run in silence.** When a run cannot be written (a full disk), Quit says which one and
  lets you stay, make room and try again.

### After the first evening with it (2026-12-23)
- **A duck shop.** Playing brings coins next to XP: a few for a loss, ten for a win, more for a best run, a new
  level or a trophy. The shop in My Duck has 34 hats, glasses, scarves and clothes; the duck tries each
  one on before you buy it, and wears it on every screen, at the game table and on your friend's screen. A duck from
  before gets the coins for the levels it already has. Coins cannot be bought.
- **Tabs on top.** Every screen of the hub shows where you are: Games, Sessions, Friends, My Duck,
  Trophies, Rivals, Settings (`Tab`, `1`-`7` or a click).
- **A short pause menu.** Resume, New game, Sessions, Options, Exit game. The sessions and the options are one
  step further in, and Exit is always in view and always keeps your run.
- **You sit at the table too.** In every game with an opponent your duck sits across from them.
  `/` or a click on it opens a quick chat with six emotes and eight phrases ("Good game!", "Nice
  move!"). Bots answer and the game waits while you pick; over the Wi-Fi your friend sees your duck,
  its clothes and what you say, also under the "paused" and "you won" cards.
- **Two old looks are back.** Chess is played on its wooden board again, and Merge Up has its cream, ember
  and gold tiles on a dark wooden tray. The layouts and the rules are the new ones.
- **No more flicker** when a game ends and the hub comes back, or when an alert shows over a game. Crashes and
  knockouts no longer flash the whole window.
- **Tried in real windows of kitty, WezTerm and iTerm2**, next to Ghostty and Terminal.app. In WezTerm
  the hub could open where no window showed it; kitty closes with its last window. A slow moment no
  longer costs a local terminal its colours for the rest of the evening.

### A new hub (2026-12-22)
- **One thing per screen.** The panes and the header are gone. Home is a row of game shelves over a
  living pond; a shelf opens into its games, a game into its own page with the demo running behind the
  Play button. `Esc` always leads back to the button you came from.
- **The egg comes first.** A first run is a short sequence: crack the egg, name the duck, pick its
  breed, pick a look, see the agents Ducky found, play. The duck has its own page afterwards.
- **It moves.** Screens open like a ripple from what you pressed, cards and focus glide, medals drop
  in, the pond follows the time of day. Reduced motion shows every end state at once.
- **Achievements for every game**, on the game's page and under Trophies, and with
  `ducky achievements [game]`. What an earlier save already earned is unlocked the first time.
- **A new game, Puddleton Caper:** an open canal city seen from above. Eight story jobs, races, a taxi
  shift, a bread trade and fifty Golden Crumbs, with the Goose Patrol never far behind.
- **Eight newer games redrawn** (Beak Brawl, Wake Riders, Splat Standoff, Featherstorm, Bread Lobbers,
  Quack Bluff, Pond Push, Splash Arena): larger characters, pictures instead of rows of words, buttons
  with their key on them, and all of them fit a 60x20 window. Beak Brawl picks fighter, rival, stage
  and level one after the other; its older saves and replays are set aside.
- **Look around with the mouse in Featherstorm.** Moving the mouse or a finger on the trackpad left and
  right turns the view; up and down does nothing, drift included. At the edge of the window a push
  outwards goes on turning, and so does a two-finger swipe. A click fires, a right click opens doors.
  Settings, Playing has the speed.
- **A match with a friend on the game's own screen**, in nine games instead of a text board in one.
  Dice and words stay on the computer they belong to until the game shows them. Pausing, giving up,
  running out of time and a computer that goes silent are all handled; afterwards one key asks for a
  rematch. Leaving is giving up, for the host too; a connection that breaks counts for nobody.
- **The classic games are tidier:** the board first, the few keys that matter in one row, no walls of
  key tables. Rules, scores and saved games are as before.
- **Claude and Codex as rivals:** every game with an AI seat is played to the end in the tests, and
  Pond Push gives them 20 seconds to plan.
- **Your opponent talks again.** Claude, Codex or the bot has its picture beside the board and says what it
  makes of your moves; while it thinks, it counts the possibilities out loud. Claude and Codex choose
  their own words, in the same request as their move (about twenty tokens more). In Chess, Four in a Row,
  Tic-Tac-Toe, Rock Paper Scissors, Hangman, Splat Standoff, Bread Lobbers, Pond Push and Quack Bluff.
  Settings, Playing, Opponent talks turns it off.
- **Plainer names:** Friends (was Multiplayer), Rivals (was Providers), My Duck (was Profile).
- **Games start at full speed.** The hub took its own page animation for a slow terminal, so a game often
  ran at 20 frames a second for its first five seconds. It now starts at 30.
- **Search** (`/` or `Ctrl+K`) finds games, screens and sessions from anywhere.
- **More macOS terminals:** windows, jumps, keys and colours for Alacritty, Rio, Warp, WezTerm, kitty,
  iTerm2, the VS Code family, Zed, JetBrains IDEs, Tabby and Hyper, next to Ghostty and Terminal.app;
  the README's table says what each can do and which were tried on a real install. `ducky doctor` gives
  the one setting that would improve yours. On terminals with 256 colours (Terminal before macOS 26)
  the pond and the games with a painted scene keep their colours instead of turning grey. The Codex
  hooks changed: run `ducky setup codex` and trust them again in `/hooks`.
- **Sessions with background agents show as working.** A turn that a finished background agent starts was
  not reported, so the session stayed at "done" while Claude worked on. The plugin now reports every turn.
  (Claude Code picks the change up in new sessions.)
- **The hub's window closes with the hub** in Ghostty and Terminal.app, instead of staying behind with
  "Process exited".
- **Clean pictures in Terminal.app.** Its font leaves a gap above every block, which drew stripes through
  every picture; the start-up questions left `pppp` on the screen, and the title showed the sound
  helper's source. All three are gone.
- **The first run counts your sessions** on the page about them, instead of saying that none are open.

### The hub (Phase 1)
- `ducky` opens the hub in its own terminal window, or focuses the one already open.
  Six sections (Games, Sessions, Multiplayer, Profile, Providers, Settings) by key or click.
- The picker shows a live attract demo of the selected game, favorites, recent games and a
  Continue shelf (Esc in a game, then Exit game).
- Cloud Hopper, Snake and Tic-Tac-Toe run on the new engine inside the hub next to a sessions
  sidebar (`F2`); the classic games take over the window and hand it back when you quit.
- Sessions: Claude Code (the `ducky` plugin) and Codex (the `ducky-codex` hooks) report working,
  done and needs-you; the hub shows them, alerts you, and `J` or a click jumps to the session's
  terminal window, pausing the game first.
- `/play` and `/ducky` in Claude Code and `!ducky` in Codex open the hub without spending tokens.
- `ducky setup claude|codex`, `ducky status`, `ducky open [--game <id>] [--here]`.
- The plugin moved from `claude-plugin/` to `plugin/` (bundles in `plugin/game/`), plus
  `plugin-codex/`; this repo is the `shellduck` marketplace (docs/install.md).

### Phase 1 audit fixes (2026-12-20)
Decisions behind these are in docs/DECISIONS.md ("Phase 1 audit decisions").

- **Found on a real Mac (first real install and window):**
  - `ducky` started through an npm bin link (`npm link`, a global install) took the link for its own
    location, so `ducky setup` found no marketplace and the classic games no `cli.js`. The entry
    script is now resolved through links.
  - `/play` or `ducky` from a session inside Ghostty opened the hub in a second Ghostty process
    with that process's restored tabs, because macOS `pgrep` leaves out its own ancestors and
    reported Ghostty as not running. The check now includes ancestors (`pgrep -a -x`), and the hub
    opens as a new window of the Ghostty you are in.
  - A jump to a session that started before the plugin was loaded did nothing but print
    directions, because its record names no terminal. The hub now reads the terminal from the
    process tree above the agent, and the jump lands on the session's tab.
- **No oversized frames:** a repaint larger than the frame budget (64 KB at 30 fps) is sent over
  two frames instead of one large one; in a 200×60 window the largest frame of a Cloud Hopper run
  went from 81.6 KB to 65.2 KB with the picture whole.
- **The hub always leaves:** closing the hub can no longer hang on a stalled disk or socket. The
  screen is restored first as before; the clean-up after it has 3 s, the log says what it waited
  for, and the process then ends even with a file operation still stuck.
- **Classic games on SIGTERM:** the last frame and the terminal restore are written in full when a
  classic game is stopped by repeated signals during a large frame.
- **No stray Enter in classic games:** a key release (the Enter that launched a classic game, let go
  a moment later) no longer reaches the game as a second key press; Block Drop no longer skips its
  title screen. The hub's log now records each change of the play quality rung.
- **Tic-Tac-Toe** names the agent you play against ("CODEX IS THINKING"), not always Claude.
- **Perf gate:** `c7-budget` records instructions, cycles and the share of time on performance
  cores next to CPU %, so two builds are compared on work done. By that measure play costs 9–17%
  fewer instructions than in Phase 0.

- **Safer play:** a stray `q` in a running game no longer ends the run without a save; a corrupt
  or outdated save is set aside instead of breaking that game; closing help over a running game
  leaves it paused in its pause menu; launching another game no longer silently drops one that
  cannot be saved.
- **Jumping:** `F3` jumps to the session that needs you most while a game runs (it pauses the game
  first; with nobody waiting it says so). `Esc` then `J` still works; a sidebar click jumps at once.
  The note about where the session is no longer covers the first sessions (it sits at the bottom of
  the sidebar and of the Sessions screen, and is shorter in a narrow sidebar), and Sessions offers
  no jump when there is nothing to jump to.
- **Sessions:** a session whose agent exited stays listed as *gone*, dimmed and last, for 10
  minutes (Sessions, sidebar and `ducky status`). Claude sessions without the mod are found while
  you play with the sidebar open, and the hub stops polling `claude agents` while its window is in
  the background. A classic game no longer swallows needs-you alerts: the bell rings.
- **Starting and pausing a game:** keys typed right after Enter reach the game instead of switching
  hub sections (`Enter`, `5` in Tic-Tac-Toe places a mark); `Ctrl+K` opens the command palette from
  the pause menu; the pause menu of `ducky play <game>` takes mouse clicks; with a game paused
  behind the hub the duck says so, and a finished run reads "run over", not "paused".
- **Honest placeholders:** no sound chip or `m` mute key until audio exists; the header shows the
  duck and its name only (levels and XP arrive with Phase 2); classic games launched from the hub
  drop the old claude-game header and the "Real Claude" opponent (the legacy CLI keeps it as a
  labelled opt-in); previews no longer show the bot's score as your record.
- **Picker:** the idle attract reel is back ("Attract mode after" in Settings); previews pause while
  a dialog is open; "Where I left" reopens the last section; search selects the best match.
- **Previews under load:** a demo that keeps going over its time budget is drawn at 8 frames a
  second first; only if that is still too slow does its title card replace it, and it plays again
  after 20 seconds (longer after each fallback in a row, 5 minutes at most). Larger previews get a
  proportionally larger budget, and `hub.log` says when either step happens. Preview output is
  limited to 4 KB a frame on average with a peak of 20 bytes per preview cell; to stay inside it a
  preview is drawn with 5 bits per colour channel (games in play keep all 8), which brought Cloud
  Hopper's largest preview (60×36) from about 4.8 KB a frame to 3.6 KB.
- **Slow terminals:** the hub's quality steps now lower the colour depth as well as the pixel mode,
  and only to modes the running game draws with; a frame skipped behind a busy terminal is painted
  100 ms later even when the terminal never answers.
- **Terminals:** `TERM=dumb` and other passive consoles get one plain line and exit 1 instead of a
  broken screen; Windows Terminal uses VT input (mouse, focus, paste), conhost keeps classic input
  unless `DUCKY_VT_INPUT=1`; a signal during start-up no longer leaves the screen garbled. Ending
  the hub (SIGTERM, SIGHUP, a closed window) while a classic game is on screen puts the terminal
  back every time; a classic game stopped by a signal exits with 128 plus the signal number.
- **CLI:** `ducky snake` and `ducky tic-tac-toe` run the engine versions; `--help` works for every
  command, the classic games' `settings`, `config` and `uninstall` included (it never runs them),
  and `ducky <game> --help` prints that game's usage; an unknown game is a usage error (exit 2)
  with a pointer to `ducky list`; `ducky status | head` no longer crashes; `ducky status` lists
  *gone* sessions with a hub running too.
- **Words:** the classic Tic-Tac-Toe calls the built-in opponent "Bot" (Claude only when you chose
  Real Claude); Merge Up's intro no longer borrows another game's name; logs mask the credential of
  an `Authorization` header whatever its length.
- **Windows:** Codex sessions get their agent's pid; Windows Terminal is found on standard installs.
- **Plugins and CI:** `npm run test:plugin` runs the kit tests in place and passes; the plugin
  projects are type-checked; CI tests Node 22.12.0 (the minimum), 24 and 26 on Linux, macOS and
  Windows, checks that the committed bundles match their sources, smoke-tests `status --json` and
  `open --json --from codex` with no windows, runs the built hub, `ducky play` and the plugin
  bundle in a pseudo-terminal, and runs every game's golden replays and a hub smoke under Bun. No
  Windows run has happened yet: the Windows paths rest on unit tests with fakes.
- **Docs and tools:** README covers Windows and Linux homes, hook paths and VT input;
  CONTRIBUTING describes adding an engine game and testing through the pty harness; the Phase 1
  gate measurements live in `scripts/gate/`; the harness fails a run that sends any escape byte to a
  `dumb` terminal (`--expect-no-escapes`), and has a `windows-terminal` profile (Windows Terminal as
  a program under WSL sees it; it is not a run on Windows); the budget measurement
  (`scripts/gate/c7-budget.mts`) exits 1 when a preview or a game breaks its frame rule.

## 0.2.0

### Claude Code plugin, ready to publish
- The **arcade** plugin is self-contained: it ships the games as one bundled file
  (`claude-plugin/game/cli.mjs`) and needs only Node.js 20+. Install it from a marketplace and play.
- The plugin follows each session itself (`session.state`): working, needs you, back to work, done.
  No `~/.claude/settings.json` hooks needed; `claude-game setup` moves existing ones into the plugin.
- `/play settings`, plus plugin options for the Play button and the DONE! alerts.

### Many Claude terminals
- One shared game for all your Claude terminals outside tmux, one split per tmux window. Prompts
  sent at the same moment open exactly one window (atomic launch claim + instance registry).
- Every session's finish gets its own alert; several at once are listed together; answering
  Claude in its own terminal clears the alert in the game.
- Closing the auto-opened game while Claude works snoozes auto-open (`snoozeMinutes`, default 10).
- One desktop notification per event however many games are open; scores and XP are saved safely
  when two games finish together.
- `claude -p` / Agent SDK runs are ignored; a Claude terminal closed without exiting is noticed.

### Look and feel
- Settings screen (`s` in the lobby, `claude-game settings`).
- Smooth diagonal transitions between the lobby, settings and games, in each game's color.
- Every game restyled: richer boards, lighting, particles, title and result screens.
- Fixed symbols that some fonts draw two cells wide overlapping text (scores, icons).
- Fast key bursts (key repeat) no longer act on a stale selection.

## 0.1.0

- First version: 13 games, hooks, tmux auto-split, Real Claude opponents, free play, /play.
