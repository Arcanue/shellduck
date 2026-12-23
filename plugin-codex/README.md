# Ducky Games for Codex (`ducky-codex`)

Small Codex hooks that tell the [Ducky Games](../README.md) hub what each Codex session is doing:
working, done, or waiting for your permission. The hub uses this to show a session list and to
take you back to a session that needs you.

## Install

```sh
ducky setup codex
```

This adds the `ducky-games` marketplace and installs `ducky-codex@ducky-games`. Then open Codex,
run `/hooks`, and trust the Ducky Games hooks. Codex runs plugin hooks only after you review and
trust them, and asks again whenever a hook script changes.

To do the same by hand:

```sh
codex plugin marketplace add <path-or-repo-of-ducky-games>
codex plugin add ducky-codex@ducky-games
```

### Updating

Codex installs a copy of this plugin (under `$CODEX_HOME/plugins/cache/`), and
`codex plugin marketplace upgrade` does not refresh a marketplace that is a local folder. After
pulling a new version, run `ducky setup codex` again (it re-adds the plugin only when your copy
differs) or `codex plugin add ducky-codex@ducky-games`. **After every ducky-codex update, trust
its hooks again in `/hooks`**: Codex keeps your trust per version of the hooks.

### Not for Claude Code

This plugin is for Codex. Claude Code reads none of its hooks: installed there
(`/plugin install ducky-codex@ducky-games`) it only adds `bin/ducky-report` to the Bash tool's
PATH. Claude Code users need only the `ducky` plugin.

## Open the hub from Codex

Type `!ducky` at the Codex prompt. Codex runs `ducky` as a shell command without asking the model;
the only cost is the one fixed line `ducky` prints, which Codex adds to your next turn. `ducky`
reads `CODEX_THREAD_ID` to know which session asked. It needs `ducky` on your PATH: run `npm link`
in your ducky-games clone, or `ducky setup codex --add-to-path`.

## What the hooks do

Each hook runs `sh bin/ducky-report codex <event>` for these events: SessionStart,
UserPromptSubmit, PermissionRequest, PostToolUse, Stop, Interrupt and SessionEnd. On Windows Codex
runs `bin\ducky-report.cmd` instead, which starts the Node writer `bin/ducky-report.mjs` (Node.js
must be on PATH). The writer:

- writes one small file to `<ducky home>/inbox/` (`~/.ducky` on macOS,
  `${XDG_STATE_HOME:-~/.local/state}/ducky` on Linux, `%LOCALAPPDATA%\ducky` on Windows, or
  `$DUCKY_HOME`);
- keeps only the fields the hub reads from the hook input (the session id, the folder, the tool
  that asks for permission, a notification's type and text: never your prompt, the tool's input or
  output, or Codex's answer), plus the terminal variables that identify the window (never the rest
  of your environment);
- prints `{}` (nothing for PermissionRequest, so it never approves or denies anything), never
  writes to stderr, always exits 0, and takes about 10 ms (sh) or 25 ms (Node);
- does nothing when `DUCKY_INTERNAL` is set, so Ducky's own AI opponents never show up.

The writers here are the same files as in the Claude plugin (`plugin/libexec`). This plugin is kept
separate so that Claude-side updates never ask you to trust the Codex hooks again.
