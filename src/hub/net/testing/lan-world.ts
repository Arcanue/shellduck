/**
 * Test world for the LAN service: hubs on a simulated network with a manual clock, each with its
 * own temporary Sudocade home on disk (identity and friends are real files; no real socket is opened).
 *
 * The network and the timers are exact; only the file writes are real, so a test lets both run with
 * `world.run(ms)` / `world.until(done)`, which move simulated time and let pending file work finish.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Clock } from '../../../engine/contracts/loop.js';
import { manualClock, type ManualClock } from '../../../engine/loop/clock.js';
import { DEFAULT_SETTINGS, type AtomicWriter, type HubSettings, type SettingsStore } from '../../contracts/index.js';
import { fakeSettings } from '../../app/testing/fakes.js';
import { createAtomicWriter } from '../../home/index.js';
import type { LinkConditions } from '../../../net/sim/conditions.js';
import { createSimNetwork, type SimNetwork } from '../../../net/sim/network.js';
import { createTurnSession, type MatchLink, type TurnGame, type TurnSession } from '../../../net/session/index.js';
import { NIM, type NimState } from '../../../net/session/testkit.js';
import type { DatagramSocket } from '../../../net/transport/index.js';
import type { LanGameAdapter } from '../games.js';
import type { LanMatch } from '../match.js';
import { createLanService, type HubLanService, type LanDiscovery, type LanServiceOptions } from '../service.js';

export interface TestHub {
  readonly name: string;
  /** The hub's address on the simulated network. */
  readonly host: string;
  readonly home: string;
  readonly service: HubLanService;
  readonly settings: SettingsStore;
  /** Every socket the service opened, in order. */
  readonly sockets: DatagramSocket[];
  /** How often the service asked for a socket. */
  readonly socketRequests: { host: string; port: number }[];
  readonly logs: string[];
  /** The turn sessions the test game started on this hub, newest last. */
  readonly turns: TurnSession<NimState>[];
  /** The matches this hub was given to play on a game's own screen, newest last. The world runs the newest. */
  readonly matches: LanMatch[];
  /** "10.0.0.1:47777" once the service is on. */
  address(): string;
  /** This computer sleeps: nothing it waits for comes up and no packet reaches it, until it wakes. */
  sleep(asleep: boolean): void;
}

export interface HubOptions {
  readonly lan?: Partial<HubSettings['lan']>;
  /** The rules this hub's build of the test game plays by (default the kit's Nim). */
  readonly rules?: TurnGame<NimState>;
  /** Other LAN games instead of the test game. */
  readonly games?: readonly LanGameAdapter[];
  readonly discovery?: LanDiscovery;
  readonly build?: LanServiceOptions['build'];
  /** The lobby version of an older build. */
  readonly lobbyVersion?: number;
  readonly duck?: LanServiceOptions['duck'];
  /** The hub's consumer of LAN match results. */
  readonly onResult?: LanServiceOptions['onResult'];
  /** Makes the first socket request for the set port fail as "in use". */
  readonly portInUse?: boolean;
}

export interface LanWorld {
  readonly clock: ManualClock;
  readonly network: SimNetwork;
  hub(name: string, options?: HubOptions): TestHub;
  /** Lets `ms` of simulated time pass, with file work in between. */
  run(ms: number): Promise<void>;
  /**
   * Runs until `done()` or `maxMs`; returns whether it was reached. `stepMs` (default 5) is how much
   * simulated time passes between checks: a long wait (minutes of game clock) takes larger steps.
   */
  until(done: () => boolean, maxMs?: number, stepMs?: number): Promise<boolean>;
  /** Cuts or mends the network between two hubs. */
  cut(a: TestHub, b: TestHub): void;
  mend(a: TestHub, b: TestHub): void;
  /** Closes every hub and removes the temporary homes. */
  dispose(): Promise<void>;
}

/** The test game as a LAN game: Nim over model A, with its turn sessions kept for the test to read. */
export function nimAdapter(rules: TurnGame<NimState>, turns: TurnSession<NimState>[]): LanGameAdapter {
  return {
    id: 'nim',
    title: 'Test Nim',
    simAbi: 'nim-1',
    seats: { min: 2, max: 2 },
    options: [{ key: 'pile', label: 'Pile', default: 'small', values: [{ value: 'small', label: '9' }, { value: 'large', label: '21' }] }],
    play(link: MatchLink) {
      const session = createTurnSession(rules, link);
      turns.push(session);
      return {
        view: () => ({
          status: session.over ? 'over' : session.myTurn ? 'your turn' : 'waiting',
          board: [`pile ${session.state.pile}`],
          actions: [1, 2, 3].map((n) => ({ id: `take-${n}`, label: `Take ${n}`, enabled: session.myTurn && !link.held && n <= session.state.pile })),
        }),
        act: (id) => void session.play(Uint8Array.of(Number(id.slice(5)))),
        onChange: (listener) => session.onChange(() => listener()),
        dispose: () => session.dispose(),
      };
    },
  };
}

/** The clock of a computer that can sleep: on waking, all that fell due meanwhile fires at once, in order. */
function sleepingClock(main: Clock): Clock & { asleep: boolean; wake(): void } {
  let owed: { readonly at: number; readonly callback: () => void; cancelled: boolean }[] = [];
  const clock = {
    asleep: false,
    now: () => main.now(),
    at(at: number, callback: () => void) {
      const timer = { at, callback, cancelled: false };
      const cancel = main.at(at, () => {
        if (timer.cancelled) return;
        if (clock.asleep) owed.push(timer);
        else callback();
      });
      return () => {
        timer.cancelled = true;
        cancel();
      };
    },
    wake() {
      clock.asleep = false;
      const due = owed.sort((a, b) => a.at - b.at);
      owed = [];
      for (const timer of due) if (!timer.cancelled) timer.callback();
    },
  };
  return clock;
}

export function lanWorld(options: { readonly seed?: number; readonly conditions?: LinkConditions } = {}): LanWorld {
  const clock = manualClock(10_000);
  const network = createSimNetwork({ clock, seed: options.seed ?? 1, ...(options.conditions !== undefined ? { conditions: options.conditions } : {}) });
  const hubs: TestHub[] = [];
  const root = mkdtempSync(join(tmpdir(), 'sudocade-lan-test-'));
  let epoch = 1_800_000_000_000;
  const sleeping = new Set<TestHub>();

  // Simulated seconds pass in real milliseconds, and a disk (Windows', above all) can need longer than
  // that for one file: time stands still until what is being written is written.
  const disk = createAtomicWriter();
  const writes = new Set<Promise<void>>();
  const written = (write: Promise<void>): Promise<void> => {
    writes.add(write);
    const done = (): void => void writes.delete(write);
    write.then(done, done);
    return write;
  };
  const writer: AtomicWriter = {
    writeFile: (...args) => written(disk.writeFile(...args)),
    writeJson: (...args) => written(disk.writeJson(...args)),
  };
  const tick = async (): Promise<void> => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    while (writes.size > 0) await Promise.allSettled(writes);
  };

  let owed = 0;
  /** Simulated time passes, for the network and for the games on screen. */
  const advance = (ms: number): void => {
    clock.advance(ms);
    for (owed += ms * 30; owed >= 1000; owed -= 1000) for (const hub of hubs) if (!sleeping.has(hub)) hub.matches.at(-1)?.screen.step();
  };

  const run = async (ms: number): Promise<void> => {
    const end = clock.now() + ms;
    await tick();
    while (clock.now() < end) {
      advance(Math.min(5, end - clock.now()));
      await tick();
    }
  };

  return {
    clock,
    network,
    hub(name, hubOptions = {}) {
      const host = `10.0.0.${hubs.length + 1}`;
      const home = join(root, name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + `-${hubs.length}`);
      const settings = fakeSettings({ ...DEFAULT_SETTINGS, lan: { enabled: true, name, port: 47777, explained: true, ...hubOptions.lan } });
      const sockets: DatagramSocket[] = [];
      const socketRequests: { host: string; port: number }[] = [];
      const logs: string[] = [];
      const turns: TurnSession<NimState>[] = [];
      const matches: LanMatch[] = [];
      let refuse = hubOptions.portInUse === true;
      const own = sleepingClock(clock);
      const service = createLanService({
        paths: { identity: join(home, 'identity'), friends: join(home, 'friends.json') },
        settings,
        clock: own,
        version: '0.3.0-test',
        platform: 'linux',
        // The files are real, so they are written by this machine's rules: Windows needs its retries.
        writer,
        env: {},
        games: hubOptions.games ?? [nimAdapter(hubOptions.rules ?? NIM, turns)],
        openSocket: async (request) => {
          socketRequests.push({ ...request });
          if (refuse && request.port !== 0) {
            refuse = false;
            throw Object.assign(new Error('address in use'), { kind: 'in-use' });
          }
          const socket = network.bind({ host, port: request.port });
          sockets.push(socket);
          const receive = socket.receive.bind(socket);
          socket.receive = (handler) => receive(handler === undefined ? undefined : (...packet) => void (own.asleep || handler(...packet)));
          return socket;
        },
        onMatch: (match) => matches.push(match),
        ...(hubOptions.onResult !== undefined ? { onResult: hubOptions.onResult } : {}),
        ...(hubOptions.discovery !== undefined ? { openDiscovery: async () => hubOptions.discovery } : {}),
        localAddresses: () => [host],
        now: () => epoch++,
        log: (line) => logs.push(line),
        ...(hubOptions.build !== undefined ? { build: hubOptions.build } : {}),
        ...(hubOptions.lobbyVersion !== undefined ? { lobbyVersion: hubOptions.lobbyVersion } : {}),
        ...(hubOptions.duck !== undefined ? { duck: hubOptions.duck } : {}),
      });
      const hub: TestHub = {
        name,
        host,
        home,
        service,
        settings,
        sockets,
        socketRequests,
        logs,
        turns,
        matches,
        address: () => `${host}:${service.report().port ?? 0}`,
        sleep(asleep) {
          if (asleep) {
            own.asleep = true;
            sleeping.add(hub);
          } else {
            sleeping.delete(hub);
            own.wake();
          }
        },
      };
      hubs.push(hub);
      return hub;
    },
    run,
    async until(done, maxMs = 20_000, stepMs = 5) {
      const end = clock.now() + maxMs;
      await tick();
      while (!done() && clock.now() < end) {
        advance(Math.max(1, stepMs));
        await tick();
      }
      return done();
    },
    cut: (a, b) => network.cut({ host: a.host, port: a.service.report().port ?? 0 }, { host: b.host, port: b.service.report().port ?? 0 }),
    mend: (a, b) => network.mend({ host: a.host, port: a.service.report().port ?? 0 }, { host: b.host, port: b.service.report().port ?? 0 }),
    async dispose() {
      for (const hub of hubs) {
        const closing = hub.service.close();
        await run(50);
        await closing;
      }
      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Two hubs, paired with a code and online for each other. */
export async function pairedHubs(world: LanWorld, a: TestHub, b: TestHub): Promise<void> {
  await Promise.all([a.service.open(), b.service.open()]);
  a.service.offerCode();
  const code = a.service.snapshot().pairing.code;
  if (code === undefined) throw new Error('pairedHubs: no code on offer');
  b.service.pairWith(a.address(), code);
  const ok = await world.until(() => a.service.snapshot().friends.some((f) => f.online) && b.service.snapshot().friends.some((f) => f.online));
  if (!ok) throw new Error(`pairedHubs: not online (${JSON.stringify([a.service.snapshot().pairing, b.service.snapshot().pairing])})`);
}

/** Two paired hubs with a match of the first game running: `a` hosts. */
export async function playingHubs(world: LanWorld, a: TestHub, b: TestHub): Promise<void> {
  await pairedHubs(world, a, b);
  a.service.hostTable();
  await world.until(() => b.service.snapshot().friends[0]?.table?.open === true);
  b.service.joinFriend(b.service.snapshot().friends[0]!.key);
  await world.until(() => b.service.snapshot().table?.status === 'seated' && b.service.snapshot().table?.game !== undefined);
  b.service.setReady(true);
  await world.until(() => a.service.snapshot().table?.startBlock === undefined);
  a.service.start();
  const ok = await world.until(() => [a, b].every((h) => h.matches.length > 0 || h.service.snapshot().table?.play !== undefined));
  if (!ok) throw new Error(`playingHubs: no match (${JSON.stringify([a.service.snapshot().table, b.service.snapshot().table])})`);
}
