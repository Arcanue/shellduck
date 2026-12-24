# Installing Shellduck from this repo

This repo is its own plugin marketplace, `shellduck` (`.claude-plugin/marketplace.json`), with two
plugins:

| Plugin | For | What it adds |
|---|---|---|
| `ducky` (`plugin/`) | Claude Code | `/play` and `/ducky` (open the hub, no tokens), session status for the hub, "needs you" notifications. In Codex it only documents `!ducky`. |
| `ducky-codex` (`plugin-codex/`) | Codex | Seven small hooks that tell the hub when a Codex session works, finishes or waits for you. |

The `ducky` plugin carries its own copy of Shellduck (`plugin/game/ducky.mjs`, plus `plugin/game/cli.mjs`
for the classic games), so it needs nothing but Node.js 22.12 or later. `!ducky` in Codex and
`ducky` in a shell need the `ducky` command on your PATH (step 1).

The short way is npm: `npm install -g shellduck`, then `ducky setup claude` and `ducky setup codex`. This
page does the same from a clone, step by step. Replace `/path/to/shellduck` below with where you cloned
this repo.

Shellduck keeps its own files (the "Shellduck home") here; `DUCKY_HOME` overrides it on every system:

| System | Shellduck home |
|---|---|
| macOS | `~/.ducky` |
| Linux | `${XDG_STATE_HOME:-~/.local/state}/ducky` |
| Windows | `%LOCALAPPDATA%\ducky` |

Below, `<ducky home>` means that folder.

## 1. Build, and put `ducky` on your PATH

```sh
cd /path/to/shellduck
npm ci --ignore-scripts
npm run build        # dist/ (the ducky command) and plugin/game/ (the plugin's bundled copy)
npm link             # puts ducky (and shellduck) on your PATH, pointing at this checkout
ducky --version      # 0.3.0-alpha.0
```

`npm run build` must run before the plugins are used: `plugin/game/ducky.mjs` is a build output.
Claude Code (2.1.353) reads a plugin from a local marketplace in place, so after pulling changes a
rebuild and `/reload-plugins` are enough. Codex installs a copy of each plugin in its cache
(`$CODEX_HOME/plugins/cache/`), so it needs the plugin added again (see "Updating and removing").

Instead of `npm link`, `ducky setup claude --add-to-path` puts a small shim in `<ducky home>/bin`
and appends one marked line to your shell rc file. On Windows it writes `ducky.cmd` (and `ducky` for
Git Bash) there and puts that folder first in your user PATH; open a new terminal afterwards.

## 2. Claude Code

Either let Shellduck do it (it also retires an old claude-game install, keeping a backup of any
settings hooks it removes):

```sh
ducky setup claude            # add --dry-run to see the commands first
```

or by hand:

```sh
claude plugin marketplace add /path/to/shellduck
claude plugin install ducky@shellduck          # user scope: every project
```

Then, in a Claude Code session that was already running, type `/reload-plugins` (new sessions pick
the plugin up by themselves). Type `/play` (or `/ducky`): the hub opens in its own window, or comes
to the front if it is already open. `/play snake` opens it on a game. Nothing is sent to the model.

Optional, advanced: to make `/play` run a different ducky than the bundled copy, set
`DUCKY_COMMAND` to a command that runs it (for example `ducky`, or
`node /path/to/shellduck/dist/main.js`), either in the shell that starts Claude Code or in the
`env` block of Claude Code's `settings.json`:

```json
{ "env": { "DUCKY_COMMAND": "node /path/to/shellduck/dist/main.js" } }
```

The plugin reads it when a session starts. The plugin has no `/plugin configure` options.

When mods are off (an organization policy, or a Claude Code without them), `/play` is not there:
the plugin's settings hooks still report the session to the hub, and you open the hub from a shell
with `ducky`, or with `!ducky` at the Claude Code prompt.

## 3. Codex

```sh
ducky setup codex             # adds the marketplace and installs (or updates) ducky-codex
```

or by hand:

```sh
codex plugin marketplace add /path/to/shellduck
codex plugin add ducky-codex@shellduck         # the status hooks
codex plugin add ducky@shellduck               # optional: documents !ducky inside Codex
```

Then start Codex, type `/hooks`, and trust the seven Shellduck hooks: Codex runs a plugin's hooks
only after you review them, and asks again whenever a hook script changes. **Re-trust them in
`/hooks` after every ducky-codex update.** Each hook runs `sh <plugin>/bin/ducky-report codex <event>`
(on Windows `<plugin>\bin\ducky-report.cmd`, which starts the Node writer `ducky-report.mjs`), which
writes one small file to `<ducky home>/inbox/` and never blocks Codex or decides anything.

Type `!ducky` at the Codex prompt to open the hub. Codex runs it as a shell command without asking
the model; the one line it prints is added to your next turn.

## 4. Check it

```sh
ducky status                  # the hub (running or not) and every session it knows about
ducky                         # opens the hub (its own window), or focuses it
ducky open --here             # focuses a running hub, else runs the hub in this terminal
ducky doctor                  # what this terminal supports
```

`claude plugin list` and `codex plugin list` show the plugins as installed and enabled.

## Terminals on macOS

Nothing here is required. `ducky doctor terminal` shows which line applies to you.

| Terminal | Worth setting | Why | Tested on a real install |
|---|---|---|---|
| Ghostty | version 1.4 or later | older versions cannot be asked for a tab by AppleScript: the hub opens in a second copy of Ghostty, and jumps raise the app | yes (1.4.0: open, focus, jump) |
| iTerm2 | Profiles › Keys › General › "Apps can change how keys are reported" on | key releases | 3.7.10: open, focus, play |
| kitty | `allow_remote_control socket-only` and `listen_on unix:/tmp/kitty` in `kitty.conf` | the hub opens in the kitty you use, and jumps reach the exact window; without them a second copy of kitty starts and jumps raise the app | 0.51.1: open, focus, play |
| WezTerm | `config.enable_kitty_keyboard = true` | key releases | 20240203: open, focus, play |
| Warp | Settings › Features › Terminal › Enable Mouse Reporting, if the mouse does nothing | mouse in the hub and in games | no |
| Alacritty, Rio | nothing | Rio always starts a second copy for the hub | no |
| Terminal.app | nothing | 24-bit colour needs macOS 26 or later; before that, dark blues and browns look grey | no |
| VS Code, Cursor, Windsurf | `"terminal.integrated.enableKittyKeyboardProtocol": true` (on by default in current VS Code) and `"terminal.integrated.minimumContrastRatio": 1` | key releases; text in its own colours | no |
| Zed, JetBrains IDEs, Tabby, Hyper | in Shellduck: Settings › Window | these cannot open a window for the hub, so it opens in another terminal: pick which | no |

Good to know:

- **The Automation prompt.** Ghostty, iTerm2 and Terminal.app are asked with AppleScript. When the
  session runs in another app (an editor, say), macOS asks once whether that app may control the
  terminal. If you refuse, Shellduck tries the next terminal, and a jump raises the app instead. System
  Settings › Privacy & Security › Automation changes the answer.
- **Warp.** Warp opens a window with a command only from a tab config, so Shellduck writes
  `~/.warp/tab_configs/shellduck.toml` when `/play` runs there. It shows up in Warp's menu of tab
  configs, and you can delete it: the next `/play` writes it again.
- **Window size.** The hub asks for 160×48 cells, or less on a small screen. Warp and Rio have no way to
  ask, and Ghostty has none for a window of the running copy: they open at their own size.
- **Sessions started before an update** keep the variables their hook wrote then. A Warp session needs a
  new report before a jump finds its tab; until then the jump raises Warp.

## Terminals on Linux

Nothing here is required either, and `ducky doctor terminal` shows which line applies to you.

| Where | Worth having | Why |
|---|---|---|
| Hyprland, Sway, niri | nothing | their own commands raise the right window |
| X11 (Xfce, MATE, LXQt, Cinnamon, i3, …) | `xdotool` (or `wmctrl`) | raising windows: the hub's on a second `/play`, a session's on a jump |
| KDE Plasma on Wayland | `kdotool` | the same |
| GNOME on Wayland | the *Window Calls* extension | the same |
| Any desktop | `notify-send` (package `libnotify` or `libnotify-bin`) | desktop notices for the terminals that show none of their own; without it the bell rings |
| kitty | `allow_remote_control socket-only` and `listen_on unix:/tmp/kitty` in `kitty.conf` | jumps reach the exact split and tab |
| WezTerm | `config.enable_kitty_keyboard = true` | key releases |
| A terminal without key releases | in Shellduck: Settings › Window | open the hub in foot, kitty, Ghostty or Alacritty: holding a key then works exactly |

Good to know:

- **Which terminal it is.** Many Linux terminals say nothing about themselves, and some repeat what another one
  said (COSMIC Terminal sets Alacritty's variable). So Shellduck goes by the program your shell runs in,
  not by `$TERM`: changing `$TERM` in the terminal's settings does not matter.
- **Which terminal the hub opens in.** The one `/play` was typed in. If that one cannot open a window (an
  editor, Guake, Yakuake), your default one (`xdg-terminal-exec`, `$TERMINAL`), then any that is installed. One
  that ends with an error at once (Warp runs no command for others) is passed over. Settings › Window picks one
  yourself.
- **Window size.** The hub asks for 120×36 cells. GNOME Console, Contour, Rio, COSMIC Terminal and Deepin
  Terminal have no way to ask and open at their own size, Konsole before version 26 and QTerminal come close, and
  a tiling desktop decides by itself.
- **Several windows of one terminal.** Where one process owns them all (foot's server, GNOME Terminal, WezTerm),
  a jump finds the right one by its title. When two look the same, Shellduck says so instead of guessing.
- **Drop-down terminals** (Guake, Yakuake, Tilda). A jump raises the window while it is shown. When it is hidden,
  Shellduck says which terminal the session is in, and you show it with its key.
- **tmux** works as on macOS: the jump selects the pane, then raises the terminal it is shown in.

## Updating and removing

```sh
git pull && npm run build
# Claude Code reads the local marketplace in place: /reload-plugins in running sessions.
claude plugin marketplace update shellduck && claude plugin update ducky@shellduck   # a Git marketplace
# Codex keeps a copy; `codex plugin marketplace upgrade` does not refresh a local marketplace:
ducky setup codex                    # re-adds ducky-codex when your copy differs
codex plugin add ducky-codex@shellduck   # the same by hand
# then trust the hooks again in Codex's /hooks

claude plugin uninstall ducky@shellduck && claude plugin marketplace remove shellduck
codex plugin remove ducky-codex@shellduck && codex plugin remove ducky@shellduck && codex plugin marketplace remove shellduck
npm unlink -g shellduck
```

Shellduck keeps its own files in the Shellduck home (the table at the top). Delete that folder to forget
scores, saves and settings.

## Verified

These were checked against this repo with a temporary HOME, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`
(so no real agent configuration was touched), Claude Code 2.1.353 and codex-cli 0.175.0:

- `claude plugin validate .` and `claude plugin validate plugin` pass.
- `claude plugin marketplace add <repo>` then `claude plugin install ducky@shellduck`: installed and
  enabled, read in place from the clone (`game/ducky.mjs`, `game/cli.mjs` and
  `libexec/ducky-report` with their executable bits).
- `codex plugin marketplace add <repo>` then `codex plugin add ducky@shellduck` and
  `codex plugin add ducky-codex@shellduck`: both installed and enabled; the cached
  `bin/ducky-report` writes an inbox event, and the cached `game/ducky.mjs --version` and `status`
  run.

Then on a real Mac (2026-12-20, Ghostty 1.4.0, Claude Code 2.1.353, codex-cli 0.179.0), with the
real `~/.claude`, `~/.codex` and `~/.ducky`:

- `npm link`, `ducky setup claude` and `ducky setup codex` as written above: `ducky@shellduck`
  installed and enabled in Claude Code, `ducky-codex` installed in Codex.
- `ducky open` from a Claude Code session opened the hub as a new window of the running Ghostty in
  under a second; a second `ducky open` (and `--from claude`, as `/play` sends) focused it.

And on a real Linux desktop (2026-12-24, Hyprland 0.57.2, foot 1.28.0, Node 26.13.1), with a temporary Shellduck
home: `ducky open` from a Claude Code session opened the hub as its own foot window, a second one focused it from
another window, a jump went back to the session's window, and the detached way `/play` uses found the same
foot. The other terminals of the README's table went through the same steps in containers.

Still to be tried by hand in a real session: typing `/play` in Claude Code, the `/hooks` trust step
and the hook events inside Codex, and `!ducky` from Codex.
