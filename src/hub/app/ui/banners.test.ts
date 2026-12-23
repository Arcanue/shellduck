// The achievement and level-up banners: what they say, how long they stay, and that they never take
// a key or the focus.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Color } from '../../../engine/contracts/index.js';
import type { AchievementView, Medal } from '../../contracts/index.js';
import { HUB_ACHIEVEMENTS_ID } from '../../contracts/index.js';
import { BUILTIN_THEMES, Box, Button, Column, contrastRatio, GLYPH_CONTRAST, h, TEXT_CONTRAST } from '../../../tui/index.js';
import type { TestUi, TestUiOptions } from '../../../tui/testing/render.js';
import { renderPart } from '../testing/hub-ui.js';
import { ACHIEVEMENT_MS, ACHIEVEMENT_QUEUED_MS, AchievementBanner, achievementLine, type AchievementBannerProps } from './achievement-banner.js';
import { LEVEL_UP_BANNER_MS, LevelUpBanner, levelUpText } from './level-up-banner.js';

let ui: ReturnType<typeof renderPart> | undefined;
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
afterEach(() => {
  ui?.unmount();
  ui = undefined;
  vi.useRealTimers();
});

const won = (key: string, medal: Medal = 'gold', gameId = 'snake'): AchievementView => ({ key, id: key, gameId, title: `Won ${key}`, description: 'Do it', medal, hidden: false, unlockedAt: 0 });

const banner = (props: Partial<AchievementBannerProps> = {}) => h(AchievementBanner, { achievement: won('a'), gameTitle: 'Snake', onDone: () => undefined, ...props });

/** Renders `part` over a screen with a focused button, dropped in. */
function over(part: ReturnType<typeof h>, options: TestUiOptions = {}, pressed: () => void = () => undefined): ReturnType<typeof renderPart> {
  const scene = (el: ReturnType<typeof h>) => h(Box, { flexGrow: 1 }, h(Button, { label: 'Under it', autoFocus: true, onPress: pressed }), el);
  const r = renderPart(scene(part), { width: 80, height: 24, ...options });
  r.paint();
  r.advance(1_500);
  r.paint();
  return Object.assign(r, { rerender: ((orig) => (next: ReturnType<typeof h>) => orig(scene(next)))(r.rerender) });
}
/** Letters of `needle` that read worse than `least`. */
const faint = (r: TestUi, needle: string, least = TEXT_CONTRAST): string[] => {
  const at = r.find(needle)!;
  return [...needle].flatMap((ch, i) => {
    const c = r.cell(at.x + i, at.y);
    return ch.trim() !== '' && (contrastRatio(c.fg as Color, c.bg as Color) ?? 0) < least ? [`${ch} at ${at.x + i}`] : [];
  });
};

describe('the achievement banner', () => {
  it('stands beside the title of a large screen, and in the middle of a small one', () => {
    const at = (width: number, height: number): number => (ui = over(banner(), { width, height })).find('Won a')!.x;
    expect(at(160, 48)).toBeGreaterThan(120);
    ui?.unmount();
    expect(at(80, 24)).toBeLessThan(50);
  });

  it('names the achievement, its metal and its game', () => {
    expect(achievementLine({ achievement: won('a', 'bronze'), gameTitle: 'Snake' })).toBe('Bronze · Snake');
    expect(achievementLine({ achievement: won('a', 'silver', HUB_ACHIEVEMENTS_ID), gameTitle: 'whatever' })).toBe('Silver · Ducky Games');
    ui = over(banner());
    expect(ui.text()).toContain('Won a');
    expect(ui.text()).toContain('Gold · Snake');
  });

  it('stays about three seconds, less when another one waits, and one that waits has its own time', () => {
    const done: string[] = [];
    ui = over(banner({ onDone: () => void done.push('a') }));
    expect(ACHIEVEMENT_MS).toBeGreaterThanOrEqual(2_500);
    expect(ACHIEVEMENT_MS).toBeLessThanOrEqual(3_500);
    vi.advanceTimersByTime(ACHIEVEMENT_MS - 10);
    expect(done).toEqual([]);
    vi.advanceTimersByTime(20);
    expect(done).toEqual(['a']);
    ui.unmount();

    // Half way in, another is unlocked: this one leaves at the short time, counted from its start.
    done.length = 0;
    ui = over(banner({ onDone: () => void done.push('a') }));
    vi.advanceTimersByTime(1_000);
    ui.rerender(banner({ queued: true, onDone: () => void done.push('a') }));
    vi.advanceTimersByTime(ACHIEVEMENT_QUEUED_MS - 1_010);
    expect(done).toEqual([]);
    vi.advanceTimersByTime(20);
    expect(done).toEqual(['a']);
    ui.rerender(banner({ achievement: won('b'), onDone: () => void done.push('b') }));
    vi.advanceTimersByTime(ACHIEVEMENT_MS - 10);
    expect(done).toEqual(['a']);
    vi.advanceTimersByTime(20);
    expect(done).toEqual(['a', 'b']);
  });

  it('takes no key and no focus; a click sends it away', () => {
    let done = 0;
    let pressed = 0;
    for (const compact of [false, true]) {
      ui = over(banner({ compact, onDone: () => void done++ }), {}, () => void pressed++);
      ui.key('enter');
      ui.key('escape');
      ui.key('tab');
      expect(done).toBe(compact ? 1 : 0);
      const at = ui.find('Won a')!;
      ui.click(at.x, at.y);
      expect(done).toBe(compact ? 2 : 1);
      ui.unmount();
    }
    ui = undefined;
    expect(pressed).toBe(2);
  });

  it('over a game it is two flat rows, no wider than its words', () => {
    ui = renderPart(h(Column, { width: 40, alignItems: 'stretch' }, banner({ compact: true })), { width: 80, height: 24 });
    const rows = ui.lines().filter((l) => l !== '');
    expect(rows).toHaveLength(2);
    expect(rows.join('')).not.toMatch(/[▀▄█]/);
    expect(rows[1]!.trimStart().length).toBeLessThan(20);
    ui.advance(500);
    ui.paint();
    expect(ui.lines().filter((l) => l !== '')).toEqual(rows);
  });

  it('reads in every theme, and without pictures', () => {
    for (const theme of BUILTIN_THEMES) {
      for (const medal of ['bronze', 'silver', 'gold'] as const) {
        ui = over(banner({ achievement: won('a', medal) }), { theme: theme.tokens });
        expect(faint(ui, 'Won a'), theme.id).toEqual([]);
        expect(faint(ui, 'Snake', GLYPH_CONTRAST), theme.id).toEqual([]);
        ui.unmount();
      }
    }
    ui = over(banner(), { tier: 0 });
    expect(ui.text()).toMatch(/\* +Won a/);
    for (const l of ui.lines()) expect(l).toMatch(/^[\x20-\x7e]*$/);
  });
});

describe('the level-up banner', () => {
  const look = { stageId: 'duckling', breed: 'pekin', wear: { head: 'party-hat' } } as const;
  const up = (level: number, log: string[], extra: object = {}) => h(LevelUpBanner, { name: 'Pip', levelUp: { from: level - 1, level }, look, onShown: () => void log.push('shown'), onDone: () => void log.push('done'), ...extra });

  it('says the level, and the new stage when there is one', () => {
    expect(levelUpText('Pip', { from: 3, level: 4 })).toEqual({ title: 'Pip is level 4', line: 'Level up' });
    expect(levelUpText('Pip', { from: 4, level: 5, stage: 'Fledgling', stageId: 'fledgling' })).toEqual({ title: 'Pip is level 5', line: 'Now a Fledgling' });
    for (const [width, height] of [[60, 20], [80, 24], [160, 48]] as const) {
      ui = over(up(5, []), { width, height });
      expect(ui.text(), `${width}`).toContain('Pip is level 5');
      ui.unmount();
    }
    ui = undefined;
  });

  it('makes room for a hat, and says the same with every one of them', () => {
    const height = (wear: object, stageId: 'grown' | 'legend'): number => {
      ui = over(up(5, [], { look: { stageId, breed: 'pekin', wear } }), { width: 160, height: 48, tier: 0 });
      expect(ui.text()).toContain('Pip is level 5');
      const rows = ui.text().split('\n').filter((l) => /[|+]/.test(l)).length;
      ui.unmount();
      ui = undefined;
      return rows;
    };
    for (const stageId of ['grown', 'legend'] as const) {
      expect(height({ head: 'wizard-hat' }, stageId)).toBeGreaterThanOrEqual(height({}, stageId));
      expect(height({ head: 'constructor', body: 'jetpack-3000' }, stageId)).toBe(height({}, stageId));
    }
  });

  it('reports that it came on screen once, and leaves after its time', () => {
    const log: string[] = [];
    ui = over(up(5, log));
    expect(log).toEqual(['shown']);
    // A re-render of the same level neither replays the cue nor restarts the clock.
    vi.advanceTimersByTime(LEVEL_UP_BANNER_MS - 1000);
    ui.rerender(up(5, log));
    expect(log).toEqual(['shown']);
    vi.advanceTimersByTime(1000);
    expect(log).toEqual(['shown', 'done']);
    // The next level is a new banner.
    ui.rerender(up(6, log));
    expect(log).toEqual(['shown', 'done', 'shown']);
    ui.unmount();
    ui = undefined;
    vi.advanceTimersByTime(2 * LEVEL_UP_BANNER_MS);
    expect(log).toEqual(['shown', 'done', 'shown']);
  });

  it('a click closes it, a click elsewhere and the keys are not its own', () => {
    const log: string[] = [];
    let pressed = 0;
    ui = over(up(10, log), { tier: 0 }, () => void pressed++);
    expect(ui.text()).toMatch(/\* +Pip is level 10/);
    ui.key('enter');
    expect(pressed).toBe(1);
    ui.click(5, 20);
    expect(log).toEqual(['shown']);
    const at = ui.find('Pip is level 10')!;
    ui.click(at.x, at.y);
    expect(log).toEqual(['shown', 'done']);
  });
});
