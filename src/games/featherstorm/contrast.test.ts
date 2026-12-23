// Featherstorm's words and marks read on every built-in theme (GM-09): the HUD, the legend, the pad,
// the ready, pause and end cards for both control schemes, the map, and the title card, at hub sizes.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { featherstorm } from './engine.js';
import { initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { BTN, type FsState } from './sim-types.js';
import { DEV } from './surface-render.js';
import { press, run } from './test-bench.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [117, 39],
  [160, 48],
] as const;

function surface(width: number, height: number, colorDepth: 'truecolor' | '256' = 'truecolor'): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth }, measure: defaultMeasure });
}

function states(): [string, FsState, RenderCtx['mode']][] {
  const seats = { seats: [{ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }] };
  const fresh = initFeatherstorm(1, { best: 3000 });
  const ready = initFeatherstorm(1, { best: 3000 });
  stepFeatherstorm(ready, press(0));
  const latchReady = initFeatherstorm(1, {});
  run(latchReady, 1, BTN.LATCH);
  const play = runSimulation({ game: featherstorm, seed: 2, steps: 1000, opts: seats }).state;
  const latchPlay = structuredClone(play);
  run(latchPlay, 1, BTN.LATCH);
  const message = structuredClone(play);
  message.message = 'The valve wheel! The sluice gate will turn now.';
  message.messageT = 100;
  message.player.hp = 12;
  message.player.hurt = 20;
  const paused = structuredClone(play);
  paused.paused = true;
  const latchPaused = structuredClone(latchPlay);
  latchPaused.paused = true;
  const map = structuredClone(play);
  map.mapOpen = true;
  const won = runSimulation({ game: featherstorm, seed: 2, steps: 2400, opts: { ...seats, best: 100 } }).state;
  const lost = structuredClone(play);
  lost.phase = 'lost';
  lost.player.hp = 0;
  lost.endT = 60;
  return [
    ['ready, before the first step', fresh, 'solo'],
    ['ready', ready, 'solo'],
    ['ready, latch', latchReady, 'solo'],
    ['play', play, 'solo'],
    ['play, latch', latchPlay, 'solo'],
    ['message and low fluff', message, 'solo'],
    ['paused', paused, 'solo'],
    ['paused, latch', latchPaused, 'solo'],
    ['map', map, 'solo'],
    ['level clear', won, 'solo'],
    ['soaked', lost, 'solo'],
    ['attract', play, 'attract'],
    ['attract, level clear', won, 'attract'],
  ];
}

describe('featherstorm: contrast on every built-in theme', () => {
  const all = states();
  it('draws the states it checks', () => {
    expect(all.find((s) => s[0] === 'play')![1].phase).toBe('play');
    expect(all.find((s) => s[0] === 'level clear')![1].phase).toBe('won');
  });
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (HUD, legend, pad, cards, map, title card)`, () => {
      for (const depth of ['truecolor', '256'] as const) {
        for (const [w, h] of SIZES) {
          for (const [name, state, mode] of all) {
            const s = surface(w, h, depth);
            featherstorm.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h} ${depth}: ${describeViolations(bad)}`).toEqual([]);
          }
          const t = surface(w, h, depth);
          featherstorm.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card ${w}×${h} ${depth}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
      // The debug HUD of dev-play too.
      DEV.debugHud = true;
      try {
        const s = surface(100, 30);
        featherstorm.render(all[2]![1], s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'solo' });
        expect(contrastViolations(s)).toEqual([]);
      } finally {
        DEV.debugHud = false;
      }
    });
  }
});
