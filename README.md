# Shellduck

**Terminal games for the minutes your coding agent is busy, and a hub that tells you the moment
a Claude Code or Codex session is done or needs you.**

Shellduck opens in its own terminal window. Pick a game, play it beside a small list of your
sessions, and when an agent finishes or asks for permission the list lights up and says which one.
One key (or a click) takes you to that agent's window. The game pauses while you are away and is right
where you left it when you come back.

![Home: a row of game shelves over a pond](docs/images/home.png)

Status: **0.3.0 alpha**, on macOS and Windows 11. See [Platforms](#platforms) for the rest.

## Install

You need Node.js 22.12 or later.

**Only `/play` in Claude Code?** The plugin carries the whole game:

```sh
claude plugin marketplace add Arcanue/shellduck
claude plugin install ducky@shellduck
```

**The `ducky` command as well**, from npm:

```sh
npm install -g shellduck      # puts `ducky` (and `shellduck`) on your PATH
ducky setup claude            # Claude Code: adds the shellduck marketplace, installs ducky@shellduck
ducky setup codex             # Codex: installs ducky-codex@shellduck (then trust its hooks in /hooks)
```

[docs/install.md](docs/install.md) has the same steps by hand (`claude plugin …`, `codex plugin …`),
from a clone of this repo too, how to update and remove, and what each plugin contains.

## Open it

| From | How |
|---|---|
| Claude Code | `/play` (or `/ducky`), `/play snake` to start on a game. No tokens: nothing goes to the model. |
| Codex | `!ducky` at the prompt (a shell command; Codex adds its one-line output to your next turn). |
| A shell | `ducky` opens the hub in its own window, or brings it to the front. `ducky open --here` focuses a running hub, else runs the hub in this terminal. |

There is only ever one hub. Opening it again focuses the window that is already there (and a game
you paused stays paused, one key from where you were).

## The hub

It works like a handheld console: arrows choose, `Enter` opens, `Esc` goes back, and the tabs on top
show where you are (`Tab` or `1`-`7`). The first time, an egg
is waiting. Hatch it, name your duck, pick a look, and you are home.

- **Home** is a row of shelves: Continue (games you left), Favorites, Party, Arcade, Action, Board and
  Puzzle. Open one, choose a game, and its page plays a live demo behind the Play button.
- **Every game** has its own page, with trophies to unlock, how to play it, and your best score.
  Games for two also let you choose the opponent, who sits across the table from your duck. `/` opens a
  quick chat: emotes and a few phrases, for a bot or a friend.
- **Sessions**: every Claude Code and Codex session Shellduck knows about, the one that needs you first.
  `Enter` jumps to its terminal window.
- **Friends**: play someone on the same Wi-Fi, each on your own screen: Chess, Tic-Tac-Toe, Four in a
  Row, Rock Paper Scissors, Hangman, Bread Lobbers, Splat Standoff, Quack Bluff and Pond Push. One of
  you hosts, the other types the short code. It is off until you turn it on, and the connection is
  encrypted. Leaving during a match gives it up; a connection that breaks counts for nobody.
- **My Duck** and **Trophies**: your duck grows as you play, and everything you unlocked is here. Playing
  also brings coins, for the hats, scarves and other things in the duck's shop.
- **Rivals**: play Claude or Codex instead of the built-in bot. Each move is a small request through your
  own sign-in, so it uses your plan's tokens; the hub says so before a match and counts them after it.
  Your opponent talks while you play, the bot too; Settings, Playing turns that off.
- **Settings**: look, sound, alerts, playing, friends, window.

![A game's page with its demo](docs/images/game.png)

![Chess against the bot: both sides at the table, with something to say](docs/images/chess.png)

![The duck's shop: it tries on what is lit](docs/images/shop.png)

## Sessions

The `ducky` plugin reports each Claude Code session; `ducky-codex` does the same for Codex through
seven small hooks. Each session shows as **working** ●, **done** ◆, **needs you** ▲ (a permission
prompt or a question), **error** × or **idle** ○. When an agent exits its session shows as
**gone**, dimmed and last, for 10 minutes, then disappears.

While you play, the sessions sit in a column beside the game, or in a narrow strip when none is running.
`F2` changes it: strip, column, hidden. When a session needs you the hub shows a toast (Settings › Alerts sets how loud:
off, a badge, a toast, or *loud*, a toast that stays plus the bell). With *loud* and "Desktop
notification when the hub is in the background" on, an unfocused hub asks its terminal for a
desktop notice (OSC 99, 777 or 9, in terminals that show them). Where the terminal shows none, Windows
shows it instead, or `notify-send` on Linux; anywhere else it is a bell. `F3`, or `Esc` then `J`, jumps to the session that needs you most;
clicking a session in the sidebar jumps at once. Jumping pauses the game first.

Jumping raises the agent's terminal window. Where the terminal or desktop can be asked (Ghostty,
iTerm2, Terminal.app, Warp and kitty on macOS; kitty, Ghostty, Hyprland, Sway and niri on Linux) it
focuses the exact window or tab; otherwise it raises the app and tells you which window to pick.
[Terminals on macOS](#terminals-on-macos) and [Terminals on Linux](#terminals-on-linux) list what each
one can do.

`ducky status` (or `ducky status --json`) prints the same list in any terminal.

## Platforms

Shellduck is built and tested on macOS. On Windows it has been checked on one Windows 11 machine
with Windows Terminal 1.25. On Linux it has been checked on one Hyprland desktop with foot, and with
about forty other terminals and editors run in containers ([Terminals on Linux](#terminals-on-linux)). It runs in any
terminal with colour and a full screen
(`TERM=dumb` consoles, such as an editor's shell buffer, get one line saying so and nothing else).
Everything Shellduck writes lives in one private folder, its *home* (`DUCKY_HOME`, an absolute path,
overrides it):

| | Home | Codex hook writer | Jump to the exact window or tab |
|---|---|---|---|
| macOS | `~/.ducky` | `sh <plugin>/bin/ducky-report` | Ghostty, iTerm2, Terminal.app, Warp, kitty (table below) |
| Linux | `$XDG_STATE_HOME/ducky`, or `~/.local/state/ducky` | `sh <plugin>/bin/ducky-report` | kitty, Ghostty, WezTerm; Hyprland, Sway and niri windows (table below) |
| Windows | `%LOCALAPPDATA%\ducky` | `<plugin>\bin\ducky-report.cmd` (runs `ducky-report.mjs` with Node) | Windows Terminal: the exact window and tab; other terminals: the window or app |

The Claude Code plugin needs nothing per platform. On Windows the hub talks over a named pipe instead
of a socket. Keyboard input: in Windows Terminal (`WT_SESSION` is set) Shellduck reads keys as VT
sequences, which gives it the full key set and the mouse; in the old console host (conhost) it uses
the classic console input unless you set `DUCKY_VT_INPUT=1`. `DUCKY_VT_INPUT=0` turns VT input off
anywhere. `ducky doctor` shows which one is in use.

### Terminals on macOS

| Terminal | `/play` opens the hub in | A jump reaches | Key releases | 24-bit colour | Mouse | Tested on a real install |
|---|---|---|---|---|---|---|
| Ghostty | its own window | the exact window and tab | yes | yes | yes | yes (1.4.0) |
| iTerm2 | its own window | the exact window and tab | yes | yes | yes | the hub and games (3.7.10) |
| kitty | its own window | the exact window with remote control on, else the app | yes | yes | yes | the hub and games (0.51.1) |
| Warp | its own window | the exact tab | yes | yes | yes | no |
| Terminal.app | its own window | the tab | no | macOS 26 and later | yes | yes (2.15) |
| Alacritty | its own window | the app | yes | yes | yes | no |
| Rio | its own window | the app | yes | yes | yes | no |
| WezTerm | its own window | the app | with `enable_kitty_keyboard = true` | yes | yes | the hub and games (20240203) |
| VS Code | another terminal | the app | yes | yes | yes | no |
| Cursor, Windsurf and other VS Code editors | another terminal | the app | depends on the version | yes | yes | no |
| Zed, JetBrains IDEs, Tabby, Hyper | another terminal | the app | no | yes | yes | no |

"No" means the row comes from that terminal's documentation or source code and from tests that imitate
it, not from running it. *The hub and games* were run there; a jump to a session was not. *The app* means Shellduck brings the app forward and tells you what to look for.
Without key releases, games guess how long a key is held from its repeats; every game still plays.
*Another terminal* is the first of Ghostty, iTerm2, kitty, Alacritty, WezTerm and Rio that is running,
then one that is installed, then Terminal.app. Settings › Window picks one yourself.

`ducky doctor` names the terminal you are in, says what works there, and gives the one setting that
would improve it. [docs/install.md](docs/install.md#terminals-on-macos) lists those settings.

### Terminals on Linux

`/play` opens the hub in a new window of the terminal you typed it in. A jump raises the window the session
runs in.

| Terminal | Key releases | 24-bit colour | Desktop notice | Tested on a real install |
|---|---|---|---|---|
| foot | yes | yes | its own | yes (1.28, on Hyprland) |
| kitty | yes | yes | its own | in a container (0.51.1, 0.41.1) |
| Ghostty | yes | yes | its own | in a container (1.4.0) |
| Alacritty | yes | yes | `notify-send` | in a container (0.17, 0.15.1) |
| Konsole | 26.12 yes, 25.04 no | yes | its own | in a container (26.12, 25.04) |
| Rio, Contour | yes | yes | its own | in a container (0.5.32; 0.8.0) |
| WezTerm | with `enable_kitty_keyboard = true` | yes | its own | in a container (a build of 2026-07) |
| GNOME Terminal, GNOME Console | no | yes | `notify-send` | in a container (3.60, 3.56; 51, 48) |
| Xfce Terminal, MATE Terminal, Tilix, Terminator, LXTerminal | no | yes | `notify-send` | in a container |
| COSMIC Terminal, QTerminal, Deepin Terminal | no | yes | `notify-send` | in a container |
| xterm, urxvt, st | no | yes | `notify-send` | in a container |
| Terminology | no | 256 colours | `notify-send` | in a container (1.14) |
| Ptyxis | no | yes | `notify-send` | in a container (50.1) |
| VS Code, Code - OSS, VSCodium, Cursor, Windsurf (now Devin) | yes | yes | `notify-send` | in a container ¹ |
| Warp | yes | yes | `notify-send` | in a container (2026-12) ¹ |
| Zed, Tabby, Wave, Hyper | no | yes | `notify-send` | in a container ¹ ² |
| Guake, Yakuake, Tilda, Sakura, Black Box, elementary Terminal, cool-retro-term, Zutty, Termit | no | yes | `notify-send` | in a container ¹ |
| PuTTY's pterm, xiterm+thai | no | 16 colours | `notify-send` | in a container ¹ |
| JetBrains IDEs | no | yes | `notify-send` | no |

*In a container* means the real program, opened, focused and jumped to without a person at the keyboard: on a bare
X11 desktop (openbox) and, where it runs on Wayland, on Sway; many also on KDE Plasma, GNOME and niri.

¹ These cannot open a window for the hub, so it opens in your default terminal, or another one that is
installed. In an editor a jump raises the editor's window; the terminal panel in it is yours to find.
² How the games look in Hyper 3.4.1 is not known: it did not draw in the container.

A terminal that is not in this table works too when it has colour and a full screen: a jump raises the window
of whatever program the session runs in.

What a jump can do depends on the desktop: Hyprland, Sway, niri and every X11 desktop with `xdotool` or
`wmctrl` work as they are; KDE Plasma on Wayland needs `kdotool`, and GNOME on Wayland the *Window Calls*
extension. Without them Shellduck tells you where to look. Hyprland was tried on a real desktop; Sway, niri, X11,
KDE Plasma (KWin 6.8) and GNOME (Shell 51) in containers. [docs/install.md](docs/install.md#terminals-on-linux) has
the details.

## Keys

| Where | Keys |
|---|---|
| Everywhere in the hub | arrows choose · `Enter` open · `Esc` back · `Tab` or `1`-`7` the tabs on top · `/` or `Ctrl+K` search games, screens and sessions · `J` jump to the session that needs you · `G` back to the paused game · `m` sound on or off · `?` all keys of this screen · `q` quit |
| A shelf or a game | `f` favorite · `r` surprise me |
| Sessions | `Enter` jump · `x` hide · `u` show the hidden ones |
| In a game | `Esc` pause menu · `F1` keys · `F2` sessions beside the game · `F3` jump to the session that needs you (pauses first) · `/` quick chat, in a game with an opponent |

The mouse works too: click to choose, click again or double-click to open, wheel to move, right-click to
go back. `Home`, `End` and the page keys work in every list.

## Other commands

```
ducky list [--json]       every game: id, title and what it is
ducky <game>              play one game in this terminal, without the hub
ducky play <game>         the same (ducky snake, ducky play chess)
ducky random              a random game from the list
ducky status [--json]     your agent sessions and the hub, at a glance
ducky achievements [game] what you have unlocked, in all or in one game (--json too)
ducky doctor              what this terminal supports (--bench: how fast it draws)
ducky term-reset          fix a terminal left garbled by a killed game
ducky <command> --help    the options of one command
```

A game played this way has no sessions view: its `F2` panel says *Sessions show in the hub: run
`ducky`*.

From the 0.2 install, `ducky settings` and `ducky config [key] [value]` still work. `ducky desktop` and
`ducky launcher` are retired: `ducky` (or `ducky open`) opens Shellduck in its own window, and
`ducky desktop remove` removes an entry an old install made. `ducky uninstall` removes the old 0.2
hooks, `/play` plugin and launcher entry; the Shellduck plugins stay.

## Development

```sh
npm run dev -- hub      # the hub from source (tsx)
npm test                # vitest, including pty scenarios of the whole hub (needs python3)
npm run typecheck       # the app, the engine (stricter), the plugin and its tests
npm run build           # dist/ (the CLI) and plugin/game/ (the plugin's bundled copy)
npm run test:plugin     # the Claude Code mod: bundle check, kit tests, manifests (needs the claude CLI)
npm run harness -- --keys "wait 2s" -- node --import tsx src/main.ts hub   # drive it in a fake terminal
```

Never run the TUI on a terminal you care about while hacking on the renderer: use the harness
(scripts/harness/README.md). See [CONTRIBUTING.md](CONTRIBUTING.md) to add a game, and
[docs/architecture/hub.md](docs/architecture/hub.md) for how the hub fits together.

## License

MIT. The open-source packages bundled into the plugin keep their own licenses:
[plugin/THIRD-PARTY-LICENSES.md](plugin/THIRD-PARTY-LICENSES.md).
