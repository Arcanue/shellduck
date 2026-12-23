/** Two hubs in a match: each sees the other's duck and words, whatever happens to the connection. */

import { afterEach, describe, expect, it } from 'vitest';

import type { DuckFace } from '../../engine/contracts/index.js';
import { tableFor } from '../../engine/app/index.js';
import { decodeMessage, encodeMessage } from '../../net/session/wire.js';
import { SESSION_MIN_VERSION, SESSION_VERSION } from '../../net/session/index.js';
import type { LanSnapshot } from '../contracts/index.js';
import { BREEDS, DUCK_STAGES } from '../duck/rules.js';
import { matchGame } from '../match.js';
import type { LanMatch } from './match.js';
import { LAN_ABI } from './service.js';
import { lanWorld, playingHubs, type HubOptions, type LanWorld, type TestHub } from './testing/lan-world.js';
import { TICTACTOE } from './tictactoe.js';

let world: LanWorld;
afterEach(async () => {
  await world?.dispose();
});

const snap = (hub: TestHub): LanSnapshot => hub.service.snapshot();
const newest = (hub: TestHub): LanMatch => hub.matches.at(-1)!;

/** A duck that can grow. */
function duckOf(face: DuckFace): { look: DuckFace; grow(next: DuckFace): void; port: NonNullable<HubOptions['duck']> } {
  const listeners = new Set<() => void>();
  const duck = {
    look: face,
    grow(next: DuckFace) {
      duck.look = next;
      for (const l of listeners) l();
    },
    port: { face: () => duck.look, subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)) },
  };
  return duck;
}

/** Two hubs in a match of Tic-Tac-Toe, and what each hears of the other. */
async function talking(more: readonly [HubOptions, HubOptions] = [{}, {}]) {
  world = lanWorld();
  const ducks = [duckOf({ stage: 'grown', breed: 'mallard' }), duckOf({ stage: 'fledgling', breed: 'cayuga' })] as const;
  const a = world.hub('Ada', { games: [TICTACTOE], duck: ducks[0].port, ...more[0] });
  const b = world.hub('Bo', { games: [TICTACTOE], duck: ducks[1].port, ...more[1] });
  await playingHubs(world, a, b);
  const heard = { a: [] as number[], b: [] as number[] };
  const listen = (): (() => void)[] => [newest(a).friend?.onSay((id) => heard.a.push(id)), newest(b).friend?.onSay((id) => heard.b.push(id))].map((stop) => stop ?? (() => undefined));
  return { a, b, ducks, heard, listen, stop: listen() };
}

describe('two hubs at one table', () => {
  it('see each other\'s duck in the lobby and in the match, and hear each other', async () => {
    const { a, b, ducks, heard } = await talking();
    expect(snap(a).friends[0]!.duck).toEqual({ stage: 'fledgling', breed: 'cayuga' });
    expect(snap(b).friends[0]!.duck).toEqual({ stage: 'grown', breed: 'mallard' });
    // At the table everybody else has theirs; one's own is the hub's to draw.
    expect(snap(a).table!.seats.map((s) => s.duck)).toEqual([undefined, { stage: 'fledgling', breed: 'cayuga' }]);
    expect(snap(b).table!.seats.map((s) => s.duck)).toEqual([{ stage: 'grown', breed: 'mallard' }, undefined]);

    // As the game host puts the two at the table (engine/app/talk.ts).
    const sides = [a, b].map((hub) => {
      const game = matchGame(newest(hub), { giveUp: () => undefined, leave: () => undefined });
      const table = tableFor({ mode: 'lan', seats: game.seats }, { friend: game.friend!, on: () => true })!;
      game.friend!.onSay((id) => table.hear(id, world.clock.now()));
      return { game, table };
    });
    expect(sides[0]!.table.own!.say(0, world.clock.now())).toBe(true);
    expect(sides[1]!.table.own!.say(8, world.clock.now())).toBe(true);
    await world.run(200);
    const now = world.clock.now();
    expect(sides[0]!.table.view(undefined, now, true)).toMatchObject({ name: 'Bo', duck: ducks[1].look, text: 'Love it!', emote: 'heart' });
    expect(sides[1]!.table.view(undefined, now, true)).toMatchObject({ name: 'Ada', duck: ducks[0].look, text: 'Good luck!' });
    expect(heard).toEqual({ a: [8], b: [0] });

    // It grows up in the middle of the match, and puts a hat on: across the table, and at it.
    const dressed: DuckFace = { stage: 'legend', breed: 'mallard', wear: { head: 'top-hat', neck: 'not-in-this-build' } };
    ducks[0].grow(dressed);
    await world.until(() => newest(b).friend!.duck()?.wear !== undefined, 5000);
    expect(newest(b).friend!.duck()).toEqual(dressed);
    expect(snap(b).table!.seats[0]!.duck).toEqual(dressed);
    expect(snap(b).friends[0]!.duck).toEqual(dressed);
  });

  it('talk on after the end; whoever has left the picture reads it at the table', async () => {
    const { a, b, heard, stop } = await talking();
    const first = [newest(a), newest(b)] as const;
    first[1].screen.link.forfeit();
    expect(await world.until(() => first.every((m) => m.screen.link.ended !== undefined))).toBe(true);
    first[0].friend!.send(2);
    first[1].friend!.send(2);
    await world.run(100);
    expect(heard).toEqual({ a: [2], b: [2] });
    // Ada has closed her end card.
    stop[0]!();
    first[1].friend!.send(8);
    await world.run(100);
    expect(heard.a).toEqual([2]);
    expect(snap(a).notice).toMatchObject({ text: 'Bo: Love it!' });
    // A number of a newer build is nothing here.
    first[1].friend!.send(200);
    await world.run(100);
    expect(snap(a).notice).toMatchObject({ text: 'Bo: Love it!' });

    // Another round: what is said about the first one is over.
    a.service.rematch(true);
    b.service.rematch(true);
    expect(await world.until(() => a.matches.length === 2 && b.matches.length === 2)).toBe(true);
    first[0].friend!.send(1);
    await world.run(100);
    newest(b).friend!.send(0);
    await world.run(100);
    expect(heard.b).toEqual([2]);
    expect(snap(a).notice).toMatchObject({ text: 'Bo: Good luck!' });
  });

  it('keeps quiet at the table when table talk is off', async () => {
    const { a, b, stop } = await talking();
    a.settings.update({ opponents: { talk: false } });
    stop[0]!();
    const before = snap(a).notice;
    newest(b).friend!.send(2);
    await world.run(100);
    expect(snap(a).notice).toEqual(before);
  });

  it('goes on after a while without a connection; what was said into the silence is lost, the match is not', async () => {
    const { a, b, heard } = await talking();
    world.cut(a, b);
    await world.run(8000);
    newest(a).friend!.send(5);
    newest(a).friend!.send(5);
    world.mend(a, b);
    await world.run(5000);
    expect(heard.b).toEqual([]);
    expect(newest(b).friend!.duck()).toEqual({ stage: 'grown', breed: 'mallard' });
    newest(a).friend!.send(0);
    await world.run(200);
    expect(heard.b).toEqual([0]);
    expect([a, b].map((h) => newest(h).screen.link.ended)).toEqual([undefined, undefined]);
  });
});

describe('a friend with an older Shellduck', () => {
  for (const old of [0, 1] as const) {
    it(`${old === 0 ? 'hosts' : 'is the guest'}: the match is played as before, without ducks and quick chat`, async () => {
      const older: HubOptions = { lobbyVersion: 1 };
      const { a, b } = await talking(old === 0 ? [older, {}] : [{}, older]);
      for (const hub of [a, b]) {
        expect(newest(hub).friend).toBeUndefined();
        expect(snap(hub).friends[0]!.duck).toBeUndefined();
        expect(snap(hub).table!.seats.every((s) => s.duck === undefined)).toBe(true);
      }
      newest(b).screen.link.forfeit();
      expect(await world.until(() => [a, b].every((h) => snap(h).table?.phase === 'finished'))).toBe(true);
      expect(snap(a).table!.result).toBe('Bo gave up. You win.');
    });
  }

  it('is not turned away at the door: the token of the friend handshake is the one it knows', () => {
    // 'lobby-1' is what every build before the quick chat sends, and compares.
    expect(LAN_ABI).toBe('lobby-1');
    expect([SESSION_MIN_VERSION, SESSION_VERSION]).toEqual([1, 2]);
  });
});

it('every duck of this build has a place in the protocol', () => {
  for (const { id: breed } of BREEDS) for (const stage of DUCK_STAGES) expect(decodeMessage(encodeMessage({ type: 'duck', duck: { stage: stage.id, breed } }))).toEqual({ type: 'duck', duck: { stage: stage.id, breed } });
});
