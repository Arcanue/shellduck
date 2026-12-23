// Toasts of the provider layer in the real shell.
import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_KEYMAPS } from '../../engine/input/index.js';
import { h } from '../../tui/index.js';
import { renderUi } from '../../tui/testing/render.js';
import { HubShell, SHELL_KEYMAPS } from '../app/shell.js';
import { connectFakeHost } from '../app/testing/fakes.js';
import { shellStory, storySetup } from '../app/testing/story.js';
import { DEFAULT_SETTINGS, type GameSlot } from '../contracts/index.js';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
let open: (() => void)[] = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

describe('provider toasts while a game runs', () => {
  it('shows a provider toast even when alerts are kept back while playing', async () => {
    const slot: GameSlot = { status: 'running', gameId: 'tic-tac-toe', runtime: 'engine', startedAt: 0 } as never;
    const settings = { notifications: { ...DEFAULT_SETTINGS.notifications, whilePlaying: false } };
    const { services, props } = storySetup(shellStory('play'), { slot, settings: { ...DEFAULT_SETTINGS, ...settings } });
    const host = connectFakeHost(services);
    const ui = renderUi(h(HubShell, props), { width: 120, height: 40, keymaps: [...DEFAULT_KEYMAPS, ...SHELL_KEYMAPS], now: services.now });
    open.push(() => {
      ui.unmount();
      host.disconnect();
    });
    services.bus.notify({ type: 'toast', toast: { id: 'session:held', level: 'info', text: 'A session finished somewhere', createdAt: services.now(), ttlMs: 5000 } });
    services.bus.notify({ type: 'toast', toast: { id: 'provider:fallback:1', level: 'warning', text: 'Claude took longer than 15 s. The built-in bot (Normal) moved instead.', createdAt: services.now(), ttlMs: 7000 } });
    await tick();
    const text = ui.text().replace(/[│┃]/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Claude took longer than 15 s. The built-in bot (Normal) moved instead.');
    expect(text).not.toContain('A session finished somewhere');
  });
});
