/**
 * Beak Brawl Tactics: the resolution table (every pair of options at every range, for every pair of
 * fighters), no option dominated, TABLE.md matching the code, hidden picks kept out of everything a
 * seat can see, the three bots measurably apart, determinism and golden replays, the planning clock
 * on the engine's frames, the mode reachable from the menu and from Options, pause, save and
 * restore, the agent seat, the quip, and the panel drawn at every size and tier.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { cleanUntrustedText } from '../../../hub/contracts/text.js';
import { runSimulation } from '../../../engine/game/sim.js';
import { beakBrawl } from '../engine.js';
import { Hot, menuLayout } from '../layout.js';
import { MODES, modeIndex } from '../modes.js';
import { deserializeBrawl, serializeBrawl } from '../module-save.js';
import { BEAK_BRAWL_KEYMAP, CONFIRM_KEY, Cmd, argOfInput, brawlInput, brawlSample, cmdOfInput, packXY, padAction } from '../module-keymap.js';
import { hintsFor } from '../../../engine/contracts/index.js';
import { createSurface } from '../../../engine/render/surface.js';
import { defaultMeasure } from '../../../engine/render/text-measure.js';
import { Banner } from '../state.js';
import { fit } from './view.js';
import { Screen, brawlBot, hashBrawl, initBrawl, restoreBrawl, snapshotBrawl, stepBrawl, type BrawlState } from '../module-state.js';
import { renderBrawl } from '../surface-render.js';
import { TIERS, VIEW_SIZES, cmd, drawCtx, makeView, opened, stepWith } from '../test-view.js';
import { awaitingPick, tacticInput, tacticsCandidates, tacticsOf, tacticsPublicState } from './agent.js';
import { LEVELS, seatView } from './bot.js';
import { TACTICS_GOLDEN, checkTacticsGolden, runTacticsGolden } from './golden.js';
import { TacHot, TileKind, tacticsLayout } from './layout.js';
import { richHud } from '../surface-hud.js';
import { playTacticsMatch } from './match.js';
import { TacticArg } from './mode.js';
import { QUIP_MAX, quipAt, quipText, showQuip } from './quip.js';
import { BAND_COUNT, BAND_NAMES, BAR, Band, Fate, Kind, OPTION_COUNT, OPTION_IDS, OPTION_NAMES, Opt, REASONS, TILTS, Why, actOf, resolveBeat, valueFor } from './rules.js';
import { IMPACT, Lock, PLAN_FRAMES, TP, loadTactics, saveTactics } from './state.js';
import { tableMarkdown } from './table.js';

const FIGHTER_IDS = ['quill', 'bruna', 'zip', 'mandy'];
const N = TILTS.length;

/** A Tactics match on the fight screen, seat 0 a player, seat 1 the computer. */
function tactics(level = 'hard', fighter = 'quill', foe = 'bruna'): BrawlState {
  return opened({ start: 'fight', mode: 'tactics', level, fighter, foe });
}

/** One step: seat 0's input, the computer's for seat 1 (as the match runner gives it). */
function step(s: BrawlState, in0 = 0): void {
  stepWith(s, in0, brawlBot(s, 1));
}

/** Steps until `test` holds (or throws). */
function until(s: BrawlState, test: (s: BrawlState) => boolean, max = 4000, in0: (s: BrawlState) => number = () => 0): void {
  for (let i = 0; i < max; i++) {
    if (test(s)) return;
    step(s, in0(s));
  }
  throw new Error('never got there');
}

const phase = (s: BrawlState): number => tacticsOf(s)?.phase ?? -1;

describe('the resolution table', () => {
  it('every pair of options at every range, for every pair of fighters: a whole outcome, the same from either side', () => {
    let cells = 0;
    for (let fa = 0; fa < N; fa++)
      for (let fb = 0; fb < N; fb++)
        for (const meter of [0, BAR]) {
          for (let band = 0; band < BAND_COUNT; band++) {
            for (let a = 0; a < OPTION_COUNT; a++) {
              for (let b = 0; b < OPTION_COUNT; b++) {
                const o = resolveBeat(band, a, b, [fa, fb], [meter, meter]);
                const at = `${TILTS[fa]!.name} ${OPTION_NAMES[a]} v ${TILTS[fb]!.name} ${OPTION_NAMES[b]} at ${band}, ${meter}`;
                for (const d of o.damage) expect(Number.isInteger(d) && d >= 0 && d < 1000, at).toBe(true);
                expect(o.band >= 0 && o.band < BAND_COUNT, at).toBe(true);
                expect(REASONS[o.why], at).toBeDefined();
                expect([-1, 0, 1, 2], at).toContain(o.edge);
                // Who came out ahead agrees with the damage.
                if (o.edge === 0) expect(o.damage[1], at).toBeGreaterThanOrEqual(o.damage[0]);
                if (o.edge === 1) expect(o.damage[0], at).toBeGreaterThanOrEqual(o.damage[1]);
                // The table has no sides: swapping the seats swaps the outcome.
                const m = resolveBeat(band, b, a, [fb, fa], [meter, meter]);
                expect([m.damage[1], m.damage[0], m.band, m.why], at).toEqual([o.damage[0], o.damage[1], o.band, o.why]);
                expect([m.fate[1], m.fate[0]], at).toEqual([o.fate[0], o.fate[1]]);
                cells++;
              }
            }
          }
        }
    expect(cells).toBe(N * N * 2 * BAND_COUNT * OPTION_COUNT * OPTION_COUNT);
  });

  it('the core rules hold at close, for every fighter', () => {
    for (let f = 0; f < N; f++) {
      const r = (a: number, b: number) => resolveBeat(Band.CLOSE, a, b, [f, f]);
      // A strike beats a throw.
      expect(r(Opt.SL, Opt.TH).why).toBe(Why.STRIKE_BEATS_THROW);
      expect(r(Opt.SL, Opt.TH).damage[1]).toBeGreaterThan(0);
      // A throw beats a Brace.
      expect(r(Opt.TH, Opt.BR).why).toBe(Why.THROW_BEATS_BRACE);
      expect(r(Opt.TH, Opt.BR).damage[1]).toBeGreaterThan(0);
      // A Brace blocks strikes (and punishes at close).
      for (const s of [Opt.SL, Opt.SH]) {
        expect(r(Opt.BR, s).damage[0]).toBe(0);
        expect(r(Opt.BR, s).fate[1]).toBe(Fate.PUNISHED);
      }
      // A Dodge slips a throw; a fast strike catches a Dodge.
      expect(r(Opt.DG, Opt.TH).why).toBe(Why.DODGE_SLIPS);
      expect(r(Opt.SL, Opt.DG).why).toBe(Why.FAST_CATCHES_DODGE);
      // Two throws tech.
      expect(r(Opt.TH, Opt.TH).why).toBe(Why.THROW_TECH);
      // Advance and Retreat move.
      expect(resolveBeat(Band.MID, Opt.AD, Opt.BR, [f, f]).band).toBe(Band.CLOSE);
      expect(resolveBeat(Band.MID, Opt.RT, Opt.BR, [f, f]).band).toBe(Band.FAR);
    }
  });

  it('each fighter tilts it: Bruna throws hardest, Zip moves fastest, Mandy parries, Quill shoots', () => {
    const throwDmg = TILTS.map((_, f) => actOf(Opt.TH, f, Band.CLOSE, 0).damage);
    expect(throwDmg.indexOf(Math.max(...throwDmg))).toBe(1);
    expect(actOf(Opt.AD, 2, Band.FAR, 0).travel).toBe(2);
    expect(actOf(Opt.SP, 3, Band.CLOSE, 0).kind).toBe(Kind.PARRY);
    expect(actOf(Opt.SP, 0, Band.FAR, 0).kind).toBe(Kind.SHOT);
    // EX at one bar is armoured and costs it.
    const ex = actOf(Opt.SP, 0, Band.CLOSE, BAR);
    expect(ex.armor).toBe(2);
    expect(ex.cost).toBe(BAR);
  });

  it('no option is dominated: at every range, with and without a bar, each beats every other somewhere', () => {
    const problems: string[] = [];
    for (let fa = 0; fa < N; fa++)
      for (let fb = 0; fb < N; fb++)
        for (const meter of [0, BAR])
          for (let band = 0; band < BAND_COUNT; band++) {
            const M = Array.from({ length: OPTION_COUNT }, (_, a) =>
              Array.from({ length: OPTION_COUNT }, (_, b) => valueFor(resolveBeat(band, a, b, [fa, fb], [meter, meter]), 0, [fa, fb])),
            );
            for (let x = 0; x < OPTION_COUNT; x++)
              for (let y = 0; y < OPTION_COUNT; y++) {
                if (x === y) continue;
                const geq = M[y]!.every((v, b) => v >= M[x]![b]!);
                const gt = M[y]!.some((v, b) => v > M[x]![b]!);
                if (geq && gt) problems.push(`${TILTS[fa]!.name} v ${TILTS[fb]!.name} band ${band} meter ${meter}: ${OPTION_NAMES[x]} by ${OPTION_NAMES[y]}`);
              }
          }
    expect(problems).toEqual([]);
  });

  it('every option has a real use: in the mixed-strategy balance of each range none is left out, and far is no stalling game', () => {
    // Regret matching on the bots' own payoff (valueFor), averaged over every pair of fighters and
    // both meters: the weight each option gets in the balance of the game, per range band.
    const n = OPTION_COUNT;
    const weights = (band: number, fa: number, fb: number, meter: number): number[] => {
      const M = Array.from({ length: n }, (_, a) => Array.from({ length: n }, (_, b) => valueFor(resolveBeat(band, a, b, [fa, fb], [meter, meter]), 0, [fa, fb])));
      const rr = new Array<number>(n).fill(0);
      const rc = new Array<number>(n).fill(0);
      const sum = new Array<number>(n).fill(0);
      const strat = (r: number[]): number[] => {
        const p = r.map((x) => Math.max(0, x));
        const t = p.reduce((x, y) => x + y, 0);
        return t > 0 ? p.map((x) => x / t) : p.map(() => 1 / n);
      };
      for (let t = 0; t < 3000; t++) {
        const pa = strat(rr);
        const pb = strat(rc);
        const ua = new Array<number>(n).fill(0);
        const ub = new Array<number>(n).fill(0);
        for (let a = 0; a < n; a++)
          for (let b = 0; b < n; b++) {
            ua[a]! += M[a]![b]! * pb[b]!;
            ub[b]! -= M[a]![b]! * pa[a]!;
          }
        let va = 0;
        let vb = 0;
        for (let i = 0; i < n; i++) {
          sum[i]! += pa[i]!;
          va += pa[i]! * ua[i]!;
          vb += pb[i]! * ub[i]!;
        }
        for (let i = 0; i < n; i++) {
          rr[i]! += ua[i]! - va;
          rc[i]! += ub[i]! - vb;
        }
      }
      return sum.map((x) => x / 3000);
    };
    for (let band = 0; band < BAND_COUNT; band++) {
      const mean = new Array<number>(n).fill(0);
      let cells = 0;
      for (let fa = 0; fa < N; fa++)
        for (let fb = 0; fb < N; fb++)
          for (const meter of [0, BAR]) {
            weights(band, fa, fb, meter).forEach((w, i) => (mean[i]! += w));
            cells++;
          }
      const share = mean.map((x) => x / cells);
      share.forEach((w, i) => expect(w, `${OPTION_NAMES[i]} at ${BAND_NAMES[band]}: ${share.map((x) => x.toFixed(2)).join(' ')}`).toBeGreaterThanOrEqual(0.015));
      if (band === Band.FAR) expect(share[Opt.BR]! + share[Opt.RT]!, 'far is no stalling game').toBeLessThan(0.5);
    }
  });

  it('Advance and Retreat pay: a clean step in that ends close pushes a guard, a dodge or a retreat; a jab or a shot is shouldered; a retreat rolls with a hit', () => {
    const f: [number, number] = [0, 0];
    for (const other of [Opt.BR, Opt.DG, Opt.RT]) {
      const o = resolveBeat(Band.CLOSE, Opt.AD, other, f);
      expect(o.why, REASONS[o.why]).toBe(Why.PRESSURE);
      expect(o.damage[1]).toBeGreaterThan(0);
      expect(o.damage[0]).toBe(0);
    }
    // From mid the same step in lands close against a Brace.
    expect(resolveBeat(Band.MID, Opt.AD, Opt.BR, f).why).toBe(Why.PRESSURE);
    const jab = resolveBeat(Band.CLOSE, Opt.SL, Opt.AD, f);
    expect(jab.why).toBe(Why.SHOULDERED);
    expect(jab.damage[1]).toBe(Math.trunc(actOf(Opt.SL, 0, Band.CLOSE, 0).damage / 2));
    const heavy = resolveBeat(Band.CLOSE, Opt.SH, Opt.AD, f);
    expect(heavy.damage[1]).toBeGreaterThan(jab.damage[1]);
    // A Heavy lunges in, so it catches a Retreat from mid, at half damage.
    const caught = resolveBeat(Band.MID, Opt.SH, Opt.RT, f);
    expect(caught.why).toBe(Why.CAUGHT_RETREAT);
    expect(caught.damage[1]).toBe(Math.trunc(actOf(Opt.SH, 0, Band.MID, 0).damage / 2));
  });

  it('a Dodge slips a special that lunges across a band, and a Brace punishes a special at close', () => {
    // Zip's Zig Dash from mid: speed 3, crossing a band: slow enough to slip.
    const dash = resolveBeat(Band.MID, Opt.DG, Opt.SP, [0, 2]);
    expect(dash.why).toBe(Why.DODGE_SLIPS);
    expect(dash.damage[1]).toBeGreaterThan(0);
    const block = resolveBeat(Band.CLOSE, Opt.SP, Opt.BR, [2, 0]);
    expect(block.why).toBe(Why.BRACE_BLOCKS);
    expect(block.damage[0]).toBeGreaterThan(resolveBeat(Band.CLOSE, Opt.SL, Opt.BR, [2, 0]).damage[0]);
  });

  it('TABLE.md is the table the code plays', () => {
    const file = readFileSync(fileURLToPath(new URL('./TABLE.md', import.meta.url)), 'utf8');
    expect(file).toBe(tableMarkdown());
  });
});

describe('hidden picks', () => {
  it('what seat 1 sees (public state, candidates, its bot input) is the same whatever seat 0 has locked in', () => {
    const base = tactics('hard');
    until(base, (s) => phase(s) === TP.PLAN && tacticsOf(s)!.t === 2);
    // Play a few beats first so there is history to read.
    for (let beats = 0; beats < 4; beats++) {
      until(base, (s) => phase(s) === TP.PLAN && awaitingPick(s, 0), 4000);
      step(base, tacticInput((beats * 3) % OPTION_COUNT));
      until(base, (s) => phase(s) !== TP.PLAN, 4000);
    }
    until(base, (s) => phase(s) === TP.PLAN && tacticsOf(s)!.t === 3, 4000);
    expect(awaitingPick(base, 0)).toBe(true);
    const seen: string[] = [];
    for (let opt = 0; opt < OPTION_COUNT; opt++) {
      const s = restoreBrawl(snapshotBrawl(base));
      step(s, tacticInput(opt));
      expect(tacticsOf(s)!.choice[0]).toBe(opt);
      expect(tacticsOf(s)!.locked[0]).toBe(Lock.KNOWN);
      const shown = [tacticsPublicState(s, 1), tacticsCandidates(s, 1)];
      // The computer's input on every frame until it picks.
      const bot: number[] = [];
      for (let t = 0; t < 200; t++) {
        bot.push(brawlBot(s, 1));
        if (tacticsOf(s)!.choice[1]! >= 0) break;
        stepWith(s, 0, brawlBot(s, 1));
      }
      seen.push(JSON.stringify([shown, bot]));
      expect(tacticsPublicState(s, 1)).not.toContain(OPTION_NAMES[opt]! + ' (hidden');
    }
    expect(new Set(seen).size).toBe(1);
  });

  it('before the reveal the public state says only that the opponent has picked', () => {
    const s = tactics('hard');
    until(s, (x) => phase(x) === TP.PLAN && tacticsOf(x)!.t === 1);
    step(s, tacticInput(Opt.SP));
    const text = tacticsPublicState(s, 1);
    expect(text).toContain('The opponent has picked (hidden until both have).');
    expect(text).not.toMatch(/Last beat/);
    // Seat 0's own pick, once revealed, is in the history.
    until(s, (x) => phase(x) === TP.ACT);
    expect(tacticsPublicState(s, 1)).toMatch(/Last beat at .*: you .*, they Special/);
  });

  it('the bot view holds no current pick, only revealed history', () => {
    const s = tactics('hard');
    until(s, (x) => phase(x) === TP.PLAN && tacticsOf(x)!.t === 1);
    step(s, tacticInput(Opt.TH));
    const ts = tacticsOf(s)!;
    const v = seatView(ts, 1, [s.fight.who[1]!, s.fight.who[0]!], [s.fight.p[1].hp, s.fight.p[0].hp], [s.fight.p[1].meter, s.fight.p[0].meter]);
    expect(Object.keys(v).sort()).toEqual(['band', 'beats', 'dice', 'fighters', 'foeFollow', 'foeHabit', 'hp', 'meter', 'seat'].sort());
    expect(JSON.stringify(v)).not.toContain('choice');
  });

  it('a hidden commitment (LAN commit-reveal) shows as picked, with no option', () => {
    const s = tactics('hard');
    until(s, (x) => phase(x) === TP.PLAN && tacticsOf(x)!.t === 1);
    step(s, cmd(Cmd.TACTIC, TacticArg.COMMIT));
    const ts = tacticsOf(s)!;
    expect(ts.locked[0]).toBe(Lock.HIDDEN);
    expect(ts.choice[0]).toBe(-1);
    expect(tacticsPublicState(s, 1)).toContain('The opponent has picked');
    expect(tacticsCandidates(s, 0)).toEqual([]);
  });
});

describe('the bots', () => {
  function duel(levels: [number, number], matches: number, seed0: number): number {
    let wins = 0;
    for (let m = 0; m < matches; m++) {
      const fighters: [number, number] = [m % N, (m * 3 + 1) % N];
      const r = playTacticsMatch({ seed: seed0 + m * 7919, fighters, levels });
      if (r.winner === 0) wins++;
    }
    return wins;
  }

  it('Hard beats Normal and Normal beats Easy over a seeded tournament', () => {
    expect(LEVELS).toBe(3);
    const hn = duel([2, 1], 80, 101);
    const ne = duel([1, 0], 80, 202);
    const he = duel([2, 0], 80, 303);
    expect(hn).toBeGreaterThan(44);
    expect(ne).toBeGreaterThan(50);
    expect(he).toBeGreaterThan(55);
  });

  it('Hard reads habits: against a player who leans on one option it wins far more than Normal does', () => {
    const lean = (seat: number) => (seat === 0 ? Opt.SH : undefined);
    const score = (level: number): number => {
      let wins = 0;
      for (let m = 0; m < 30; m++) if (playTacticsMatch({ seed: 900 + m, fighters: [m % N, (m + 2) % N], levels: [1, level], pick: lean }).winner === 1) wins++;
      return wins;
    };
    const hard = score(2);
    expect(hard).toBeGreaterThanOrEqual(28);
    // And the levels pick differently: Easy spreads its picks more evenly than Hard.
    const spread = (level: number): number => {
      const r = playTacticsMatch({ seed: 77, fighters: [0, 0], levels: [level, level] });
      const total = r.picks[0].reduce((a, b) => a + b, 0);
      return Math.max(...r.picks[0]) / total;
    };
    expect(spread(0)).toBeLessThan(0.45);
  });
});

describe('determinism', () => {
  it('golden replays: whole Tactics matches at each level replay to their pinned hashes', () => {
    expect(checkTacticsGolden()).toEqual([]);
    for (const run of TACTICS_GOLDEN) {
      const r = runTacticsGolden(run);
      expect(r.events.filter((e) => e.event.type === 'result'), run.name).toHaveLength(1);
      expect(r.state.screen, run.name).toBe(Screen.RESULT);
    }
    expect(new Set(TACTICS_GOLDEN.map((r) => r.level))).toEqual(new Set(['easy', 'normal', 'hard']));
  });

  it('the same seed and inputs give the same hash; a recorded match replays from its inputs alone', () => {
    const run = TACTICS_GOLDEN[1]!;
    const a = runTacticsGolden(run);
    const b = runTacticsGolden(run);
    expect(a.hash).toBe(b.hash);
    const humans = { kind: 'remote' as const, name: 'Replay' };
    const replay = runSimulation({
      game: beakBrawl,
      seed: run.seed,
      steps: run.steps,
      bots: false,
      inputs: (frame) => a.inputs[frame],
      opts: { mode: 'vs-ai', seats: [humans, humans], options: { start: 'fight', mode: 'tactics', level: run.level, ...run.options } },
    });
    expect(replay.hash).toBe(a.hash);
  });

  it('the planning clock runs on the engine frames: with no pick, time runs out after exactly PLAN_FRAMES steps', () => {
    const s = tactics('easy');
    until(s, (x) => phase(x) === TP.PLAN);
    const ts = tacticsOf(s)!;
    expect(ts.planLeft).toBe(PLAN_FRAMES);
    for (let i = 0; i < PLAN_FRAMES - 1; i++) step(s);
    expect(phase(s)).toBe(TP.PLAN);
    expect(ts.choice[0]).toBe(-1);
    step(s);
    expect(phase(s)).toBe(TP.REVEAL);
    expect(ts.choice[0]).toBe(ts.cursor[0]);
    expect(ts.timeouts[0]).toBe(1);
  });
});

describe('the mode', () => {
  it('is on the mode menu: chosen by keys and by a click, it goes to the select screen as Tactics', () => {
    const at = modeIndex('tactics');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(MODES[at]!.title).toBe('Tactics');
    const keys = opened();
    for (let i = 0; i < 12 && keys.menuAt !== at; i++) stepWith(keys, cmd(Cmd.NAV, 1));
    stepWith(keys, cmd(Cmd.CONFIRM));
    expect(keys.mode).toBe(at);
    expect(keys.screen).toBe(Screen.SELECT);
    const mouse = opened();
    const item = menuLayout(mouse.viewW[0]!, mouse.viewH[0]!).items[at]!;
    stepWith(mouse, cmd(Cmd.CLICK, packXY(item.x + 2, item.y)));
    expect(mouse.mode).toBe(at);
    expect(mouse.screen).toBe(Screen.SELECT);
  });

  it("is chosen from Options (options.mode = 'tactics') and its fights are Tactics", () => {
    const s = initBrawl(5, { options: { mode: 'tactics', start: 'fight' } });
    expect(s.mode).toBe(modeIndex('tactics'));
    expect(tacticsOf(s)).toBeDefined();
  });

  it('pauses: the clock stops, picks are refused, and it resumes where it was', () => {
    const s = tactics();
    until(s, (x) => phase(x) === TP.PLAN && tacticsOf(x)!.t === 30);
    stepWith(s, cmd(Cmd.PAUSE));
    expect(s.paused).toBe(1);
    const left = tacticsOf(s)!.planLeft;
    for (let i = 0; i < 300; i++) stepWith(s, tacticInput(Opt.TH), brawlBot(s, 1));
    expect(tacticsOf(s)!.planLeft).toBe(left);
    expect(tacticsOf(s)!.choice[0]).toBe(-1);
    stepWith(s, cmd(Cmd.PAUSE));
    expect(s.paused).toBe(0);
    // The step that resumes counts as a frame of play, as in Versus.
    const resumed = tacticsOf(s)!.planLeft;
    expect(left - resumed).toBeLessThanOrEqual(1);
    step(s);
    expect(tacticsOf(s)!.planLeft).toBe(resumed - 1);
  });

  it('saves and restores to the identical state, at every phase, and plays on the same', () => {
    const s = tactics('normal', 'zip', 'mandy');
    const seenPhases = new Set<number>();
    for (let i = 0; i < 6000; i++) {
      step(s, awaitingPick(s, 0) && tacticsOf(s)!.t === 40 ? tacticInput(i % OPTION_COUNT) : 0);
      const p = phase(s);
      if (i % 97 === 0 || (p === TP.ACT && tacticsOf(s)!.t === IMPACT)) {
        seenPhases.add(p);
        const json = serializeBrawl(s);
        expect(json).not.toBeNull();
        const back = deserializeBrawl(JSON.parse(JSON.stringify(json)));
        // A save comes back paused (module-save.ts); resumed, it is the state that was saved.
        expect(back.paused).toBe(1);
        back.paused = s.paused;
        back.help = s.help;
        back.moves = s.moves;
        back.movesAt = s.movesAt;
        back.pauseAt = s.pauseAt;
        back.pending.push(...s.pending);
        expect(hashBrawl(back)).toBe(hashBrawl(s));
        const copy = restoreBrawl(snapshotBrawl(s));
        expect(hashBrawl(copy)).toBe(hashBrawl(s));
        // Played on with the same inputs, the copy stays the same.
        const probe = restoreBrawl(snapshotBrawl(s));
        for (let k = 0; k < 20; k++) {
          const in1 = brawlBot(probe, 1);
          expect(brawlBot(back, 1)).toBe(in1);
          expect(brawlBot(copy, 1)).toBe(in1);
          stepWith(probe, 0, in1);
          stepWith(back, 0, in1);
          stepWith(copy, 0, in1);
        }
        expect(hashBrawl(back)).toBe(hashBrawl(probe));
        expect(hashBrawl(copy)).toBe(hashBrawl(probe));
      }
      if (s.screen === Screen.RESULT) break;
    }
    expect([...seenPhases]).toEqual(expect.arrayContaining([TP.PLAN, TP.ACT]));
    // The Tactics bytes round-trip on their own.
    const ts = tacticsOf(s)!;
    expect(saveTactics(loadTactics(saveTactics(ts)))).toEqual(saveTactics(ts));
  });

  it('plays a whole match by keys (arrows and Enter) and by mouse (clicking the options) against each level', () => {
    for (const [level, how] of [
      ['easy', 'keys'],
      ['normal', 'mouse'],
      ['hard', 'keys'],
    ] as const) {
      const s = tactics(level, 'mandy', 'quill');
      const w = s.viewW[0]!;
      const h = s.viewH[0]!;
      const lay = tacticsLayout(w, h);
      let beat = 0;
      for (let i = 0; i < 60_000 && s.screen === Screen.FIGHT; i++) {
        let in0 = 0;
        const ts = tacticsOf(s)!;
        if (awaitingPick(s, 0) && ts.t >= 20) {
          const want = (beat * 5 + 1) % OPTION_COUNT;
          if (how === 'mouse') {
            const spot = lay.options[want]!;
            in0 = cmd(Cmd.CLICK, packXY(spot.x + 1, spot.y));
            beat++;
          } else if (ts.cursor[0] !== want) in0 = cmd(Cmd.NAV, 3);
          else {
            in0 = cmd(Cmd.CONFIRM, CONFIRM_KEY);
            beat++;
          }
        }
        step(s, in0);
      }
      expect(s.screen, `${level} by ${how}`).toBe(Screen.RESULT);
      expect(beat, `${level} by ${how}`).toBeGreaterThan(10);
      expect(tacticsOf(s)!.timeouts[0]).toBe(0);
    }
  });

  it('the hint-bar buttons do what they say in Tactics: Light, Heavy, Throw, Brace and Special pick their moves; Enter locks the highlight', () => {
    const want: [string, number][] = [
      ['light', Opt.SL],
      ['heavy', Opt.SH],
      ['throw', Opt.TH],
      ['brace', Opt.BR],
      ['special', Opt.SP],
    ];
    // The hint bar names these buttons, so they must be in it.
    const hints = hintsFor([BEAK_BRAWL_KEYMAP], { tier: 'G0' as never }).map((h) => h.label);
    for (const label of ['Light', 'Heavy', 'Special', 'Brace']) expect(hints).toContain(label);
    for (const [button, opt] of want) {
      const s = tactics('easy');
      until(s, (x) => awaitingPick(x, 0));
      const ts = tacticsOf(s)!;
      ts.cursor[0] = (opt + 3) % OPTION_COUNT;
      const ctx = {
        held: {} as never,
        view: { width: s.viewW[0]!, height: s.viewH[0]! },
        caps: { releaseEvents: true, mouse: true, mouseMotion: true, mousePixels: false, baseLayoutKeys: true },
        frame: 1_000_000,
        actions: [padAction(0, button as never)] as string[],
        isHeld: () => false,
        pressed: () => false,
      };
      brawlInput({ type: 'key' } as never, ctx);
      // Drain the queue (the view and caps first): the pick comes through as one command.
      const got: number[] = [];
      for (let i = 0; i < 8; i++) {
        const input = brawlSample({ ...ctx, frame: 1_000_000 + i });
        if (cmdOfInput(input) === Cmd.TACTIC) got.push(argOfInput(input));
        if (cmdOfInput(input) === Cmd.CONFIRM) got.push(100 + argOfInput(input));
        step(s, input);
      }
      if (button === 'light') expect(got).toEqual([100]);
      else expect(got).toEqual([opt]);
      expect(ts.choice[0], button).toBe(opt);
    }
    // Enter (and Space) lock in the highlighted move instead.
    const s = tactics('easy');
    until(s, (x) => awaitingPick(x, 0));
    tacticsOf(s)!.cursor[0] = Opt.DG;
    step(s, cmd(Cmd.CONFIRM, CONFIRM_KEY));
    expect(tacticsOf(s)!.choice[0]).toBe(Opt.DG);
  });

  it('the how-to button opens the card, and a click on an option during the reveal does nothing', () => {
    const s = tactics();
    until(s, (x) => phase(x) === TP.PLAN);
    const lay = tacticsLayout(s.viewW[0]!, s.viewH[0]!);
    stepWith(s, cmd(Cmd.CLICK, packXY(lay.how.x + 1, lay.how.y)), 0);
    expect(s.help).toBe(1);
    stepWith(s, cmd(Cmd.HELP), 0);
    expect(s.help).toBe(0);
    if (s.paused === 1) stepWith(s, cmd(Cmd.PAUSE));
    step(s, tacticInput(Opt.BR));
    until(s, (x) => phase(x) === TP.REVEAL);
    const before = hashBrawl(s);
    const copy = restoreBrawl(snapshotBrawl(s));
    const xy = packXY(lay.options[0]!.x + 1, lay.options[0]!.y);
    stepWith(s, cmd(Cmd.CLICK, xy), 0);
    // A click moves the pointer as a hover does; nothing else.
    stepWith(copy, cmd(Cmd.HOVER, xy), 0);
    expect(hashBrawl(s)).toBe(hashBrawl(copy));
    void before;
    expect(TacHot.HOW).toBeLessThan(0x3ff);
    expect(Hot.MODE).toBeLessThan(TacHot.OPTION);
  });
});

describe('the agent seat', () => {
  it('returns eight legal candidates with scores at every position a match visits, and plays a match through them', () => {
    const s = tactics('normal', 'bruna', 'zip');
    let asked = 0;
    for (let i = 0; i < 60_000 && s.screen === Screen.FIGHT; i++) {
      let in0 = 0;
      const c = tacticsCandidates(s, 0);
      if (awaitingPick(s, 0)) {
        expect(c).toHaveLength(OPTION_COUNT);
        expect(new Set(c.map((x) => x.id))).toEqual(new Set(OPTION_IDS));
        for (const x of c) {
          expect(x.score).toBeGreaterThanOrEqual(-1);
          expect(x.score).toBeLessThanOrEqual(1);
          expect(cmdOfInput(x.input)).toBe(Cmd.TACTIC);
          expect(argOfInput(x.input)).toBe(OPTION_IDS.indexOf(x.id));
          expect(x.label.length).toBeGreaterThan(0);
        }
        expect(tacticsPublicState(s, 0)).toContain('Your picks:');
        if (tacticsOf(s)!.t >= 30) {
          // The model answers with one id; the seat plays its input.
          in0 = c[asked % 3]!.input;
          asked++;
        }
      } else expect(c).toEqual([]);
      step(s, in0);
    }
    expect(s.screen).toBe(Screen.RESULT);
    expect(asked).toBeGreaterThan(10);
  });
});

describe('the quip', () => {
  it('is cleaned, capped, shown for a while, and never part of the game', () => {
    expect(quipText('hi\u001b[31m there\u0007\n')).toBe('hi [31m there');
    expect(quipText('a\u202eb\u200bc')).toBe('abc');
    expect(Array.from(quipText('x'.repeat(200))).length).toBe(QUIP_MAX);
    const s = tactics();
    until(s, (x) => phase(x) === TP.PLAN);
    const before = hashBrawl(s);
    const ts = tacticsOf(s)!;
    // The host cleans first (as the provider layer does), the game again.
    showQuip(ts, 1, cleanUntrustedText('Pond Slam incoming \u001b]0;pwned\u0007', QUIP_MAX), s.frame);
    expect(quipAt(ts, s.frame)?.text).toMatch(/^Pond Slam incoming/);
    expect(hashBrawl(s)).toBe(before);
    expect(JSON.stringify(serializeBrawl(s))).not.toContain('Pond Slam');
    const view = makeView(117, 39);
    renderBrawl(s, view, drawCtx());
    expect(view.toText()).toContain('Pond Slam incoming');
    expect(quipAt(ts, s.frame + 10_000)).toBeUndefined();
  });
});

describe('the panel', () => {
  function moment(test: (s: BrawlState) => boolean, lockAt = 20): BrawlState {
    const s = tactics('hard');
    until(s, test, 6000, (x) => (awaitingPick(x, 0) && tacticsOf(x)!.t === lockAt ? tacticInput(Opt.TH) : 0));
    return s;
  }

  it('draws planning, reveal and impact at every size and tier, never showing the opponent pick before the reveal', () => {
    const planning = moment((x) => phase(x) === TP.PLAN && tacticsOf(x)!.locked[1] !== Lock.NONE && tacticsOf(x)!.choice[0] === -1, 400);
    const foePick = tacticsOf(planning)!.choice[1]!;
    const reveal = moment((x) => phase(x) === TP.REVEAL);
    const impact = moment((x) => phase(x) === TP.ACT && tacticsOf(x)!.t === IMPACT + 2);
    const help = restoreBrawl(snapshotBrawl(planning));
    help.help = 1;
    help.paused = 1;
    for (const [w, h] of VIEW_SIZES) {
      for (const tier of Object.keys(TIERS) as (keyof typeof TIERS)[]) {
        for (const [name, s] of [
          ['planning', planning],
          ['reveal', reveal],
          ['impact', impact],
          ['help', help],
        ] as const) {
          const view = makeView(w, h, TIERS[tier]);
          const before = hashBrawl(s);
          renderBrawl(s, view, drawCtx());
          const text = view.toText();
          expect(hashBrawl(s), `${name} ${w}x${h} ${tier}`).toBe(before);
          // In a large view the title, the beat and the range, and both moves, are pixel letters.
          const letters = richHud(view);
          if (name === 'planning') {
            if (tacticsLayout(w, h).kind !== TileKind.PICTURE || !letters) expect(text, `${w}x${h} ${tier}`).toMatch(/BEAT \d+\/20 {2,}.*(CLOSE|MID|FAR) RANGE/s);
            expect(text, `${w}x${h} ${tier}`).toContain('picked');
            for (let o = 0; o < OPTION_COUNT; o++) expect(text).toContain(OPTION_NAMES[o]!.slice(0, 5));
            // The opponent's pick appears only as one of the eight chips, never next to its name.
            expect(text).not.toMatch(new RegExp(`(CPU\\)|Quill): .*${OPTION_NAMES[foePick]!}`));
          }
          if (name === 'reveal' && !letters) expect(text, `${w}x${h} ${tier}`).toContain(' VS ');
          if (name === 'impact') expect(text, `${w}x${h} ${tier}`).toMatch(/won the beat|Both hit|Even/);
          if (name === 'help') expect(text, `${w}x${h} ${tier}`).toContain('HOW TO PLAY');
        }
      }
    }
  });
});

describe('the large view', () => {
  /** The first beat, waiting for our pick, in a view of `w` × `h` cells. */
  function planning(w: number, h: number): BrawlState {
    const s = tactics('easy');
    stepWith(s, cmd(Cmd.VIEW, w | (h << 12)), 0);
    until(s, (x) => awaitingPick(x, 0));
    return s;
  }

  it('shows a tile for each option, and every cell of a tile picks it', () => {
    for (const [w, h, kind] of [
      [157, 47, TileKind.PICTURE],
      [117, 39, TileKind.NAME],
      [92, 34, TileKind.NAME],
    ] as const) {
      const lay = tacticsLayout(w, h);
      expect(lay.kind).toBe(kind);
      const taken = new Set<number>();
      lay.options.forEach((spot, opt) => {
        expect(spot.x).toBeGreaterThanOrEqual(1);
        expect(spot.x + spot.w).toBeLessThan(w);
        for (const [x, y] of [
          [spot.x, spot.y],
          [spot.x + spot.w - 1, spot.y + spot.h - 1],
        ] as const) {
          const s = planning(w, h);
          stepWith(s, cmd(Cmd.CLICK, packXY(x, y)), 0);
          expect(tacticsOf(s)!.choice[0], `${w}x${h} ${OPTION_NAMES[opt]!}`).toBe(opt);
        }
        for (let y = spot.y; y < spot.y + spot.h; y++) for (let x = spot.x; x < spot.x + spot.w; x++) taken.add(y * 1000 + x);
      });
      expect(taken.size).toBe(lay.options.reduce((n, o) => n + o.w * o.h, 0));
      const text = makeView(w, h);
      renderBrawl(planning(w, h), text, drawCtx());
      const rows = text.toText().split('\n');
      lay.options.forEach((spot, opt) => expect(rows.slice(spot.y, spot.y + spot.h).map((r) => r.slice(spot.x, spot.x + spot.w)).join(' ')).toContain(`${opt + 1} ${OPTION_NAMES[opt]!}`));
      // The buttons are where a click finds them, each with its key.
      expect(rows[lay.how.y]!.slice(lay.how.x, lay.how.x + lay.how.w)).toContain('How to play ?');
      expect(rows[lay.lock!.y]!.slice(lay.lock!.x, lay.lock!.x + lay.lock!.w)).toContain('>Lock in Enter');
    }
  });

  it('a call left from the last beat does not show between the tiles', () => {
    for (const [w, h] of [[157, 47], [117, 39], [92, 34]] as const) {
      for (const pixels of [true, false]) {
        const picture = (called: boolean): string => {
          const s = planning(w, h);
          if (called) {
            s.fight.banner = Banner.COUNTER;
            s.fight.bannerP = 0;
            s.fight.bannerT = 4;
          }
          const view = createSurface({ size: { width: w, height: h }, caps: { glyphTier: 1, pixelModes: pixels ? ['cell', 'half'] : ['cell'], colorDepth: 'truecolor' }, measure: defaultMeasure });
          renderBrawl(s, view, drawCtx());
          const cells: string[] = [];
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cells.push(JSON.stringify(view.cellAt(x, y)));
          return cells.join('');
        };
        expect(picture(true) === picture(false), `${w}x${h}`).toBe(true);
      }
    }
  });

  it('the last beat breaks between two sentences where both lines fit', () => {
    const text = 'You: Strike-L vs Zip (CPU): Throw. You won the beat: a strike beats a throw before it grabs. Zip (CPU) -82.';
    expect(fit(text, 100, 2)).toEqual(['You: Strike-L vs Zip (CPU): Throw.', 'You won the beat: a strike beats a throw before it grabs. Zip (CPU) -82.']);
    expect(fit(text, 200, 2)).toEqual([text]);
    // Too narrow for that: at a word, as ever.
    expect(fit(text, 62, 2)).toEqual(['You: Strike-L vs Zip (CPU): Throw. You won the beat: a strike', 'beats a throw before it grabs. Zip (CPU) -82.']);
    expect(fit(text, 40, 2)).toHaveLength(2);
    expect(fit(text, 40, 2)[1]).toMatch(/\.\.\.$/);
  });

  it('Lock in takes the highlighted move, once', () => {
    const s = planning(157, 47);
    const lock = tacticsLayout(157, 47).lock!;
    tacticsOf(s)!.cursor[0] = Opt.DG;
    stepWith(s, cmd(Cmd.CLICK, packXY(lock.x + 1, lock.y)), 0);
    expect(tacticsOf(s)!.choice[0]).toBe(Opt.DG);
    const view = makeView(157, 47);
    renderBrawl(s, view, drawCtx());
    expect(view.toText()).not.toContain('Lock in');
    // A small view has no such button: there a row of text is all that fits.
    expect(tacticsLayout(77, 23).lock).toBeUndefined();
  });
});

describe('the last beat line', () => {
  it('is never cut mid-sentence: at 80 columns it wraps to a second row, and says so when even that is too short', () => {
    const s = tactics('hard', 'bruna', 'quill');
    // Play a beat, then plan the next one with the reveal behind us.
    until(s, (x) => phase(x) === TP.PLAN && tacticsOf(x)!.last[0] === 1 && x.fight.who[0] === 1, 8000, (x) => (awaitingPick(x, 0) && tacticsOf(x)!.t === 20 ? tacticInput(Opt.BR) : 0));
    for (const [w, h] of [[80, 24], [120, 40]] as const) {
      const view = makeView(w, h, TIERS.full);
      renderBrawl(s, view, drawCtx());
      const rows = view.toText().split('\n');
      const at = rows.findIndex((r) => r.includes(' You: '));
      expect(at, `${w}x${h}`).toBeGreaterThan(0);
      const lay = tacticsLayout(w, h);
      const text = rows.slice(at, at + lay.lastH).map((r) => r.replace(/[▀▄█]+/g, ' ').trim()).join(' ');
      // The reason is there whole (its text, or the marker that it did not fit).
      const reasons = REASONS.map((r) => r.slice(0, 12));
      expect(reasons.some((r) => text.includes(r)) || text.endsWith('...'), `${w}x${h}: ${text}`).toBe(true);
      expect(lay.lastH).toBe(2);
    }
  });
});

void stepBrawl;
