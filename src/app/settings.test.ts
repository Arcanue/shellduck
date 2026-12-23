import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { choiceIndex, settingRows } from './Settings.js';

describe('settings rows', () => {
  it('offer every config key a player should touch, each with its current value among the choices', () => {
    const rows = settingRows(DEFAULT_CONFIG);
    const keys = rows.map((r) => r.key);
    expect([...keys].sort()).toEqual(['bell', 'desktopNotify', 'fontSize', 'realClaudeModel', 'terminalCommand']);
    for (const r of rows) expect(r.choices[choiceIndex(r, DEFAULT_CONFIG)]!.value).toBe(DEFAULT_CONFIG[r.key]);
  });

  it('keep an unusual value the user set by hand, instead of hiding it', () => {
    const cfg: Config = { ...DEFAULT_CONFIG, fontSize: 17, terminalCommand: 'my-term --run' };
    for (const r of settingRows(cfg)) expect(r.choices[choiceIndex(r, cfg)]!.value).toBe(cfg[r.key]);
  });

  it('no longer offer the removed tmux split, auto-open and snooze settings', () => {
    const keys: string[] = settingRows(DEFAULT_CONFIG).map((r) => r.key);
    for (const gone of ['autoLaunch', 'split', 'splitSize', 'snoozeMinutes']) {
      expect(keys).not.toContain(gone);
      expect(DEFAULT_CONFIG).not.toHaveProperty(gone);
    }
  });
});
