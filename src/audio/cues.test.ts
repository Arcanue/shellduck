// The cue table: every cue id of the contract and of the engine games has a synthesised sound, each
// sound is short, in its loudness band and click-free, and its samples are pinned (golden hashes).

import { describe, expect, it } from 'vitest';

import cloudHopper from '../games/cloud-hopper/engine.js';
import snake from '../games/snake/engine.js';
import ticTacToe from '../games/tic-tac-toe/engine.js';
import { ALERT_CUES, CUES, GAME_CUES, HUB_CUE_IDS, HUB_CUES, hz, KIT_CUE_IDS, resolveCue } from './cues.js';
import { loadUnits } from './units/compose.js';

const { dsp } = loadUnits();
const RATE = 48_000;

// The contract's lists, written out: the typed records in cues.ts make a missing id a compile error,
// and this makes a missing or extra id a test failure too.
const HUB_IDS = ['nav.move', 'nav.page', 'nav.category', 'nav.section', 'ui.confirm', 'ui.back', 'ui.error', 'ui.favorite', 'ui.unfavorite', 'ui.toggle', 'game.launch', 'game.pause', 'game.resume', 'game.random', 'alert.toast', 'alert.done', 'alert.attention', 'alert.error', 'progress.unlock', 'progress.levelup', 'mp.invite', 'duck.quack'];
const KIT_IDS = ['sfx.jump', 'sfx.land', 'sfx.coin', 'sfx.powerup', 'sfx.hit', 'sfx.hurt', 'sfx.explode', 'sfx.shoot', 'sfx.laser', 'sfx.step', 'sfx.win', 'sfx.lose', 'sfx.highscore', 'sfx.countdown'];

describe('the cue table', () => {
  it('has a sound for every hub cue and every kit cue of the contract', () => {
    expect([...HUB_CUE_IDS].sort()).toEqual([...HUB_IDS].sort());
    expect([...KIT_CUE_IDS].sort()).toEqual([...KIT_IDS].sort());
    for (const id of [...HUB_IDS, ...KIT_IDS]) {
      expect(CUES[id]?.patch.tones.length, id).toBeGreaterThan(0);
      expect(resolveCue(id as never), id).toBe(id);
    }
    for (const cue of Object.values(ALERT_CUES)) expect(HUB_CUES[cue].bus).toBe('alerts');
  });

  it('has a sound for every cue the three engine games declare', () => {
    for (const game of [cloudHopper, snake, ticTacToe]) {
      const cues = game.events?.cues ?? [];
      expect(cues.length, game.meta.id).toBeGreaterThan(0);
      expect(cues.some((cue) => cue.startsWith(`${game.meta.id}/`)), game.meta.id).toBe(true);
      for (const cue of cues) {
        const fallback = game.events?.cueFallbacks?.[cue];
        const played = resolveCue(cue, fallback);
        expect(played, cue).toBeDefined();
        expect(CUES[played!]!.patch.tones.length, cue).toBeGreaterThan(0);
        // Each game cue has its own voice (not only the kit fallback).
        if (cue.startsWith(`${game.meta.id}/`)) expect(Object.hasOwn(GAME_CUES, cue), cue).toBe(true);
      }
    }
    // No patch for a cue no game declares (a stale entry would never be heard).
    const declared = new Set([cloudHopper, snake, ticTacToe].flatMap((g) => [...(g.events?.cues ?? [])]));
    for (const id of Object.keys(GAME_CUES)) expect(declared.has(id as never), id).toBe(true);
  });

  it('falls back to the kit cue, then to nothing', () => {
    expect(resolveCue('my-game/zap', 'sfx.laser')).toBe('sfx.laser');
    expect(resolveCue('my-game/zap')).toBeUndefined();
    expect(resolveCue('my-game/zap', 'not-a-cue')).toBeUndefined();
    expect(resolveCue('toString' as never)).toBeUndefined();
  });

  it('knows its notes', () => {
    expect(hz('A4')).toBe(440);
    expect(hz('A5')).toBe(880);
    expect(hz('A3')).toBe(220);
    expect(hz('C4')).toBeCloseTo(261.6256, 3);
    expect(hz('F#6')).toBeCloseTo(1479.978, 2);
    expect(() => hz('H2')).toThrow();
  });
});

describe('every cue sound', () => {
  const rendered = Object.entries(CUES).map(([id, spec]) => ({ id, spec, pcm: dsp.renderPatch(spec.patch, RATE) }));

  it('is short: ticks under 80 ms, everything under 1.2 s', () => {
    for (const { id, spec, pcm } of rendered) {
      const ms = (pcm.length / RATE) * 1000;
      expect(ms, id).toBeGreaterThan(8);
      expect(ms, id).toBeLessThan(1200);
      if (spec.priority === 0) expect(ms, id).toBeLessThan(80);
    }
    // The navigation tick the research asks for: 15 to 25 ms, at most once per 40 ms.
    const move = rendered.find((r) => r.id === 'nav.move')!;
    expect((move.pcm.length / RATE) * 1000).toBeGreaterThanOrEqual(15);
    expect((move.pcm.length / RATE) * 1000).toBeLessThanOrEqual(25);
    expect(move.spec.gapMs).toBe(40);
  });

  it('sits in its loudness band and never reaches full scale', () => {
    for (const { id, spec, pcm } of rendered) {
      const peak = dsp.peak(pcm);
      expect(peak, id).toBeLessThan(0.72);
      if (spec.priority === 0) expect(peak, id).toBeLessThan(0.3);
      else expect(peak, id).toBeGreaterThan(0.12);
      if (spec.bus === 'alerts') expect(peak, id).toBeGreaterThan(0.3);
    }
  });

  it('starts and ends in silence (no click)', () => {
    for (const { id, pcm } of rendered) {
      expect(Math.abs(pcm[0]!), id).toBeLessThan(0.03);
      expect(pcm[pcm.length - 1], id).toBe(0);
    }
  });

  it('has sane limits: a rate limit, and only the big moments duck the music', () => {
    for (const { id, spec } of rendered) {
      expect(spec.gapMs, id).toBeGreaterThanOrEqual(30);
      if (spec.bus === 'alerts') expect(spec.duck, id).toBe(true);
      if (id.startsWith('nav.') || id.startsWith('ui.')) expect(spec.duck ?? false, id).toBe(false);
    }
  });

  it('no two cues are the same sound', () => {
    const seen = new Map<number, string>();
    // Two games may share one "new best" flourish; nothing else may repeat.
    const shared = new Set(['snake/best']);
    for (const { id, pcm } of rendered) {
      if (shared.has(id)) continue;
      const h = dsp.hash16(dsp.toInt16(pcm));
      expect(seen.get(h), `${id} equals ${seen.get(h)}`).toBeUndefined();
      seen.set(h, id);
    }
  });

  it('is sample-exact (golden hashes)', () => {
    expect(Object.fromEntries(rendered.map(({ id, pcm }) => [id, `${pcm.length}:${dsp.hash16(dsp.toInt16(pcm)).toString(16).padStart(8, '0')}`]))).toMatchSnapshot();
  });
});
