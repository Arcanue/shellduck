// Determinism (LAN class A): a throw is fully determined by (state, angle, power, bread); a whole
// match replays from its seed and its inputs; two peers fed the same inputs agree on every turn's
// digest; and the simulation's source holds no float, no clock and no randomness of its own (a scan
// of the files enforces that).
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BotLevel, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { lobBot } from './bot.js';
import { breadLobbers } from './engine.js';
import { lobCandidates, lobPublicState } from './module-agent.js';
import { turnDigest } from './module-net.js';
import { applyLobInput, drainLob, initLob, stepLob } from './module-state.js';
import { predictShot } from './predict.js';
import { MAX_ANGLE, MAX_POWER, WEAPON_COUNT } from './rules.js';
import { previewArc } from './shot.js';
import { cloneLob, type LobGame, type LobInput, type ShotRecord } from './types.js';

const bots = (levels: readonly BotLevel[]): SeatInfo[] => levels.map((level, i) => ({ kind: 'bot', name: `Duck ${i + 1}`, level }));

/** A match some turns in, waiting for a throw: bots play `turns` turns from `seed`. */
function midMatch(seed: number, turns: number, ducks = 2): LobGame {
  const levels: BotLevel[] = ['normal', 'hard', 'easy', 'normal'].slice(0, ducks) as BotLevel[];
  const st = initLob(seed, { mode: 'attract', seats: bots(levels) });
  const rngs = levels.map((_, i) => createRng(seedRng(hash32(`det/${seed}/${i}`))));
  for (let guard = 0; guard < 20000 && st.turnCount <= turns; guard++) {
    const inputs: SeatInput<LobInput>[] = [];
    for (let p = 0; p < ducks; p++) {
      const input = lobBot(st, p, levels[p]!, rngs[p]!);
      if (input !== null) inputs.push({ player: p, input });
    }
    stepLob(st, inputs);
    drainLob(st);
    if (st.phase === 'over') break;
  }
  // Leave it at the start of an aim phase (or over, which the callers skip).
  for (let guard = 0; guard < 4000 && st.phase !== 'aim' && st.phase !== 'over'; guard++) stepLob(st, []);
  drainLob(st);
  return st;
}

/** Plays a throw out on `st` one step at a time and returns its record. */
function playOut(st: LobGame, angle: number, power: number, weapon: number, between?: (st: LobGame) => LobGame): { state: LobGame; record: ShotRecord | null } {
  let cur = st;
  applyLobInput(cur, cur.turn, { kind: 'shot', angle, power, weapon });
  const record = cur.last;
  if (cur.phase !== 'flight' || record === null) return { state: cur, record: null };
  for (let i = 0; i < 6000 && (cur.phase === 'flight' || cur.phase === 'settle'); i++) {
    stepLob(cur, []);
    if (between !== undefined) cur = between(cur);
  }
  return { state: cur, record: cur.last };
}

describe('bread-lobbers determinism: a throw replays from (state, angle, power, bread)', () => {
  it('the same throw from copies of one state ends in the identical state, every kind of bread, 40 matches', () => {
    let throws = 0;
    const kinds = new Set<number>();
    for (let seed = 1; seed <= 40; seed++) {
      const base = midMatch(seed * 31, seed % 6, 2 + (seed % 3));
      if (base.phase !== 'aim') continue;
      const rng = createRng(seedRng(seed));
      for (let k = 0; k < 6; k++) {
        const weapon = k % WEAPON_COUNT;
        if (base.ducks[base.turn]!.ammo[weapon] === 0) continue;
        const angle = rng.int(MAX_ANGLE + 1);
        const power = 1 + rng.int(MAX_POWER);
        const a = playOut(cloneLob(base), angle, power, weapon);
        // The second copy is cloned again every step and has read-only helpers called on it all the
        // way: none of that may leave a trace.
        const b = playOut(cloneLob(base), angle, power, weapon, (st) => {
          previewArc(st.cells, st.waterY, st.ducks, st.wind, st.turn, 45, 50, 0, 10, 3);
          lobPublicState(st, 0);
          return cloneLob(st);
        });
        expect(a.record, `seed ${seed} throw ${k}`).not.toBeNull();
        expect(b.record).toEqual(a.record);
        expect(canonicalHash(b.state)).toBe(canonicalHash(a.state));
        expect(turnDigest(b.state)).toBe(turnDigest(a.state));
        throws++;
        kinds.add(weapon);
      }
    }
    expect(throws).toBeGreaterThan(150);
    expect(kinds.size).toBe(WEAPON_COUNT);
  });

  it('predicting a throw changes nothing, and the prediction is the throw', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const st = midMatch(seed * 17, seed % 4);
      if (st.phase !== 'aim') continue;
      const before = canonicalHash(st);
      const rng = createRng(seedRng(seed + 99));
      const angle = rng.int(MAX_ANGLE + 1);
      const power = 20 + rng.int(80);
      const predicted = predictShot(st, st.turn, angle, power, 0);
      lobCandidates(st, st.turn);
      expect(canonicalHash(st)).toBe(before);
      const real = playOut(st, angle, power, 0).record;
      expect(predicted).toEqual(real);
    }
  });

  it('two peers fed the same inputs agree on the digest at every turn; a peer that differs is found out', () => {
    const levels: BotLevel[] = ['hard', 'normal', 'easy'];
    const host = initLob(77, { mode: 'lan', seats: bots(levels), options: { turnSeconds: 0 } });
    const guest = initLob(77, { mode: 'lan', seats: bots(levels), options: { turnSeconds: 0 } });
    const cheat = initLob(77, { mode: 'lan', seats: bots(levels), options: { turnSeconds: 0 } });
    const rngs = levels.map((_, i) => createRng(seedRng(hash32(`lan/${i}`))));
    for (const peer of [host, guest, cheat]) stepLob(peer, [{ player: 0, input: { kind: 'next' } }]);
    expect(host.phase).toBe('aim');
    let turns = 0;
    let caught = -1;
    for (let step = 0; step < 30000 && host.phase !== 'over'; step++) {
      // Only the host works the inputs out; the wire carries them to the others.
      const inputs: SeatInput<LobInput>[] = [];
      for (let p = 0; p < levels.length; p++) {
        const input = lobBot(host, p, levels[p]!, rngs[p]!);
        if (input !== null) inputs.push({ player: p, input });
      }
      const before = host.turnCount;
      stepLob(host, inputs);
      stepLob(guest, inputs);
      // The cheat nudges its first throw by one point of power.
      stepLob(cheat, inputs.map((si) => (si.input.kind === 'set' && caught < 0 && turns === 0 ? { player: si.player, input: { ...si.input, power: Math.max(1, si.input.power - 1) } } : si)));
      if (host.turnCount !== before || (host.phase as string) === 'over') {
        turns++;
        expect(turnDigest(guest), `turn ${turns}`).toBe(turnDigest(host));
        if (caught < 0 && turnDigest(cheat) !== turnDigest(host)) caught = turns;
      }
    }
    expect(host.phase).toBe('over');
    expect(turns).toBeGreaterThan(3);
    expect(canonicalHash(guest)).toBe(canonicalHash(host));
    expect(caught).toBe(1);
  });
});

describe('bread-lobbers determinism: whole matches', () => {
  it('two runs of the same match are identical after every step (three ducks, 60 simulated seconds)', () => {
    const report = checkDeterminism({ game: breadLobbers, seed: 0x5eed, steps: 1800, opts: { mode: 'attract', seats: bots(['hard', 'normal', 'easy']) } });
    expect(report).toEqual({ ok: true });
  });

  it('a match replays from its seed and its recorded inputs alone, with no bot in the room', () => {
    const seats = bots(['normal', 'hard']);
    const live = runSimulation({ game: breadLobbers, seed: 2026, steps: 2400, opts: { mode: 'attract', seats }, hashEvery: 300 });
    const recorded = live.inputs;
    const replay = runSimulation({ game: breadLobbers, seed: 2026, steps: 2400, opts: { mode: 'attract', seats }, bots: false, inputs: (frame) => recorded[frame], hashEvery: 300 });
    expect(replay.hashes).toEqual(live.hashes);
    expect(replay.hash).toBe(live.hash);
    expect(recorded.some((step) => step.length > 0)).toBe(true);
    // And a different seed is a different match.
    const other = runSimulation({ game: breadLobbers, seed: 2027, steps: 2400, opts: { mode: 'attract', seats } });
    expect(other.hash).not.toBe(live.hash);
  });
});

describe('bread-lobbers determinism: the source of the simulation', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  /** Everything the step, the bots and the wire format are made of: integers only. */
  const INTEGER_ONLY = ['rules.ts', 'terrain.ts', 'types.ts', 'shot.ts', 'module-state.ts', 'predict.ts', 'bot.ts', 'house.ts', 'module-net.ts'];
  /** `Math` functions that are exact on integers. */
  const EXACT_MATH = new Set(['abs', 'min', 'max', 'imul']);

  /** The code of a file with comments and string literals taken out. */
  const code = (file: string): string =>
    readFileSync(join(dir, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ')
      .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
      .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
      .replace(/`(?:[^`\\]|\\.)*`/g, '``');

  const mathUsed = (src: string): string[] => [...src.matchAll(/\bMath\.([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
  const CLOCKS = /\b(?:Date|performance|setTimeout|setInterval|setImmediate|requestAnimationFrame|hrtime|process|crypto|globalThis|window)\b|Math\.random/;

  it.each(INTEGER_ONLY)('%s: no division, no float literal, no approximated Math, no clock, no randomness', (file) => {
    const src = code(file);
    expect(src.includes('/'), 'the division operator (use fx.ts idiv, idivRound)').toBe(false);
    expect(src.match(/(?<![\w.])\d+\.\d+|(?<![\w.])\.\d+|\b\d+e[-+]?\d+\b/i), 'a float literal').toBeNull();
    expect(mathUsed(src).filter((fn) => !EXACT_MATH.has(fn))).toEqual([]);
    expect(src.match(CLOCKS), 'a clock or a source of randomness').toBeNull();
    expect(src.match(/\b(?:parseFloat|toFixed|toPrecision|Number\.EPSILON)\b/)).toBeNull();
  });

  it('fx.ts is the one place that divides, and it turns every quotient straight back into an integer', () => {
    const src = code('fx.ts');
    expect(mathUsed(src).filter((fn) => !['trunc', 'floor', 'sqrt'].includes(fn))).toEqual([]);
    expect(src.match(CLOCKS)).toBeNull();
    // Every `/` sits on a line with a Math.trunc( … ) of its own: three divisions, three truncations.
    let divisions = 0;
    for (const line of src.split('\n')) {
      const slashes = line.split('/').length - 1;
      divisions += slashes;
      expect(line.split('Math.trunc(').length - 1, line.trim()).toBe(slashes);
    }
    expect(divisions).toBe(3);
    expect(src.match(/(?<![\w.])\d+\.\d+/)).toBeNull();
  });

  it('cues.ts turns loudness and pan into floats for the audio layer with exactly-rounded operations only', () => {
    const src = code('cues.ts');
    expect(mathUsed(src).filter((fn) => !['min', 'max', 'round'].includes(fn))).toEqual([]);
    expect(src.match(CLOCKS)).toBeNull();
  });

  it('the step imports nothing but the integer-only files, fx.ts, cues.ts and the engine contracts', () => {
    const allowed = new Set([...INTEGER_ONLY.map((f) => `./${f.replace(/\.ts$/, '.js')}`), './fx.js', './cues.js', './meta.js', '../../engine/contracts/index.js']);
    for (const file of [...INTEGER_ONLY, 'fx.ts', 'cues.ts']) {
      const raw = readFileSync(join(dir, file), 'utf8');
      for (const m of raw.matchAll(/from '([^']+)'/g)) expect(allowed.has(m[1]!), `${file} imports ${m[1]}`).toBe(true);
    }
  });

  it('nothing the game is built from reads a clock or rolls its own dice', () => {
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'dev-play.ts');
    expect(files.length).toBeGreaterThan(15);
    for (const file of files) expect(code(file).match(CLOCKS), file).toBeNull();
  });
});
