/**
 * The duck in the shell: its page and the level-up banner.
 * The real progression service (over a duck file kept in memory) drives the real shell, rendered
 * offscreen.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderShell, type RenderedShell } from '../app/testing/render-shell.js';
import { LEVEL_UP_BANNER_MS } from '../app/ui/level-up-banner.js';
import { emptyDuckFile, memoryDuckStore } from './model.js';
import { createDuckProgress, type DuckEvent, type DuckProgress } from './progress.js';
import { xpAtLevel } from './rules.js';

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const open: RenderedShell[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.done();
  vi.useRealTimers();
});

function progressAt(xp: number, hatched = true): DuckProgress {
  const progress = createDuckProgress({ store: memoryDuckStore({ ...emptyDuckFile(), xp }), now: () => NOW, day: () => '2026-12-20' });
  if (hatched) progress.hatch('Pip', 'mallard');
  return progress;
}

function shell(story: string, progress: DuckProgress, width: number, height: number, tier?: 0 | 1 | 2): RenderedShell {
  const s = renderShell(story, { width, height, services: { sessions: [] }, props: { progress }, ...(tier !== undefined ? { tier } : {}) });
  open.push(s);
  return s;
}

/** The banner stands still: how it drops in is tested in app/ui/banners.test.ts. */
const still = (story: string, progress: DuckProgress, width: number, height: number): RenderedShell => {
  const s = renderShell(story, { width, height, reducedMotion: true, services: { sessions: [] }, props: { progress } });
  open.push(s);
  return s;
};
const BANNER = /Pip is level \d+/;

const WIN = { type: 'result', outcome: 'win', winner: 0 } as const;

describe('My Duck says where it stands', () => {
  it('shows the level, the stage and the name the player gave, at every size', () => {
    for (const [w, hh] of [
      [60, 20],
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const s = shell('games-empty', progressAt(xpAtLevel(7)), w, hh, 0);
      s.ui.key('4');
      expect(s.text(), `${w}×${hh}`).toContain('Pip');
      expect(s.text(), `${w}×${hh}`).toMatch(/Level 7\b/);
      expect(s.text(), `${w}×${hh}`).toContain('Fledgling');
      for (const line of s.lines()) expect([...line].length).toBeLessThanOrEqual(w);
      s.done();
    }
  });

  it('says nothing about levels anywhere else', () => {
    const s = shell('games-empty', progressAt(xpAtLevel(7)), 120, 40, 0);
    for (const key of ['1', '2', '3', '5', '6', '7']) {
      s.ui.key(key);
      expect(s.text(), key).not.toMatch(/Level \d|Lv \d|\bXP\b/);
    }
  });

  it('the duck looks different at a stage boundary (Duckling to Fledgling at level 5)', () => {
    const progress = progressAt(xpAtLevel(5) - 20);
    const s = shell('games-empty', progress, 120, 40, 1);
    s.ui.key('4');
    const picture = (): string => {
      const cells: string[] = [];
      for (let y = 4; y < 24; y++) for (let x = 0; x < 60; x++) cells.push(`${s.ui.cell(x, y).char}${s.ui.cell(x, y).fg}`);
      return cells.join();
    };
    const settle = (): void => {
      progress.ackLevelUp();
      s.services.clock.advance(5_000);
      s.ui.paint();
    };
    settle();
    expect(progress.view().stageId).toBe('duckling');
    const duckling = picture();
    progress.gameResult({ gameId: 'tic-tac-toe', result: WIN });
    settle();
    expect(progress.view().stageId).toBe('fledgling');
    expect(s.text()).toContain('Fledgling');
    expect(picture()).not.toBe(duckling);
  });
});

describe('the level-up banner in the hub', () => {
  it('comes up at the top, emits the cue once, and is gone after its time', () => {
    vi.useFakeTimers();
    for (const [w, hh] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const progress = progressAt(xpAtLevel(5) - 20);
      const events: DuckEvent[] = [];
      progress.onEvent((e) => events.push(e));
      const s = still('games-empty', progress, w, hh);
      expect(s.text()).not.toMatch(BANNER);
      const earned = progress.gameResult({ gameId: 'tic-tac-toe', result: WIN });
      expect(earned.note).toBe('+30 XP · +20 coins · level 5!');
      const lines = s.lines();
      const row = lines.findIndex((l) => l.includes('Pip is level 5'));
      expect(row, `${w}×${hh}`).toBeGreaterThan(0);
      expect(row).toBeLessThan(hh / 2);
      expect(lines[row + 1]).toContain('Now a Fledgling');
      expect(lines.filter((l) => BANNER.test(l))).toHaveLength(1);
      expect([...lines[row]!].length).toBeLessThanOrEqual(w);
      expect(events.filter((e) => e.type === 'cue')).toEqual([{ type: 'cue', cue: 'progress.levelup' }]);
      // It takes no key: the hub goes on working under it.
      s.ui.key('4');
      expect(s.text()).toContain('Numbers');
      expect(s.text()).toMatch(BANNER);
      expect(events.filter((e) => e.type === 'cue')).toHaveLength(1);
      vi.advanceTimersByTime(LEVEL_UP_BANNER_MS);
      expect(s.text()).not.toMatch(BANNER);
      expect(progress.view().levelUp).toBeUndefined();
      expect(events.filter((e) => e.type === 'cue')).toHaveLength(1);
    }
  });

  it('a click closes it', () => {
    const progress = progressAt(xpAtLevel(3) - 20);
    const s = still('games-empty', progress, 120, 40);
    progress.gameResult({ gameId: 'tic-tac-toe', result: WIN });
    const at = s.find('Pip is level 3')!;
    expect(s.text()).toContain('Level up');
    expect(s.text()).not.toContain('Now a');
    s.ui.click(at.x, at.y);
    expect(s.text()).not.toMatch(BANNER);
    expect(progress.view().levelUp).toBeUndefined();
  });

  it('waits while a game is on screen and shows when the player is back in the hub', () => {
    const progress = progressAt(xpAtLevel(5) - 20);
    const events: DuckEvent[] = [];
    progress.onEvent((e) => events.push(e));
    const s = still('play', progress, 120, 40);
    progress.gameResult({ gameId: 'tic-tac-toe', result: WIN });
    expect(s.text()).not.toMatch(BANNER);
    expect(events.filter((e) => e.type === 'cue')).toEqual([]);
    expect(progress.view().levelUp).toMatchObject({ level: 5 });
    // Back in the hub (the game was left): the banner is owed, and shows.
    s.services.bus.command({ type: 'game.quit' });
    expect(s.text()).toContain('Pip is level 5');
    expect(events.filter((e) => e.type === 'cue')).toHaveLength(1);
  });

  it('several levels at once make one banner, for the level reached', () => {
    const progress = progressAt(0);
    const s = still('games-empty', progress, 120, 40);
    for (let i = 0; i < 12; i++) progress.gameResult({ gameId: `game-${i}`, result: WIN });
    const level = progress.view().level;
    expect(level).toBeGreaterThan(3);
    expect(s.lines().filter((l) => BANNER.test(l))).toHaveLength(1);
    expect(s.text()).toContain(`Pip is level ${level}`);
  });

  it('Zen mode: no XP, so no banner and no cue', () => {
    const progress = progressAt(xpAtLevel(5) - 20);
    progress.setZen(true);
    const events: DuckEvent[] = [];
    progress.onEvent((e) => events.push(e));
    const s = still('games-empty', progress, 120, 40);
    expect(progress.gameResult({ gameId: 'tic-tac-toe', result: WIN })).toMatchObject({ xp: 0 });
    expect(s.text()).not.toMatch(BANNER);
    s.ui.key('4');
    expect(s.text()).not.toMatch(/Level \d/);
    expect(events).toEqual([]);
  });

  it('a banner nobody saw is still owed after a restart', () => {
    const store = memoryDuckStore({ ...emptyDuckFile(), xp: xpAtLevel(5) - 20 });
    const first = createDuckProgress({ store, now: () => NOW });
    first.hatch('Pip', 'mallard');
    first.gameResult({ gameId: 'tic-tac-toe', result: WIN });
    first.dispose();
    // The hub closed before the banner showed. The next hub reads the same file.
    const second = createDuckProgress({ store, now: () => NOW });
    const s = still('games-empty', second, 120, 40);
    expect(s.text()).toMatch(/Pip is level 5[^]*Now a Fledgling/);
  });
});
