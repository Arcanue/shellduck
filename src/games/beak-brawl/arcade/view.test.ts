/**
 * The Arcade and training screens drawn on every size and tier: each phase of a run, the training
 * card, the lesson panel at each step, the move list and the overlays; lines written whole at the
 * smallest size, nothing drawn changing the state, and views too small to play in survived.
 */

import { describe, expect, it } from 'vitest';

import type { Surface } from '../../../engine/contracts/index.js';
import { MODES } from '../modes.js';
import { Cmd } from '../module-keymap.js';
import { hashBrawl, initBrawl, type BrawlState } from '../module-state.js';
import { renderBrawl } from '../surface-render.js';
import { TIERS, VIEW_SIZES, cmd, copyOf, drawCtx, makeView, stepWith } from '../test-view.js';
import { LESSON_DONE, LESSON_STEPS, lessonCard } from '../training/lesson.js';
import { roomOf } from '../training/mode.js';
import { Show } from '../training/room.js';
import { arcadeLayout } from './layout.js';
import { runOf } from './mode.js';
import { RIVALS } from './rivals.js';
import { Phase, rivalAt } from './run.js';

function draw(state: BrawlState, w: number, h: number, tier: keyof typeof TIERS = 'full', release = true): Surface {
  const view = makeView(w, h, TIERS[tier]);
  state.release[0] = release ? 1 : 0;
  renderBrawl(state, view, drawCtx());
  return view;
}

function opened(start: string, release = true): BrawlState {
  const s = initBrawl(17, { options: { start, fighter: 'mandy', foe: 'zip' } });
  stepWith(s, cmd(Cmd.CAPS, (release ? 1 : 0) | 2));
  return s;
}

/** A state of the Arcade in each phase, and the training room with its card, overlays and lesson. */
function shots(): { name: string; state: BrawlState }[] {
  const out: { name: string; state: BrawlState }[] = [];
  const a = opened('arcade');
  out.push({ name: 'arcade select', state: copyOf(a) });
  stepWith(a, cmd(Cmd.CONFIRM));
  out.push({ name: 'arcade ladder', state: copyOf(a) });
  for (const [name, phase, rung] of [
    ['arcade won', Phase.WON, 2],
    ['arcade lost', Phase.LOST, 1],
    ['arcade clear', Phase.CLEAR, 4],
    ['arcade over', Phase.OVER, 2],
    ['arcade mirror next', Phase.LADDER, 3],
  ] as const) {
    const s = copyOf(a);
    const run = runOf(s)!;
    run.phase = phase;
    run.rung = rung;
    run.score = 4321;
    out.push({ name, state: s });
  }
  const t = opened('training');
  roomOf(t)!.show = Show.HITBOXES | Show.FRAMES | Show.INPUTS;
  for (let i = 0; i < 20; i++) stepWith(t, i < 12 ? 8 : 16);
  out.push({ name: 'training overlays', state: copyOf(t) });
  stepWith(t, cmd(Cmd.PAUSE));
  out.push({ name: 'training card', state: copyOf(t) });
  stepWith(t, cmd(Cmd.HELP));
  out.push({ name: 'training controls', state: copyOf(t) });
  const l = opened('lesson');
  for (let step = 1; step <= LESSON_DONE; step++) {
    const s = copyOf(l);
    roomOf(s)!.lesson = step;
    out.push({ name: `lesson ${step}`, state: s });
  }
  return out;
}

const SHOTS = shots();

describe('the Arcade and training screens, every size and tier', () => {
  it('draw something, the same every time, without changing the state', () => {
    for (const { name, state } of SHOTS) {
      const before = hashBrawl(state);
      for (const [w, h] of VIEW_SIZES) {
        for (const tier of Object.keys(TIERS) as (keyof typeof TIERS)[]) {
          const first = draw(state, w, h, tier).toText();
          expect(first.trim().length, `${name} ${w}×${h} ${tier}`).toBeGreaterThan(40);
          expect(draw(state, w, h, tier).toText(), `${name} ${w}×${h} ${tier}`).toBe(first);
        }
      }
      expect(hashBrawl(state), name).toBe(before);
    }
  });

  it('survive views too small to play in', () => {
    for (const { state } of SHOTS) {
      for (const [w, h] of [
        [1, 1],
        [9, 3],
        [20, 6],
        [44, 18],
        [300, 90],
      ] as const) {
        expect(() => draw(state, w, h)).not.toThrow();
      }
    }
  });

  it('write the words that matter whole at the smallest size', () => {
    const [w, h] = VIEW_SIZES[0]!;
    const text = (name: string): string => draw(SHOTS.find((s) => s.name === name)!.state, w, h).toText();
    expect(text('arcade select')).toContain('Start run');
    const ladder = SHOTS.find((s) => s.name === 'arcade ladder')!.state;
    const next = rivalAt(runOf(ladder)!);
    expect(text('arcade ladder').replace(/\s+/g, ' ')).toContain(next.intro.slice(0, 24));
    expect(text('arcade ladder')).toContain('Fight!');
    expect(text('arcade won')).toContain('Next rival');
    expect(text('arcade lost')).toContain('Try again');
    expect(text('arcade lost')).toContain('Give up');
    expect(text('arcade clear')).toContain('Score 4321');
    expect(text('arcade mirror next').replace(/\s+/g, ' ')).toContain(RIVALS[runOf(ladder)!.order[3]!]!.intro.slice(0, 24));
    expect(text('training card')).toContain('Record the dummy');
    expect(text('training card')).toContain('Leave training');
    expect(text('training overlays')).toContain('Training menu P');
    // The lesson's words, wrapped, are all there in both schemes.
    for (const release of [true, false]) {
      for (let step = 1; step <= LESSON_STEPS; step++) {
        const s = copyOf(SHOTS.find((x) => x.name === `lesson ${step}`)!.state);
        const flat = draw(s, w, h, 'full', release).toText().replace(/\s+/g, ' ');
        for (const line of lessonCard(roomOf(s)!, release).how) expect(flat, `step ${step}`).toContain(line);
      }
    }
  });

  it('in a low view the title is one line above the heads, and nothing is written over a duck', () => {
    const select = SHOTS.find((s) => s.name === 'arcade select')!.state;
    const ladder = SHOTS.find((s) => s.name === 'arcade ladder')!.state;
    for (const [w, h] of [[57, 19], [56, 18]] as const) {
      for (const [state, title] of [[select, /ARCADE: four rivals, Easy to Hard\./], [ladder, /Rival 1 of 4: \S/]] as const) {
        const rows = draw(state, w, h).toText().split('\n');
        expect(rows[0], `${w}x${h}`).toMatch(title);
        // The next row of words is under the ducks' feet: a head is in half blocks, never in letters.
        const next = rows.findIndex((r, y) => y > 0 && /[A-Za-z]{3}/.test(r));
        const floor = arcadeLayout(w, h, runOf(state)!.phase).floorRow;
        expect(next, `${w}x${h}\n${rows.join('\n')}`).toBeGreaterThanOrEqual(floor);
      }
    }
    // Where the sky is high enough the title is in pixel letters.
    expect(draw(select, 77, 23).toText().split('\n')[0]).not.toContain('ARCADE');
  });

  it('the mode menu shows each of its modes\' lines whole at the smallest size', () => {
    const [w, h] = VIEW_SIZES[0]!;
    for (const id of ['arcade', 'training', 'lesson']) {
      const mode = MODES.find((m) => m.id === id)!;
      const s = opened('menu');
      s.menuAt = MODES.indexOf(mode);
      const menu = draw(s, w, h).toText();
      expect(menu).toContain(mode.title);
      expect(menu).toContain(mode.blurb);
    }
  });
});
