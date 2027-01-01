# Sudocade for Claude Code (`sudocade`)

Type `/play` (or `/sudocade`) in Claude Code to open the [Sudocade](../README.md) hub in its own
window. Nothing is sent to the model, so it uses no tokens. The hub also lists your Claude Code
sessions and shows which are working, done or waiting for you.

## Install

```sh
sudocade setup claude
```

This adds the `sudocade` marketplace, installs `sudocade@sudocade`, and removes older installs: the
plugin from when Sudocade was called Shellduck (`ducky`), and claude-game (the `arcade` plugin and its
settings hooks; your `settings.json` is backed up first). To do it by hand:

```sh
claude plugin marketplace add <path-or-repo-of-sudocade>
claude plugin install sudocade@sudocade
```

Sessions that are already running pick the plugin up after `/reload-plugins` or a restart.

## What it does

- **`/play [game]`**: starts `sudocade open --from claude --session <id>` in the background and shows a
  short message while the hub window opens. `/play snake` opens a game directly. The command
  is immediate (it never waits for Claude) and terminal-only.
- **Session status**: for interactive sessions on your own machine, the mod writes
  `<sudocade home>/sessions/claude-<session id>.json` (atomically, readable only by you) when the
  session starts, works, needs permission or input, finishes, or ends. The file holds the state,
  the folder, Claude's process id and a fixed list of terminal variables that identify the window.
  Nothing else from your environment, and nothing from your prompts.
- **Jump back**: when you pick this session in the hub and the hub cannot raise its tab itself, it
  asks the mod to post a notification from this terminal; clicking it takes you to the tab.
- Sessions that Sudocade starts itself (`SUDOCADE_INTERNAL=1`, its AI opponents) are left alone.

The Sudocade home is `~/.sudocade` on macOS, `${XDG_STATE_HOME:-~/.local/state}/sudocade` on Linux and
`%LOCALAPPDATA%\sudocade` on Windows, or `$SUDOCADE_HOME` (`$DUCKY_HOME`, its old name, still counts when
that is not set).

## When mods are off

Where Claude Code runs no mods (turned off by a policy, or a version without them), the plugin's
settings hooks report status instead: each runs `libexec/sudocade-report`, which writes one small file
to `<sudocade home>/inbox/` and exits in about 10 ms. `/play` and `/sudocade` are not there then: open the
hub from a shell with `sudocade`, or type `!sudocade` at the Claude Code prompt (it needs `sudocade` on your
PATH: `npm link` in your sudocade clone). Jump-back notifications need the mod.

When the mod is running it tells those hooks to do nothing (`SUDOCADE_CLAUDE_MOD`), so a session is
never reported twice.

## Which sudocade runs

`/play` runs, in order of preference: the command in `SUDOCADE_COMMAND` (for example
`node /path/to/sudocade/dist/main.js`; set it in your shell or in the `env` block of Claude
Code's `settings.json`, read when a session starts), the copy bundled with the plugin
(`game/sudocade.mjs`), or `sudocade` on your PATH. Only Node.js is needed. The plugin has no
`/plugin configure` options.

## Layout

| Path | What |
| --- | --- |
| `.claude-plugin/plugin.json` | Claude Code manifest |
| `.codex-plugin/plugin.json` | Codex manifest (no hooks; Codex status comes from `sudocade-codex`) |
| `hooks/hooks.json` | the mod module and the fallback settings hooks |
| `hooks/register.js` | the mod, built from `src/` (do not edit) |
| `libexec/detach.mjs` | starts `sudocade open` so it outlives the command |
| `libexec/sudocade-report*` | the hook writers (POSIX sh, Node, Windows `.cmd`), same files as `plugin-codex/bin` |
| `src/` | the mod's TypeScript source |
| `tests/` | kit tests: the built mod inside Claude Code's own test kit (`claude plugin test plugin`) |
| `scripts/build-mod.mjs` | builds `hooks/register.js` from `src/` |
| `../tests/plugin/` | the vitest suite for both plugins (part of `npm test`) |

The npm package ships `.claude-plugin/plugin.json`, its icon, `.codex-plugin/`, `hooks/`,
`libexec/`, `game/` and this README; not `src/`, `tests/` or `scripts/`.

There is no top-level `bin/`: Claude Code would put it on the Bash tool's PATH.

## Development

```sh
node plugin/scripts/build-mod.mjs          # rebuild hooks/register.js after changing src/ or the hub contracts
node plugin/scripts/build-mod.mjs --check  # fail when hooks/register.js is stale (a test runs this)
npm run typecheck                          # includes tsc -p plugin and tsc -p tests/plugin
npx vitest run tests/plugin                # also part of npm test
npm run test:plugin                        # --check, claude plugin test plugin, claude plugin validate . and plugin
```

The mod may use only `$` (the Claude Code mod API): no Node, no DOM. `claude plugin validate` also
requires every call to be written `$.noun.method(...)`, so `session.start` builds a small `ModIo`
of closures over `$` and the rest of the code takes that instead (`src/api.ts`).
