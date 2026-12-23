// The desync hash (module-sync.ts): two LAN peers each edit only their own seat's draft while
// planning and learn the rival's plan at the reveal; their `stateHash` must agree at every step all
// the same, while it still notices any difference in what both peers must share.
import { describe, expect, it } from 'vitest';
import { createRng, fixedFromInt, type SeatInput } from '../../engine/contracts/index.js';
import { canonicalHash, stateHash } from '../../engine/game/sim.js';
import { pondPush } from './engine.js';
import { duckIndex, initPond, stepPond, type Move, type PondInput, type PondState } from './module-state.js';
import { pondSyncHash } from './module-sync.js';

const SEATS = [
  { kind: 'local' as const, name: 'Here' },
  { kind: 'remote' as const, name: 'There' },
];

const lan = (): PondState => initPond(77, { mode: 'lan', seats: SEATS });

/** A local player's fiddling with their own draft: keys, mouse drags, sometimes an early lock. */
function fiddle(st: PondState, seat: number, rng: ReturnType<typeof createRng>): PondInput | null {
  switch (rng.int(8)) {
    case 0:
      return { kind: 'cycle', delta: 1 };
    case 1:
      return { kind: 'rotate', delta: rng.int(2) === 0 ? 1 : -1 };
    case 2:
      return { kind: 'power', delta: rng.int(2) === 0 ? 1 : -1 };
    case 3: {
      const d = st.ducks[duckIndex(st, seat, rng.int(st.ducksPer))]!;
      return { kind: 'drag', stage: 'start', x: d.x, y: d.y };
    }
    case 4:
      return { kind: 'drag', stage: 'move', x: fixedFromInt(rng.int(20) - 10), y: fixedFromInt(rng.int(20) - 10) };
    case 5:
      return { kind: 'drag', stage: 'end', x: fixedFromInt(rng.int(20) - 10), y: fixedFromInt(rng.int(20) - 10) };
    case 6:
      return rng.int(40) === 0 ? { kind: 'lock' } : null;
    default:
      return null;
  }
}

const copyPlan = (plan: readonly Move[]): Move[] => plan.map((m) => ({ dir: m.dir, power: m.power }));

describe('pond push desync hash', () => {
  it('is the module hash', () => {
    expect(pondPush.hash).toBe(pondSyncHash);
  });

  it('two peers with private drafts agree at every step through whole matches (the full state does not)', () => {
    const a = lan(); // seat 0 plays here
    const b = lan(); // seat 1 plays there
    const ra = createRng(1);
    const rb = createRng(2);
    let differedWhilePlanning = 0;
    let rounds = 0;
    for (let step = 0; step < 6000; step++) {
      const ia: SeatInput<PondInput>[] = [];
      const ib: SeatInput<PondInput>[] = [];
      if (a.phase === 'plan') {
        // The reveal lands on both peers on the same step, before the timer (the net layer's job).
        const revealAt = 40 + ((a.round * 37) % 150);
        if (a.phaseFrames === revealAt) {
          const p0 = { player: 0, input: { kind: 'plan' as const, moves: copyPlan(a.plans[0]!), lock: true } };
          const p1 = { player: 1, input: { kind: 'plan' as const, moves: copyPlan(b.plans[1]!), lock: true } };
          ia.push(p0, p1);
          ib.push(p0, p1);
          rounds++;
        } else if (a.phaseFrames < revealAt) {
          const fa = fiddle(a, 0, ra);
          const fb = fiddle(b, 1, rb);
          if (fa !== null) ia.push({ player: 0, input: fa });
          if (fb !== null) ib.push({ player: 1, input: fb });
        }
      } else if (a.phase === 'over' && a.phaseFrames > 40) {
        ia.push({ player: 0, input: { kind: 'next' } });
        ib.push({ player: 0, input: { kind: 'next' } });
      }
      stepPond(a, ia);
      stepPond(b, ib);
      a.events = [];
      b.events = [];
      if (stateHash(pondPush, a) !== stateHash(pondPush, b)) throw new Error(`peers diverged at step ${step} (${a.phase} ${a.phaseFrames})`);
      if (a.phase === 'plan' && canonicalHash(a) !== canonicalHash(b)) differedWhilePlanning++;
    }
    expect(rounds).toBeGreaterThan(10);
    // The private parts really did differ, so the full-state hash would have reported a desync.
    expect(differedWhilePlanning).toBeGreaterThan(100);
    // And the shared outcome matches field by field.
    expect(a.ducks).toEqual(b.ducks);
    expect(a.revealed).toEqual(b.revealed);
    expect(a.wins).toEqual(b.wins);
  });

  it('ignores drafts, cursor, drag and open locks, and catches every shared field', () => {
    const st = lan();
    for (let i = 0; i < 10; i++) stepPond(st, []);
    const base = pondSyncHash(st);
    const priv = structuredClone(st);
    priv.plans[1] = priv.plans[1]!.map(() => ({ dir: 3, power: 5 }));
    priv.cursor[1] = 2;
    priv.drag[1] = 1;
    priv.press[2] = 12345;
    priv.aimed[1] = true;
    priv.locked[1] = true;
    priv.events.push({ type: 'cue', cue: 'pond-push/lock' });
    expect(pondSyncHash(priv)).toBe(base);

    const shared: ((s: PondState) => void)[] = [
      (s) => (s.ducks[0]!.x += 1),
      (s) => (s.ducks[3]!.alive = false),
      (s) => (s.rng[0] = (s.rng[0]! + 1) >>> 0),
      (s) => (s.phaseFrames += 1),
      (s) => (s.phase = 'reveal'),
      (s) => (s.floe = { ...s.floe, r: s.floe.r - 1 }),
      (s) => (s.revealed = [[{ dir: 0, power: 1 }]]),
      (s) => (s.wins[1] = 1),
      (s) => (s.knockoffs[0] = 1),
      (s) => (s.winner = 0),
      (s) => (s.round += 1),
    ];
    for (const change of shared) {
      const c = structuredClone(st);
      change(c);
      expect(pondSyncHash(c)).not.toBe(base);
    }
    // Once planning has closed, locks are shared too.
    const closed = structuredClone(st);
    closed.phase = 'slide';
    const closedLocked = structuredClone(closed);
    closedLocked.locked[0] = !closedLocked.locked[0];
    expect(pondSyncHash(closedLocked)).not.toBe(pondSyncHash(closed));
  });
});
