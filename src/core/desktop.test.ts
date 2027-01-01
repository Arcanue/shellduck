import { describe, expect, it } from 'vitest';
import { resolveTerminal, styleTerminal, type TerminalProbe } from './desktop.js';

const probe = (over: Partial<TerminalProbe> & { installed?: string[] } = {}): TerminalProbe => {
  const installed = new Set(over.installed ?? []);
  return { platform: 'linux', configured: '', has: (c) => installed.has(c), ...over };
};

describe('resolveTerminal', () => {
  it("prefers the user's terminalCommand", () => {
    expect(resolveTerminal(probe({ configured: ' alacritty -e ', installed: ['xdg-terminal-exec'] }))).toBe('alacritty -e');
  });

  it("then the desktop's default terminal via xdg-terminal-exec", () => {
    expect(resolveTerminal(probe({ installed: ['xdg-terminal-exec', 'kitty'], envTerminal: 'kitty' }))).toBe('xdg-terminal-exec');
  });

  it('then $TERMINAL, with the right flag for known terminals', () => {
    expect(resolveTerminal(probe({ envTerminal: 'wezterm', installed: ['wezterm'] }))).toBe('wezterm start --');
    expect(resolveTerminal(probe({ envTerminal: '/usr/bin/foot', installed: ['/usr/bin/foot'] }))).toBe('foot');
    expect(resolveTerminal(probe({ envTerminal: 'st', installed: ['st'] }))).toBe('st -e');
    expect(resolveTerminal(probe({ envTerminal: 'kitty --single-instance', installed: ['kitty'] }))).toBe('kitty --single-instance');
  });

  it('ignores a $TERMINAL that is not installed', () => {
    expect(resolveTerminal(probe({ envTerminal: 'nope', installed: ['alacritty'] }))).toBe('alacritty -e');
  });

  it('falls back to any known terminal, else nothing', () => {
    expect(resolveTerminal(probe({ installed: ['xterm', 'konsole'] }))).toBe('konsole -e');
    expect(resolveTerminal(probe())).toBeUndefined();
  });

  it('uses Terminal.app on macOS', () => {
    expect(resolveTerminal(probe({ platform: 'darwin' }))).toBe('macos');
  });
});

describe('styleTerminal', () => {
  const p = { fontSize: 13, xdgTerminal: () => 'foot.desktop', footFamily: () => 'JetBrainsMono Nerd Font' };
  it('gives foot a bigger font and a game-sized window, keeping the family', () => {
    expect(styleTerminal('foot', p)).toBe(
      "foot -a sudocade-classic -T 'Sudocade classic' -o 'main.font=JetBrainsMono Nerd Font:size=13' -o initial-window-size-chars=112x36",
    );
  });
  it('resolves xdg-terminal-exec to the real terminal', () => {
    expect(styleTerminal('xdg-terminal-exec', p)).toMatch(/^foot -a sudocade-classic /);
    expect(styleTerminal('xdg-terminal-exec', { ...p, xdgTerminal: () => 'org.unknown.Term.desktop' })).toBe('xdg-terminal-exec');
  });
  it('styles other known terminals', () => {
    expect(styleTerminal('alacritty -e', p)).toMatch(/-o font\.size=13 .* -e$/);
    expect(styleTerminal('kitty', p)).toContain('font_size=13');
    expect(styleTerminal('wezterm start --', p)).toMatch(/font_size=13 .*start --class sudocade-classic --$/);
  });
  it('leaves customized prefixes, unknown terminals and fontSize 0 alone', () => {
    expect(styleTerminal('kitty --single-instance', p)).toBe('kitty --single-instance');
    expect(styleTerminal('st -e', p)).toBe('st -e');
    expect(styleTerminal('foot', { ...p, fontSize: 0 })).toBe('foot');
  });
});
