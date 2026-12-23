"""
Unit tests for ptyrun.py's pure parts: key and mouse encodings, the impersonated terminals' query
replies, the incremental output parser and the script DSL; plus the no-escapes check (Tier D), which
runs the real host on a tiny shell command. Run them with

    python3 -m unittest discover -s scripts/harness -p 'test_*.py'

(vitest runs this too: src/engine/testing/ptyrun.test.ts).
"""

import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ptyrun  # noqa: E402
from ptyrun import (  # noqa: E402
    ALT, CTRL, SHIFT, KeySpec, PROFILES, ScriptError, TermModel, child_env, encode_kitty, encode_legacy,
    encode_mouse, encode_win32, parse_duration, parse_key, quantize_sgr, tokenize,
)

ESC = '\x1b'


def model(profile='ghostty', cols=80, rows=24):
    return TermModel(PROFILES[profile], cols, rows, cols * 10, rows * 20)


def feed(m, text):
    m.feed(text.encode('utf-8') if isinstance(text, str) else text)
    replies = [(w, b.decode('utf-8')) for w, b in m.replies]
    m.replies.clear()
    return replies


class ParseKeyTest(unittest.TestCase):
    def test_names_and_aliases(self):
        self.assertEqual(parse_key('Enter'), KeySpec('enter'))
        self.assertEqual(parse_key('esc'), KeySpec('escape'))
        self.assertEqual(parse_key('PgDn'), KeySpec('pagedown'))
        self.assertEqual(parse_key('F5'), KeySpec('f5'))
        self.assertEqual(parse_key('kp5'), KeySpec('kp5'))

    def test_modifiers(self):
        self.assertEqual(parse_key('ctrl+c'), KeySpec('c', CTRL, 'C'))
        self.assertEqual(parse_key('shift+tab'), KeySpec('tab', SHIFT))
        self.assertEqual(parse_key('ctrl+alt+x'), KeySpec('x', CTRL | ALT, 'X'))

    def test_shifted_characters_become_shift_plus_base_key(self):
        self.assertEqual(parse_key('A'), KeySpec('a', SHIFT, 'A'))
        self.assertEqual(parse_key('?'), KeySpec('/', SHIFT, '?'))
        self.assertEqual(parse_key('ctrl++'), KeySpec('=', CTRL | SHIFT, '+'))
        self.assertEqual(parse_key('+'), KeySpec('=', SHIFT, '+'))

    def test_unknown_key(self):
        with self.assertRaises(ValueError):
            parse_key('hyperdrive')

    def test_text(self):
        self.assertEqual(KeySpec('a', SHIFT, 'A').text, 'A')
        self.assertEqual(KeySpec('/', SHIFT, '?').text, '?')
        self.assertEqual(KeySpec('a', ptyrun.CAPS).text, 'A')
        self.assertEqual(KeySpec('a', SHIFT | ptyrun.CAPS, 'A').text, 'a')
        self.assertIsNone(KeySpec('a', CTRL).text)
        self.assertIsNone(KeySpec('enter').text)
        self.assertEqual(KeySpec('space').text, ' ')


class LegacyEncodingTest(unittest.TestCase):
    def enc(self, token, action='press', app_cursor=False):
        return encode_legacy(parse_key(token), action, app_cursor)

    def test_plain_keys(self):
        self.assertEqual(self.enc('a'), b'a')
        self.assertEqual(self.enc('A'), b'A')
        self.assertEqual(self.enc('?'), b'?')
        self.assertEqual(self.enc('enter'), b'\r')
        self.assertEqual(self.enc('tab'), b'\t')
        self.assertEqual(self.enc('backspace'), b'\x7f')
        self.assertEqual(self.enc('escape'), b'\x1b')
        self.assertEqual(self.enc('space'), b' ')

    def test_cursor_and_function_keys(self):
        self.assertEqual(self.enc('up'), b'\x1b[A')
        self.assertEqual(self.enc('up', app_cursor=True), b'\x1bOA')
        self.assertEqual(self.enc('ctrl+up'), b'\x1b[1;5A')
        self.assertEqual(self.enc('home'), b'\x1b[H')
        self.assertEqual(self.enc('f1'), b'\x1bOP')
        self.assertEqual(self.enc('shift+f1'), b'\x1b[1;2P')
        self.assertEqual(self.enc('f5'), b'\x1b[15~')
        self.assertEqual(self.enc('ctrl+f12'), b'\x1b[24;5~')
        self.assertEqual(self.enc('pageup'), b'\x1b[5~')
        self.assertEqual(self.enc('shift+tab'), b'\x1b[Z')

    def test_control_and_alt(self):
        self.assertEqual(self.enc('ctrl+c'), b'\x03')
        self.assertEqual(self.enc('ctrl+space'), b'\x00')
        self.assertEqual(self.enc('ctrl+['), b'\x1b')
        self.assertEqual(self.enc('alt+x'), b'\x1bx')
        self.assertEqual(self.enc('alt+X'), b'\x1bX')
        self.assertEqual(self.enc('ctrl+backspace'), b'\x08')

    def test_keypad(self):
        self.assertEqual(self.enc('kp5'), b'5')
        self.assertEqual(self.enc('kpenter'), b'\r')
        self.assertEqual(self.enc('kpleft'), b'\x1b[D')
        self.assertEqual(self.enc('kpbegin'), b'\x1b[E')

    def test_release_sends_nothing_and_unencodable_keys_are_none(self):
        self.assertEqual(self.enc('a', 'release'), b'')
        self.assertEqual(self.enc('a', 'repeat'), b'a')
        self.assertIsNone(self.enc('mediaplay'))
        self.assertIsNone(self.enc('leftshift'))
        self.assertIsNone(self.enc('f13'))


class KittyEncodingTest(unittest.TestCase):
    def enc(self, token, action='press', flags=15):
        return encode_kitty(parse_key(token), action, flags).decode()

    def test_game_flags_report_everything_as_csi_u(self):
        self.assertEqual(self.enc('a'), ESC + '[97u')
        self.assertEqual(self.enc('a', 'repeat'), ESC + '[97;1:2u')
        self.assertEqual(self.enc('a', 'release'), ESC + '[97;1:3u')
        self.assertEqual(self.enc('A'), ESC + '[97:65;2u')
        self.assertEqual(self.enc('?'), ESC + '[47:63;2u')
        self.assertEqual(self.enc('ctrl+c'), ESC + '[99;5u')
        self.assertEqual(self.enc('space'), ESC + '[32u')
        self.assertEqual(self.enc('enter'), ESC + '[13u')
        self.assertEqual(self.enc('enter', 'release'), ESC + '[13;1:3u')
        self.assertEqual(self.enc('escape'), ESC + '[27u')

    def test_functional_keys_keep_legacy_shapes(self):
        self.assertEqual(self.enc('up'), ESC + '[A')
        self.assertEqual(self.enc('up', 'release'), ESC + '[1;1:3A')
        self.assertEqual(self.enc('shift+up'), ESC + '[1;2A')
        self.assertEqual(self.enc('f3'), ESC + '[13~')
        self.assertEqual(self.enc('pagedown', 'repeat'), ESC + '[6;1:2~')
        self.assertEqual(self.enc('f1'), ESC + '[P')
        self.assertEqual(self.enc('f13'), ESC + '[57376u')
        self.assertEqual(self.enc('kp5'), ESC + '[57404u')
        self.assertEqual(self.enc('kpbegin'), ESC + '[57427u')
        self.assertEqual(self.enc('mediaplay'), ESC + '[57428u')

    def test_modifier_keys_carry_their_own_bit_on_press(self):
        self.assertEqual(self.enc('leftshift'), ESC + '[57441;2u')
        self.assertEqual(self.enc('leftshift', 'release'), ESC + '[57441;1:3u')
        self.assertEqual(self.enc('rightctrl'), ESC + '[57448;5u')
        self.assertEqual(self.enc('leftshift', flags=3), '')

    def test_text_field_flags(self):
        # Flag 1 only: text is text, Ctrl/Alt chords and Esc are unambiguous, no releases.
        self.assertEqual(self.enc('a', flags=1), 'a')
        self.assertEqual(self.enc('A', flags=1), 'A')
        self.assertEqual(self.enc('a', 'release', flags=1), '')
        self.assertEqual(self.enc('ctrl+c', flags=1), ESC + '[99;5u')
        self.assertEqual(self.enc('alt+x', flags=1), ESC + '[120;3u')
        self.assertEqual(self.enc('escape', flags=1), ESC + '[27u')
        self.assertEqual(self.enc('enter', flags=1), '\r')
        self.assertEqual(self.enc('shift+enter', flags=1), ESC + '[13;2u')

    def test_event_types_without_all_keys(self):
        self.assertEqual(self.enc('a', 'release', flags=3), '')
        self.assertEqual(self.enc('up', 'release', flags=3), ESC + '[1;1:3A')
        self.assertEqual(self.enc('escape', 'release', flags=3), ESC + '[27;1:3u')
        self.assertEqual(self.enc('enter', 'release', flags=3), '')

    def test_associated_text(self):
        self.assertEqual(self.enc('a', flags=31), ESC + '[97;;97u')
        self.assertEqual(self.enc('A', flags=31), ESC + '[97:65;2;65u')
        self.assertEqual(self.enc('a', 'release', flags=31), ESC + '[97;1:3u')


class Win32EncodingTest(unittest.TestCase):
    def test_key_down_and_up(self):
        self.assertEqual(encode_win32(parse_key('a'), 'press'), b'\x1b[65;0;97;1;0;1_')
        self.assertEqual(encode_win32(parse_key('a'), 'release'), b'\x1b[65;0;97;0;0;1_')
        self.assertEqual(encode_win32(parse_key('A'), 'press'), b'\x1b[65;0;65;1;16;1_')
        self.assertEqual(encode_win32(parse_key('ctrl+c'), 'press'), b'\x1b[67;0;3;1;8;1_')
        self.assertEqual(encode_win32(parse_key('up'), 'press'), b'\x1b[38;0;0;1;256;1_')
        self.assertEqual(encode_win32(parse_key('f5'), 'press'), b'\x1b[116;0;0;1;0;1_')
        self.assertIsNone(encode_win32(parse_key('mediaplay'), 'press'))


class ProfileRepliesTest(unittest.TestCase):
    def test_ghostty_answers_the_whole_probe(self):
        m = model('ghostty')
        replies = dict(feed(m, ESC + '[?u' + ESC + '[>0q' + ESC + '[?2026$p' + ESC + ']11;?' + ESC + '\\' +
                            ESC + '[16t' + ESC + '[14t' + ESC + '[5n' + ESC + '[c'))
        self.assertEqual(replies['kitty-flags'], ESC + '[?0u')
        self.assertEqual(replies['xtversion'], ESC + 'P>|ghostty 1.4.0' + ESC + '\\')
        self.assertEqual(replies['decrqm'], ESC + '[?2026;2$y')
        self.assertEqual(replies['osc11'], ESC + ']11;rgb:2828/2c2c/3434' + ESC + '\\')
        self.assertEqual(replies['window'], ESC + '[4;480;800t')
        self.assertEqual(replies['dsr'], ESC + '[0n')
        self.assertEqual(replies['da1'], ESC + '[?62;22;52c')

    def test_replies_come_in_query_order(self):
        m = model('kitty')
        order = [w for w, _ in feed(m, ESC + '[?u' + ESC + '[>q' + ESC + '[c')]
        self.assertEqual(order, ['kitty-flags', 'xtversion', 'da1'])

    def test_terminal_app_is_quiet_and_flags_what_it_prints(self):
        m = model('terminal-app')
        replies = feed(m, ESC + '[?u' + ESC + '[>0q' + ESC + '[?2026$p' + ESC + 'P+q544e' + ESC + '\\' +
                       ESC + '_Gi=31,a=q;AAAA' + ESC + '\\' + ESC + '[c')
        self.assertEqual(replies, [('da1', ESC + '[?1;2c')])
        self.assertEqual([k for k, _ in m.violations], ['decrqm', 'dcs', 'apc'])

    def test_dumb_answers_nothing(self):
        m = model('dumb')
        self.assertEqual(feed(m, ESC + '[c' + ESC + '[5n' + ESC + '[6n' + ESC + ']11;?\x07'), [])

    def test_alacritty_has_no_xtversion_and_no_cell_size(self):
        m = model('alacritty')
        replies = feed(m, ESC + '[>0q' + ESC + '[16t' + ESC + '[14t' + ESC + '[c')
        self.assertEqual([w for w, _ in replies], ['window', 'da1'])

    def test_wezterm_kitty_keyboard_is_off_and_2027_is_permanent(self):
        m = model('wezterm')
        replies = feed(m, ESC + '[?u' + ESC + '[?2027$p' + ESC + '[?9999$p')
        self.assertEqual(replies, [('decrqm', ESC + '[?2027;3$y'), ('decrqm', ESC + '[?9999;0$y')])

    def test_windows_terminal_under_wsl(self):
        m = model('windows-terminal')
        # No XTVERSION and no DCS answers; kitty keyboard flags, DA1 and the permanent 2027 are answered.
        replies = feed(m, ESC + '[?u' + ESC + '[>0q' + ESC + 'P+q544e' + ESC + '\\' + ESC + '[?2027$p' +
                       ESC + '[?2026$p' + ESC + '[?1016$p' + ESC + '[c')
        self.assertEqual(replies, [('kitty-flags', ESC + '[?0u'), ('decrqm', ESC + '[?2027;3$y'),
                                   ('decrqm', ESC + '[?2026;2$y'), ('decrqm', ESC + '[?1016;0$y'),
                                   ('da1', ESC + '[?61;4;6;7;14;21;22;23;24;28;32;42;52c')])
        self.assertEqual(m.violations, [])
        # What a program under WSL sees: WT_SESSION, WSL_DISTRO_NAME, and no COLORTERM.
        env = child_env(PROFILES['windows-terminal'], {'PATH': '/bin', 'COLORTERM': 'truecolor', 'WSL_INTEROP': '/run/x'}, {}, keep_env=False)
        self.assertEqual(sorted(env), ['PATH', 'TERM', 'WSL_DISTRO_NAME', 'WT_PROFILE_ID', 'WT_SESSION'])

    def test_decrqm_follows_mode_changes(self):
        m = model('ghostty')
        feed(m, ESC + '[?2004h')
        self.assertEqual(feed(m, ESC + '[?2004$p'), [('decrqm', ESC + '[?2004;1$y')])
        feed(m, ESC + '[?2004l')
        self.assertEqual(feed(m, ESC + '[?2004$p'), [('decrqm', ESC + '[?2004;2$y')])

    def test_osc_reply_echoes_the_bel_terminator_and_palette(self):
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + ']10;?\x07'), [('osc10', ESC + ']10;rgb:ffff/ffff/ffff\x07')])
        self.assertEqual(feed(m, ESC + ']4;1;?;196;?\x07'),
                         [('osc4', ESC + ']4;1;rgb:cdcd/3131/3131\x07' + ESC + ']4;196;rgb:ffff/0000/0000\x07')])

    def test_xtgettcap(self):
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + 'P+q544e;5a5a' + ESC + '\\'),
                         [('xtgettcap', ESC + 'P1+r544e=787465726d2d67686f73747479' + ESC + '\\' + ESC + 'P0+r5a5a' + ESC + '\\')])

    def test_decrqss_reports_sgr_truecolor_or_quantized(self):
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + '[38;2;1;2;3m' + ESC + 'P$qm' + ESC + '\\'),
                         [('decrqss', ESC + 'P1$r0;38;2;1;2;3m' + ESC + '\\')])
        m = model('xterm-256')
        self.assertEqual(feed(m, ESC + '[38;2;255;0;0m' + ESC + 'P$qm' + ESC + '\\'),
                         [('decrqss', ESC + 'P1$r0;38;5;196m' + ESC + '\\')])

    def test_kitty_graphics_query(self):
        self.assertEqual(feed(model('kitty'), ESC + '_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA' + ESC + '\\'),
                         [('kitty-graphics', ESC + '_Gi=31;OK' + ESC + '\\')])
        self.assertEqual(feed(model('alacritty'), ESC + '_Gi=31,a=q;AAAA' + ESC + '\\'), [])

    def test_theme_query(self):
        self.assertEqual(feed(model('ghostty'), ESC + '[?996n'), [('theme', ESC + '[?997;1n')])
        self.assertEqual(feed(model('alacritty'), ESC + '[?996n'), [])

    def test_in_band_resize_report_when_enabled(self):
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + '[?2048h'), [('resize-report', ESC + '[48;24;80;480;800t')])
        self.assertEqual(feed(model('alacritty'), ESC + '[?2048h'), [])


class KittyStackTest(unittest.TestCase):
    def test_push_pop_query_per_screen(self):
        m = model('ghostty')
        feed(m, ESC + '[?1049h' + ESC + '[>15u')
        self.assertEqual(m.kitty_flags(), 15)
        self.assertEqual(feed(m, ESC + '[?u'), [('kitty-flags', ESC + '[?15u')])
        feed(m, ESC + '[?1049l')
        self.assertEqual(m.kitty_flags(), 0)  # the main screen has its own stack
        feed(m, ESC + '[?1049h')
        self.assertEqual(m.kitty_flags(), 15)
        feed(m, ESC + '[<u')
        self.assertEqual(m.kitty_flags(), 0)

    def test_set_modes(self):
        m = model('kitty')
        feed(m, ESC + '[>1u' + ESC + '[=8;2u')
        self.assertEqual(m.kitty_flags(), 9)
        feed(m, ESC + '[=1;3u')
        self.assertEqual(m.kitty_flags(), 8)
        feed(m, ESC + '[=15;1u')
        self.assertEqual(m.kitty_flags(), 15)

    def test_pop_more_than_pushed_empties(self):
        m = model('kitty')
        feed(m, ESC + '[>1u' + ESC + '[>3u' + ESC + '[<5u')
        self.assertEqual(m.kitty_flags(), 0)

    def test_full_reset_clears_everything(self):
        m = model('kitty')
        feed(m, ESC + '[>15u' + ESC + '[?1000h' + ESC + 'c')
        self.assertEqual(m.kitty_flags(), 0)
        self.assertFalse(m.mode(1000))

    def test_terminals_that_answer_decrqm_for_some_modes_or_none(self):
        warp = model('warp')
        warp.feed(b'\x1b[?1006$p\x1b[?2026$p\x1b[?2004$p\x1b[c')
        self.assertEqual([r[1] for r in warp.replies], [b'\x1b[?2026;2$y', b'\x1b[?62c'])
        self.assertEqual(warp.violations, [])
        jetbrains = model('jetbrains')
        jetbrains.feed(b'\x1b[?2026$p\x1b[c')
        self.assertEqual([r[1] for r in jetbrains.replies], [b'\x1b[?6c'])
        self.assertEqual(jetbrains.violations, [('decrqm', '?2026$p')])

    def test_xterm_js_terminals_share_their_answers(self):
        for name in ('vscode', 'cursor', 'windsurf', 'tabby', 'hyper'):
            t = model(name)
            t.feed(b'\x1b[>c\x1b[c\x1b[?9999$p')
            self.assertEqual([r[1] for r in t.replies], [b'\x1b[>0;276;0c', b'\x1b[?1;2c', b'\x1b[?9999;0$y'], name)
        self.assertEqual([n for n in ('vscode', 'cursor', 'tabby', 'hyper') if PROFILES[n].kitty_keyboard], ['vscode'])

    def test_profiles_without_kitty_ignore_pushes(self):
        m = model('terminal-app')
        feed(m, ESC + '[>15u')
        self.assertEqual(m.kitty_flags(), 0)


class ParserTest(unittest.TestCase):
    PROBE = ESC + '[?u' + ESC + ']11;?' + ESC + '\\' + ESC + 'P+q544e' + ESC + '\\' + ESC + '[c'

    def test_split_at_every_byte_gives_the_same_replies(self):
        whole = feed(model('ghostty'), self.PROBE)
        m = model('ghostty')
        pieces = []
        for b in self.PROBE.encode():
            pieces += feed(m, bytes([b]))
        self.assertEqual(pieces, whole)

    def test_huge_apc_payload_across_chunks(self):
        m = model('kitty')
        self.assertEqual(feed(m, ESC + '_Ga=T,f=24,i=7;' + 'A' * 50000), [])
        # The string ends at the ESC of its ST, so the reply goes out then.
        self.assertEqual(feed(m, 'A' * 50000 + ESC), [('kitty-graphics', ESC + '_Gi=7;OK' + ESC + '\\')])
        self.assertEqual(feed(m, '\\' + ESC + '[c'), [('da1', ESC + '[?62;52;c')])

    def test_string_payloads_are_not_parsed(self):
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + ']2;title [c 5n\x07' + ESC + '_Ga=T;[c[6n' + ESC + '\\'), [])

    def test_an_escape_ends_a_string_like_a_real_terminal(self):
        # VT500 parsers end OSC/DCS/APC at any ESC, so the CSI c after it is a real query.
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + ']2;title ' + ESC + '[c here\x07'), [('da1', ESC + '[?62;22;52c')])

    def test_st_split_across_chunks(self):
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + 'P+q544e' + ESC), [('xtgettcap', ESC + 'P1+r544e=787465726d2d67686f73747479' + ESC + '\\')])
        self.assertEqual(feed(m, '\\'), [])  # the rest of ST is a no-op escape, not text
        self.assertEqual(m.text_tail, '')
        self.assertEqual(feed(m, ESC + '[c'), [('da1', ESC + '[?62;22;52c')])

    def test_cpr_tracks_the_cursor(self):
        m = model('ghostty')
        self.assertEqual(feed(m, ESC + '[5;10Habc' + ESC + '[6n'), [('cpr', ESC + '[5;13R')])
        self.assertEqual(feed(m, '\r\n' + ESC + '[6n'), [('cpr', ESC + '[6;1R')])
        self.assertEqual(feed(m, ESC + '[1;1H\u2588\U0001F986' + ESC + '[6n'), [('cpr', ESC + '[1;4R')])
        self.assertEqual(feed(m, ESC + '[1;79Habcd' + ESC + '[6n'), [('cpr', ESC + '[2;3R')])

    def test_text_tail_for_waitfor(self):
        m = model('ghostty')
        feed(m, ESC + '[1;1H' + ESC + '[1mScore' + ESC + '[0m: 10')
        self.assertIn('Score: 10', m.text_tail)


class MouseTest(unittest.TestCase):
    def test_off_until_the_app_enables_tracking(self):
        self.assertEqual(encode_mouse(model(), 'down', 'left', 3, 4), b'')

    def test_sgr(self):
        m = model()
        feed(m, ESC + '[?1000h' + ESC + '[?1006h')
        self.assertEqual(encode_mouse(m, 'down', 'left', 3, 4), b'\x1b[<0;4;5M')
        self.assertEqual(encode_mouse(m, 'up', 'left', 3, 4), b'\x1b[<0;4;5m')
        self.assertEqual(encode_mouse(m, 'down', 'right', 0, 0, CTRL), b'\x1b[<18;1;1M')
        self.assertEqual(encode_mouse(m, 'wheel', 'down', 1, 1), b'\x1b[<65;2;2M')
        self.assertEqual(encode_mouse(m, 'move', 'none', 1, 1), b'')  # 1000 reports no motion

    def test_motion_and_pixels(self):
        m = model()
        feed(m, ESC + '[?1003h' + ESC + '[?1006h' + ESC + '[?1016h')
        self.assertEqual(encode_mouse(m, 'move', 'none', 2, 1), b'\x1b[<35;26;31M')

    def test_x10_encoding_without_sgr(self):
        m = model()
        feed(m, ESC + '[?1000h')
        self.assertEqual(encode_mouse(m, 'down', 'left', 3, 4), b'\x1b[M\x20\x24\x25')
        self.assertEqual(encode_mouse(m, 'up', 'left', 3, 4), b'\x1b[M\x23\x24\x25')


class DslTest(unittest.TestCase):
    def test_tokenize(self):
        self.assertEqual(tokenize('wait 1s; key a "b c"\n# comment\nraw "\\e[A\\x41"'),
                         [['wait', '1s'], ['key', 'a', 'b c'], ['raw', '\x1b[AA']])
        self.assertEqual(tokenize("type 'a;b#c'"), [['type', 'a;b#c']])
        self.assertEqual(tokenize('paste "\\u{1F986}"'), [['paste', '\U0001F986']])

    def test_tokenize_errors(self):
        with self.assertRaises(ScriptError):
            tokenize('type "open')

    def test_durations(self):
        self.assertAlmostEqual(parse_duration('500'), 0.5)
        self.assertAlmostEqual(parse_duration('250ms'), 0.25)
        self.assertAlmostEqual(parse_duration('1.5s'), 1.5)
        with self.assertRaises(ScriptError):
            parse_duration('soon')


class EnvTest(unittest.TestCase):
    def test_scrubs_the_outer_terminal_and_ci(self):
        base = {'PATH': '/bin', 'TERM': 'xterm-ghostty', 'TERM_PROGRAM': 'ghostty', 'KITTY_WINDOW_ID': '3',
                'CI': 'true', 'GITHUB_ACTIONS': 'true', 'CI_JOB': 'x', 'TMUX': '/tmp/x', 'HOME': '/h'}
        env = child_env(PROFILES['terminal-app'], base, {'EXTRA': '1'}, keep_env=False)
        self.assertEqual(env, {'PATH': '/bin', 'HOME': '/h', 'EXTRA': '1', 'TERM': 'xterm-256color',
                               'TERM_PROGRAM': 'Apple_Terminal', 'TERM_PROGRAM_VERSION': '455.1'})

    def test_keep_env(self):
        env = child_env(PROFILES['dumb'], {'CI': 'true'}, {}, keep_env=True)
        self.assertEqual(env['CI'], 'true')
        self.assertEqual(env['TERM'], 'dumb')


class QuantizeTest(unittest.TestCase):
    def test_quantize(self):
        self.assertEqual(quantize_sgr('1;38;2;255;0;0'), '1;38;5;196')
        self.assertEqual(quantize_sgr('48:2::0:0:0'), '48;5;16')
        self.assertEqual(quantize_sgr('38;2;128;128;128'), '38;5;244')
        self.assertEqual(quantize_sgr('31'), '31')


class NoEscapesTest(unittest.TestCase):
    """A Tier D terminal (TERM=dumb) prints escape sequences as garbage, so with the dumb profile (or
    --expect-no-escapes) any ESC byte the app writes is a violation and the run exits 5. These cases
    spawn the real host in a pty (POSIX only, like the host itself)."""

    HOST = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ptyrun.py')

    def run_host(self, *opts, output):
        cmd = [sys.executable, self.HOST, '--cols', '40', '--rows', '5', '--end', 'wait', '--timeout', '20',
               *opts, '--', '/bin/sh', '-c', 'printf "%s"' % output]
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=False)
        events = [json.loads(line) for line in r.stdout.decode('utf-8').splitlines() if line.strip()]
        return r.returncode, events, r.stderr.decode('utf-8')

    @staticmethod
    def escape_violations(events):
        return [e for e in events if e['type'] == 'violation' and e['what'] == 'escape']

    def test_profiles_flag_escapes_only_for_dumb(self):
        self.assertTrue(PROFILES['dumb'].no_escapes)
        self.assertEqual([n for n, p in PROFILES.items() if p.no_escapes], ['dumb'])

    def test_dumb_fails_on_any_escape_byte(self):
        code, events, err = self.run_host('--profile', 'dumb', output=r'plain \033[?25lhidden\n')
        self.assertEqual(code, ptyrun.EXIT_ESCAPES)
        v = self.escape_violations(events)
        self.assertEqual(len(v), 1)
        self.assertTrue(v[0]['detail'].startswith(ESC + '[?25l'))
        self.assertIn('ESC byte', err)
        # The run itself still completed and was recorded.
        self.assertEqual([e['code'] for e in events if e['type'] == 'exit'], [0])

    def test_dumb_passes_plain_text(self):
        code, events, _ = self.run_host('--profile', 'dumb', output=r'plain text only\n')
        self.assertEqual(code, 0)
        self.assertEqual(self.escape_violations(events), [])

    def test_allow_escapes_turns_it_off(self):
        code, events, _ = self.run_host('--profile', 'dumb', '--allow-escapes', output=r'\033[1mbold\033[0m\n')
        self.assertEqual(code, 0)
        self.assertEqual(self.escape_violations(events), [])

    def test_expect_no_escapes_works_for_any_profile(self):
        code, events, _ = self.run_host('--profile', 'ghostty', output=r'\033[1mbold\033[0m\n')
        self.assertEqual(code, 0)
        self.assertEqual(self.escape_violations(events), [])
        code, events, _ = self.run_host('--profile', 'ghostty', '--expect-no-escapes', output=r'\033[1mbold\033[0m\n')
        self.assertEqual(code, ptyrun.EXIT_ESCAPES)
        self.assertEqual(len(self.escape_violations(events)), 1)

    def test_violations_are_capped(self):
        # 40 separate writes 20 ms apart: more chunks that carry escapes than the cap.
        cmd = [sys.executable, self.HOST, '--cols', '40', '--rows', '5', '--end', 'wait', '--timeout', '20',
               '--profile', 'dumb', '--', '/bin/sh', '-c',
               'i=0; while [ $i -lt 40 ]; do printf "\\033[0m%d\\n" $i; sleep 0.02; i=$((i+1)); done']
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=False)
        events = [json.loads(line) for line in r.stdout.decode('utf-8').splitlines() if line.strip()]
        self.assertEqual(r.returncode, ptyrun.EXIT_ESCAPES)
        self.assertEqual(len(self.escape_violations(events)), ptyrun.MAX_ESCAPE_VIOLATIONS)
        self.assertTrue(any(e['type'] == 'note' and 'more escapes follow' in e['msg'] for e in events))


if __name__ == '__main__':
    unittest.main()
