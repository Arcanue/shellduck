import { describe, expect, it } from 'vitest';
import { SUDOCADE_HUB_ENV, escapeWtArgs, HUB_ENV_SCRUB, hubWindowEnv, isHubEnvScrubbed, scrubHubEnv } from './windows.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import {
  adaptersFor,
  betterPrecision,
  chainStops,
  comparePrecision,
  expandTerminalArgv,
  orderAdapters,
  PRECISION_GLYPHS,
  summarizeJump,
  type AdapterLayer,
  type FocusAttempt,
} from './windows.js';

const a = (id: string, layer: AdapterLayer, order?: number, platforms?: string[]) => ({ id, layer, ...(order !== undefined ? { order } : {}), ...(platforms ? { platforms } : {}) });
const attempt = (adapter: string, ok: boolean, precision: FocusAttempt['precision'], layer: AdapterLayer = 'terminal'): FocusAttempt => ({ adapter, layer, ok, precision, ms: 1 });

describe('precision', () => {
  it('orders exact > tab > window > app > none', () => {
    expect(comparePrecision('exact', 'tab')).toBeLessThan(0);
    expect(comparePrecision('none', 'app')).toBeGreaterThan(0);
    expect(betterPrecision('window', 'tab')).toBe('tab');
    expect(betterPrecision('none', 'app')).toBe('app');
  });

  it('has ASCII and Unicode markers', () => {
    expect(pickGlyph(PRECISION_GLYPHS.exact, 0)).toBe('@');
    expect(pickGlyph(PRECISION_GLYPHS.exact, 1)).toBe('◉');
    expect(pickGlyph(PRECISION_GLYPHS.app, 1)).toBe('△');
  });
});

describe('adapter chain', () => {
  it('orders by layer, then order, then id', () => {
    const ids = orderAdapters([a('mac-app', 'app'), a('tmux', 'multiplexer'), a('kitty', 'terminal', 50), a('ghostty', 'terminal'), a('directions', 'directions'), a('hypr', 'compositor')]).map((x) => x.id);
    expect(ids).toEqual(['tmux', 'kitty', 'ghostty', 'hypr', 'mac-app', 'directions']);
  });

  it('filters by platform', () => {
    const ids = adaptersFor([a('ghostty-mac', 'terminal', 1, ['darwin']), a('wezterm', 'terminal'), a('wt', 'terminal', 1, ['win32'])], 'darwin').map((x) => x.id);
    expect(ids).toEqual(['ghostty-mac', 'wezterm']);
  });

  it('stops after a terminal success but not after a multiplexer one', () => {
    expect(chainStops('terminal', { ok: true, precision: 'tab' })).toBe(true);
    expect(chainStops('multiplexer', { ok: true, precision: 'exact' })).toBe(false);
    expect(chainStops('terminal', { ok: false, precision: 'none' })).toBe(false);
    expect(chainStops('app', { ok: true, precision: 'app', stop: false })).toBe(false);
  });

  it('summarizes the best precision and keeps directions only when poor', () => {
    const good = summarizeJump([attempt('tmux', true, 'exact', 'multiplexer'), attempt('ghostty', true, 'window')], { directions: 'look left' });
    expect(good.ok).toBe(true);
    expect(good.precision).toBe('exact');
    expect(good.directions).toBeUndefined();
    const poor = summarizeJump([attempt('ghostty', false, 'none'), attempt('activate', true, 'app', 'app')], { directions: 'It is in Alacritty', resolved: { kind: 'app', id: 'x', precision: 'app' } });
    expect(poor.precision).toBe('app');
    expect(poor.directions).toBe('It is in Alacritty');
    expect(poor.resolved).toBeDefined();
    const none = summarizeJump([attempt('ghostty', false, 'none')], { resolved: { kind: 'app', id: 'x', precision: 'app' } });
    expect(none).toEqual({ ok: false, precision: 'none', attempts: none.attempts });
  });
});

describe('expandTerminalArgv', () => {
  it('spreads the command at the placeholder or appends it', () => {
    expect(expandTerminalArgv(['alacritty', '-e', '{}', '--hold'], ['/h/bin/sudocade-hub', 'hub'])).toEqual(['alacritty', '-e', '/h/bin/sudocade-hub', 'hub', '--hold']);
    expect(expandTerminalArgv(['foot'], ['x'])).toEqual(['foot', 'x']);
    expect(expandTerminalArgv([], ['x'])).toBeUndefined();
    expect(expandTerminalArgv([' '], ['x'])).toBeUndefined();
  });
});

describe('the hub window environment', () => {
  it('drops the agent session and the invoking window, keeps the display', () => {
    const env = hubWindowEnv(
      { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'c', CODEX_THREAD_ID: 't', TMUX: '/t,1,0', TMUX_PANE: '%1', KITTY_WINDOW_ID: '3', WAYLAND_DISPLAY: 'wayland-1', SUDOCADE_HOME: '/tmp/h', X: undefined },
      'linux',
    );
    expect(env).toEqual({ PATH: '/bin', WAYLAND_DISPLAY: 'wayland-1', SUDOCADE_HOME: '/tmp/h', [SUDOCADE_HUB_ENV]: '1' });
    expect(HUB_ENV_SCRUB).toContain('SUDOCADE_INTERNAL');
  });

  // SE-03 / DEC-24: an agent session's variables never reach a hub window, whatever new ones appear.
  it('drops every agent-session variable by prefix, keeps homes, PATH, XDG_* and the terminal type', () => {
    const agent = {
      CLAUDECODE: '1',
      CLAUDE_CODE_MESSAGING_TOKEN: 'secret-token',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc.sock',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SESSION_ATTENDED: '1',
      CLAUDE_CODE_SOMETHING_NEW: 'x',
      CLAUDE_PID: '4242',
      CLAUDE_PLUGIN_ROOT: '/p/root',
      CLAUDE_PLUGIN_DATA: '/p/data',
      CLAUDE_PROJECT_DIR: '/w',
      SUDOCADE_CLAUDE_MOD: 'other-session',
      CODEX_THREAD_ID: 't1',
      CODEX_SANDBOX: 'seatbelt',
      CODEX_MANAGED_BY_NPM: '1',
      SUDOCADE_INTERNAL: '1',
      CLAUDE_GAME_INTERNAL: '1',
      TERM_PROGRAM: 'ghostty',
      TMUX: '/t,1,0',
    };
    const keep = { CODEX_HOME: '/h/.codex', PATH: '/bin', HOME: '/h', SUDOCADE_HOME: '/h/.sudocade', XDG_RUNTIME_DIR: '/run/u', XDG_CONFIG_HOME: '/h/.config', TERM: 'xterm-256color', COLORTERM: 'truecolor', DISPLAY: ':0', CLAUDE_CONFIG_DIR: '/h/.claude', LANG: 'en_US.UTF-8' };
    for (const platform of ['linux', 'darwin', 'win32']) {
      const env = hubWindowEnv({ ...agent, ...keep }, platform);
      expect(env, platform).toEqual({ ...keep, [SUDOCADE_HUB_ENV]: '1' });
    }
    // Windows names compare case-insensitively, both ways.
    expect(scrubHubEnv({ Claude_Code_Messaging_Token: 'x', codex_home: 'C:\\c', Codex_Thread_Id: 't' }, 'win32')).toEqual({ codex_home: 'C:\\c' });
    expect(isHubEnvScrubbed('claude_code_messaging_token')).toBe(true);
    expect(isHubEnvScrubbed('CODEX_HOME')).toBe(false);
  });

  it("keeps the player's own CLI settings (backend, sign-in) for the AI opponents", () => {
    const own = { CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '0', CLAUDE_CODE_OAUTH_TOKEN: 't', CODEX_API_KEY: 'k', CLAUDE_CODE_MESSAGING_TOKEN: 'session-only' };
    expect(hubWindowEnv(own, 'darwin')).toEqual({ CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '0', CLAUDE_CODE_OAUTH_TOKEN: 't', CODEX_API_KEY: 'k', [SUDOCADE_HUB_ENV]: '1' });
  });

  it('matches Windows names case-insensitively and adds extras', () => {
    expect(hubWindowEnv({ Path: 'C:\\w', wt_session: 'abc' }, 'win32', { SUDOCADE_HOME: 'C:\\h' })).toEqual({ Path: 'C:\\w', SUDOCADE_HOME: 'C:\\h', SUDOCADE_HUB: '1' });
  });
});

describe('escapeWtArgs', () => {
  it('escapes the separator wt splits on', () => {
    expect(escapeWtArgs(['new-tab', '--title', 'a;b', 'C:\\x;y\\sudocade-hub.cmd'])).toEqual(['new-tab', '--title', 'a\\;b', 'C:\\x\\;y\\sudocade-hub.cmd']);
  });
});

describe('notified jumps', () => {
  it('carries the session-layer notification into the summary', () => {
    const r = summarizeJump([{ adapter: 'claude-notify', layer: 'session', ok: true, precision: 'none', ms: 3 }], { notified: true, directions: 'It is in Alacritty' });
    expect(r).toMatchObject({ ok: true, precision: 'none', notified: true, directions: 'It is in Alacritty' });
  });
});

// SE-14 / IF-9: a successful jump still carries the permission hint an earlier step met, and `notified`.
describe('summarizeJump', () => {
  const hint = { app: 'Terminal → Terminal', message: 'm', fix: 'f' };
  it('keeps the permission hint when the jump worked through a lower layer', () => {
    const r = summarizeJump(
      [
        { adapter: 'terminal-app', layer: 'terminal', ok: false, precision: 'none', ms: 3 },
        { adapter: 'mac-activate', layer: 'app', ok: true, precision: 'app', ms: 4 },
      ],
      { permission: hint, notified: true },
    );
    expect(r).toMatchObject({ ok: true, precision: 'app', permission: hint, notified: true });
    expect(summarizeJump([], { permission: hint })).toMatchObject({ ok: false, permission: hint });
  });
});
