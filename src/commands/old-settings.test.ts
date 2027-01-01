import { describe, expect, it } from 'vitest';
import { adoptOldSettings } from './old-settings.js';

describe('adoptOldSettings', () => {
  it('gives the settings of a player from before the rename their new names', () => {
    const env: Record<string, string | undefined> = { DUCKY_VT_INPUT: '1', DUCKY_AUDIO: 'off', PATH: '/bin' };
    adoptOldSettings(env);
    expect(env).toEqual({ DUCKY_VT_INPUT: '1', DUCKY_AUDIO: 'off', SUDOCADE_VT_INPUT: '1', SUDOCADE_AUDIO: 'off', PATH: '/bin' });
  });

  it('lets the new name win, an empty one too', () => {
    const env: Record<string, string | undefined> = { DUCKY_VT_INPUT: '1', SUDOCADE_VT_INPUT: '0', DUCKY_TIER: 'B', SUDOCADE_TIER: '' };
    adoptOldSettings(env);
    expect(env.SUDOCADE_VT_INPUT).toBe('0');
    expect(env.SUDOCADE_TIER).toBe('');
  });

  it('leaves what only programs set to each other, and the command that names the old program', () => {
    const env: Record<string, string | undefined> = { DUCKY_HUB: '1', DUCKY_WT_WINDOW: 'shellduck', DUCKY_COMMAND: 'ducky' };
    adoptOldSettings(env);
    expect(Object.keys(env).filter((k) => k.startsWith('SUDOCADE_'))).toEqual([]);
  });
});
