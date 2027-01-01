# Sudocade for Codex (`sudocade-codex`)

Small Codex hooks that tell the [Sudocade](../README.md) hub what each Codex session is doing:
working, done, or waiting for your permission. The hub uses this to show a session list and to
take you back to a session that needs you.

## Install

```sh
sudocade setup codex
```

This adds the `sudocade` marketplace, installs `sudocade-codex@sudocade`, and removes the plugin from
when Sudocade was called Shellduck (`ducky-codex`). Then open Codex,
run `/hooks`, and trust the Sudocade hooks. Codex runs plugin hooks only after you review and
trust them, and asks again whenever a hook script changes.

To do the same by hand:

```sh
codex plugin marketplace add <path-or-repo-of-sudocade>
codex plugin add sudocade-codex@sudocade
```

### Updating

Codex installs a copy of this plugin (under `$CODEX_HOME/plugins/cache/`), and
`codex plugin marketplace upgrade` does not refresh a marketplace that is a local folder. After
pulling a new version, run `sudocade setup codex` again (it re-adds the plugin only when your copy
differs) or `codex plugin add sudocade-codex@sudocade`. **After every sudocade-codex update, trust
its hooks again in `/hooks`**: Codex keeps your trust per version of the hooks.

### Not for Claude Code

This plugin is for Codex. Claude Code reads none of its hooks: installed there
(`/plugin install sudocade-codex@sudocade`) it only adds `bin/sudocade-report` to the Bash tool's
PATH. Claude Code users need only the `sudocade` plugin.

## Open the hub from Codex

Type `!sudocade` at the Codex prompt. Codex runs `sudocade` as a shell command without asking the model;
the only cost is the one fixed line `sudocade` prints, which Codex adds to your next turn. `sudocade`
reads `CODEX_THREAD_ID` to know which session asked. It needs `sudocade` on your PATH: run `npm link`
in your sudocade clone, or `sudocade setup codex --add-to-path`.

## What the hooks do

Each hook runs `sh bin/sudocade-report codex <event>` for these events: SessionStart,
UserPromptSubmit, PermissionRequest, PostToolUse, Stop, Interrupt and SessionEnd. On Windows Codex
runs `bin\sudocade-report.cmd` instead, which starts the Node writer `bin/sudocade-report.mjs` (Node.js
must be on PATH). The writer:

- writes one small file to `<sudocade home>/inbox/` (`~/.sudocade` on macOS,
  `${XDG_STATE_HOME:-~/.local/state}/sudocade` on Linux, `%LOCALAPPDATA%\sudocade` on Windows, or
  `$SUDOCADE_HOME`);
- keeps only the fields the hub reads from the hook input (the session id, the folder, the tool
  that asks for permission, a notification's type and text: never your prompt, the tool's input or
  output, or Codex's answer), plus the terminal variables that identify the window (never the rest
  of your environment);
- prints `{}` (nothing for PermissionRequest, so it never approves or denies anything), never
  writes to stderr, always exits 0, and takes about 10 ms (sh) or 25 ms (Node);
- does nothing when `SUDOCADE_INTERNAL` is set, so Sudocade's own AI opponents never show up.

The writers here are the same files as in the Claude plugin (`plugin/libexec`). This plugin is kept
separate so that Claude-side updates never ask you to trust the Codex hooks again.
