// Blind commit: a rival's plan never reaches publicState, the agent seat's candidates, a bot's input
// or the screen before the reveal. Each check varies every rival draft at random and demands the
// output stays the same; after the reveal the plans are public and do show.
import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { pondBot, publicView } from './bot.js';
import { pondCandidates, pondPublicState } from './module-agent.js';
import { initPond, stepPond, type PondState } from './module-state.js';
import { renderPond } from './surface-render.js';

const SEATS = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: (i === 0 ? 'local' : 'bot') as 'local' | 'bot', name: i === 0 ? 'You' : `Bot ${i}` }));

function fresh(players: number): PondState {
  const st = initPond(11, { mode: 'vs-ai', seats: SEATS(players) });
  for (let i = 0; i < 70; i++) stepPond(st, []);
  st.events = [];
  return st;
}

/** The same state with every draft but `keep`'s replaced at random (and some rivals locked). */
function scrambled(st: PondState, keep: number, seed: number): PondState {
  const rng = createRng(seed);
  const copy = structuredClone(st);
  copy.plans = copy.plans.map((plan, p) => (p === keep ? plan : plan.map(() => ({ dir: rng.int(16), power: rng.int(6) }))));
  return copy;
}

function screen(st: PondState): string {
  const s = createSurface({ size: { width: 120, height: 40 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  renderPond(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: true, player: 0, mode: 'vs-ai' });
  const cells: string[] = [];
  for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
    const c = s.cellAt(x, y)!;
    cells.push(`${c.glyph}${c.fg}/${c.bg}`);
  }
  return cells.join('|');
}

describe('pond push hidden plans', () => {
  for (const players of [2, 4]) {
    it(`publicState, candidates, the public view and the screen ignore rival drafts (${players} seats)`, () => {
      const st = fresh(players);
      const baseText = pondPublicState(st, 0);
      const baseCands = JSON.stringify(pondCandidates(st, 0));
      const baseView = JSON.stringify(publicView(st, 0));
      const baseScreen = screen(st);
      for (let k = 0; k < 6; k++) {
        const other = scrambled(st, 0, 100 + k);
        expect(pondPublicState(other, 0)).toBe(baseText);
        expect(JSON.stringify(pondCandidates(other, 0))).toBe(baseCands);
        expect(JSON.stringify(publicView(other, 0))).toBe(baseView);
        expect(screen(other)).toBe(baseScreen);
      }
      expect(baseText).toContain('Rival plans stay hidden');
    });
  }

  it("a bot's input never depends on a rival's current plan, at every level", () => {
    const st = fresh(3);
    for (const level of ['easy', 'normal', 'hard'] as const) {
      for (const seat of [1, 2]) {
        const want = JSON.stringify(pondBot(st, seat, level, createRng(5)));
        expect(want).not.toBe('null');
        for (let k = 0; k < 4; k++) expect(JSON.stringify(pondBot(scrambled(st, seat, 300 + k), seat, level, createRng(5)))).toBe(want);
      }
    }
  });

  it('the public view carries no rival draft at all, only its own', () => {
    const st = fresh(2);
    st.plans[1] = st.plans[1]!.map(() => ({ dir: 3, power: 5 }));
    const view = publicView(st, 0) as unknown as Record<string, unknown>;
    expect(Object.keys(view)).not.toContain('plans');
    expect(JSON.stringify(view)).not.toContain('"power":5');
    expect(view['revealed']).toEqual([]);
  });

  it('after the reveal every plan is public: in publicState and on screen', () => {
    const st = fresh(2);
    stepPond(st, [
      { player: 0, input: { kind: 'plan', moves: [0, 0, 0, 0].map(() => ({ dir: 0, power: 2 })), lock: true } },
      { player: 1, input: { kind: 'plan', moves: [0, 0, 0, 0].map(() => ({ dir: 9, power: 5 })), lock: true } },
    ]);
    expect(st.phase).toBe('reveal');
    expect(pondPublicState(st, 0)).toContain('Seat 2 played: duck 1 WNW power 5');
    // Revealed arrows change the picture compared with a reveal of nothing.
    const quiet = structuredClone(st);
    quiet.revealed = quiet.revealed.map((p) => p.map((m) => ({ dir: m.dir, power: 0 })));
    expect(screen(st)).not.toBe(screen(quiet));
  });
});
