/**
 * Bread Lobbers with a friend: the game's network seat spec (`NetTurnSpec`, src/net/games/turn-seat.ts).
 *
 * - A move is a waddle, a throw (angle, power and bread) or a pass, as `LOB_CODEC` packs it. Aiming,
 *   choosing bread and the slingshot drag stay on this screen until the throw.
 * - A throw plays out the same on both computers: the flight, the crater, the falling sand.
 * - The 20 seconds of a turn run on the screen of the player whose turn it is. When they are up that
 *   screen passes; no other screen ends a turn by itself.
 * - The snapshot is what the rules read once everything lies still, little-endian: the dice, the
 *   round, wind, pond and turn, each duck, and the banks at two bits a cell (about 3.3 KB).
 */

import { LOB_CODEC, INPUT_BYTES } from './module-net.js';
import { SOAK_DEPTH, applyLobInput, initLob, inPlay, letGo, stepLob } from './module-state.js';
import { DUCK_HALF_W, FUEL, MAP_H, MAP_W, MAX_WIND, NEXT_DELAY, START_HP, WATER_Y, WEAPONS, WEAPON_COUNT } from './rules.js';
import { SHAPES } from './terrain.js';
import { IN_PLAY, OUT_SOAKED, cloneLob, type LobGame, type LobInput } from './types.js';

const HEAD = 35;
const DUCK_BYTES = 10 + WEAPON_COUNT;
const CELL_BYTES = (MAP_W * MAP_H) / 4;

const toMove = (s: LobGame): number | undefined => (s.phase === 'over' ? undefined : s.turn);
const canThrow = (s: LobGame, seat: number, weapon: number): boolean => s.ducks[seat]!.ammo[weapon] !== 0;

/** Whether a waddle to that side gets anywhere, tried on a copy. */
function canWalk(s: LobGame, seat: number, dx: number): boolean {
  if (s.ducks[seat]!.fuel <= 0) return false;
  const trial = cloneLob(s);
  trial.walkWait = 0;
  stepLob(trial, [{ player: seat, input: { kind: 'walk', dx } }]);
  return trial.ducks[seat]!.x !== s.ducks[seat]!.x;
}

/** The move `input` makes for `seat` now, or undefined while it only changes the aim. */
function moveOf(input: LobInput, s: LobGame, seat: number): LobInput | undefined {
  if (s.phase !== 'aim' || s.turn !== seat) return undefined;
  const d = s.ducks[seat]!;
  switch (input.kind) {
    case 'fire':
    case 'throw':
      return canThrow(s, seat, d.weapon) ? { kind: 'shot', angle: d.angle, power: d.power, weapon: d.weapon } : undefined;
    case 'pull': {
      if (input.phase !== 'end' || s.pull === null) return undefined;
      const trial = cloneLob(s);
      applyLobInput(trial, seat, input);
      return trial.phase === 'flight' && trial.last !== null ? { kind: 'shot', angle: trial.last.angle, power: trial.last.power, weapon: trial.last.weapon } : undefined;
    }
    case 'walk':
      return s.walk === 0 && canWalk(s, seat, input.dx) ? input : undefined;
    case 'pass':
    case 'shot':
      return input;
    default:
      return undefined;
  }
}

function snapshot(s: LobGame): Uint8Array {
  const out = new Uint8Array(HEAD + s.seats * DUCK_BYTES + CELL_BYTES);
  const v = new DataView(out.buffer);
  v.setUint32(0, s.seed, true);
  for (let i = 0; i < 4; i++) v.setUint32(4 + i * 4, s.rng[i]!, true);
  v.setUint32(20, s.round, true);
  v.setUint32(24, s.turnCount, true);
  out.set([s.seats, s.shape, s.waterY, s.turn, s.phase === 'over' ? 1 : 0, s.wind + MAX_WIND, s.winner + 2], 28);
  s.ducks.forEach((d, i) => {
    const at = HEAD + i * DUCK_BYTES;
    out.set([d.x, d.y, d.hp, d.out, d.fuel, d.soggy ? 1 : 0], at);
    v.setUint16(at + 6, Math.min(0xffff, d.dealt), true);
    v.setUint16(at + 8, Math.min(0xffff, d.taken), true);
    d.ammo.forEach((n, w) => (out[at + 10 + w] = n + 1));
  });
  const at = HEAD + s.seats * DUCK_BYTES;
  s.cells.forEach((c, i) => (out[at + (i >> 2)]! |= c << ((i & 3) * 2)));
  return out;
}

function restore(b: Uint8Array): LobGame {
  const bad = (what: string): never => {
    throw new RangeError(`bread-lobbers: ${what}`);
  };
  const within = (n: number, min: number, max: number, what: string): number => (n >= min && n <= max ? n : bad(what));
  const seats = b.length > HEAD ? within(b[28]!, 2, 4, 'seats') : bad('not a snapshot');
  if (b.length !== HEAD + seats * DUCK_BYTES + CELL_BYTES) bad('not a snapshot');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const s = initLob(v.getUint32(0, true), { mode: 'lan', seats: Array.from({ length: seats }, () => ({ kind: 'remote' as const, name: '' })) });
  s.rng = Uint32Array.from([4, 8, 12, 16], (at) => v.getUint32(at, true));
  s.round = v.getUint32(20, true);
  s.turnCount = v.getUint32(24, true);
  s.shape = within(b[29]!, 0, SHAPES.length - 1, 'shape');
  s.waterY = within(b[30]!, 0, WATER_Y, 'pond');
  s.turn = within(b[31]!, 0, seats - 1, 'turn');
  const over = within(b[32]!, 0, 1, 'phase') === 1;
  s.wind = within(b[33]!, 0, 2 * MAX_WIND, 'wind') - MAX_WIND;
  s.ducks.forEach((d, i) => {
    const at = HEAD + i * DUCK_BYTES;
    d.x = within(b[at]!, DUCK_HALF_W + 1, MAP_W - 2 - DUCK_HALF_W, 'duck');
    d.out = within(b[at + 3]!, 0, OUT_SOAKED, 'duck');
    d.y = within(b[at + 1]!, 0, d.out === IN_PLAY ? s.waterY + SOAK_DEPTH - 1 : MAP_H, 'duck');
    d.hp = within(b[at + 2]!, d.out === IN_PLAY ? 1 : 0, START_HP, 'duck');
    d.fuel = within(b[at + 4]!, 0, FUEL, 'duck');
    d.soggy = within(b[at + 5]!, 0, 1, 'duck') === 1;
    d.dealt = v.getUint16(at + 6, true);
    d.taken = v.getUint16(at + 8, true);
    d.ammo = WEAPONS.map((w, k) => within(b[at + 10 + k]!, w.ammo < 0 ? 0 : 1, w.ammo < 0 ? 0 : w.ammo + 1, 'bread') - 1);
  });
  const at = HEAD + seats * DUCK_BYTES;
  s.cells = Uint8Array.from({ length: MAP_W * MAP_H }, (_, i) => (b[at + (i >> 2)]! >> ((i & 3) * 2)) & 3);
  const left = inPlay(s);
  const winner = b[34]! - 2;
  if (over ? left.length > 1 || winner !== (left[0] ?? -1) : left.length < 2 || winner !== -2 || s.ducks[s.turn]!.out !== IN_PLAY) bad('the ducks do not match the result');
  s.phase = over ? 'over' : 'aim';
  s.winner = winner;
  if (winner >= 0) s.wins[winner] = 1;
  s.overFrames = over ? NEXT_DELAY - 1 : 0;
  s.timer = s.turnSteps;
  return s;
}

export const LOB_NET = Object.freeze({
  netAbi: 'lob-net-1',
  maxMoveBytes: INPUT_BYTES,
  // The turn's own 20 seconds pass it on long before; this is for a computer that never does.
  turnLimitMs: 90_000,
  start(s: LobGame, setup: { readonly round: number }): void {
    s.round = setup.round >>> 0;
    s.turn = s.round % s.seats;
    // Past the how-to-play card: the first turn begins.
    applyLobInput(s, s.turn, { kind: 'next' });
  },
  toMove,
  winner: (s: LobGame): number | 'draw' | undefined => (s.phase !== 'over' ? undefined : s.winner < 0 ? 'draw' : s.winner),
  move(input: LobInput, s: LobGame, seat: number): Uint8Array | undefined {
    const move = moveOf(input, s, seat);
    if (move === undefined) return undefined;
    const out = new Uint8Array(INPUT_BYTES);
    LOB_CODEC.encode(move, new DataView(out.buffer), 0);
    return out;
  },
  input(b: Uint8Array): LobInput | undefined {
    if (b.length !== INPUT_BYTES) return undefined;
    try {
      const { input } = LOB_CODEC.decode(new DataView(b.buffer, b.byteOffset, b.byteLength), 0);
      return input.kind === 'walk' || input.kind === 'shot' || input.kind === 'pass' ? input : undefined;
    } catch {
      return undefined;
    }
  },
  legal: (input: LobInput, s: LobGame, seat: number): boolean =>
    s.phase === 'aim' && (input.kind === 'pass' || (input.kind === 'shot' && canThrow(s, seat, input.weapon)) || (input.kind === 'walk' && canWalk(s, seat, input.dx))),
  cosmetic: (input: LobInput, s: LobGame, seat: number): boolean => (input.kind === 'pull' ? s.walk === 0 : true) && !(input.kind === 'walk' && s.walk !== 0) && moveOf(input, s, seat) === undefined,
  settled: (s: LobGame): boolean => s.phase === 'over' || (s.phase === 'aim' && s.walk === 0),
  before(s: LobGame, move: LobInput | undefined): void {
    if (move !== undefined) letGo(s);
    if (s.turnSteps > 0 && s.timer < 2) s.timer = 2;
  },
  held: letGo,
  auto: (s: LobGame, seat: number): LobInput | undefined => (s.phase === 'aim' && s.turn === seat && s.turnSteps > 0 && s.timer <= 1 ? { kind: 'pass' } : undefined),
  shown: (s: LobGame): boolean => s.overFrames >= NEXT_DELAY - 1,
  snapshot,
  restore,
});
