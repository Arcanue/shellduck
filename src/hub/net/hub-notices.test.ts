import { describe, expect, it } from 'vitest';

import type { GameSlot, HubNotice } from '../contracts/index.js';
import { lanNoticeListener } from './hub-notices.js';

const slot = (status: GameSlot['status'], gameId = 'block-drop', more: object = {}): HubNotice =>
  ({ type: 'game.changed', slot: status === 'idle' ? { status: 'idle' } : ({ status, gameId, runtime: 'engine', startedAt: 0, ...more } as unknown as GameSlot) }) as HubNotice;

function listening(): { calls: string[]; listen: (notice: HubNotice) => void } {
  const calls: string[] = [];
  const listen = lanNoticeListener(
    { pause: (on) => calls.push(on ? 'pause' : 'go on'), noteJump: () => calls.push('jump'), noteAway: () => calls.push('away'), noteLocalGame: (t) => calls.push(`game:${t}`) },
    (id) => (id === 'block-drop' ? 'Block Drop' : id),
  );
  return { calls, listen };
}

describe('the hub events that hold a LAN match', () => {
  it('a local game starting or resuming in the slot holds the match as away (once per start), and a session jump too', () => {
    const { calls, listen } = listening();
    listen(slot('running'));
    listen(slot('running'));
    listen(slot('paused'));
    listen(slot('running'));
    listen(slot('idle'));
    listen({ type: 'jump.started', key: 'k' } as HubNotice);
    listen(slot('running', 'snek'));
    listen({ type: 'focus', focused: true } as HubNotice);
    expect(calls).toEqual(['game:Block Drop', 'game:Block Drop', 'jump', 'game:snek']);
  });

  it('the match itself in the slot: held while it is paused or not looked at, going on when it runs again', () => {
    const { calls, listen } = listening();
    const match = (status: GameSlot['status'], more: object = {}): HubNotice => slot(status, 'chess', { match: true, ...more });
    listen(match('running'));
    listen(match('paused', { pausedBy: 'menu' }));
    listen(match('running'));
    listen(match('paused', { pausedBy: 'host' }));
    listen(match('paused', { pausedBy: 'session-jump' }));
    listen(match('running'));
    expect(calls).toEqual(['go on', 'pause', 'go on', 'away', 'jump', 'go on']);
    // Over: nothing to hold any more.
    calls.length = 0;
    listen(match('paused', { pausedBy: 'menu', over: true }));
    expect(calls).toEqual([]);
    // Its screen broke while the match goes on.
    listen(match('running'));
    listen(slot('idle'));
    expect(calls).toEqual(['go on', 'away']);
  });
});
