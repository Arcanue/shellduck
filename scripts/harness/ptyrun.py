#!/usr/bin/env python3
"""
ptyrun: run a command inside a pseudo-terminal that impersonates a real terminal emulator.

Why this exists. Agents and CI cannot look at a terminal window, and the old scripts/shot.sh needs
tmux, which this Mac does not have. node-pty is a native addon (banned by DECISIONS.md), so the pty
lives here, in the Python 3.9 standard library that ships with macOS and every Linux CI image.

What it does:
  - spawns the command in a pty of a given size (cells and pixels), as the foreground job of its
    own session, the way a shell would (so SIGTSTP, SIGWINCH and hangups behave as in a real window);
  - sets TERM / TERM_PROGRAM / COLORTERM for the chosen terminal profile and scrubs the variables
    that would reveal the terminal the harness itself runs in (or CI, which changes Ink's output);
  - answers the app's capability queries the way that terminal would (DA1/DA2, DECRQM, XTVERSION,
    kitty keyboard and graphics, XTGETTCAP, DECRQSS, OSC colours, window reports, CPR, DSR fences);
  - types scripted input in the encoding the app asked for: legacy xterm bytes, kitty CSI u with
    press / repeat / release (per the flags the app pushed), win32-input-mode, SGR or X10 mouse,
    bracketed paste, focus and in-band resize reports;
  - records every byte in both directions with timestamps as NDJSON (see README "Recording format"),
    plus resizes, signals, marks, protocol violations and the child's exit status and CPU time.

All state is inferred from the app's own output, like a terminal does: there is no side channel
into the app. The DSL is documented in README.md and in `--help`.

Python 3.9 stdlib only: no third-party modules, no pty.fork() (it cannot make the child a
foreground job of a separate process group).
"""

from __future__ import annotations

import argparse
import base64
import codecs
import errno
import fcntl
import json
import os
import re
import select
import signal
import struct
import sys
import termios
import time
import unicodedata
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Sequence, Tuple

RECORDING_VERSION = 1

# --------------------------------------------------------------------------------------------------
# Terminal profiles
# --------------------------------------------------------------------------------------------------

#: DEC private modes every profile here implements (cursor keys, origin, wrap, blink, cursor,
#: alternate screens, mouse 1000/1002/1003/1006, focus, bracketed paste).
COMMON_MODES: Tuple[int, ...] = (1, 6, 7, 12, 25, 47, 1000, 1002, 1003, 1004, 1006, 1047, 1048, 1049, 2004)


def again(step, tries: int = 5) -> None:
    """Runs `step`, up to `tries` times while the system says EPERM: a busy macOS does so once in a while."""
    for left in range(tries - 1, -1, -1):
        try:
            return step()
        except PermissionError as e:
            if e.errno != errno.EPERM or left == 0:
                raise
            time.sleep(0.05)


@dataclass(frozen=True)
class Profile:
    """
    What one terminal emulator answers and supports. Values come from docs/research/02 §2 (DA1
    strings recorded by ucs-detect, source reading) and are approximations of current releases: the
    point is to exercise each code path of the engine's probe, not to be bug-compatible.
    """

    name: str
    summary: str
    #: Environment the terminal sets for its children.
    env: Dict[str, str]
    #: DA1 reply after `CSI` (e.g. '?62;22;52c'). None: no reply at all (a dumb terminal).
    da1: Optional[str]
    da2: Optional[str] = None
    #: XTVERSION text (`DCS > | text ST`). None: the terminal does not answer `CSI > q`.
    xtversion: Optional[str] = None
    #: Answers DECRQM (`CSI ? n $ p`).
    decrqm: bool = True
    #: DECRQM is answered for these modes only, and any other goes unanswered (None: all are answered).
    decrqm_only: Optional[Tuple[int, ...]] = None
    #: Part of a DECRQM is shown on screen as text, the `$` by JediTerm before October 2025, the `p` by
    #: Terminal.app: recorded as a violation.
    decrqm_prints: bool = False
    #: DEC private modes it implements: DECRQM says 1 or 2 for these and 0 for any other.
    modes: Tuple[int, ...] = COMMON_MODES
    #: Modes that are permanently set (3) or reset (4) whatever the app asks.
    permanent: Dict[int, int] = field(default_factory=dict)
    #: Kitty keyboard protocol: answers `CSI ? u` and honours push / pop / set.
    kitty_keyboard: bool = False
    #: Kitty graphics: answers `APC G … a=q` with OK.
    kitty_graphics: bool = False
    #: win32-input-mode (9001).
    win32_input: bool = False
    #: What happens to DCS strings: 'answer' (parsed and answered), 'ignore' (silently dropped) or
    #: 'print' (shown on screen as text, like Terminal.app does: recorded as a violation).
    dcs: str = 'ignore'
    #: Same for APC strings (kitty graphics).
    apc: str = 'ignore'
    #: XTGETTCAP answers (capability name -> value); only with dcs == 'answer'.
    xtgettcap: Dict[str, str] = field(default_factory=dict)
    #: Answers DECRQSS (`DCS $ q Pt ST`), used by the truecolor probe.
    decrqss: bool = False
    #: Colour depth: 24 (truecolor) or 8 (256 colours: DECRQSS reports 38;2 quantized to 38;5).
    color_bits: int = 24
    #: Answers OSC 4 / 10 / 11 / 12 colour queries.
    osc_colors: bool = True
    #: Which window reports (`CSI 14|16|18 t`) it answers.
    window_reports: Tuple[int, ...] = (14, 16, 18)
    #: Answers the colour-scheme query `CSI ? 996 n` (2031).
    theme_reports: bool = False
    #: Default colours as 'rrggbb', for OSC 10/11 replies and the screenshot background.
    fg: str = 'd8d8d8'
    bg: str = '1d1f21'
    #: Cell size in pixels (the text area is cols × w by rows × h unless --px says otherwise).
    cell_px: Tuple[int, int] = (10, 20)
    #: The terminal shows ESC bytes as text, so any escape sequence is garbage on screen: the host
    #: records every chunk that carries one as an 'escape' violation and exits 5 (Tier D, TERM=dumb).
    #: --expect-no-escapes turns this on for any profile, --allow-escapes turns it off.
    no_escapes: bool = False


#: xterm.js replies, shared by the terminals built on it. DA1 and DA2 are fixed strings in its
#: InputHandler.ts (github.com/xtermjs/xterm.js, sendDeviceAttributesPrimary / Secondary); it drops DCS
#: and APC strings it has no handler for. Window reports are off unless the app turns them on.
XTERM_JS_DA1 = '?1;2c'
XTERM_JS_DA2 = '>0;276;0c'
XTERM_JS_MODES: Tuple[int, ...] = COMMON_MODES + (1016,)


PROFILES: Dict[str, Profile] = {
    p.name: p
    for p in (
        Profile(
            name='ghostty',
            summary='Ghostty 1.4 (Tier A): kitty keyboard + graphics, DEC 2026, 1016, 2031, 2048, 9001',
            env={'TERM': 'xterm-ghostty', 'TERM_PROGRAM': 'ghostty', 'TERM_PROGRAM_VERSION': '1.4.0', 'COLORTERM': 'truecolor'},
            da1='?62;22;52c',
            da2='>1;10;0c',
            xtversion='ghostty 1.4.0',
            modes=COMMON_MODES + (1016, 2026, 2027, 2031, 2033, 2048, 9001),
            kitty_keyboard=True,
            kitty_graphics=True,
            win32_input=True,
            dcs='answer',
            apc='answer',
            xtgettcap={'TN': 'xterm-ghostty', 'RGB': '8/8/8', 'Co': '256', 'colors': '256'},
            decrqss=True,
            theme_reports=True,
            fg='ffffff',
            bg='282c34',
        ),
        Profile(
            name='kitty',
            summary='kitty 0.51 (Tier A): kitty keyboard + graphics, DEC 2026, 1016, 2031, 2048',
            env={'TERM': 'xterm-kitty', 'KITTY_WINDOW_ID': '1', 'COLORTERM': 'truecolor'},
            da1='?62;52;c',
            da2='>1;4000;51c',
            xtversion='kitty(0.51.1)',
            modes=COMMON_MODES + (1016, 2026, 2031, 2033, 2048),
            kitty_keyboard=True,
            kitty_graphics=True,
            dcs='answer',
            apc='answer',
            xtgettcap={'TN': 'xterm-kitty', 'RGB': '8/8/8', 'Co': '256', 'colors': '256'},
            decrqss=True,
            theme_reports=True,
            fg='dddddd',
            bg='000000',
        ),
        Profile(
            name='iterm2',
            summary='iTerm2 3.7 (Tier A): kitty keyboard + graphics, DEC 2026, 1016, 2031, 2048',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'iTerm.app',
                'TERM_PROGRAM_VERSION': '3.7.10',
                'LC_TERMINAL': 'iTerm2',
                'LC_TERMINAL_VERSION': '3.7.10',
                'COLORTERM': 'truecolor',
            },
            da1='?64;1;2;4;6;17;18;21;22;52c',
            da2='>0;95;0c',
            xtversion='iTerm2 3.7.10',
            modes=COMMON_MODES + (1016, 2026, 2031, 2048),
            kitty_keyboard=True,
            kitty_graphics=True,
            dcs='answer',
            apc='answer',
            xtgettcap={'TN': 'xterm-256color', 'RGB': '8/8/8', 'Co': '256', 'colors': '256'},
            theme_reports=True,
            fg='c7c7c7',
            bg='000000',
        ),
        Profile(
            name='terminal-app',
            summary='macOS Terminal.app (Tier B): 256 colours, no DECRQM, no kitty; prints DCS/APC as text',
            env={'TERM': 'xterm-256color', 'TERM_PROGRAM': 'Apple_Terminal', 'TERM_PROGRAM_VERSION': '455.1'},
            da1='?1;2c',
            decrqm=False,
            decrqm_prints=True,
            dcs='print',
            apc='print',
            color_bits=8,
            window_reports=(14, 18),
            fg='000000',
            bg='ffffff',
        ),
        Profile(
            # Terminal.app 2.15 as installed with macOS 27, each query tried on it (2026-12-22):
            # COLORTERM=truecolor is new in macOS 26; DECRQM is unanswered and prints a `p`; no 16t.
            name='terminal-app-26',
            summary='macOS 26+ Terminal.app (Tier B): truecolor, no DECRQM, no kitty; prints DCS/APC as text',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'Apple_Terminal',
                'TERM_PROGRAM_VERSION': '488.9',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'com.apple.Terminal',
            },
            da1='?1;2c',
            da2='>1;95;0c',
            decrqm=False,
            decrqm_prints=True,
            dcs='print',
            apc='print',
            window_reports=(14, 18),
            fg='000000',
            bg='ffffff',
        ),
        Profile(
            # From Warp's source (github.com/warpdotdev/warp, crates/warp_terminal/src/model/ansi):
            # DECRQM answers 2026 and nothing else. The version string is made up in its format.
            name='warp',
            summary='Warp (Tier A): kitty keyboard, DEC 2026; DECRQM answers 2026 alone; no DCS replies, no 16t',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'WarpTerminal',
                'TERM_PROGRAM_VERSION': 'v0.2026.12.10.08.12.stable_01',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'dev.warp.Warp-Stable',
            },
            da1='?62c',
            xtversion='Warp(v0.2026.12.10.08.12.stable_01)',
            decrqm_only=(2026,),
            modes=COMMON_MODES + (2026,),
            kitty_keyboard=True,
            window_reports=(14, 18),
            fg='ffffff',
            bg='000000',
        ),
        Profile(
            # From Rio 0.5.32's source (github.com/raphamorim/rio, rio-vt/src). TERM is xterm-rio when its
            # terminfo entry is installed; this is the other case.
            name='rio',
            summary='Rio 0.5 (Tier A): kitty keyboard + graphics, DEC 2026, 2027; no 1016, 2031, 2048',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'rio',
                'TERM_PROGRAM_VERSION': '0.5.32',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'com.raphaelamorim.rio',
            },
            da1='?62;4;6;22;52c',
            da2='>0;532;1c',
            xtversion='Rio 0.5.32',
            modes=COMMON_MODES + (2026, 2027),
            kitty_keyboard=True,
            kitty_graphics=True,
            dcs='answer',
            apc='answer',
            xtgettcap={'TN': 'rio', 'RGB': '8/8/8', 'Co': '256', 'colors': '256'},
            fg='ffffff',
            bg='0f0d0e',
        ),
        Profile(
            # VS Code's settings: enableKittyKeyboardProtocol is on by default and the window reports are
            # turned on (src/vs/workbench/contrib/terminal). The exact xterm.js beta is a guess.
            name='vscode',
            summary='VS Code 1.152 terminal (Tier A): xterm.js 6.1 beta, kitty keyboard, DEC 2026, 1016, 2031',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'vscode',
                'TERM_PROGRAM_VERSION': '1.152.0',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'com.microsoft.VSCode',
            },
            da1=XTERM_JS_DA1,
            da2=XTERM_JS_DA2,
            xtversion='xterm.js(6.1.0-beta.140)',
            modes=XTERM_JS_MODES + (2026, 2031),
            kitty_keyboard=True,
            theme_reports=True,
            fg='cccccc',
            bg='181818',
        ),
        Profile(
            # Guess: Cursor does not publish which VS Code its terminal comes from. Modelled on the VS Code
            # 1.107 fork read on this Mac (Antigravity IDE): no kitty keyboard, no XTVERSION reply.
            name='cursor',
            summary='Cursor terminal (Tier B, best guess): older xterm.js, DEC 2026, 1016; no kitty, no XTVERSION',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'vscode',
                'TERM_PROGRAM_VERSION': '2.3.0',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'com.todesktop.230313mzl4w4u92',
            },
            da1=XTERM_JS_DA1,
            da2=XTERM_JS_DA2,
            modes=XTERM_JS_MODES + (2026,),
            fg='e4e4e4',
            bg='141414',
        ),
        Profile(
            # Guess, as for Cursor.
            name='windsurf',
            summary='Windsurf terminal (Tier B, best guess): as Cursor',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'vscode',
                'TERM_PROGRAM_VERSION': '1.107.0',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'com.exafunction.windsurf',
            },
            da1=XTERM_JS_DA1,
            da2=XTERM_JS_DA2,
            modes=XTERM_JS_MODES + (2026,),
            fg='cccccc',
            bg='1f1f1f',
        ),
        Profile(
            # Tabby 1.0's package.json asks for xterm.js ^6.0.0 and turns on no window report.
            name='tabby',
            summary='Tabby 1.0 (Tier B): xterm.js 6.0, DEC 2026, 1016; no kitty, no XTVERSION, no window reports',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'Tabby',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'org.tabby',
            },
            da1=XTERM_JS_DA1,
            da2=XTERM_JS_DA2,
            modes=XTERM_JS_MODES + (2026,),
            window_reports=(),
            fg='cacaca',
            bg='171717',
        ),
        Profile(
            # Hyper 3.4.1's package.json pins xterm 5.3.0, which knows no DEC 2026.
            name='hyper',
            summary='Hyper 3.4 (Tier B): xterm.js 5.3; no DEC 2026, no kitty, no XTVERSION, no window reports',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'Hyper',
                'TERM_PROGRAM_VERSION': '3.4.1',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'co.zeit.hyper',
            },
            da1=XTERM_JS_DA1,
            da2=XTERM_JS_DA2,
            modes=XTERM_JS_MODES,
            window_reports=(),
            fg='ffffff',
            bg='000000',
        ),
        Profile(
            # alacritty_terminal with the kitty keyboard left off (github.com/zed-industries/zed,
            # crates/terminal/src). The number in DA2 is a guess at its crate version.
            name='zed',
            summary='Zed terminal (Tier B): alacritty_terminal, DEC 2026; no kitty keyboard, no XTVERSION, no DCS, no 16t',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'zed',
                'TERM_PROGRAM_VERSION': '0.215.0',
                'ZED_TERM': 'true',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'dev.zed.Zed',
            },
            da1='?6c',
            da2='>0;2600;1c',
            modes=COMMON_MODES + (2026,),
            window_reports=(14, 18),
            fg='dce0e5',
            bg='282c33',
        ),
        Profile(
            # github.com/JetBrains/jediterm: CharUtils.VT102_RESPONSE, JediEmulator. APC is unknown to it, so
            # that it prints the string is read from the source, not seen. Focus reports (1004) are a stub.
            name='jetbrains',
            summary='JetBrains IDE terminal (Tier B): JediTerm; no DECRQM (older ones print it), no kitty, no XTVERSION, no window reports',
            env={
                'TERM': 'xterm-256color',
                'TERMINAL_EMULATOR': 'JetBrains-JediTerm',
                'COLORTERM': 'truecolor',
                '__CFBundleIdentifier': 'com.jetbrains.intellij',
            },
            da1='?6c',
            da2='>0;10;0c',
            decrqm=False,
            decrqm_prints=True,
            modes=tuple(m for m in COMMON_MODES if m != 1004) + (2026,),
            apc='print',
            window_reports=(),
            fg='bcbec4',
            bg='1e1f22',
        ),
        Profile(
            name='alacritty',
            summary='Alacritty 0.17: kitty keyboard, DEC 2026; no XTVERSION, no DCS replies, no 16t',
            env={'TERM': 'alacritty', 'COLORTERM': 'truecolor'},
            da1='?6c',
            da2='>0;1700;1c',
            modes=COMMON_MODES + (2026,),
            kitty_keyboard=True,
            window_reports=(14, 18),
            fg='d8d8d8',
            bg='181818',
        ),
        Profile(
            name='wezterm',
            summary='WezTerm (Tier B by default): kitty keyboard off, DEC 2026, 1016, 2027 permanently set',
            env={
                'TERM': 'xterm-256color',
                'TERM_PROGRAM': 'WezTerm',
                'TERM_PROGRAM_VERSION': '20240203-110809-5046fc22',
                'COLORTERM': 'truecolor',
            },
            da1='?65;4;6;18;22;52c',
            da2='>1;277;0c',
            xtversion='WezTerm 20240203-110809-5046fc22',
            modes=COMMON_MODES + (1016, 2026),
            permanent={2027: 3},
            kitty_graphics=True,
            dcs='answer',
            apc='answer',
            xtgettcap={'TN': 'xterm-256color', 'RGB': '8/8/8', 'Co': '256', 'colors': '256'},
            fg='b3b3b3',
            bg='000000',
        ),
        Profile(
            # Windows Terminal as a Linux program sees it under WSL (the only way a POSIX pty meets
            # it): WT_SESSION and no COLORTERM although truecolor works, no XTVERSION and no DCS
            # replies, kitty keyboard since 1.25, 2027 permanently set (docs/research/02 §2, §6).
            # The native Windows console path (no TERM, console API input) is not modelled here.
            name='windows-terminal',
            summary='Windows Terminal 1.25 under WSL (Tier A): no COLORTERM, kitty keyboard, DEC 2026, 9001; no XTVERSION, no DCS',
            env={
                'TERM': 'xterm-256color',
                'WT_SESSION': '6f1c2b1e-0c1d-4c55-9d0b-5a3f6d1e7a10',
                'WT_PROFILE_ID': '{2c4de342-38b7-51cf-b940-2309a097f518}',
                'WSL_DISTRO_NAME': 'Ubuntu',
            },
            da1='?61;4;6;7;14;21;22;23;24;28;32;42;52c',
            da2='>0;10;1c',
            modes=COMMON_MODES + (2026, 9001),
            permanent={2027: 3},
            kitty_keyboard=True,
            win32_input=True,
            window_reports=(14, 18),
            fg='cccccc',
            bg='0c0c0c',
        ),
        Profile(
            name='xterm-256',
            summary='XTerm 390 (Tier C/B): 256 colours, DECRQM, XTVERSION, DCS; no kitty, no 2026',
            env={'TERM': 'xterm-256color', 'XTERM_VERSION': 'XTerm(390)'},
            da1='?64;1;2;6;9;15;16;17;18;21;22;28c',
            da2='>41;390;0c',
            xtversion='XTerm(390)',
            modes=COMMON_MODES + (1016,),
            dcs='answer',
            xtgettcap={'TN': 'xterm-256color', 'Co': '256', 'colors': '256'},
            decrqss=True,
            color_bits=8,
            fg='000000',
            bg='ffffff',
        ),
        Profile(
            name='dumb',
            summary='TERM=dumb (Tier D): answers nothing, shows escape strings as text (any ESC byte fails the run)',
            env={'TERM': 'dumb'},
            da1=None,
            no_escapes=True,
            decrqm=False,
            modes=(),
            dcs='print',
            apc='print',
            color_bits=8,
            osc_colors=False,
            window_reports=(),
            fg='c0c0c0',
            bg='000000',
        ),
    )
}

#: Environment variables that identify the terminal (or CI) the harness itself runs in. They are
#: removed so the app sees only the impersonated terminal; Ink, for one, stops drawing frames when
#: it thinks it is in CI.
SCRUB_EXACT = {
    'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TERM_SESSION_ID', 'COLORTERM', 'TERMINFO',
    'TERMINAL_EMULATOR', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'VTE_VERSION', 'WT_SESSION',
    'WT_PROFILE_ID', 'TMUX', 'TMUX_PANE', 'STY', 'ZELLIJ', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY',
    'COLUMNS', 'LINES', 'XTERM_VERSION', 'XTERM_LOCALE', 'XTERM_SHELL', 'NO_COLOR', 'FORCE_COLOR',
    'CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'BUILD_NUMBER', 'RUN_ID', 'CLAUDECODE',
    'CLAUDE_CODE_ENTRYPOINT', 'WINDOWID', 'WSL_DISTRO_NAME', 'WSL_INTEROP', '__CFBundleIdentifier',
}
SCRUB_PREFIXES = (
    'KITTY_', 'GHOSTTY_', 'WEZTERM_', 'ITERM_', 'ALACRITTY_', 'KONSOLE_', 'ZELLIJ_', 'VSCODE_',
    'WARP_', 'CI_', 'TMUX_', 'CODEX_', 'ZED_', 'RIO_', 'CURSOR_', 'CMUX_',
)


def child_env(profile: Profile, base: Dict[str, str], extra: Dict[str, str], keep_env: bool) -> Dict[str, str]:
    """The child's environment: the harness's own, scrubbed, plus the profile's, plus --env."""
    env = dict(base)
    if not keep_env:
        for k in list(env):
            if k in SCRUB_EXACT or k.startswith(SCRUB_PREFIXES):
                del env[k]
    env.update(profile.env)
    env.update(extra)
    return env


# --------------------------------------------------------------------------------------------------
# Keys
# --------------------------------------------------------------------------------------------------

SHIFT, ALT, CTRL, SUPER, HYPER, META, CAPS, NUM = 1, 2, 4, 8, 16, 32, 64, 128
COMMAND_MODS = ALT | CTRL | SUPER | HYPER | META

MOD_NAMES = {
    'shift': SHIFT, 'alt': ALT, 'opt': ALT, 'option': ALT, 'ctrl': CTRL, 'control': CTRL, 'super': SUPER,
    'cmd': SUPER, 'command': SUPER, 'win': SUPER, 'hyper': HYPER, 'meta': META, 'caps': CAPS,
    'capslock': CAPS, 'num': NUM, 'numlock': NUM,
}

#: US layout: shifted punctuation -> the unshifted key it is typed with.
US_SHIFTED = {
    '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
    '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/',
    '~': '`',
}
US_UNSHIFTED = {v: k for k, v in US_SHIFTED.items()}

#: Kitty functional keys: name -> (number, final). Final 'u' means `CSI number u`; letters and '~'
#: are the legacy-compatible forms the kitty spec keeps (`CSI 1 ; mods A`, `CSI 5 ; mods ~`).
KITTY_KEYS: Dict[str, Tuple[int, str]] = {
    'escape': (27, 'u'), 'enter': (13, 'u'), 'tab': (9, 'u'), 'backspace': (127, 'u'),
    'insert': (2, '~'), 'delete': (3, '~'), 'left': (1, 'D'), 'right': (1, 'C'), 'up': (1, 'A'),
    'down': (1, 'B'), 'pageup': (5, '~'), 'pagedown': (6, '~'), 'home': (1, 'H'), 'end': (1, 'F'),
    'capslock': (57358, 'u'), 'scrolllock': (57359, 'u'), 'numlock': (57360, 'u'),
    'printscreen': (57361, 'u'), 'pause': (57362, 'u'), 'menu': (57363, 'u'),
    'f1': (1, 'P'), 'f2': (1, 'Q'), 'f3': (13, '~'), 'f4': (1, 'S'), 'f5': (15, '~'), 'f6': (17, '~'),
    'f7': (18, '~'), 'f8': (19, '~'), 'f9': (20, '~'), 'f10': (21, '~'), 'f11': (23, '~'), 'f12': (24, '~'),
}
for _n in range(13, 36):
    KITTY_KEYS['f%d' % _n] = (57376 + _n - 13, 'u')
for _d in range(10):
    KITTY_KEYS['kp%d' % _d] = (57399 + _d, 'u')
for _i, _name in enumerate((
    'kpdecimal', 'kpdivide', 'kpmultiply', 'kpsubtract', 'kpadd', 'kpenter', 'kpequal', 'kpseparator',
    'kpleft', 'kpright', 'kpup', 'kpdown', 'kppageup', 'kppagedown', 'kphome', 'kpend', 'kpinsert',
    'kpdelete', 'kpbegin', 'mediaplay', 'mediapause', 'mediaplaypause', 'mediareverse', 'mediastop',
    'mediafastforward', 'mediarewind', 'medianext', 'mediaprev', 'mediarecord', 'volumedown', 'volumeup',
    'mute', 'leftshift', 'leftctrl', 'leftalt', 'leftsuper', 'lefthyper', 'leftmeta', 'rightshift',
    'rightctrl', 'rightalt', 'rightsuper', 'righthyper', 'rightmeta', 'isoshift3', 'isoshift5',
)):
    KITTY_KEYS[_name] = (57409 + _i, 'u')

#: Modifier keys pressed on their own: the mod bit they carry (kitty sets it on press).
MODIFIER_KEY_BITS = {
    'leftshift': SHIFT, 'rightshift': SHIFT, 'leftctrl': CTRL, 'rightctrl': CTRL, 'leftalt': ALT,
    'rightalt': ALT, 'leftsuper': SUPER, 'rightsuper': SUPER, 'lefthyper': HYPER, 'righthyper': HYPER,
    'leftmeta': META, 'rightmeta': META, 'isoshift3': 0, 'isoshift5': 0,
}

KEY_ALIASES = {
    'esc': 'escape', 'return': 'enter', 'ret': 'enter', 'cr': 'enter', 'bs': 'backspace', 'del': 'delete',
    'ins': 'insert', 'pgup': 'pageup', 'pgdn': 'pagedown', 'pgdown': 'pagedown', 'spc': 'space',
    'arrowup': 'up', 'arrowdown': 'down', 'arrowleft': 'left', 'arrowright': 'right', 'lshift': 'leftshift',
    'rshift': 'rightshift', 'lctrl': 'leftctrl', 'rctrl': 'rightctrl', 'lalt': 'leftalt', 'ralt': 'rightalt',
    'lsuper': 'leftsuper', 'rsuper': 'rightsuper', 'semicolon': ';', 'hash': '#', 'plus': '+',
    'minus': '-', 'quote': "'", 'dquote': '"', 'backslash': '\\', 'slash': '/', 'comma': ',', 'period': '.',
}

NAMED_KEYS = set(KITTY_KEYS) | {'space'}


@dataclass(frozen=True)
class KeySpec:
    """A key as the DSL names it: the unshifted key (engine KeyName), mods, and its text."""

    key: str
    mods: int = 0
    #: The shifted character (kitty flag 4 reports it while Shift is held), e.g. '?' for Shift+/.
    shifted: Optional[str] = None

    @property
    def text(self) -> Optional[str]:
        """What typing the key produces, or None (named keys, or a command modifier held)."""
        if self.mods & COMMAND_MODS:
            return None
        if self.key == 'space':
            return ' '
        if self.key in NAMED_KEYS:
            return None
        ch = self.key
        if ch.isalpha() and ch.lower() != ch.upper():
            # Letters: Shift and Caps Lock each flip the case.
            upper = bool(self.mods & SHIFT) != bool(self.mods & CAPS)
            return ch.upper() if upper else ch
        if self.mods & SHIFT and self.shifted:
            return self.shifted
        return ch


def key_from_char(ch: str, mods: int = 0) -> KeySpec:
    """A typed character as the key a US-layout keyboard would press for it."""
    if ch in ('\r', '\n'):
        return KeySpec('enter', mods)
    if ch == '\t':
        return KeySpec('tab', mods)
    if ch == ' ':
        return KeySpec('space', mods)
    if ch == '\x7f' or ch == '\b':
        return KeySpec('backspace', mods)
    if ch == '\x1b':
        return KeySpec('escape', mods)
    if 'A' <= ch <= 'Z':
        return KeySpec(ch.lower(), mods | SHIFT, ch)
    if ch in US_SHIFTED:
        return KeySpec(US_SHIFTED[ch], mods | SHIFT, ch)
    shifted = US_UNSHIFTED.get(ch) or (ch.upper() if 'a' <= ch <= 'z' else None)
    return KeySpec(ch, mods, shifted)


def parse_key(token: str) -> KeySpec:
    """
    Parses a DSL key: 'enter', 'Esc', 'ctrl+c', 'shift+tab', 'alt+x', 'F5', 'kp5', 'a', 'A' (Shift+a),
    '?' (Shift+/), 'ctrl++' (Ctrl and the '+' key). Names are case-insensitive except single letters.
    """
    if token == '' or token is None:
        raise ValueError('empty key')
    mods = 0
    rest = token
    # Peel 'mod+' prefixes; a trailing '+' after a '+' is the plus key itself.
    while '+' in rest[:-1]:
        head, _, tail = rest.partition('+')
        name = head.lower()
        if name not in MOD_NAMES:
            break
        mods |= MOD_NAMES[name]
        rest = tail
    if len(rest) == 1:
        spec = key_from_char(rest)
        return KeySpec(spec.key, spec.mods | mods, spec.shifted)
    name = rest.lower()
    name = KEY_ALIASES.get(name, name)
    if len(name) == 1:
        spec = key_from_char(name)
        return KeySpec(spec.key, spec.mods | mods, spec.shifted)
    if name not in NAMED_KEYS:
        raise ValueError('unknown key %r (see --help for key names)' % token)
    return KeySpec(name, mods)


def _csi_mods(mods: int, event: int, report_events: bool) -> str:
    """The kitty / xterm modifier field: '' when it can be omitted."""
    add_action = report_events and event != 1
    if not mods and not add_action:
        return ''
    out = str(mods + 1)
    if add_action:
        out += ':%d' % event
    return out


def encode_kitty(spec: KeySpec, action: str, flags: int) -> bytes:
    """
    Encodes a key event under the kitty keyboard protocol with `flags` in effect, following the spec
    (sw.kovidgoyal.net/kitty/keyboard-protocol) and kitty's own key_encoding.c serializer:
    - without flag 2 there are no release events, and repeats look like presses;
    - without flag 8, keys that produce text (no Ctrl/Alt/Super…) send the text itself, and Enter,
      Tab and Backspace keep their legacy bytes (and send no release);
    - flag 4 adds the shifted key while Shift is held; flag 16 (with 8) adds the text.
    """
    report_events = bool(flags & 2)
    alternates = bool(flags & 4)
    all_as_esc = bool(flags & 8)
    with_text = bool(flags & 16) and all_as_esc
    if action == 'release' and not report_events:
        return b''
    if action == 'repeat' and not report_events:
        action = 'press'
    event = {'press': 1, 'repeat': 2, 'release': 3}[action]
    mods = spec.mods
    key = spec.key
    if key in MODIFIER_KEY_BITS:
        if not all_as_esc:
            return b''
        bit = MODIFIER_KEY_BITS[key]
        mods = (mods & ~bit) if action == 'release' else (mods | bit)
    text = spec.text
    if key in KITTY_KEYS:
        number, final = KITTY_KEYS[key]
        if key in ('enter', 'tab', 'backspace') and not all_as_esc:
            if action == 'release':
                return b''
            if not (mods & ~(CAPS | NUM)):
                return {'enter': b'\r', 'tab': b'\t', 'backspace': b'\x7f'}[key]
        modfield = _csi_mods(mods, event, report_events)
        if final == 'u':
            return ('\x1b[%d%su' % (number, ';' + modfield if modfield else '')).encode()
        if final == '~':
            return ('\x1b[%d%s~' % (number, ';' + modfield if modfield else '')).encode()
        if not modfield:
            return ('\x1b[%s' % final).encode()
        return ('\x1b[1;%s%s' % (modfield, final)).encode()
    # A text-producing key (letters, digits, punctuation, space, non-ASCII).
    code = 32 if key == 'space' else ord(key[0])
    if not all_as_esc and not (mods & COMMAND_MODS):
        return b'' if action == 'release' else (text or key).encode('utf-8')
    first = str(code)
    if alternates and mods & SHIFT and spec.shifted and ord(spec.shifted) != code:
        first += ':%d' % ord(spec.shifted)
    modfield = _csi_mods(mods, event, report_events)
    textfield = ''
    if with_text and text and action != 'release':
        textfield = ':'.join(str(ord(c)) for c in text)
    out = '\x1b[' + first
    if modfield or textfield:
        out += ';' + modfield
    if textfield:
        out += ';' + textfield
    return (out + 'u').encode()


_CTRL_SPECIAL = {'@': 0, ' ': 0, '2': 0, '[': 27, '3': 27, '\\': 28, '4': 28, ']': 29, '5': 29, '^': 30, '6': 30,
                 '_': 31, '-': 31, '/': 31, '7': 31, '8': 127, '?': 127}
_LEGACY_CURSOR = {'up': 'A', 'down': 'B', 'right': 'C', 'left': 'D', 'home': 'H', 'end': 'F', 'kpbegin': 'E'}
_LEGACY_TILDE = {'insert': 2, 'delete': 3, 'pageup': 5, 'pagedown': 6, 'f5': 15, 'f6': 17, 'f7': 18, 'f8': 19,
                 'f9': 20, 'f10': 21, 'f11': 23, 'f12': 24}
_LEGACY_SS3_F = {'f1': 'P', 'f2': 'Q', 'f3': 'R', 'f4': 'S'}
_LEGACY_KEYPAD = {'kpdecimal': '.', 'kpdivide': '/', 'kpmultiply': '*', 'kpsubtract': '-', 'kpadd': '+',
                  'kpequal': '=', 'kpseparator': ',', 'kpenter': '\r'}
_KP_NAV = {'kpleft': 'left', 'kpright': 'right', 'kpup': 'up', 'kpdown': 'down', 'kppageup': 'pageup',
           'kppagedown': 'pagedown', 'kphome': 'home', 'kpend': 'end', 'kpinsert': 'insert', 'kpdelete': 'delete'}


def encode_legacy(spec: KeySpec, action: str, app_cursor: bool) -> Optional[bytes]:
    """
    Encodes a key the way xterm does without any keyboard protocol: presses only (a release sends
    nothing, a repeat is another press). Returns None for keys legacy input cannot express (media
    keys, modifier keys alone, F13+), so the caller can warn.
    """
    if action == 'release':
        return b''
    mods = spec.mods & ~(CAPS | NUM)
    key = _KP_NAV.get(spec.key, spec.key)
    xmods = ';%d' % (mods + 1) if mods else ''
    if key in _LEGACY_CURSOR:
        letter = _LEGACY_CURSOR[key]
        if mods:
            return ('\x1b[1%s%s' % (xmods, letter)).encode()
        return (('\x1bO' if app_cursor and key != 'kpbegin' else '\x1b[') + letter).encode()
    if key in _LEGACY_TILDE:
        return ('\x1b[%d%s~' % (_LEGACY_TILDE[key], xmods)).encode()
    if key in _LEGACY_SS3_F:
        return (('\x1b[1%s%s' % (xmods, _LEGACY_SS3_F[key])) if mods else '\x1bO' + _LEGACY_SS3_F[key]).encode()
    alt = b'\x1b' if mods & ALT else b''
    if key == 'enter':
        return alt + b'\r'
    if key == 'tab':
        return b'\x1b[Z' if mods & SHIFT else alt + b'\t'
    if key == 'backspace':
        return alt + (b'\x08' if mods & CTRL else b'\x7f')
    if key == 'escape':
        return alt + b'\x1b'
    if key.startswith('kp') and key[2:].isdigit():
        return alt + key[2:].encode()
    if key in _LEGACY_KEYPAD:
        return alt + _LEGACY_KEYPAD[key].encode()
    if key in NAMED_KEYS and key != 'space':
        return None
    ch = ' ' if key == 'space' else key
    if mods & CTRL:
        if 'a' <= ch.lower() <= 'z' and len(ch) == 1:
            return alt + bytes([ord(ch.lower()) - 96])
        if ch in _CTRL_SPECIAL:
            return alt + bytes([_CTRL_SPECIAL[ch]])
    text = spec.text if not (mods & COMMAND_MODS) else (
        KeySpec(spec.key, spec.mods & ~COMMAND_MODS, spec.shifted).text)
    return alt + (text or ch).encode('utf-8')


#: Windows virtual-key codes for win32-input-mode.
_VK = {
    'backspace': 0x08, 'tab': 0x09, 'enter': 0x0D, 'escape': 0x1B, 'space': 0x20, 'pageup': 0x21,
    'pagedown': 0x22, 'end': 0x23, 'home': 0x24, 'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28,
    'insert': 0x2D, 'delete': 0x2E, 'leftshift': 0xA0, 'rightshift': 0xA1, 'leftctrl': 0xA2,
    'rightctrl': 0xA3, 'leftalt': 0xA4, 'rightalt': 0xA5, 'capslock': 0x14, 'pause': 0x13,
    'printscreen': 0x2C, 'numlock': 0x90, 'scrolllock': 0x91, 'menu': 0x5D, 'kpmultiply': 0x6A,
    'kpadd': 0x6B, 'kpseparator': 0x6C, 'kpsubtract': 0x6D, 'kpdecimal': 0x6E, 'kpdivide': 0x6F,
    'kpenter': 0x0D, ';': 0xBA, '=': 0xBB, ',': 0xBC, '-': 0xBD, '.': 0xBE, '/': 0xBF, '`': 0xC0,
    '[': 0xDB, '\\': 0xDC, ']': 0xDD, "'": 0xDE,
}
for _n in range(1, 25):
    _VK['f%d' % _n] = 0x6F + _n
for _d in range(10):
    _VK['kp%d' % _d] = 0x60 + _d
_VK_ENHANCED = {'insert', 'delete', 'home', 'end', 'pageup', 'pagedown', 'left', 'right', 'up', 'down',
                'kpdivide', 'kpenter', 'rightctrl', 'rightalt'}


def encode_win32(spec: KeySpec, action: str) -> Optional[bytes]:
    """
    Encodes a key as win32-input-mode (`CSI Vk ; Sc ; Uc ; Kd ; Cs ; Rc _`), the serialized
    KEY_EVENT_RECORD Windows Terminal sends with mode 9001: key down and key up, so real holds.
    Scan codes are 0 (the engine reads Vk). Returns None for keys with no virtual-key code here.
    """
    key = spec.key
    if len(key) == 1 and key.isalnum() and key.isascii():
        vk = ord(key.upper())
    else:
        vk = _VK.get(key)
    if vk is None:
        return None
    text = spec.text
    uc = ord(text) if text and len(text) == 1 else 0
    if spec.mods & CTRL and len(key) == 1 and 'a' <= key <= 'z':
        uc = ord(key) - 96
    state = 0
    if spec.mods & SHIFT:
        state |= 0x10
    if spec.mods & CTRL:
        state |= 0x08
    if spec.mods & ALT:
        state |= 0x02
    if spec.mods & CAPS:
        state |= 0x80
    if spec.mods & NUM:
        state |= 0x20
    if key in _VK_ENHANCED:
        state |= 0x100
    down = 0 if action == 'release' else 1
    return ('\x1b[%d;0;%d;%d;%d;1_' % (vk, uc, down, state)).encode()


# --------------------------------------------------------------------------------------------------
# What the terminal knows about itself, learned from the app's output
# --------------------------------------------------------------------------------------------------

CSI_RE = re.compile(rb'\[([0-?]*)([ -/]*)([@-~])')
CSI_PARTIAL_RE = re.compile(rb'\[[0-?]*[ -/]*\Z')
ESC_RE = re.compile(rb'([ -/]*)([0-~])')
ESC_PARTIAL_RE = re.compile(rb'[ -/]*\Z')
TEXT_RE = re.compile(rb'[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+')
MAX_STRING_HEAD = 8192
#: 'escape' violations recorded per run before the host only counts them (a run that ignores
#: TERM=dumb would otherwise write one event per frame).
MAX_ESCAPE_VIOLATIONS = 20
#: ptyrun's exit status when the app wrote an ESC byte to a terminal that cannot show escapes.
EXIT_ESCAPES = 5
TEXT_TAIL_KEEP = 65536

STRING_KINDS = {ord(']'): 'osc', ord('P'): 'dcs', ord('_'): 'apc', ord('^'): 'pm', ord('X'): 'sos'}


def char_width(ch: str) -> int:
    """Terminal cell width of one code point: 0 for combining marks and format characters (ZWJ,
    variation selectors), 2 for East Asian wide/fullwidth, else 1. Good enough for CPR replies."""
    o = ord(ch)
    if o < 0x300:
        return 1
    cat = unicodedata.category(ch)
    if cat in ('Mn', 'Me', 'Cf') or 0xFE00 <= o <= 0xFE0F:
        return 0
    if unicodedata.east_asian_width(ch) in ('W', 'F'):
        return 2
    if 0x1F300 <= o <= 0x1FAFF:
        return 2
    return 1


def xterm256_index(r: int, g: int, b: int) -> int:
    """Nearest xterm 256-colour index (colour cube or grey ramp), as a 256-colour terminal maps 38;2."""
    def cube(v: int) -> int:
        return 0 if v < 48 else 1 if v < 115 else (v - 35) // 40
    levels = (0, 95, 135, 175, 215, 255)
    ci = 16 + 36 * cube(r) + 6 * cube(g) + cube(b)
    cr, cg, cb = levels[cube(r)], levels[cube(g)], levels[cube(b)]
    grey_avg = (r + g + b) // 3
    gi = 232 + min(23, max(0, (grey_avg - 3) // 10))
    gv = 8 + 10 * (gi - 232)
    d_cube = (cr - r) ** 2 + (cg - g) ** 2 + (cb - b) ** 2
    d_grey = (gv - r) ** 2 + (gv - g) ** 2 + (gv - b) ** 2
    return gi if d_grey < d_cube else ci


def quantize_sgr(params: str) -> str:
    """Rewrites 38;2;r;g;b / 48;2;… (and colon forms) as 38;5;n, the way a 256-colour terminal
    reports them back through DECRQSS."""
    def repl(m: 're.Match[str]') -> str:
        n = xterm256_index(int(m.group(2)), int(m.group(3)), int(m.group(4)))
        return '%s;5;%d' % (m.group(1), n)
    return re.sub(r'\b([34]8)[;:]2[;:](?:\d*[;:])??(\d+)[;:](\d+)[;:](\d+)', repl, params)


class TermModel:
    """
    The impersonated terminal's view of its own state: DEC modes, kitty keyboard stacks (one per
    screen, as in kitty and Ghostty), the cursor (for CPR), the last SGR (for DECRQSS) and the size.
    It parses the app's output incrementally (sequences may be split across reads), produces the
    replies a real terminal would send, and notes protocol violations such as a DCS sent to a
    terminal that prints it.

    The parser is regex-driven so a 64 KB frame costs little CPU in the harness: plain text runs and
    complete sequences are matched in C, and only partial sequences at a chunk edge are carried over.
    """

    def __init__(self, profile: Profile, cols: int, rows: int, wpx: int, hpx: int) -> None:
        self.profile = profile
        self.cols, self.rows, self.wpx, self.hpx = cols, rows, wpx, hpx
        self.replies: List[Tuple[str, bytes]] = []
        self.violations: List[Tuple[str, str]] = []
        self._carry = b''
        self._string: Optional[str] = None  # kind of the open OSC/DCS/APC/PM/SOS string
        self._string_head = bytearray()
        self._string_bel = False  # the string ended with BEL (OSC replies echo the terminator)
        self._decoder = codecs.getincrementaldecoder('utf-8')('replace')
        self.text_tail = ''
        self.reset()

    # ---- state ----

    def reset(self) -> None:
        """Full reset (RIS): everything back to power-on defaults, kitty stacks emptied."""
        self.modes: Dict[int, bool] = {}
        self.kitty: Dict[bool, List[int]] = {False: [], True: []}
        self.alt = False
        self.row = 0
        self.col = 0
        self.saved_cursor = (0, 0)
        self.sgr = '0'
        self.top, self.bottom = 0, self.rows - 1

    def mode(self, n: int) -> bool:
        """Whether DEC private mode n is on (autowrap and cursor-visible default to on)."""
        return self.modes.get(n, n in (7, 25))

    def kitty_flags(self) -> int:
        """Kitty keyboard flags in effect on the current screen (0 when the profile lacks the protocol)."""
        if not self.profile.kitty_keyboard:
            return 0
        stack = self.kitty[self.alt]
        return stack[-1] if stack else 0

    def mouse_tracking(self) -> int:
        """The mouse tracking mode in effect: 1003, 1002, 1000, 9 (X10) or 0."""
        for m in (1003, 1002, 1000, 9):
            if self.mode(m):
                return m
        return 0

    def resize(self, cols: int, rows: int, wpx: int, hpx: int) -> None:
        self.cols, self.rows, self.wpx, self.hpx = cols, rows, wpx, hpx
        self.top, self.bottom = 0, rows - 1
        self.row = min(self.row, rows - 1)
        self.col = min(self.col, cols)

    def size_report(self) -> bytes:
        """In-band resize report (2048): `CSI 48 ; rows ; cols ; hpx ; wpx t`."""
        return ('\x1b[48;%d;%d;%d;%dt' % (self.rows, self.cols, self.hpx, self.wpx)).encode()

    def cell_px(self) -> Tuple[int, int]:
        return (self.wpx // max(1, self.cols), self.hpx // max(1, self.rows))

    # ---- parsing ----

    def feed(self, data: bytes) -> None:
        """Consumes app output; replies and violations accumulate in .replies / .violations."""
        if self._string is not None:
            data = self._continue_string(data)
            if data is None:
                return
        buf = self._carry + data if self._carry else data
        self._carry = b''
        i, n = 0, len(buf)
        while i < n:
            j = buf.find(b'\x1b', i)
            if j < 0:
                self._text(buf[i:])
                return
            if j > i:
                self._text(buf[i:j])
            if j + 1 >= n:
                self._carry = buf[j:]
                return
            c = buf[j + 1]
            if c == 0x5B:  # '['
                m = CSI_RE.match(buf, j + 1)
                if m:
                    self._csi(m.group(1).decode('latin-1'), m.group(2).decode('latin-1'), chr(m.group(3)[0]))
                    i = m.end()
                    continue
                if CSI_PARTIAL_RE.match(buf, j + 1) and n - j < 512:
                    self._carry = buf[j:]
                    return
                i = j + 2  # malformed: drop ESC [ and go on
                continue
            if c in STRING_KINDS:
                self._string = STRING_KINDS[c]
                self._string_head = bytearray()
                rest = self._continue_string(buf[j + 2:])
                if rest is None:
                    return
                buf, i, n = rest, 0, len(rest)
                continue
            m = ESC_RE.match(buf, j + 1)
            if m:
                self._esc(m.group(1).decode('latin-1'), chr(m.group(2)[0]))
                i = m.end()
                continue
            if ESC_PARTIAL_RE.match(buf, j + 1):
                self._carry = buf[j:]
                return
            i = j + 1

    def _continue_string(self, data: bytes) -> Optional[bytes]:
        """Scans an open string for its end and returns the bytes after it, or None when the string
        continues past this chunk. As in the VT500 parser real terminals use, any ESC ends the string
        and starts the next sequence (ST is ESC \\, a no-op escape), and BEL also ends an OSC. Only
        the first 8 KB are kept: queries are short, and kitty image payloads can be megabytes."""
        bel = data.find(b'\x07') if self._string == 'osc' else -1
        esc = data.find(b'\x1b')
        if bel >= 0 and (esc < 0 or bel < esc):
            end, rest = bel, data[bel + 1:]
        elif esc >= 0:
            end, rest = esc, data[esc:]
        else:
            room = MAX_STRING_HEAD - len(self._string_head)
            if room > 0:
                self._string_head += data[:room]
            return None
        room = MAX_STRING_HEAD - len(self._string_head)
        if room > 0:
            self._string_head += data[:min(end, room)]
        self._string_bel = end == bel
        self._finish_string()
        return rest

    def _finish_string(self) -> None:
        kind = self._string
        payload = bytes(self._string_head)
        bel = self._string_bel
        self._string = None
        self._string_head = bytearray()
        self._string_bel = False
        if kind == 'osc':
            self._osc(payload.decode('utf-8', 'replace'), bel)
        elif kind == 'dcs':
            self._dcs(payload.decode('latin-1'))
        elif kind == 'apc':
            self._apc(payload.decode('latin-1'))
        elif kind in ('pm', 'sos') and self.profile.dcs == 'print':
            self.violations.append((kind, payload[:80].decode('latin-1')))

    def _text(self, seg: bytes) -> None:
        for m in TEXT_RE.finditer(seg):
            s = m.group()
            if len(s) == 1 and (s[0] < 0x20 or s[0] == 0x7F):
                self._control(s[0])
            elif s.isascii():
                self._advance(len(s))
                self._tail(s.decode('ascii'))
            else:
                text = self._decoder.decode(s)
                for ch in text:
                    w = char_width(ch)
                    if w:
                        self._advance(w)
                self._tail(text)

    def _tail(self, s: str) -> None:
        self.text_tail += s
        if len(self.text_tail) > 2 * TEXT_TAIL_KEEP:
            self.text_tail = self.text_tail[-TEXT_TAIL_KEEP:]

    def _advance(self, cells: int) -> None:
        """Moves the cursor over printed cells with deferred wrap (col == cols means 'wrap next')."""
        autowrap = self.mode(7)
        while cells > 0:
            if self.col >= self.cols:
                if not autowrap:
                    self.col = self.cols - 1
                else:
                    self.col = 0
                    self._linefeed()
            take = min(cells, self.cols - self.col)
            self.col += take
            cells -= take

    def _linefeed(self) -> None:
        if self.row == self.bottom:
            return  # scrolls; the cursor stays on the bottom margin
        self.row = min(self.row + 1, self.rows - 1)

    def _control(self, b: int) -> None:
        if b == 0x0D:
            self.col = 0
            self._tail('\n')
        elif b in (0x0A, 0x0B, 0x0C):
            self._linefeed()
            self._tail('\n')
        elif b == 0x08:
            self.col = max(0, min(self.col, self.cols - 1) - 1)
        elif b == 0x09:
            self.col = min(self.cols - 1, (self.col // 8 + 1) * 8)

    def _esc(self, inter: str, final: str) -> None:
        if inter:
            return  # charset designations and the like
        if final == 'c':
            self.reset()
        elif final == '7':
            self.saved_cursor = (self.row, self.col)
        elif final == '8':
            self.row, self.col = self.saved_cursor
        elif final == 'D':
            self._linefeed()
        elif final == 'E':
            self._linefeed()
            self.col = 0
        elif final == 'M':
            self.row = max(self.top if self.row >= self.top else 0, self.row - 1)

    def _reply(self, what: str, data: str) -> None:
        self.replies.append((what, data.encode('utf-8')))

    def _csi(self, params: str, inter: str, final: str) -> None:
        prefix = ''
        if params[:1] in ('?', '>', '<', '='):
            prefix, params = params[0], params[1:]
        p = self.profile

        def num(idx: int, default: int) -> int:
            parts = params.split(';')
            if idx >= len(parts):
                return default
            v = parts[idx].split(':')[0]
            return int(v) if v.isdigit() else default

        if inter == '$' and final == 'p':
            mode = num(0, 0)
            if p.decrqm_prints:
                self.violations.append(('decrqm', '%s%s$p' % (prefix, params)))
            if not p.decrqm or (p.decrqm_only is not None and mode not in p.decrqm_only):
                return
            if prefix == '?':
                if mode in p.permanent:
                    value = p.permanent[mode]
                elif mode in p.modes:
                    value = 1 if self.mode(mode) else 2
                else:
                    value = 0
                self._reply('decrqm', '\x1b[?%d;%d$y' % (mode, value))
            else:
                self._reply('decrqm', '\x1b[%d;%d$y' % (mode, 2 if mode in (4, 20) else 0))
            return
        if inter:
            return
        if final == 'm' and not prefix:
            self.sgr = params or '0'
            return
        if final in 'hl' and prefix == '?':
            for part in params.split(';'):
                if part.isdigit():
                    self._set_mode(int(part), final == 'h')
            return
        if final == 'c':
            if prefix == '' and params in ('', '0') and p.da1 is not None:
                self._reply('da1', '\x1b[' + p.da1)
            elif prefix == '>' and params in ('', '0') and p.da2 is not None:
                self._reply('da2', '\x1b[' + p.da2)
            return
        if final == 'n':
            if p.da1 is None:
                return  # a dumb terminal answers nothing
            if prefix == '' and params == '5':
                self._reply('dsr', '\x1b[0n')
            elif prefix == '' and params == '6':
                self._reply('cpr', '\x1b[%d;%dR' % (self.row + 1, min(self.col, self.cols - 1) + 1))
            elif prefix == '?' and params == '6':
                self._reply('cpr', '\x1b[?%d;%d;1R' % (self.row + 1, min(self.col, self.cols - 1) + 1))
            elif prefix == '?' and params == '996' and p.theme_reports:
                self._reply('theme', '\x1b[?997;%dn' % (1 if _is_dark(p.bg) else 2))
            return
        if final == 'q' and prefix == '>':
            if p.xtversion is not None and params in ('', '0'):
                self._reply('xtversion', '\x1bP>|%s\x1b\\' % p.xtversion)
            return
        if final == 'u':
            if prefix == '':
                if not params:
                    self.row, self.col = self.saved_cursor  # SCORC
                return
            if not p.kitty_keyboard:
                return
            stack = self.kitty[self.alt]
            if prefix == '?':
                self._reply('kitty-flags', '\x1b[?%du' % (stack[-1] if stack else 0))
            elif prefix == '>':
                stack.append(num(0, 0) & 0x1F)
                if len(stack) > 32:
                    del stack[0]
            elif prefix == '<':
                count = max(1, num(0, 1))
                del stack[max(0, len(stack) - count):]
            elif prefix == '=':
                flags, how = num(0, 0) & 0x1F, num(1, 1)
                cur = stack[-1] if stack else 0
                new = flags if how == 1 else (cur | flags) if how == 2 else (cur & ~flags) if how == 3 else cur
                if stack:
                    stack[-1] = new
                else:
                    stack.append(new)
            return
        if final == 't' and not prefix:
            op = num(0, 0)
            if op not in p.window_reports:
                return
            if op == 18:
                self._reply('window', '\x1b[8;%d;%dt' % (self.rows, self.cols))
            elif op == 14:
                self._reply('window', '\x1b[4;%d;%dt' % (self.hpx, self.wpx))
            elif op == 16:
                cw, ch = self.cell_px()
                self._reply('window', '\x1b[6;%d;%dt' % (ch, cw))
            return
        if prefix:
            return
        # Cursor movement, for CPR.
        if final in 'Hf':
            self.row = min(max(num(0, 1), 1), self.rows) - 1
            self.col = min(max(num(1, 1), 1), self.cols) - 1
        elif final == 'A':
            self.row = max(0, self.row - max(1, num(0, 1)))
        elif final in 'Be':
            self.row = min(self.rows - 1, self.row + max(1, num(0, 1)))
        elif final in 'Ca':
            self.col = min(self.cols - 1, self.col + max(1, num(0, 1)))
        elif final == 'D':
            self.col = max(0, min(self.col, self.cols - 1) - max(1, num(0, 1)))
        elif final == 'E':
            self.row = min(self.rows - 1, self.row + max(1, num(0, 1)))
            self.col = 0
        elif final == 'F':
            self.row = max(0, self.row - max(1, num(0, 1)))
            self.col = 0
        elif final in 'G`':
            self.col = min(max(num(0, 1), 1), self.cols) - 1
        elif final == 'd':
            self.row = min(max(num(0, 1), 1), self.rows) - 1
        elif final == 'r':
            self.top = max(num(0, 1), 1) - 1
            self.bottom = min(num(1, self.rows), self.rows) - 1
            self.row, self.col = 0, 0
        elif final == 's' and not params:
            self.saved_cursor = (self.row, self.col)

    def _set_mode(self, mode: int, on: bool) -> None:
        if mode in (47, 1047, 1049):
            if on and not self.alt:
                if mode == 1049:
                    self.saved_cursor = (self.row, self.col)
                self.alt = True
            elif not on and self.alt:
                self.alt = False
                if mode == 1049:
                    self.row, self.col = self.saved_cursor
        if mode == 1048:
            if on:
                self.saved_cursor = (self.row, self.col)
            else:
                self.row, self.col = self.saved_cursor
        was = self.mode(mode)
        self.modes[mode] = on
        if mode == 2048 and on and not was and 2048 in self.profile.modes:
            # Terminals with in-band resize report the size as soon as it is switched on.
            self.replies.append(('resize-report', self.size_report()))

    def _osc(self, data: str, bel: bool) -> None:
        p = self.profile
        st = '\x07' if bel else '\x1b\\'
        code, _, rest = data.partition(';')
        if not p.osc_colors:
            return
        if code in ('10', '11', '12') and rest == '?':
            color = {'10': p.fg, '11': p.bg, '12': p.fg}[code]
            self._reply('osc' + code, '\x1b]%s;%s%s' % (code, _xcolor(color), st))
        elif code == '4':
            parts = rest.split(';')
            out = []
            for k in range(0, len(parts) - 1, 2):
                if parts[k + 1] == '?' and parts[k].isdigit():
                    idx = int(parts[k])
                    out.append('\x1b]4;%d;%s%s' % (idx, _xcolor(_palette_hex(idx)), st))
            if out:
                self._reply('osc4', ''.join(out))

    def _dcs(self, data: str) -> None:
        p = self.profile
        if p.dcs == 'print':
            self.violations.append(('dcs', data[:80]))
            return
        if p.dcs != 'answer':
            return
        if data.startswith('+q'):
            out = []
            for hexname in data[2:].split(';'):
                try:
                    name = bytes.fromhex(hexname).decode('latin-1')
                except ValueError:
                    continue
                if name in p.xtgettcap:
                    out.append('\x1bP1+r%s=%s\x1b\\' % (hexname, p.xtgettcap[name].encode('latin-1').hex()))
                else:
                    out.append('\x1bP0+r%s\x1b\\' % hexname)
            if out:
                self._reply('xtgettcap', ''.join(out))
        elif data.startswith('$q') and p.decrqss:
            what = data[2:]
            if what == 'm':
                sgr = self.sgr if p.color_bits >= 24 else quantize_sgr(self.sgr)
                body = sgr if sgr.startswith('0') else '0;' + sgr
                self._reply('decrqss', '\x1bP1$r%sm\x1b\\' % body)
            elif what == 'r':
                self._reply('decrqss', '\x1bP1$r%d;%dr\x1b\\' % (self.top + 1, self.bottom + 1))
            else:
                self._reply('decrqss', '\x1bP0$r\x1b\\')

    def _apc(self, data: str) -> None:
        p = self.profile
        if p.apc == 'print':
            self.violations.append(('apc', data[:80]))
            return
        if not data.startswith('G') or not p.kitty_graphics or p.apc != 'answer':
            return
        control = data[1:].split(';', 1)[0]
        keys = dict(kv.split('=', 1) for kv in control.split(',') if '=' in kv)
        if 'i' not in keys or keys.get('q', '0') not in ('0', ''):
            return
        ident = 'i=%s' % keys['i'] + (',I=%s' % keys['I'] if 'I' in keys else '')
        self._reply('kitty-graphics', '\x1b_G%s;OK\x1b\\' % ident)


def _xcolor(hex6: str) -> str:
    r, g, b = hex6[0:2], hex6[2:4], hex6[4:6]
    return 'rgb:%s%s/%s%s/%s%s' % (r, r, g, g, b, b)


def _is_dark(hex6: str) -> bool:
    r, g, b = int(hex6[0:2], 16), int(hex6[2:4], 16), int(hex6[4:6], 16)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 128


_BASE16 = ('000000', 'cd3131', '0dbc79', 'e5e510', '2472c8', 'bc3fbc', '11a8cd', 'e5e5e5',
           '666666', 'f14c4c', '23d18b', 'f5f543', '3b8eea', 'd670d6', '29b8db', 'ffffff')


def _palette_hex(i: int) -> str:
    if i < 16:
        return _BASE16[i]
    if i < 232:
        i -= 16
        lv = (0, 95, 135, 175, 215, 255)
        return '%02x%02x%02x' % (lv[i // 36], lv[(i // 6) % 6], lv[i % 6])
    g = 8 + (i - 232) * 10
    return '%02x%02x%02x' % (g, g, g)


# --------------------------------------------------------------------------------------------------
# Mouse
# --------------------------------------------------------------------------------------------------

BUTTON_CODES = {'left': 0, 'middle': 1, 'right': 2, 'none': 3, 'back': 128, 'forward': 129}
WHEEL_CODES = {'up': 64, 'down': 65, 'left': 66, 'right': 67}


def encode_mouse(model: TermModel, kind: str, button: str, col: int, row: int, mods: int = 0) -> bytes:
    """
    Encodes one mouse report the way the terminal would with the app's current modes: nothing when
    tracking is off (or a move the tracking level does not report), SGR (1006) when on, pixel SGR
    (1016, 1-based) at the cell's centre, else the X10/normal `CSI M` bytes. `kind` is down, up, move or
    wheel (button = direction). Cells are zero-based, like the engine's MouseInputEvent.
    """
    tracking = model.mouse_tracking()
    if not tracking:
        return b''
    if kind == 'move' and not (tracking == 1003 or (tracking == 1002 and button != 'none')):
        return b''
    if kind == 'up' and tracking == 9:
        return b''
    if kind == 'wheel':
        cb = WHEEL_CODES[button]
    else:
        cb = BUTTON_CODES[button]
        if kind == 'move':
            cb += 32
    if mods & SHIFT:
        cb |= 4
    if mods & (ALT | META):
        cb |= 8
    if mods & CTRL:
        cb |= 16
    col = max(0, min(col, model.cols - 1))
    row = max(0, min(row, model.rows - 1))
    if model.mode(1006):
        final = 'm' if kind == 'up' else 'M'
        if model.mode(1016):
            # SGR-Pixels coordinates are 1-based like SGR cell coordinates (xterm adds 1 in both
            # modes); the engine's decoder subtracts that 1 again. The centre pixel of the cell.
            cw, ch = model.cell_px()
            x, y = col * cw + cw // 2 + 1, row * ch + ch // 2 + 1
        else:
            x, y = col + 1, row + 1
        return ('\x1b[<%d;%d;%d%s' % (cb, x, y, final)).encode()
    if kind == 'up':
        cb = (cb & ~3) | 3
    return bytes([0x1B, 0x5B, 0x4D, 32 + min(cb, 223), 32 + min(col + 1, 223), 32 + min(row + 1, 223)])


# --------------------------------------------------------------------------------------------------
# DSL
# --------------------------------------------------------------------------------------------------

class ScriptError(Exception):
    """A malformed script line (exit 2) or a failed expectation (exit 3)."""

    def __init__(self, msg: str, code: int = 2) -> None:
        super().__init__(msg)
        self.code = code


_ESCAPES = {'n': '\n', 'r': '\r', 't': '\t', 'e': '\x1b', '0': '\x00', '\\': '\\', '"': '"', "'": "'", 'a': '\x07',
            'b': '\x08'}


def tokenize(script: str) -> List[List[str]]:
    """
    Splits a script into commands (newline or ';' separated) of tokens (whitespace separated, with
    "double" or 'single' quoted strings supporting \\n \\r \\t \\e \\xHH \\u{H…} escapes). '#' starts a
    comment outside quotes.
    """
    commands: List[List[str]] = []
    tokens: List[str] = []
    cur: List[str] = []
    in_token = False
    i, n = 0, len(script)
    while i < n:
        c = script[i]
        if c in '"\'':
            quote = c
            i += 1
            in_token = True
            while True:
                if i >= n:
                    raise ScriptError('unterminated string in script')
                c = script[i]
                if c == quote:
                    i += 1
                    break
                if c == '\\' and i + 1 < n:
                    e = script[i + 1]
                    if e == 'x' and i + 3 < n + 1:
                        cur.append(chr(int(script[i + 2:i + 4], 16)))
                        i += 4
                        continue
                    if e == 'u' and script[i + 2:i + 3] == '{':
                        close = script.index('}', i)
                        cur.append(chr(int(script[i + 3:close], 16)))
                        i = close + 1
                        continue
                    cur.append(_ESCAPES.get(e, e))
                    i += 2
                    continue
                cur.append(c)
                i += 1
            continue
        if c == '#' and not in_token:
            while i < n and script[i] != '\n':
                i += 1
            continue
        if c in ' \t\r':
            if in_token:
                tokens.append(''.join(cur))
                cur, in_token = [], False
            i += 1
            continue
        if c in ';\n':
            if in_token:
                tokens.append(''.join(cur))
                cur, in_token = [], False
            if tokens:
                commands.append(tokens)
            tokens = []
            i += 1
            continue
        cur.append(c)
        in_token = True
        i += 1
    if in_token:
        tokens.append(''.join(cur))
    if tokens:
        commands.append(tokens)
    return commands


_DURATION_RE = re.compile(r'^(\d+(?:\.\d+)?)(ms|s|m)?$')


def parse_duration(token: str) -> float:
    """'500', '500ms', '1.5s', '2m' -> seconds."""
    m = _DURATION_RE.match(token.strip())
    if not m:
        raise ScriptError('bad duration %r (use 500, 500ms, 1.5s)' % token)
    value = float(m.group(1))
    unit = m.group(2) or 'ms'
    return value / 1000.0 if unit == 'ms' else value * 60.0 if unit == 'm' else value


def parse_size(token: str) -> Tuple[int, int]:
    m = re.match(r'^(\d+)x(\d+)$', token)
    if not m:
        raise ScriptError('bad size %r (use 120x40)' % token)
    return int(m.group(1)), int(m.group(2))


SIGNALS = {
    name[3:]: getattr(signal, name)
    for name in ('SIGTERM', 'SIGKILL', 'SIGTSTP', 'SIGCONT', 'SIGINT', 'SIGHUP', 'SIGWINCH', 'SIGQUIT',
                 'SIGUSR1', 'SIGUSR2', 'SIGSTOP', 'SIGPIPE', 'SIGALRM')
}


def signal_name(signum: int) -> str:
    for k, v in SIGNALS.items():
        if v == signum:
            return k
    return str(signum)


# --------------------------------------------------------------------------------------------------
# The pty host
# --------------------------------------------------------------------------------------------------

class Recorder:
    """Writes NDJSON events to a file and/or a stream (control mode streams them live)."""

    def __init__(self, path: Optional[str], stream) -> None:
        self.file = open(path, 'w', buffering=1, encoding='utf-8') if path and path != '-' else None
        self.stream = stream if stream is not None else (sys.stdout if path == '-' else None)
        self.t0 = time.monotonic()

    def now(self) -> float:
        return round((time.monotonic() - self.t0) * 1000.0, 3)

    def emit(self, obj: Dict) -> None:
        obj.setdefault('t', self.now())
        line = json.dumps(obj, separators=(',', ':'), ensure_ascii=False) + '\n'
        if self.file:
            self.file.write(line)
        if self.stream:
            self.stream.write(line)
            self.stream.flush()

    def bytes_event(self, kind: str, data: bytes, **extra) -> None:
        obj = {'type': kind, 't': self.now(), 'b64': base64.b64encode(data).decode('ascii')}
        obj.update(extra)
        self.emit(obj)

    def close(self) -> None:
        if self.file:
            self.file.close()
            self.file = None


def _session_leader(argv: Sequence[str], env: Dict[str, str], cwd: Optional[str], master: int, slave: int,
                    status_w: int, life_r: int) -> None:
    """
    Runs in the forked child: becomes a session leader with the pty as its controlling terminal,
    then forks the command as the foreground job in its own process group, like an interactive
    shell does. Without this the command would be in an orphaned process group, where the kernel
    discards SIGTSTP, so suspend could never be tested. Reports the job's pid and every state
    change (stopped, continued, exited with rusage) to the harness as JSON lines on status_w.

    Like a shell it forwards SIGHUP (plus SIGCONT, so a stopped job sees it) to the job. It also
    watches `life_r`, a pipe whose write end only the harness holds: EOF there means the harness
    died (say, SIGKILLed by a test runner), and then the job is hung up and, if it lingers, killed.
    Without that, the job and this leader would outlive the harness forever.
    """
    def report(obj: Dict) -> None:
        try:
            os.write(status_w, (json.dumps(obj) + '\n').encode())
        except OSError:
            pass  # the harness is gone; keep reaping so the job does not linger

    try:
        os.close(master)
        # Stdio of the harness is a pipe to its caller; holding it open would keep the caller
        # waiting for EOF after the harness itself exited.
        devnull = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(devnull, fd)
        os.close(devnull)
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        for s in (signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTIN, signal.SIGTTOU):
            signal.signal(s, signal.SIG_IGN)
        exec_r, exec_w = os.pipe()  # close-on-exec: EOF means the exec worked
        pid = os.fork()
        if pid == 0:
            step = 'pipes'
            try:
                os.close(exec_r)
                os.close(status_w)
                os.close(life_r)
                step = 'setpgid'
                again(lambda: os.setpgid(0, 0))
                step = 'tcsetpgrp'
                again(lambda: os.tcsetpgrp(slave, os.getpid()))  # SIGTTOU is ignored here, so this is allowed
                step = 'terminal'
                # Python ignores SIGPIPE and SIGXFSZ; a shell's children get the defaults.
                for s in (signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTIN, signal.SIGTTOU,
                          signal.SIGPIPE, signal.SIGXFSZ, signal.SIGHUP, signal.SIGCHLD):
                    signal.signal(s, signal.SIG_DFL)
                os.dup2(slave, 0)
                os.dup2(slave, 1)
                os.dup2(slave, 2)
                if slave > 2:
                    os.close(slave)
                if cwd:
                    os.chdir(cwd)
                step = 'exec'
                again(lambda: os.execvpe(argv[0], list(argv), env))
            except BaseException as e:  # noqa: BLE001 - report anything, then die
                try:
                    os.write(exec_w, ('%s: %s (at %s)' % (argv[0], e, step)).encode())
                finally:
                    os._exit(127)
        os.close(exec_w)

        def hang_up_job() -> None:
            for sig in (signal.SIGHUP, signal.SIGCONT):
                try:
                    os.killpg(pid, sig)
                except OSError:
                    pass

        # Installed before the pid is reported, so a hangup can never reach a default handler.
        signal.signal(signal.SIGHUP, lambda _s, _f: hang_up_job())
        try:
            os.setpgid(pid, pid)
        except OSError:
            pass  # the child already did it (or already exec'd)
        err = b''
        while True:
            chunk = os.read(exec_r, 4096)
            if not chunk:
                break
            err += chunk
        os.close(exec_r)
        report({'pid': pid, 'error': err.decode('utf-8', 'replace') if err else None})

        # SIGCHLD wakes the select below through the wakeup fd, so exits are reported at once.
        wake_r, wake_w = os.pipe()
        os.set_blocking(wake_r, False)
        os.set_blocking(wake_w, False)
        signal.set_wakeup_fd(wake_w)
        signal.signal(signal.SIGCHLD, lambda _s, _f: None)
        host_gone = False
        kill_at: Optional[float] = None  # when to SIGKILL a job that ignored the hangup
        stopped = False
        while True:
            try:
                done, status, ru = os.wait4(pid, os.WNOHANG | os.WUNTRACED | os.WCONTINUED)
            except ChildProcessError:
                break
            if done == 0:
                timeout = None if kill_at is None else max(0.0, kill_at - time.monotonic())
                if stopped:
                    # macOS sends no SIGCHLD when a stopped job continues: poll for it.
                    timeout = 0.02 if timeout is None else min(timeout, 0.02)
                watch = [wake_r] if host_gone else [wake_r, life_r]
                ready, _, _ = select.select(watch, [], [], timeout)
                if wake_r in ready:
                    try:
                        os.read(wake_r, 512)
                    except OSError:
                        pass
                if life_r in ready and not host_gone:
                    host_gone = True
                    hang_up_job()  # the harness died: close the "window"
                    kill_at = time.monotonic() + 2.0
                elif kill_at is not None and time.monotonic() >= kill_at:
                    kill_at = None
                    try:
                        os.killpg(pid, signal.SIGKILL)
                    except OSError:
                        pass
                continue
            if os.WIFSTOPPED(status):
                stopped = True
                report({'state': 'stopped', 'signal': signal_name(os.WSTOPSIG(status))})
            elif os.WIFCONTINUED(status):
                # macOS reports a SIGCONT even to a job that was running; only a resume is news.
                if stopped:
                    stopped = False
                    report({'state': 'continued'})
            else:
                code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else None
                sig = signal_name(os.WTERMSIG(status)) if os.WIFSIGNALED(status) else None
                maxrss = ru.ru_maxrss if sys.platform == 'darwin' else ru.ru_maxrss * 1024
                report({'state': 'exited', 'code': code, 'signal': sig, 'user': ru.ru_utime, 'sys': ru.ru_stime,
                        'maxrss': maxrss})
                break
    except BaseException as e:  # noqa: BLE001
        report({'state': 'exited', 'code': 126, 'signal': None, 'error': str(e)})
    os._exit(0)


class PtyHost:
    """
    Owns the pty master, the spawned job and the event loop. All waiting goes through pump(), which
    reads output, answers queries (optionally after --reply-delay), flushes queued input and watches
    the job's state, so the app is never starved while a script sleeps.
    """

    def __init__(self, argv: Sequence[str], profile: Profile, cols: int, rows: int, wpx: int, hpx: int,
                 env: Dict[str, str], cwd: Optional[str], recorder: Recorder, reply_delay: float = 0.0,
                 control_fd: Optional[int] = None, no_escapes: Optional[bool] = None) -> None:
        self.profile = profile
        self.rec = recorder
        #: Flag every ESC byte the app writes (None: the profile decides; on for dumb).
        self.no_escapes = profile.no_escapes if no_escapes is None else no_escapes
        #: ESC bytes seen while no_escapes is on, and the output chunks that carried them.
        self.escape_bytes = 0
        self.escape_chunks = 0
        self.model = TermModel(profile, cols, rows, wpx, hpx)
        self.reply_delay = reply_delay
        self.pending_replies: List[Tuple[float, str, bytes]] = []
        self.wbuf = bytearray()
        self.control_fd = control_fd
        self.control_buf = b''
        self.control_lines: List[str] = []
        self.control_eof = False
        self.job_pid: Optional[int] = None
        self.job_state = 'starting'
        self.exit_info: Optional[Dict] = None
        self.master_open = True
        self.master_eof = False
        self.drain_deadline: Optional[float] = None
        self.out_bytes = 0
        self.spawn_error: Optional[str] = None
        self.exit_emitted = False
        self.hung_up = False

        master, slave = os.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, wpx, hpx))
        status_r, status_w = os.pipe()
        life_r, self._life_w = os.pipe()  # never written: its EOF tells the leader we died
        pid = os.fork()
        if pid == 0:
            os.close(status_r)
            os.close(self._life_w)
            _session_leader(argv, env, cwd, master, slave, status_w, life_r)
        os.close(slave)
        os.close(status_w)
        os.close(life_r)
        self.leader_pid = pid
        self.master = master
        self.status_r: Optional[int] = status_r
        self.status_buf = b''
        fl = fcntl.fcntl(master, fcntl.F_GETFL)
        fcntl.fcntl(master, fcntl.F_SETFL, fl | os.O_NONBLOCK)
        self.rec.emit({
            'type': 'start', 'v': RECORDING_VERSION, 't': 0.0, 'argv': list(argv), 'profile': profile.name,
            'cols': cols, 'rows': rows, 'wpx': wpx, 'hpx': hpx, 'fg': profile.fg, 'bg': profile.bg,
            'term': env.get('TERM'), 'time': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        })
        # Wait for the job's pid so signals can be aimed at its process group right away.
        self.pump(cond=lambda: self.job_pid is not None or self.exit_info is not None, until=time.monotonic() + 10)

    # ---- I/O loop ----

    @property
    def finished(self) -> bool:
        """The job exited and its last output was read (or the drain grace ran out)."""
        if self.exit_info is None:
            return False
        if self.master_eof or not self.master_open:
            return True
        return self.drain_deadline is not None and time.monotonic() >= self.drain_deadline

    def pump(self, until: Optional[float] = None, cond: Optional[Callable[[], bool]] = None) -> bool:
        """Runs the loop until `cond()` is true (returns True), the time `until` passes or the job has
        finished (returns False)."""
        while True:
            self._flush_replies()
            self._emit_exit_when_drained()
            if cond is not None and cond():
                return True
            now = time.monotonic()
            if until is not None and now >= until:
                return False
            if self.finished:
                return False
            timeout = 0.05
            if until is not None:
                timeout = min(timeout, max(0.0, until - now))
            if self.pending_replies:
                timeout = min(timeout, max(0.0, self.pending_replies[0][0] - now))
            if self.drain_deadline is not None:
                timeout = min(timeout, max(0.0, self.drain_deadline - now))
            rlist = []
            if self.master_open and not self.master_eof:
                rlist.append(self.master)
            if self.status_r is not None:
                rlist.append(self.status_r)
            if self.control_fd is not None and not self.control_eof:
                rlist.append(self.control_fd)
            wlist = [self.master] if self.wbuf and self.master_open and not self.master_eof else []
            try:
                r, w, _ = select.select(rlist, wlist, [], timeout)
            except InterruptedError:
                continue
            if self.status_r is not None and self.status_r in r:
                self._read_status()
            if self.master_open and self.master in r:
                self._read_master()
            if w:
                self._write_master()
            if self.control_fd is not None and self.control_fd in r:
                self._read_control()

    def _emit_exit_when_drained(self) -> None:
        """Records the exit as soon as the job's last output is in, so events that follow (a mark at
        the end of a script, say) are correctly ordered after it."""
        if self.exit_info is not None and not self.exit_emitted and self.finished:
            self.exit_emitted = True
            self.rec.emit(dict(self.exit_info))

    def drain_now(self) -> None:
        """Reads whatever output is already waiting, so a mark lands after it."""
        self.pump(until=time.monotonic())
        self._read_pending_output()

    def _read_pending_output(self) -> None:
        """Reads output already queued in the pty (bounded, never blocks)."""
        for _ in range(64):
            if not (self.master_open and not self.master_eof):
                return
            r, _, _ = select.select([self.master], [], [], 0)
            if not r:
                return
            self._read_master()
            self._flush_replies()

    def _read_master(self) -> None:
        try:
            data = os.read(self.master, 65536)
        except OSError as e:
            if e.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                return
            if e.errno == errno.EIO:  # Linux: the slave side is closed
                self.master_eof = True
                return
            raise
        if not data:
            self.master_eof = True
            return
        self.out_bytes += len(data)
        self.rec.bytes_event('out', data)
        if self.no_escapes:
            self._check_escapes(data)
        self.model.feed(data)
        for kind, detail in self.model.violations:
            self.rec.emit({'type': 'violation', 'what': kind, 'detail': detail})
            print('ptyrun: violation: %s sent to %s (%r)' % (kind.upper(), self.profile.name, detail[:40]),
                  file=sys.stderr)
        self.model.violations.clear()
        if self.model.replies:
            due = time.monotonic() + self.reply_delay
            for what, payload in self.model.replies:
                self.pending_replies.append((due, what, payload))
            self.model.replies.clear()
            self._flush_replies()

    def _check_escapes(self, data: bytes) -> None:
        """With no_escapes on, records a chunk that carries ESC as an 'escape' violation (the first
        MAX_ESCAPE_VIOLATIONS of them; later ones are only counted). The detail starts at the first
        ESC so the offending sequence is visible."""
        n = data.count(b'\x1b')
        if not n:
            return
        self.escape_bytes += n
        self.escape_chunks += 1
        if self.escape_chunks > MAX_ESCAPE_VIOLATIONS:
            return
        at = data.find(b'\x1b')
        detail = data[at:at + 40].decode('latin-1')
        self.rec.emit({'type': 'violation', 'what': 'escape', 'detail': detail})
        print('ptyrun: violation: ESC byte sent to %s (%r)' % (self.profile.name, detail[:24]), file=sys.stderr)
        if self.escape_chunks == MAX_ESCAPE_VIOLATIONS:
            self.rec.emit({'type': 'note', 'level': 'warn',
                           'msg': 'more escapes follow; only the first %d chunks are recorded as violations'
                                  % MAX_ESCAPE_VIOLATIONS})

    def _flush_replies(self) -> None:
        if self.hung_up:
            self.pending_replies.clear()  # nobody is there to answer
            return
        now = time.monotonic()
        while self.pending_replies and self.pending_replies[0][0] <= now:
            _, what, payload = self.pending_replies.pop(0)
            self.rec.bytes_event('reply', payload, what=what)
            self.wbuf += payload
        if self.wbuf:
            self._write_master()

    def _write_master(self) -> None:
        if not self.wbuf or not self.master_open or self.master_eof:
            return
        try:
            n = os.write(self.master, bytes(self.wbuf[:4096]))
            del self.wbuf[:n]
        except OSError as e:
            if e.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                return
            if e.errno == errno.EIO:
                self.wbuf.clear()
                return
            raise

    def _read_status(self) -> None:
        try:
            data = os.read(self.status_r, 4096)
        except OSError:
            data = b''
        if not data:
            os.close(self.status_r)
            self.status_r = None
            if self.exit_info is None:
                self._set_exit({'code': None, 'signal': None, 'user': 0.0, 'sys': 0.0, 'maxrss': 0,
                                'error': 'session leader vanished'})
            return
        self.status_buf += data
        while b'\n' in self.status_buf:
            line, _, self.status_buf = self.status_buf.partition(b'\n')
            msg = json.loads(line.decode())
            # Whatever the job wrote before it stopped is already in the pty: record it first, so
            # a teardown written just before SIGSTOP comes before the 'stopped' event.
            self._read_pending_output()
            if 'pid' in msg:
                self.job_pid = msg['pid']
                self.job_state = 'running'
                if msg.get('error'):
                    self.spawn_error = msg['error']
                    self.rec.emit({'type': 'note', 'level': 'error', 'msg': 'exec failed: ' + msg['error']})
                    print('ptyrun: exec failed: %s' % msg['error'], file=sys.stderr)
            elif msg.get('state') == 'stopped':
                self.job_state = 'stopped'
                self.rec.emit({'type': 'state', 'state': 'stopped', 'signal': msg.get('signal')})
            elif msg.get('state') == 'continued':
                self.job_state = 'running'
                self.rec.emit({'type': 'state', 'state': 'running'})
            elif msg.get('state') == 'exited':
                self._set_exit(msg)

    def _set_exit(self, msg: Dict) -> None:
        self.job_state = 'exited'
        self.exit_info = {
            'type': 'exit', 'code': msg.get('code'), 'signal': msg.get('signal'),
            'cpu': {'user': round(msg.get('user', 0.0), 6), 'sys': round(msg.get('sys', 0.0), 6)},
            'maxrss': msg.get('maxrss', 0),
        }
        if msg.get('error'):
            self.exit_info['error'] = msg['error']
        # Output the job wrote just before exiting may still be in the pty: read it before the
        # exit event so the recording ends with the teardown bytes, not after them.
        self.drain_deadline = time.monotonic() + 0.3

    def _read_control(self) -> None:
        try:
            data = os.read(self.control_fd, 65536)
        except OSError:
            data = b''
        if not data:
            self.control_eof = True
            return
        self.control_buf += data
        while b'\n' in self.control_buf:
            line, _, self.control_buf = self.control_buf.partition(b'\n')
            if line.strip():
                self.control_lines.append(line.decode('utf-8'))

    # ---- actions ----

    def send(self, data: bytes, what: str) -> None:
        if not data:
            return
        if self.hung_up or not self.master_open or self.master_eof:
            # A closed window types nothing (_flush_replies drops late replies the same way).
            self.rec.emit({'type': 'note', 'level': 'warn', 'msg': 'input after the terminal closed: ' + what})
            return
        self.rec.bytes_event('in', data, what=what)
        self.wbuf += data
        self._write_master()

    def resize(self, cols: int, rows: int, wpx: Optional[int], hpx: Optional[int]) -> None:
        cw, ch = self.model.cell_px()
        wpx = wpx if wpx is not None else cols * cw
        hpx = hpx if hpx is not None else rows * ch
        self.model.resize(cols, rows, wpx, hpx)
        self.rec.emit({'type': 'resize', 'cols': cols, 'rows': rows, 'wpx': wpx, 'hpx': hpx})
        if self.master_open:
            # The kernel sends SIGWINCH to the foreground job when the size changes.
            fcntl.ioctl(self.master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, wpx, hpx))
        if self.model.mode(2048) and 2048 in self.profile.modes:
            self.send(self.model.size_report(), 'resize-report')

    def signal(self, name: str) -> None:
        key = name.upper()
        signum = SIGNALS.get(key[3:] if key.startswith('SIG') else key)
        if signum is None:
            raise ScriptError('unknown signal %r (known: %s)' % (name, ', '.join(sorted(SIGNALS))))
        self.rec.emit({'type': 'signal', 'name': signal_name(signum)})
        if self.job_pid is None or self.exit_info is not None:
            return
        try:
            os.killpg(self.job_pid, signum)
        except ProcessLookupError:
            pass

    def hangup(self) -> None:
        """
        Closes the terminal like closing its window. Emulators send the SIGHUP themselves (macOS
        does not when a master closes) and keep the pty open until the process is gone, so the
        app can still run its handler; reading a hung-up tty can also wedge Node's event loop
        before the signal is handled. Here the session leader plays the shell and forwards the
        SIGHUP to the job; finish() closes the master once the job exited or the grace ran out.
        """
        self.rec.emit({'type': 'hangup'})
        self.hung_up = True
        try:
            os.kill(self.leader_pid, signal.SIGHUP)
        except OSError:
            pass

    def wait_exit(self, timeout: float) -> bool:
        self.pump(until=time.monotonic() + timeout, cond=lambda: self.finished)
        return self.finished

    def finish(self, end: str, grace: float) -> None:
        """Ends the run per --end: wait, term (SIGTERM then SIGKILL), hangup or kill."""
        if self.exit_info is None:
            if end == 'term':
                self.signal('TERM')
            elif end == 'hangup':
                self.hangup()
            elif end == 'kill':
                self.signal('KILL')
            if not self.wait_exit(grace):
                self.rec.emit({'type': 'note', 'level': 'warn',
                               'msg': 'no exit %.1fs after --end %s: SIGKILL' % (grace, end)})
                self.signal('KILL')
                self.wait_exit(5.0)
        else:
            self.wait_exit(1.0)
        if self.exit_info is not None and not self.exit_emitted:
            self.exit_emitted = True
            self.rec.emit(dict(self.exit_info))
        self.rec.emit({'type': 'end', 'outBytes': self.out_bytes})
        if self.master_open:
            os.close(self.master)
            self.master_open = False
        try:
            os.waitpid(self.leader_pid, 0)
        except ChildProcessError:
            pass

    def kill_now(self) -> None:
        """Emergency stop (the harness itself is being killed): never leave the job behind."""
        if self.job_pid is not None and self.exit_info is None:
            try:
                os.killpg(self.job_pid, signal.SIGKILL)
            except OSError:
                pass


# --------------------------------------------------------------------------------------------------
# Script execution
# --------------------------------------------------------------------------------------------------

@dataclass
class Timing:
    tap: float = 0.03       # press -> release in `key`
    gap: float = 0.03       # between keys in `key a b c` and characters in `type`
    repeat_delay: float = 0.25
    repeat_interval: float = 1.0 / 30


class Executor:
    """Runs DSL commands against a PtyHost."""

    def __init__(self, host: PtyHost, timing: Timing) -> None:
        self.host = host
        self.timing = timing

    def sleep(self, seconds: float) -> None:
        self.host.pump(until=time.monotonic() + max(0.0, seconds))

    def key_event(self, spec: KeySpec, action: str, label: str) -> None:
        m = self.host.model
        flags = m.kitty_flags()
        if flags:
            data = encode_kitty(spec, action, flags)
        elif m.mode(9001) and self.host.profile.win32_input:
            data = encode_win32(spec, action)
        else:
            data = encode_legacy(spec, action, m.mode(1))
        if data is None:
            self.host.rec.emit({'type': 'note', 'level': 'warn',
                                'msg': '%s: this key has no legacy encoding; nothing sent' % label})
            return
        self.host.send(data, '%s %s' % (action, label))

    def tap(self, spec: KeySpec, label: str) -> None:
        self.key_event(spec, 'press', label)
        self.sleep(self.timing.tap)
        self.key_event(spec, 'release', label)

    def mouse(self, kind: str, button: str, col: int, row: int, mods: int, label: str) -> None:
        data = encode_mouse(self.host.model, kind, button, col, row, mods)
        if not data:
            self.host.rec.emit({'type': 'note', 'level': 'warn',
                                'msg': '%s: mouse tracking is off (or does not report this); nothing sent' % label})
            return
        self.host.send(data, label)

    def run(self, script: str) -> None:
        for tokens in tokenize(script):
            self.run_command(tokens)

    def run_command(self, tokens: List[str]) -> None:
        cmd, args = tokens[0].lower(), tokens[1:]
        host = self.host
        label = ' '.join(tokens)

        def need(count: int, usage: str) -> None:
            if len(args) < count:
                raise ScriptError('%s: usage: %s' % (cmd, usage))

        if cmd in ('wait', 'sleep'):
            need(1, 'wait <duration>')
            self.sleep(parse_duration(args[0]))
        elif cmd == 'idle':
            need(1, 'idle <quiet-duration> [max <duration>]')
            quiet = parse_duration(args[0])
            limit = parse_duration(args[2]) if len(args) >= 3 and args[1] == 'max' else 10.0
            self._idle(quiet, limit)
        elif cmd == 'waitfor':
            need(1, 'waitfor <text> [<timeout>]')
            text = args[0]
            limit = parse_duration(args[1]) if len(args) > 1 else 10.0
            ok = host.pump(until=time.monotonic() + limit, cond=lambda: text in host.model.text_tail)
            if not ok:
                raise ScriptError('waitfor %r: not seen within %.1fs' % (text, limit), 3)
        elif cmd in ('key', 'keys', 'tap'):
            need(1, 'key <key> [<key> ...]')
            for i, tok in enumerate(args):
                if i:
                    self.sleep(self.timing.gap)
                self.tap(self._key(tok), tok)
        elif cmd in ('press', 'release', 'repeat'):
            need(1, '%s <key>' % cmd)
            for tok in args:
                self.key_event(self._key(tok), cmd, tok)
        elif cmd == 'hold':
            need(2, 'hold <key> <duration>')
            spec = self._key(args[0])
            total = parse_duration(args[1])
            end = time.monotonic() + total
            self.key_event(spec, 'press', args[0])
            nxt = time.monotonic() + self.timing.repeat_delay
            while nxt < end:
                self.host.pump(until=nxt)
                self.key_event(spec, 'repeat', args[0])
                nxt += self.timing.repeat_interval
            self.host.pump(until=end)
            self.key_event(spec, 'release', args[0])
        elif cmd in ('type', 'text'):
            need(1, 'type <text> [<per-char delay>]')
            delay = parse_duration(args[1]) if len(args) > 1 else self.timing.gap
            for i, ch in enumerate(args[0]):
                if i:
                    self.sleep(delay)
                self.tap(key_from_char(ch), repr(ch))
        elif cmd == 'paste':
            need(1, 'paste <text>')
            text = args[0].replace('\r\n', '\r').replace('\n', '\r')
            data = text.encode('utf-8')
            if host.model.mode(2004):
                data = b'\x1b[200~' + data + b'\x1b[201~'
            host.send(data, 'paste')
        elif cmd == 'raw':
            need(1, 'raw <string>')
            host.send(args[0].encode('utf-8'), 'raw')
        elif cmd == 'click':
            need(2, 'click <col> <row> [left|middle|right] [x<count>] [shift|ctrl|alt]')
            col, row = int(args[0]), int(args[1])
            button, count, mods = 'left', 1, 0
            for a in args[2:]:
                if a in BUTTON_CODES:
                    button = a
                elif re.match(r'^x\d+$', a):
                    count = int(a[1:])
                elif a.lower() in MOD_NAMES:
                    mods |= MOD_NAMES[a.lower()]
                else:
                    raise ScriptError('click: unknown argument %r' % a)
            for i in range(count):
                if i:
                    self.sleep(self.timing.gap)
                self.mouse('down', button, col, row, mods, label)
                self.sleep(self.timing.tap)
                self.mouse('up', button, col, row, mods, label)
        elif cmd == 'mouse':
            need(3, 'mouse down|up|move <col> <row> [button]')
            kind = args[0]
            if kind not in ('down', 'up', 'move'):
                raise ScriptError('mouse: expected down, up or move, got %r' % kind)
            button = args[3] if len(args) > 3 else ('none' if kind == 'move' else 'left')
            self.mouse(kind, button, int(args[1]), int(args[2]), 0, label)
        elif cmd == 'drag':
            need(4, 'drag <col1> <row1> <col2> <row2> [button]')
            c1, r1, c2, r2 = (int(a) for a in args[:4])
            button = args[4] if len(args) > 4 else 'left'
            self.mouse('down', button, c1, r1, 0, label)
            steps = max(abs(c2 - c1), abs(r2 - r1), 1)
            for s in range(1, steps + 1):
                self.sleep(0.016)
                self.mouse('move', button, c1 + (c2 - c1) * s // steps, r1 + (r2 - r1) * s // steps, 0, label)
            self.mouse('up', button, c2, r2, 0, label)
        elif cmd == 'scroll':
            need(3, 'scroll up|down|left|right <col> <row> [<notches>]')
            direction = args[0]
            if direction not in WHEEL_CODES:
                raise ScriptError('scroll: expected up, down, left or right')
            for _ in range(int(args[3]) if len(args) > 3 else 1):
                self.mouse('wheel', direction, int(args[1]), int(args[2]), 0, label)
        elif cmd == 'resize':
            need(1, 'resize <cols>x<rows> [<wpx>x<hpx>]')
            cols, rows = parse_size(args[0])
            wpx, hpx = parse_size(args[1]) if len(args) > 1 else (None, None)
            host.resize(cols, rows, wpx, hpx)
        elif cmd in ('signal', 'kill'):
            need(1, 'signal <TERM|KILL|TSTP|CONT|INT|HUP|…>')
            host.signal(args[0])
        elif cmd == 'focus':
            need(1, 'focus in|out')
            if host.model.mode(1004):
                host.send(b'\x1b[I' if args[0] == 'in' else b'\x1b[O', 'focus ' + args[0])
            else:
                host.rec.emit({'type': 'note', 'level': 'warn', 'msg': 'focus: 1004 is off; nothing sent'})
        elif cmd in ('mark', 'snap'):
            need(1, 'mark <label>')
            host.drain_now()
            host.rec.emit({'type': 'mark', 'label': args[0]})
        elif cmd in ('hangup', 'close'):
            host.hangup()
        elif cmd in ('expect-exit', 'exit-wait'):
            limit = parse_duration(args[0]) if args else 5.0
            if not host.wait_exit(limit):
                raise ScriptError('expect-exit: still running after %.1fs' % limit, 3)
        else:
            raise ScriptError('unknown command %r' % cmd)

    def _key(self, token: str) -> KeySpec:
        try:
            return parse_key(token)
        except ValueError as e:
            raise ScriptError(str(e))

    def _idle(self, quiet: float, limit: float) -> None:
        end = time.monotonic() + limit
        while True:
            before = self.host.out_bytes
            ok_until = min(time.monotonic() + quiet, end)
            self.host.pump(until=ok_until, cond=lambda: self.host.out_bytes != before)
            if self.host.out_bytes == before or time.monotonic() >= end or self.host.finished:
                return


# --------------------------------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------------------------------

EPILOG = """
script DSL (commands separated by newlines or ';', '#' comments, "quoted" strings with \\n \\e \\xHH):
  wait <dur>                    let time pass (500, 500ms, 1.5s); output is read meanwhile
  idle <dur> [max <dur>]        wait until the app has been quiet for <dur> (default max 10s)
  waitfor <text> [<dur>]        wait until <text> appears in the output (escapes stripped)
  key <key> [<key>…]            tap keys: press, then release ~30 ms later
  press|release|repeat <key>    one key event (release/repeat only reach apps with kitty flag 2)
  hold <key> <dur>              press, auto-repeat at ~30 Hz after 250 ms, release
  type <text> [<dur>]           type characters one by one (as key taps)
  paste <text>                  bracketed paste when the app enabled 2004
  raw <text>                    exact bytes
  click <col> <row> [right] [x2] [shift]    zero-based cells (like the engine's mouse events)
  mouse down|up|move <col> <row> [button];  drag <c1> <r1> <c2> <r2>;  scroll up|down <col> <row> [n]
  resize <cols>x<rows> [<wpx>x<hpx>]        SIGWINCH via the kernel, plus 2048 report when enabled
  signal TERM|KILL|TSTP|CONT|INT|HUP|…      to the job's process group
  focus in|out;  mark <label>;  hangup;  expect-exit [<dur>]
keys: a A ? enter esc tab backspace space up down left right home end pageup pagedown insert delete
  f1-f35 kp0-kp9 kpenter … leftshift … mediaplay …; modifiers: ctrl+ alt+ shift+ super+ (ctrl+c, shift+tab)

exit status: 0 done; 2 usage or script error; 3 a waitfor or expect-exit failed; 4 the command could not
  be started; 5 the app wrote an ESC byte to a terminal that cannot show escapes (--expect-no-escapes,
  the default for --profile dumb); 130 interrupted
"""


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog='ptyrun.py',
        description='Run a command in a pty that impersonates a terminal; record everything as NDJSON.',
        epilog=EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument('--cols', type=int, default=120)
    ap.add_argument('--rows', type=int, default=40)
    ap.add_argument('--px', help='text-area size in pixels, WxH (default: cells × the profile cell size)')
    ap.add_argument('--profile', default='ghostty', help='terminal to impersonate: %s' % ', '.join(PROFILES))
    ap.add_argument('--record', default='-', help="NDJSON output file ('-' = stdout, the default)")
    ap.add_argument('--script', default='', help='DSL script to run (see below)')
    ap.add_argument('--script-file', help='read the DSL script from a file')
    ap.add_argument('--control', action='store_true',
                    help='read {"id","cmd"} JSON lines from stdin and stream events to stdout (used by the TS helper)')
    ap.add_argument('--end', default='term', choices=('term', 'wait', 'hangup', 'kill'),
                    help='after the script: SIGTERM (default), wait for exit, close the terminal, or SIGKILL')
    ap.add_argument('--grace', type=float, default=3.0, help='seconds to wait for exit after --end (then SIGKILL)')
    ap.add_argument('--timeout', type=float, default=120.0, help='hard limit in seconds for the whole run')
    ap.add_argument('--reply-delay', type=float, default=0.0, help='ms before query replies (simulate SSH)')
    ap.add_argument('--env', action='append', default=[], help='extra KEY=VALUE for the child (repeatable)')
    ap.add_argument('--keep-env', action='store_true', help="don't scrub terminal/CI variables")
    ap.add_argument('--cwd', help='working directory for the child')
    ap.add_argument('--tap-ms', type=float, default=30.0)
    ap.add_argument('--repeat-delay-ms', type=float, default=250.0)
    ap.add_argument('--repeat-hz', type=float, default=30.0)
    esc = ap.add_mutually_exclusive_group()
    esc.add_argument('--expect-no-escapes', dest='no_escapes', action='store_const', const=True, default=None,
                     help='record every ESC byte the app writes as a violation and exit %d (default for --profile dumb)'
                          % EXIT_ESCAPES)
    esc.add_argument('--allow-escapes', dest='no_escapes', action='store_const', const=False,
                     help='do not flag ESC bytes, even for --profile dumb')
    ap.add_argument('--list-profiles', action='store_true', help='print the profiles as JSON and exit')
    ap.add_argument('command', nargs=argparse.REMAINDER, help='-- command [args…]')
    return ap


def profiles_json() -> str:
    out = {}
    for name, p in PROFILES.items():
        out[name] = {
            'summary': p.summary, 'env': p.env, 'da1': p.da1, 'xtversion': p.xtversion, 'decrqm': p.decrqm,
            'kittyKeyboard': p.kitty_keyboard, 'kittyGraphics': p.kitty_graphics, 'win32Input': p.win32_input,
            'dcs': p.dcs, 'apc': p.apc, 'colorBits': p.color_bits, 'fg': p.fg, 'bg': p.bg,
            'cellPx': list(p.cell_px), 'modes': list(p.modes), 'noEscapes': p.no_escapes,
        }
    return json.dumps(out, indent=2)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    if args.list_profiles:
        print(profiles_json())
        return 0
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        print('ptyrun: no command (put it after --)', file=sys.stderr)
        return 2
    profile = PROFILES.get(args.profile)
    if profile is None:
        print('ptyrun: unknown profile %r (known: %s)' % (args.profile, ', '.join(PROFILES)), file=sys.stderr)
        return 2
    script = args.script
    if args.script_file:
        with open(args.script_file, encoding='utf-8') as f:
            script = f.read() + '\n' + script
    try:
        tokenize(script)  # fail fast on syntax errors, before anything is spawned
    except ScriptError as e:
        print('ptyrun: %s' % e, file=sys.stderr)
        return 2
    cw, ch = profile.cell_px
    wpx, hpx = parse_size(args.px) if args.px else (args.cols * cw, args.rows * ch)
    extra = {}
    for kv in args.env:
        k, sep, v = kv.partition('=')
        if not sep:
            print('ptyrun: --env needs KEY=VALUE, got %r' % kv, file=sys.stderr)
            return 2
        extra[k] = v
    env = child_env(profile, dict(os.environ), extra, args.keep_env)
    stream = sys.stdout if args.control else None
    recorder = Recorder(None if args.control and args.record == '-' else args.record, stream)
    timing = Timing(tap=args.tap_ms / 1000.0, gap=args.tap_ms / 1000.0, repeat_delay=args.repeat_delay_ms / 1000.0,
                    repeat_interval=1.0 / max(1.0, args.repeat_hz))

    host: Optional[PtyHost] = None

    def on_signal(signum, _frame):
        raise KeyboardInterrupt('signal %d' % signum)

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGHUP, on_signal)
    status = 0
    try:
        host = PtyHost(command, profile, args.cols, args.rows, wpx, hpx, env, args.cwd, recorder,
                       reply_delay=args.reply_delay / 1000.0,
                       control_fd=sys.stdin.fileno() if args.control else None,
                       no_escapes=args.no_escapes)
        ex = Executor(host, timing)
        hard_deadline = time.monotonic() + args.timeout
        if args.control:
            status = run_control(host, ex, hard_deadline)
        else:
            try:
                ex.run(script)
            except ScriptError as e:
                recorder.emit({'type': 'note', 'level': 'error', 'msg': str(e)})
                print('ptyrun: %s' % e, file=sys.stderr)
                status = e.code
            if args.end == 'wait':
                host.pump(until=hard_deadline, cond=lambda: host.finished)
        host.finish(args.end if not args.control else 'hangup', args.grace)
    except KeyboardInterrupt:
        if host is not None:
            host.kill_now()
        status = 130
    finally:
        recorder.close()
    if host is not None and (host.spawn_error or (host.exit_info or {}).get('error')) and status == 0:
        status = 4
    if host is not None and host.escape_bytes and status == 0:
        print('ptyrun: the app wrote %d ESC byte(s) in %d chunk(s) to %s, which cannot show escape sequences'
              % (host.escape_bytes, host.escape_chunks, profile.name), file=sys.stderr)
        status = EXIT_ESCAPES
    return status


def run_control(host: PtyHost, ex: Executor, hard_deadline: float) -> int:
    """Control mode: execute commands from stdin as they arrive; ack each one by id."""
    while True:
        host.pump(until=hard_deadline, cond=lambda: bool(host.control_lines) or host.control_eof or host.finished)
        while host.control_lines:
            line = host.control_lines.pop(0)
            ident = None
            try:
                msg = json.loads(line)
                ident = msg.get('id')
                ex.run(str(msg.get('cmd', '')))
                host.rec.emit({'type': 'ack', 'id': ident})
            except ScriptError as e:
                host.rec.emit({'type': 'error', 'id': ident, 'msg': str(e)})
            except (ValueError, KeyError, AttributeError) as e:
                host.rec.emit({'type': 'error', 'id': ident, 'msg': 'bad control line: %s' % e})
        if host.control_eof or host.finished or time.monotonic() >= hard_deadline:
            return 0


if __name__ == '__main__':
    sys.exit(main())
