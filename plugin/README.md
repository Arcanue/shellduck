# Ducky Games for Claude Code (`ducky`)

Type `/play` (or `/ducky`) in Claude Code to open the [Ducky Games](../README.md) hub in its own
window. Nothing is sent to the model, so it uses no tokens. The hub also lists your Claude Code
sessions and shows which are working, done or waiting for you.

## Install

```sh
ducky setup claude
```

This adds the `ducky-games` marketplace, installs `ducky@ducky-games`, and removes an old
claude-game install (the `arcade` plugin and its settings hooks; your `settings.json` is backed up
first). To do it by hand:

```sh
claude plugin marketplace add <path-or-repo-of-ducky-games>
claude plugin install ducky@ducky-games
```

Sessions that are already running pick the plugin up after `/reload-plugins` or a restart.

## What it does

- **`/play [game]`**: starts `ducky open --from claude --session <id>` in the background and shows a
  short message while the hub window opens. `/play snake` opens a game directly. The command
  is immediate (it never waits for Claude) and terminal-only.
- **Session status**: for interactive sessions on your own machine, the mod writes
  `<ducky home>/sessions/claude-<session id>.json` (atomically, readable only by you) when the
  session starts, works, needs permission or input, finishes, or ends. The file holds the state,
  the folder, Claude's process id and a fixed list of terminal variables that identify the window.
  Nothing else from your environment, and nothing from your prompts.
- **Jump back**: when you pick this session in the hub and the hub cannot raise its tab itself, it
  asks the mod to post a notification from this terminal; clicking it takes you to the tab.
- Sessions that Ducky starts itself (`DUCKY_INTERNAL=1`, its AI opponents) are left alone.

The Ducky home is `~/.ducky` on macOS, `${XDG_STATE_HOME:-~/.local/state}/ducky` on Linux and
`%LOCALAPPDATA%\ducky` on Windows, or `$DUCKY_HOME`.

## When mods are off

Where Claude Code runs no mods (turned off by a policy, or a version without them), the plugin's
settings hooks report status instead: each runs `libexec/ducky-report`, which writes one small file
to `<ducky home>/inbox/` and exits in about 10 ms. `/play` and `/ducky` are not there then: open the
hub from a shell with `ducky`, or type `!ducky` at the Claude Code prompt (it needs `ducky` on your
PATH: `npm link` in your ducky-games clone). Jump-back notifications need the mod.

When the mod is running it tells those hooks to do nothing (`DUCKY_CLAUDE_MOD`), so a session is
never reported twice.

## Which ducky runs

`/play` runs, in order of preference: the command in `DUCKY_COMMAND` (for example
`node /path/to/ducky-games/dist/main.js`; set it in your shell or in the `env` block of Claude
Code's `settings.json`, read when a session starts), the copy bundled with the plugin
(`game/ducky.mjs`), or `ducky` on your PATH. Only Node.js is needed. The plugin has no
`/plugin configure` options.

## Layout

| Path | What |
| --- | --- |
| `.claude-plugin/plugin.json` | Claude Code manifest |
| `.codex-plugin/plugin.json` | Codex manifest (no hooks; Codex status comes from `ducky-codex`) |
| `hooks/hooks.json` | the mod module and the fallback settings hooks |
| `hooks/register.js` | the mod, built from `src/` (do not edit) |
| `libexec/detach.mjs` | starts `ducky open` so it outlives the command |
| `libexec/ducky-report*` | the hook writers (POSIX sh, Node, Windows `.cmd`), same files as `plugin-codex/bin` |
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
