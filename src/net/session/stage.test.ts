import { describe, expect, it } from 'vitest';

import { manualClock } from '../../engine/loop/clock.js';
import { Listeners } from './link.js';
import { RESUME_MIN_MS, RESUME_SPARE_MS, createStageClock } from './stage.js';

/** A stage clock on a match that can be held and ended by hand. */
function setup() {
  const clock = manualClock(0);
  const holds = new Listeners<boolean>();
  const ends = new Listeners<never>();
  const link = { clock, held: false, ended: undefined, onHeld: (l: (held: boolean) => void) => holds.add(l), onEnd: (l: () => void) => ends.add(l) };
  let expired = 0;
  const stage = createStageClock(link as never, () => expired++);
  const hold = (held: boolean): void => {
    link.held = held;
    holds.emit(held);
  };
  return { clock, stage, hold, end: () => ends.emit(undefined as never), expired: () => expired };
}

describe('the clock of one stage of a match', () => {
  it('runs out once, and starts again for the next stage', () => {
    const { clock, stage, expired } = setup();
    expect(stage.leftMs()).toBeUndefined();
    stage.start(20_000);
    clock.advance(5000);
    expect(stage.leftMs()).toBe(15_000);
    stage.start(20_000);
    clock.advance(19_000);
    expect(expired()).toBe(0);
    clock.advance(5000);
    expect(expired()).toBe(1);
  });

  it('stands still while the match is held and goes on with what was left', () => {
    const { clock, stage, hold, expired } = setup();
    stage.start(20_000);
    clock.advance(8000);
    hold(true);
    clock.advance(500_000);
    expect(stage.leftMs()).toBe(12_000);
    hold(false);
    expect(stage.leftMs()).toBe(12_000);
    clock.advance(11_999);
    expect(expired()).toBe(0);
    clock.advance(1);
    expect(expired()).toBe(1);
  });

  it('a stage that begins in a hold has all its time after it', () => {
    const { clock, stage, hold } = setup();
    hold(true);
    stage.start(20_000);
    clock.advance(60_000);
    expect(stage.leftMs()).toBe(20_000);
    hold(false);
    clock.advance(1000);
    expect(stage.leftMs()).toBe(19_000);
  });

  it('leaves a few seconds after a hold, but not over and over', () => {
    const { clock, stage, hold, expired } = setup();
    stage.start(20_000);
    let ran = 0;
    clock.advance(19_900);
    ran += 19_900;
    hold(true);
    hold(false);
    expect(stage.leftMs()).toBe(RESUME_MIN_MS);
    while (expired() === 0 && ran < 100_000) {
      clock.advance(100);
      ran += 100;
      hold(true);
      hold(false);
    }
    expect(ran).toBeLessThanOrEqual(20_000 + RESUME_SPARE_MS);
    expect(ran).toBeGreaterThan(20_000);
  });

  it('gives a short stage no more than its own limit', () => {
    const { clock, stage, hold } = setup();
    stage.start(2000);
    clock.advance(1900);
    hold(true);
    hold(false);
    expect(stage.leftMs()).toBe(2000);
  });

  it('does not count the time this computer slept', () => {
    const { clock, stage, expired } = setup();
    stage.start(20_000);
    clock.advance(5000);
    clock.stall(600_000);
    clock.flush();
    expect(expired()).toBe(0);
    expect(stage.leftMs()).toBeGreaterThanOrEqual(13_000);
    clock.advance(15_001);
    expect(expired()).toBe(1);
  });

  it('has nothing left to say once the match is over', () => {
    const { clock, stage, end, expired } = setup();
    stage.start(1000);
    end();
    clock.advance(5000);
    expect(stage.leftMs()).toBeUndefined();
    expect(expired()).toBe(0);
  });
});
