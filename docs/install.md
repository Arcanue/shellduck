# Installing Sudocade from this repo

This repo is its own plugin marketplace, `sudocade` (`.claude-plugin/marketplace.json`), with two
plugins:

| Plugin | For | What it adds |
|---|---|---|
| `sudocade` (`plugin/`) | Claude Code | `/play` and `/sudocade` (open the hub, no tokens), session status for the hub, "needs you" notifications. In Codex it only documents `!sudocade`. |
| `sudocade-codex` (`plugin-codex/`) | Codex | Seven small hooks that tell the hub when a Codex session works, finishes or waits for you. |

The `sudocade` plugin carries its own copy of Sudocade (`plugin/game/sudocade.mjs`, plus `plugin/game/cli.mjs`
for the classic games), so it needs nothing but Node.js 22.12 or later. `!sudocade` in Codex and
`sudocade` in a shell need the `sudocade` command on your PATH (step 1).

The short way is npm: `npm install -g sudocade`, then `sudocade setup claude` and `sudocade setup codex`. This
page does the same from a clone, step by step. Replace `/path/to/sudocade` below with where you cloned
this repo.

Sudocade keeps its own files (the "Sudocade home") here; `SUDOCADE_HOME` overrides it on every system:

| System | Sudocade home |
|---|---|
| macOS | `~/.sudocade` |
| Linux | `${XDG_STATE_HOME:-~/.local/state}/sudocade` |
| Windows | `%LOCALAPPDATA%\sudocade` |

Below, `<sudocade home>` means that folder.

**Coming from Shellduck?** The first start of Sudocade copies your duck, saves, coins, trophies and
settings from the old folder (the same places with `ducky` instead of `sudocade`) to the new one. It
only reads the old folder, which stays as a backup; delete it when you no longer want it. If the copy
fails, Sudocade says so and does not start, so you never find an empty pond. `DUCKY_HOME`, when you
have it set, still names the folder, and nothing is copied then.

## 1. Build, and put `sudocade` on your PATH

```sh
cd /path/to/sudocade
npm ci --ignore-scripts
npm run build        # dist/ (the sudocade command) and plugin/game/ (the plugin's bundled copy)
npm link             # puts sudocade on your PATH, pointing at this checkout
sudocade --version   # 0.3.0-alpha.0
```

`npm run build` must run before the plugins are used: `plugin/game/sudocade.mjs` is a build output.
Claude Code (2.1.353) reads a plugin from a local marketplace in place, so after pulling changes a
rebuild and `/reload-plugins` are enough. Codex installs a copy of each plugin in its cache
(`$CODEX_HOME/plugins/cache/`), so it needs the plugin added again (see "Updating and removing").

Instead of `npm link`, `sudocade setup claude --add-to-path` puts a small shim in `<sudocade home>/bin`
and appends one marked line to your shell rc file. On Windows it writes `sudocade.cmd` (and `sudocade` for
Git Bash) there and puts that folder first in your user PATH; open a new terminal afterwards.

## 2. Claude Code

Either let Sudocade do it (it also removes what older installs left: the plugin under its names from
before, `ducky@shellduck` and `ducky@ducky-games`, and a claude-game install, keeping a backup of any
settings hooks it removes; `--keep-legacy` leaves them alone):

```sh
sudocade setup claude            # add --dry-run to see the commands first
```

or by hand:

```sh
claude plugin marketplace add /path/to/sudocade
claude plugin install sudocade@sudocade          # user scope: every project
```

Then, in a Claude Code session that was already running, type `/reload-plugins` (new sessions pick
the plugin up by themselves). Type `/play` (or `/sudocade`): the hub opens in its own window, or comes
to the front if it is already open. `/play snake` opens it on a game. Nothing is sent to the model.

Optional, advanced: to make `/play` run a different sudocade than the bundled copy, set
`SUDOCADE_COMMAND` to a command that runs it (for example `sudocade`, or
`node /path/to/sudocade/dist/main.js`), either in the shell that starts Claude Code or in the
`env` block of Claude Code's `settings.json`:

```json
{ "env": { "SUDOCADE_COMMAND": "node /path/to/sudocade/dist/main.js" } }
```

The plugin reads it when a session starts. The plugin has no `/plugin configure` options.

When mods are off (an organization policy, or a Claude Code without them), `/play` is not there:
the plugin's settings hooks still report the session to the hub, and you open the hub from a shell
with `sudocade`, or with `!sudocade` at the Claude Code prompt.

## 3. Codex

```sh
sudocade setup codex             # adds the marketplace, installs (or updates) sudocade-codex, removes ducky-codex
```

or by hand:

```sh
codex plugin marketplace add /path/to/sudocade
codex plugin add sudocade-codex@sudocade         # the status hooks
codex plugin add sudocade@sudocade               # optional: documents !sudocade inside Codex
```

Then start Codex, type `/hooks`, and trust the seven Sudocade hooks: Codex runs a plugin's hooks
only after you review them, and asks again whenever a hook script changes. **Re-trust them in
`/hooks` after every sudocade-codex update.** Each hook runs `sh <plugin>/bin/sudocade-report codex <event>`
(on Windows `<plugin>\bin\sudocade-report.cmd`, which starts the Node writer `sudocade-report.mjs`), which
writes one small file to `<sudocade home>/inbox/` and never blocks Codex or decides anything.

Type `!sudocade` at the Codex prompt to open the hub. Codex runs it as a shell command without asking
the model; the one line it prints is added to your next turn.

## 4. Check it

```sh
sudocade status                  # the hub (running or not) and every session it knows about
sudocade                         # opens the hub (its own window), or focuses it
sudocade open --here             # focuses a running hub, else runs the hub in this terminal
sudocade doctor                  # what this terminal supports
```

`claude plugin list` and `codex plugin list` show the plugins as installed and enabled.

## Terminals on macOS

Nothing here is required. `sudocade doctor terminal` shows which line applies to you.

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
| Zed, JetBrains IDEs, Tabby, Hyper | in Sudocade: Settings › Window | these cannot open a window for the hub, so it opens in another terminal: pick which | no |

Good to know:

- **The Automation prompt.** Ghostty, iTerm2 and Terminal.app are asked with AppleScript. When the
  session runs in another app (an editor, say), macOS asks once whether that app may control the
  terminal. If you refuse, Sudocade tries the next terminal, and a jump raises the app instead. System
  Settings › Privacy & Security › Automation changes the answer.
- **Warp.** Warp opens a window with a command only from a tab config, so Sudocade writes
  `~/.warp/tab_configs/sudocade.toml` when `/play` runs there. It shows up in Warp's menu of tab
  configs, and you can delete it: the next `/play` writes it again.
- **Window size.** The hub asks for 160×48 cells, or less on a small screen. Warp and Rio have no way to
  ask, and Ghostty has none for a window of the running copy: they open at their own size.
- **Sessions started before an update** keep the variables their hook wrote then. A Warp session needs a
  new report before a jump finds its tab; until then the jump raises Warp.

## Updating and removing

```sh
git pull && npm run build
# Claude Code reads the local marketplace in place: /reload-plugins in running sessions.
claude plugin marketplace update sudocade && claude plugin update sudocade@sudocade   # a Git marketplace
# Codex keeps a copy; `codex plugin marketplace upgrade` does not refresh a local marketplace:
sudocade setup codex                    # re-adds sudocade-codex when your copy differs
codex plugin add sudocade-codex@sudocade   # the same by hand
# then trust the hooks again in Codex's /hooks

claude plugin uninstall sudocade@sudocade && claude plugin marketplace remove sudocade
codex plugin remove sudocade-codex@sudocade && codex plugin remove sudocade@sudocade && codex plugin marketplace remove sudocade
npm unlink -g sudocade
```

Sudocade keeps its own files in the Sudocade home (the table at the top). Delete that folder to forget
scores, saves and settings.

## Verified

These checks were made while Sudocade was still called Shellduck; names are the ones of today.

These were checked against this repo with a temporary HOME, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`
(so no real agent configuration was touched), Claude Code 2.1.353 and codex-cli 0.175.0:

- `claude plugin validate .` and `claude plugin validate plugin` pass.
- `claude plugin marketplace add <repo>` then `claude plugin install sudocade@sudocade`: installed and
  enabled, read in place from the clone (`game/sudocade.mjs`, `game/cli.mjs` and
  `libexec/sudocade-report` with their executable bits).
- `codex plugin marketplace add <repo>` then `codex plugin add sudocade@sudocade` and
  `codex plugin add sudocade-codex@sudocade`: both installed and enabled; the cached
  `bin/sudocade-report` writes an inbox event, and the cached `game/sudocade.mjs --version` and `status`
  run.

Then on a real Mac (2026-12-20, Ghostty 1.4.0, Claude Code 2.1.353, codex-cli 0.179.0), with the
real `~/.claude`, `~/.codex` and `~/.sudocade`:

- `npm link`, `sudocade setup claude` and `sudocade setup codex` as written above: `sudocade@sudocade`
  installed and enabled in Claude Code, `sudocade-codex` installed in Codex.
- `sudocade open` from a Claude Code session opened the hub as a new window of the running Ghostty in
  under a second; a second `sudocade open` (and `--from claude`, as `/play` sends) focused it.

Still to be tried by hand in a real session: typing `/play` in Claude Code, the `/hooks` trust step
and the hook events inside Codex, and `!sudocade` from Codex.
