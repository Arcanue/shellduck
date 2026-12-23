/** What the opponent has to say about Splat Standoff (seat 0 is the player, seat 1 talks), and that it never gives itself away. */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { HOWTO_INTRO, initSplat, revealLength, stepSplat, type SplatGame } from './module-state.js';
import type { ActionKind, Plan } from './rules.js';
import { SPLAT_LINES as L, splatTalk } from './talk.js';

const plan = (spot: number, action: ActionKind, target = -1): Plan => ({ spot, action, target });
const talk = (st: SplatGame): TalkCue => splatTalk(st, 1)!;

/** A match past the drill, both ducks on their middle spot, the first round to plan. */
function match(): SplatGame {
  const st = initSplat(1, { mode: 'vs-ai', options: { howto: 'off', planSeconds: 0 } });
  round(st, plan(2, 'place'), plan(2, 'place'));
  while (st.phase !== 'plan') stepSplat(st, []);
  return st;
}
function round(st: SplatGame, you: Plan, it: Plan): void {
  stepSplat(st, [{ player: 0, input: { kind: 'commit', plan: you } }, { player: 1, input: { kind: 'commit', plan: it } }]);
}
/** The round played, as far as the reveal shows it. */
function shown(you: Plan, it: Plan): SplatGame {
  const st = match();
  round(st, you, it);
  while (st.phaseFrames < revealLength(st.last)) stepSplat(st, []);
  return st;
}

describe('splat standoff talk', () => {
  it('greets, but not in the middle of the drill', () => {
    const st = initSplat(1, { mode: 'vs-ai', options: { howto: 'off' } });
    expect(talk(st)).toMatchObject({ mood: 'greet', big: true, lines: L.greet });
    expect(talk(st).thinking).toBeDefined();
    const drill = initSplat(1, { mode: 'vs-ai', options: { howto: 'on' } });
    expect(drill.howto).toBe(HOWTO_INTRO);
    expect(splatTalk(drill, 1)).toBeUndefined();
  });

  it('says that it is ready and never what for', () => {
    const plans = [plan(2, 'shoot', 1), plan(1, 'brace'), plan(3, 'brace')];
    const cues = plans.map((p) => {
      const st = match();
      stepSplat(st, [{ player: 1, input: { kind: 'commit', plan: p } }]);
      return talk(st);
    });
    expect(cues[0]).toMatchObject({ lines: L.ready });
    expect(cues[0]!.thinking).toBeUndefined();
    expect(cues[1]).toEqual(cues[0]);
    expect(cues[2]).toEqual(cues[0]);
  });

  it('waits for the reveal to play, then knows who hit whom', () => {
    const early = match();
    round(early, plan(2, 'shoot', 4), plan(2, 'shoot', 2));
    expect(early.phase).toBe('reveal');
    expect(talk(early).lines).toEqual([]);
    expect(talk(shown(plan(2, 'shoot', 4), plan(2, 'shoot', 2)))).toMatchObject({ mood: 'took', big: true, lines: L.iHit });
    expect(talk(shown(plan(2, 'shoot', 2), plan(2, 'shoot', 4)))).toMatchObject({ mood: 'lost', big: true, lines: L.youHit });
    expect(talk(shown(plan(2, 'shoot', 2), plan(2, 'shoot', 2)))).toMatchObject({ big: true, lines: L.bothHit });
    expect(talk(shown(plan(2, 'shoot', 2), plan(2, 'brace')))).toMatchObject({ mood: 'strong', lines: L.iBlock });
    expect(talk(shown(plan(2, 'brace'), plan(2, 'shoot', 2)))).toMatchObject({ mood: 'lost', lines: L.youBlock });
    expect(talk(shown(plan(2, 'shoot', 4), plan(2, 'brace')))).toMatchObject({ mood: 'took', lines: L.youMiss });
    expect(talk(shown(plan(2, 'brace'), plan(2, 'shoot', 4)))).toMatchObject({ mood: 'lost', lines: L.iMiss });
    expect(talk(shown(plan(2, 'brace'), plan(2, 'brace')))).toMatchObject({ mood: 'calm', lines: L.quiet });
  });

  it('tells nothing about where it stands: the same miss sounds the same from every spot', () => {
    const near = talk(shown(plan(2, 'shoot', 4), plan(3, 'brace')));
    expect(near).toEqual(talk(shown(plan(2, 'shoot', 4), plan(1, 'brace'))));
  });
});
