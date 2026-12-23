/**
 * What a step tells the outside world: its events as sound cues, achievements, scores and the
 * match result, and what a result is worth. The state only keeps the codes (module-state.ts
 * `pending`); this file gives them their meaning when the host drains them.
 */

import type { GameEvent, GameResultEvent } from '../../engine/contracts/index.js';
import { Note, modeOf, type BrawlState } from './module-state.js';
import { Ev } from './state.js';

// ─── Events ──────────────────────────────────────────────────────────────────────────────────────

const cue = (name: string): `${string}/${string}` => `beak-brawl/${name}`;

export const CUE = Object.freeze({
  round: cue('round'),
  fight: cue('fight'),
  jump: cue('jump'),
  swing: cue('swing'),
  hit: cue('hit'),
  guard: cue('guard'),
  perfect: cue('perfect'),
  grab: cue('grab'),
  slam: cue('slam'),
  shot: cue('shot'),
  armor: cue('armor'),
  ko: cue('ko'),
  time: cue('time'),
  super: cue('super'),
  burst: cue('burst'),
  win: cue('win'),
  lose: cue('lose'),
} as const);

export const CUES = Object.freeze([...Object.values(CUE), 'nav.move', 'ui.confirm', 'ui.back', 'ui.error', 'game.pause', 'game.resume'] as const);

/** The shared kit sound each cue stands in for until the game has its own patches. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.round]: 'sfx.countdown',
  [CUE.fight]: 'sfx.powerup',
  [CUE.jump]: 'sfx.jump',
  [CUE.swing]: 'sfx.step',
  [CUE.hit]: 'sfx.hit',
  [CUE.guard]: 'sfx.land',
  [CUE.perfect]: 'sfx.coin',
  [CUE.grab]: 'sfx.step',
  [CUE.slam]: 'sfx.hurt',
  [CUE.shot]: 'sfx.shoot',
  [CUE.armor]: 'sfx.land',
  [CUE.ko]: 'sfx.explode',
  [CUE.time]: 'sfx.countdown',
  [CUE.super]: 'sfx.laser',
  [CUE.burst]: 'sfx.explode',
  [CUE.win]: 'sfx.win',
  [CUE.lose]: 'sfx.lose',
} as const);

const FIGHT_CUES: Readonly<Record<number, string>> = Object.freeze({
  [Ev.ROUND]: CUE.round,
  [Ev.FIGHT]: CUE.fight,
  [Ev.JUMP]: CUE.jump,
  [Ev.SWING]: CUE.swing,
  [Ev.HIT]: CUE.hit,
  [Ev.GUARD]: CUE.guard,
  [Ev.PERFECT]: CUE.perfect,
  [Ev.PARRY]: CUE.perfect,
  [Ev.GRAB]: CUE.grab,
  [Ev.SLAM]: CUE.slam,
  [Ev.SHOT]: CUE.shot,
  [Ev.ARMOR]: CUE.armor,
  [Ev.KO]: CUE.ko,
  [Ev.TIME_UP]: CUE.time,
  [Ev.SUPER]: CUE.super,
  [Ev.EX]: CUE.super,
  [Ev.BURST]: CUE.burst,
  [Ev.TECH]: CUE.guard,
});

const NOTE_CUES: Readonly<Record<number, string>> = Object.freeze({
  [Note.MOVE]: 'nav.move',
  [Note.PICK]: 'ui.confirm',
  [Note.BACK]: 'ui.back',
  [Note.DENIED]: 'ui.error',
  [Note.PAUSE]: 'game.pause',
  [Note.RESUME]: 'game.resume',
});

/** The match's result, as seat 0 sees its numbers. The winner is named; the outcome is neutral. */
export function resultOf(s: BrawlState): GameResultEvent {
  const f = s.fight;
  const me = f.p[0];
  return {
    type: 'result',
    outcome: f.winner === 2 ? 'draw' : 'win',
    ...(f.winner === 0 || f.winner === 1 ? { winner: f.winner } : {}),
    scores: [f.p[0].wins, f.p[1].wins],
    stats: {
      level: s.level,
      rounds: f.round,
      hits: me.hitsLanded,
      damage: me.damageDealt,
      perfects: me.perfects,
      throws: me.throwsLanded,
      counters: me.counters,
      maxCombo: me.maxCombo,
    },
  };
}

/** `GameEvents.drain`: the events since the last drain, as cues, achievements and the result. */
export function drainBrawl(s: BrawlState): readonly GameEvent[] {
  if (s.pending.length === 0) return NO_EVENTS;
  const out: GameEvent[] = [];
  const quiet = s.attract === 1;
  for (const e of s.pending) {
    const code = e & 255;
    if (code === Note.RESULT) {
      const result = resultOf(s);
      const f = s.fight;
      const cpu = modeOf(s).cpu[1];
      out.push({ type: 'cue', cue: f.winner === 1 && cpu ? CUE.lose : CUE.win });
      if (cpu && f.winner === 0) {
        out.push({ type: 'achievement', id: 'first-crumbs' });
        if (f.p[1].wins === 0) out.push({ type: 'achievement', id: 'clean-sweep' });
        if (s.level === 2) out.push({ type: 'achievement', id: 'hard-boiled' });
      }
      if (f.p[0].perfects >= 5) out.push({ type: 'achievement', id: 'stone-wall' });
      out.push({ type: 'score', player: 0, score: f.p[0].wins }, { type: 'score', player: 1, score: f.p[1].wins });
      out.push(result);
      continue;
    }
    if (quiet) continue;
    const name = code >= Note.MOVE ? NOTE_CUES[code] : FIGHT_CUES[code];
    if (name === undefined) continue;
    const player = (e >> 8) & 255;
    // Fight sounds come from the side their fighter stands on.
    if (code < Note.MOVE) out.push({ type: 'cue', cue: name as `${string}/${string}`, pan: player === 0 ? -0.35 : 0.35, ...(code === Ev.SWING ? { volume: 0.4 } : {}) });
    else out.push({ type: 'cue', cue: name as 'nav.move' });
  }
  s.pending.length = 0;
  return out;
}
const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** `GameEvents.xpFor`: a win is worth more the harder the computer; showing up is worth a little. */
export function brawlXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  if (result.outcome === 'draw') return 25;
  if (result.winner !== player) return 12;
  return [40, 70, 110][result.stats?.['level'] ?? 1] ?? 70;
}
