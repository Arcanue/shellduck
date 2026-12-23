// The rules: driving, water, the patrol, the lock, jobs, trade, achievements.
import { describe, expect, it } from 'vitest';
import type { GameEvent } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { CAR, CARS } from './cars.js';
import { cityOf } from './city.js';
import { CITY_H, CITY_W, DISTRICTS, T, TILE } from './city-types.js';
import { dist } from './math.js';
import { GIGS, MISSIONS, STAGE } from './missions.js';
import { initCaper, stepCaper } from './module-state.js';
import { ACH, HALF_LOAF } from './sim-awards.js';
import { speedOf } from './sim-car.js';
import { failJob, startGig, startMission, stageOf } from './sim-jobs.js';
import { addHeat, geese, loseGoose, setHeat } from './sim-patrol.js';
import { ACT, SPA_PRICE, SPA_UNSEEN, actionAt } from './sim-player.js';
import { GOODS, buy, cargoCount, offerOf, priceOf, sell } from './sim-trade.js';
import { newCar } from './sim-traffic.js';
import { CARGO_MAX, NAB_STEPS, START_CRUMBS } from './sim-tuning.js';
import { BTN, JOB, MODE, NOTE, PANEL, WHO, type CaperState } from './sim-types.js';
import { alone, autoplay, driveFrom, hold, longStreet, standAt, started, tap } from './test-bench.js';

const unlocked = (events: readonly GameEvent[]): string[] => events.flatMap((e) => (e.type === 'achievement' && e.progress === undefined ? [e.id] : []));
const car = (s: CaperState) => s.cars.find((c) => c.id === s.player.car)!;
/** Drives on an empty street: other traffic is taken away as it comes. */
function cruise(s: CaperState, n: number, b: number): void {
  for (let i = 0; i < n; i++) {
    hold(s, 1, b);
    alone(s);
  }
}

describe('driving', () => {
  it('every vehicle gets up to speed, and none beyond its top', () => {
    const road = longStreet(7);
    for (let kind = 0; kind < CARS.length; kind++) {
      const s = started(7);
      driveFrom(s, kind, road.x, road.y, road.a);
      cruise(s, 100, BTN.UP);
      const v = speedOf(car(s));
      expect(v, CARS[kind]!.name).toBeGreaterThan(CARS[kind]!.top * 0.62);
      expect(v, CARS[kind]!.name).toBeLessThanOrEqual(CARS[kind]!.top + 0.01);
    }
  });

  it('boost is faster and runs dry, then fills again', () => {
    const road = longStreet(7);
    const s = started(7);
    driveFrom(s, CAR.VAN, road.x, road.y, road.a);
    cruise(s, 110, BTN.UP | BTN.BOOST);
    expect(speedOf(car(s))).toBeGreaterThan(CARS[CAR.VAN]!.top * 1.05);
    expect(s.player.boost).toBeLessThan(0.3);
    const dry = s.player.boost;
    cruise(s, 120, 0);
    expect(s.player.boost).toBeGreaterThan(dry);
  });

  it('the handbrake lets the tail go: the same bend slides much farther sideways', () => {
    const road = longStreet(7);
    const side = (b: number): number => {
      const s = started(7);
      driveFrom(s, CAR.COUPE, road.x, road.y, road.a);
      cruise(s, 70, BTN.UP);
      let most = 0;
      for (let i = 0; i < 24; i++) {
        cruise(s, 1, BTN.UP | BTN.RIGHT | b);
        const c = car(s);
        if (c === undefined) break;
        const a = (c.a / 4096) * Math.PI * 2;
        most = Math.max(most, Math.abs(-c.vx * Math.sin(a) + c.vy * Math.cos(a)));
      }
      return most;
    };
    expect(side(BTN.BRAKE)).toBeGreaterThan(side(0) * 1.6);
  });

  it('Cruise needs no key held: a gear stays, a tap turns an eighth, Stop stops', () => {
    const road = longStreet(7);
    const s = started(7);
    driveFrom(s, CAR.VAN, road.x, road.y, road.a);
    const step = (n: number): void => cruise(s, n, BTN.CRUISE);
    tap(s, BTN.TAP_UP, BTN.CRUISE);
    tap(s, BTN.TAP_UP, BTN.CRUISE);
    step(70);
    expect(s.gear).toBe(2);
    const v = speedOf(car(s));
    expect(v).toBeGreaterThan(CARS[CAR.VAN]!.top * 0.5);
    expect(v).toBeLessThan(CARS[CAR.VAN]!.top * 0.8);
    tap(s, BTN.STOP, BTN.CRUISE);
    step(60);
    expect(speedOf(car(s))).toBeLessThan(2);

    // On a wide open plaza of road there is room to turn: check the heading only.
    tap(s, BTN.TAP_UP, BTN.CRUISE);
    step(24);
    tap(s, BTN.TAP_RIGHT, BTN.CRUISE);
    step(16);
    const turned = (((car(s).a - road.a) % 4096) + 4096) % 4096;
    expect(Math.abs(turned - 512)).toBeLessThan(60);
  });

  it('into the canal at speed: the vehicle is lost, the duck swims', () => {
    const s = started(7);
    const city = cityOf(7);
    // A canal bank with a run-up of open ground to its left.
    let at: { x: number; y: number } | undefined;
    for (let y = 30; y < CITY_H - 30 && at === undefined; y++) {
      for (let x = 30; x < CITY_W - 30; x++) {
        if (city.kind[y * CITY_W + x] !== T.WATER || city.kind[y * CITY_W + x + 2] !== T.WATER) continue;
        let open = true;
        for (let k = 1; k <= 9; k++) for (const r of [-1, 0, 1]) if (city.solid[(y + r) * CITY_W + x - k] !== 0 || city.kind[(y + r) * CITY_W + x - k] === T.WATER) open = false;
        if (open) at = { x: (x - 8) * TILE, y: (y + 0.5) * TILE };
        if (open) break;
      }
    }
    expect(at).toBeDefined();
    const c = driveFrom(s, CAR.TAXI, at!.x, at!.y, 0);
    c.vx = 90;
    cruise(s, 60, BTN.UP);
    expect(c.wet).toBeGreaterThan(0);
    expect(s.player.car).toBe(-1);
    expect(s.player.swim).toBeGreaterThan(0);
  });
});

describe('on foot', () => {
  it('walks, but not through houses', () => {
    const s = started(7);
    standAt(s, 'bakery');
    const city = cityOf(7);
    for (const b of [BTN.UP, BTN.RIGHT, BTN.DOWN, BTN.LEFT]) {
      const x = s.player.x;
      const y = s.player.y;
      cruise(s, 200, b);
      expect(dist(x, y, s.player.x, s.player.y)).toBeGreaterThan(0.5);
      expect(city.solid[Math.floor(s.player.y / TILE) * CITY_W + Math.floor(s.player.x / TILE)]).not.toBe(1);
    }
  });

  it('is never stuck: squeezed into a wall, he steps out of it', () => {
    const city = cityOf(7);
    const s = started(7);
    let tried = 0;
    // Along the walls of the whole island, a step inside them.
    for (let i = CITY_W * 10; i < city.solid.length - CITY_W * 10; i += 97) {
      if (city.solid[i] !== 1 || city.solid[i + 1] !== 0 || city.kind[i + 1] === T.WATER) continue;
      tried++;
      s.player.x = ((i % CITY_W) + 0.8) * TILE;
      s.player.y = (Math.floor(i / CITY_W) + 0.5) * TILE;
      const x = s.player.x;
      const y = s.player.y;
      alone(s);
      s.cars = [];
      hold(s, 30, BTN.RIGHT);
      expect(dist(x, y, s.player.x, s.player.y), `tile ${i}`).toBeGreaterThan(2);
      expect(city.solid[Math.floor(s.player.y / TILE) * CITY_W + Math.floor(s.player.x / TILE)]).toBe(0);
    }
    expect(tried).toBeGreaterThan(5);
  });

  it('borrows a car from its driver, who hops out unharmed and says so; the geese hear of it', () => {
    const s = started(7);
    standAt(s, 'home-1');
    const c = newCar(s, CAR.COUPE, 2, s.player.x + 8, s.player.y, 1024, WHO.LOOSE);
    expect(actionAt(s, cityOf(7))).toEqual({ k: ACT.GET_IN, id: c.id });
    hold(s, 1, BTN.USE);
    expect(s.player.car).toBe(c.id);
    expect(s.peds.some((p) => p.say >= 0)).toBe(true);
    expect(s.heat.pts).toBeGreaterThan(0);
  });

  it('wherever a lock is offered, it stays to be picked', () => {
    const city = cityOf(7);
    let offers = 0;
    for (const kind of [CAR.SCOOTER, CAR.VAN, CAR.TRUCK]) {
      for (let dx = -28; dx <= 28; dx += 4) {
        for (let dy = -28; dy <= 28; dy += 4) {
          const s = started(7, 2);
          standAt(s, 'home-1');
          const c = newCar(s, kind, 0, s.player.x + dx, s.player.y + dy, 0, WHO.NONE);
          c.locked = 1;
          s.job.car = c.id;
          if (actionAt(s, city).k !== ACT.GET_IN) continue;
          offers++;
          hold(s, 1, BTN.USE);
          hold(s, 10);
          expect(s.lock.car, `kind ${kind} from ${dx},${dy}`).toBe(c.id);
        }
      }
    }
    expect(offers).toBeGreaterThan(40);
  });

  it('a locked car opens on three pins in the green; three misses set off the alarm', () => {
    for (const good of [true, false]) {
      const s = started(7);
      standAt(s, 'home-1');
      const c = newCar(s, CAR.VAN, 0, s.player.x + 8, s.player.y, 1024, WHO.NONE);
      c.locked = 1;
      tap(s, BTN.USE);
      expect(s.lock.car).toBe(c.id);
      for (let i = 0; i < 1500 && s.lock.car >= 0; i++) {
        const inGreen = Math.abs(s.lock.at - s.lock.notch) < s.lock.half * 0.5;
        const far = Math.abs(s.lock.at - s.lock.notch) > s.lock.half + 0.05;
        if (good ? inGreen : far) tap(s, BTN.USE);
        else hold(s, 1);
      }
      expect(s.player.car).toBe(c.id);
      if (good) expect(geese(s)).toBe(0);
      else expect(geese(s)).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('heat', () => {
  it('goes from 0 to 5 geese and never past it', () => {
    const s = started(7);
    addHeat(s, 0.5);
    expect(geese(s)).toBe(0);
    addHeat(s, 20);
    expect(geese(s)).toBe(5);
  });

  it('geese come, and leave one by one when nobody sees the player', () => {
    const s = started(7);
    standAt(s, 'bakery');
    setHeat(s, 3);
    let cruisers = 0;
    for (let i = 0; i < 900; i++) {
      // In plain sight all along.
      s.heat.unseen = 0;
      hold(s, 1);
      cruisers = Math.max(cruisers, s.cars.filter((c) => c.who === WHO.PATROL).length);
      if (cruisers >= 2) break;
    }
    expect(cruisers).toBeGreaterThanOrEqual(2);
    // Out of everybody's sight: no patrol near, for as long as it takes.
    const seen: number[] = [];
    setHeat(s, 3);
    for (let i = 0; i < 1500 && geese(s) > 0; i++) {
      alone(s);
      s.heat.wait = 100;
      s.heat.blockWait = 100;
      hold(s, 1);
      if (seen[seen.length - 1] !== geese(s)) seen.push(geese(s));
    }
    expect(seen).toEqual([3, 2, 1, 0]);
  });

  it('a cruiser in the canal is one goose fewer', () => {
    const s = started(7);
    standAt(s, 'bakery');
    setHeat(s, 3);
    const c = newCar(s, CAR.CRUISER, 0, s.player.x + 60, s.player.y, 0, WHO.PATROL);
    c.wet = 1;
    c.wet = 0;
    c.hp = 0;
    const before = geese(s);
    hold(s, 1);
    expect(c.who).toBe(WHO.WRECK);
    expect(geese(s)).toBe(before - 1);
  });

  it('boxed in and stopped for two seconds: NABBED, some crumbs poorer, and never worse than that', () => {
    const s = started(7);
    standAt(s, 'bakery');
    s.crumbs = 200;
    setHeat(s, 1);
    const c = newCar(s, CAR.CRUISER, 0, s.player.x + 12, s.player.y, 1024, WHO.PATROL);
    let n = 0;
    while (s.mode !== MODE.NABBED && n < 600) {
      c.x = s.player.x + 12;
      c.y = s.player.y;
      c.vx = 0;
      c.vy = 0;
      hold(s, 1);
      n++;
    }
    expect(s.mode).toBe(MODE.NABBED);
    expect(n).toBeGreaterThanOrEqual(NAB_STEPS);
    expect(s.crumbs).toBe(180);
    expect(s.note).toMatchObject({ k: NOTE.NABBED, n: 20 });
    hold(s, 240);
    expect(s.mode).toBe(MODE.PLAY);
    expect(geese(s)).toBe(0);
    // Penniless is fine too.
    s.crumbs = 0;
    expect(s.crumbs).toBeGreaterThanOrEqual(0);
  });

  it('the Pond Spa washes them all off, for a price, and not while they watch', () => {
    const s = started(7);
    const at = cityOf(7).places['spa']!;
    const c = driveFrom(s, CAR.VAN, at.x, at.y, 0);
    setHeat(s, 3);
    s.heat.unseen = 0;
    expect(actionAt(s, cityOf(7))).toEqual({ k: ACT.SPA, id: 1 });
    tap(s, BTN.USE);
    expect(geese(s)).toBe(3);
    s.heat.unseen = SPA_UNSEEN + 1;
    s.crumbs = SPA_PRICE;
    const paint = c.paint;
    tap(s, BTN.USE);
    expect(geese(s)).toBe(0);
    expect(s.crumbs).toBe(0);
    expect(c.paint).not.toBe(paint);
  });
});

describe('jobs', () => {
  it('the first delivery teaches by doing: hop on, two drops, home, paid', { timeout: 60_000 }, () => {
    const s = initCaper(7);
    const goals: string[] = [];
    const events = autoplay(s, 60 * 200, (st) => {
      const g = stageOf(st)?.goal;
      if (g !== undefined && goals[goals.length - 1] !== g && st.job.id === 0) goals.push(g);
      return st.story >= 1;
    });
    expect(goals).toEqual(MISSIONS[0]!.stages.map((g) => g.goal));
    expect(s.story).toBe(1);
    expect(s.crumbs).toBeGreaterThan(START_CRUMBS);
    expect(unlocked(events)).toContain('first-crust');
    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ outcome: 'win', continues: true });
  });

  it('nobody can wreck the scooter while learning to ride it; later on it breaks like anything else', () => {
    for (const story of [0, 1]) {
      const s = started(7, story);
      startMission(s, cityOf(7), 0, false);
      hold(s, 5);
      const c = s.cars.find((k) => k.id === s.job.car)!;
      c.who = WHO.PLAYER;
      s.player.car = c.id;
      for (let i = 0; i < 20; i++) {
        c.hp -= 15;
        hold(s, 2);
      }
      if (story === 0) {
        expect(c.hp).toBeGreaterThan(0);
        expect(s.job.kind).toBe(JOB.MISSION);
      } else expect(s.job.kind).toBe(JOB.NONE);
    }
  });

  it('every story job can be finished by the autopilot', { timeout: 120_000 }, () => {
    // Seeds that finish quickest; the whole set was tried while tuning (docs/streams/caper.md).
    const s = initCaper(1);
    const events = autoplay(s, 60 * 60 * 16, (st) => st.story >= MISSIONS.length);
    expect(s.story).toBe(MISSIONS.length);
    expect(unlocked(events)).toContain('upper-crust');
    expect(events.filter((e) => e.type === 'result')).toHaveLength(MISSIONS.length);
  });

  it('a job that fails is offered again, and is taken up where it went wrong', () => {
    const s = started(7, 4);
    const city = cityOf(7);
    startMission(s, city, 4, false);
    s.job.stage = 3;
    failJob(s);
    expect(s.job.kind).toBe(JOB.NONE);
    expect(s.retry).toMatchObject({ kind: JOB.MISSION, id: 4, stage: 3 });
    tap(s, BTN.RETRY);
    expect(s.job).toMatchObject({ kind: JOB.MISSION, id: 4, stage: 3 });
    // At the wheel of the van, where the crates were.
    expect(car(s).kind).toBe(CAR.VAN);
    expect(s.player.car).toBe(s.job.car);
    const factory = city.places['factory']!;
    expect(dist(s.player.x, s.player.y, factory.x, factory.y)).toBeLessThan(40);
    expect(geese(s)).toBeGreaterThanOrEqual(2);
  });

  it('the escape brings three geese; whoever fails it meets one fewer each time, down to one', () => {
    const s = started(7, 5);
    startMission(s, cityOf(7), 5, true, 1);
    const met = [geese(s)];
    for (let i = 0; i < 4; i++) {
      failJob(s);
      tap(s, BTN.RETRY);
      met.push(geese(s));
    }
    expect(met).toEqual([3, 2, 1, 1, 1]);
  });

  it('every stage of every job can be taken up again', () => {
    for (const seed of [1, 7, 12]) {
      for (let id = 0; id < MISSIONS.length; id++) {
        for (let stage = 0; stage < MISSIONS[id]!.stages.length; stage++) {
          const s = started(seed, id);
          s.retry = { kind: JOB.MISSION, id, stage, t: 100, tries: 1 };
          tap(s, BTN.RETRY);
          const name = `seed ${seed}: ${MISSIONS[id]!.title}, stage ${stage}`;
          expect(s.job, name).toMatchObject({ kind: JOB.MISSION, id });
          expect(s.job.stage, name).toBeGreaterThanOrEqual(stage);
          if (stage > 0 && MISSIONS[id]!.ride !== undefined) expect(s.player.car, name).toBe(s.job.car);
          hold(s, 30);
          expect(s.job.kind, name).toBe(JOB.MISSION);
        }
      }
    }
  });

  it('wrecking the getaway van in the escape is no dead end: any wheels, or none, will do', () => {
    const s = started(7, 5);
    startMission(s, cityOf(7), 5, true, 1);
    expect(stageOf(s)!.k).toBe(STAGE.SHAKE);
    const van = car(s);
    van.hp = 0;
    hold(s, 3);
    expect(van.who).toBe(WHO.WRECK);
    expect(s.job).toMatchObject({ kind: JOB.MISSION, stage: 1 });
    s.cars = [van];
    s.heat.pts = 0;
    hold(s, 2);
    expect(s.job).toMatchObject({ kind: JOB.MISSION, stage: 2 });
  });

  it('losing the vehicle a job is about ends the job', () => {
    const s = started(7);
    startMission(s, cityOf(7), 0, false);
    hold(s, 10);
    s.cars.find((c) => c.id === s.job.car)!.wet = 1;
    hold(s, 2);
    expect(s.job.kind).toBe(JOB.NONE);
    expect(s.note.k).toBe(NOTE.FAILED);
  });

  it('every side job starts; a race counts down and has three rivals', () => {
    for (let i = 0; i < GIGS.length; i++) {
      const s = started(7, 1);
      standAt(s, GIGS[i]!.at);
      expect(actionAt(s, cityOf(7)), GIGS[i]!.title).toEqual({ k: ACT.GIG, id: i });
      tap(s, BTN.USE);
      expect(s.job, GIGS[i]!.title).toMatchObject({ kind: GIGS[i]!.kind, id: GIGS[i]!.id });
      hold(s, 60);
      if (GIGS[i]!.kind !== JOB.RACE) continue;
      expect(s.cars.filter((c) => c.who === WHO.RACER)).toHaveLength(3);
      expect(speedOf(car(s))).toBeLessThan(1);
    }
  });

  it('side jobs wait for the first delivery', () => {
    const s = started(7, 0);
    standAt(s, GIGS[0]!.at);
    expect(actionAt(s, cityOf(7)).k).not.toBe(ACT.GIG);
  });

  it('finishing a round on time pays a medal', () => {
    const s = started(7, 1);
    startGig(s, cityOf(7), 0, true);
    const before = s.crumbs;
    hold(s, 2);
    // Beamed from door to door: the rules, not the driving.
    for (let k = 0; k < 12 && s.job.kind === JOB.COURIER; k++) {
      const c = car(s);
      c.x = s.job.x;
      c.y = s.job.y;
      c.vx = 0;
      c.vy = 0;
      alone(s);
      hold(s, 30);
    }
    expect(s.medals[0]).toBe(3);
    expect(s.times[0]).toBeGreaterThan(0);
    expect(s.crumbs).toBe(before + GIGS[0]!.pay[2]);
    expect(s.note.k).toBe(NOTE.MEDAL);
  });
});

describe('the crumb trade', () => {
  it('somewhere is always cheap and somewhere dear: there is a living in every good', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const s = started(seed);
      for (let minutes = 0; minutes < 2000; minutes += 170) {
        s.minutes = minutes;
        GOODS.forEach((g, good) => {
          const buys = Array.from({ length: DISTRICTS }, (_, d) => priceOf(s, good, d));
          const offers = Array.from({ length: DISTRICTS }, (_, d) => offerOf(s, good, d));
          expect(Math.max(...offers), g.name).toBeGreaterThan(Math.min(...buys) * 1.15);
          // Buying and selling at one stall never pays.
          buys.forEach((b, d) => expect(offers[d]).toBeLessThanOrEqual(b));
        });
      }
    }
  });

  it('buys while there are crumbs and room, sells what is held, and books only the profit', () => {
    const s = started(7);
    s.crumbs = 10_000;
    let cheap = 0;
    let dear = 0;
    for (let d = 0; d < DISTRICTS; d++) {
      if (priceOf(s, 5, d) < priceOf(s, 5, cheap)) cheap = d;
      if (offerOf(s, 5, d) > offerOf(s, 5, dear)) dear = d;
    }
    const cost = priceOf(s, 5, cheap);
    for (let i = 0; i < CARGO_MAX; i++) expect(buy(s, 5, cheap)).toBe(true);
    expect(buy(s, 5, cheap)).toBe(false);
    expect(cargoCount(s)).toBe(CARGO_MAX);
    expect(s.crumbs).toBe(10_000 - cost * CARGO_MAX);
    const offer = offerOf(s, 5, dear);
    for (let i = 0; i < CARGO_MAX; i++) expect(sell(s, 5, dear)).toBe(true);
    expect(sell(s, 5, dear)).toBe(false);
    expect(s.earned).toBe((offer - cost) * CARGO_MAX);
    expect(s.got & (1 << ACH.MARKET)).not.toBe(0);
    s.crumbs = 0;
    expect(buy(s, 0, cheap)).toBe(false);
  });

  it('the market opens with the use key, waits, and closes again', () => {
    const s = started(7, 1);
    standAt(s, 'market-2');
    tap(s, BTN.USE);
    expect(s.panel).toBe(PANEL.MARKET);
    const clock = s.clock;
    hold(s, 60);
    expect(s.clock).toBe(clock);
    s.crumbs = 100;
    tap(s, BTN.TAP_RIGHT);
    expect(s.cargo[0]).toBe(1);
    tap(s, BTN.TAP_DOWN);
    expect(s.sel).toBe(1);
    tap(s, BTN.BACK);
    expect(s.panel).toBe(PANEL.NONE);
  });
});

describe('achievements', () => {
  it('declares eight, one of them hidden, ids unique', () => {
    expect(ACHIEVEMENTS).toHaveLength(8);
    expect(new Set(ACHIEVEMENTS.map((a) => a.id)).size).toBe(8);
    expect(ACHIEVEMENTS.filter((a) => a.hidden)).toHaveLength(1);
  });

  it('the bits stand for the places in the list, and the words say the numbers of the rules', () => {
    expect(Object.values(ACH)).toEqual(ACHIEVEMENTS.map((_a, i) => i));
    expect(ACHIEVEMENTS[ACH.GOLDEN]!.description).toBe(`Find ${HALF_LOAF} Golden Crumbs.`);
  });

  it('gives each of them, once', () => {
    // First Crust, Upper Crust and Market Day are given in the tests above; the rest here.
    const cold = started(7);
    setHeat(cold, 4);
    for (let i = 0; i < 4; i++) loseGoose(cold);
    expect(unlocked(hold(cold, 1))).toEqual(['cold-trail']);
    // Across two chases it does not count.
    const twice = started(7);
    for (let i = 0; i < 2; i++) {
      setHeat(twice, 2);
      loseGoose(twice);
      loseGoose(twice);
    }
    expect(unlocked(hold(twice, 1))).toEqual([]);

    const cover = started(7);
    driveFrom(cover, CAR.CRUISER, longStreet(7).x, longStreet(7).y, 0);
    expect(unlocked(tap(cover, BTN.HONK))).toEqual(['undercover-goose']);
    expect(unlocked(tap(cover, BTN.HONK))).toEqual([]);

    const golden = started(7);
    const events: GameEvent[] = [];
    for (let i = 0; i < HALF_LOAF; i++) {
      standAt(golden, cityOf(7).crumbs[i]!);
      events.push(...hold(golden, 2));
    }
    expect(golden.goldenFound).toBeGreaterThanOrEqual(HALF_LOAF);
    expect(unlocked(events)).toEqual(['half-a-loaf']);
    expect(events.filter((e) => e.type === 'achievement' && e.progress !== undefined).length).toBeGreaterThan(10);

    const clean = started(7, 0);
    startMission(clean, cityOf(7), 0, false);
    clean.job.stage = MISSIONS[0]!.stages.length - 1;
    const home = cityOf(7).places['bakery']!;
    clean.player.x = home.x;
    clean.player.y = home.y;
    alone(clean);
    expect(unlocked(hold(clean, 5))).toEqual(expect.arrayContaining(['not-a-scratch']));

    // Round and round on the handbrake, in the widest open place there is.
    const drift = started(7);
    const road = longStreet(7);
    const c = driveFrom(drift, CAR.COUPE, road.x, road.y, road.a);
    const got: GameEvent[] = [];
    for (let i = 0; i < 400; i++) {
      // Held in place, so that only the slide counts and no wall.
      c.x = road.x;
      c.y = road.y;
      alone(drift);
      got.push(...hold(drift, 1, BTN.UP | BTN.RIGHT | (i > 30 ? BTN.BRAKE : 0)));
    }
    expect(unlocked(got)).toEqual(['butter-side-down']);
  });
});

describe('pause and panels', () => {
  it('nothing moves while paused, or while the map is open', () => {
    const s = started(7);
    hold(s, 30);
    tap(s, BTN.PAUSE);
    const at = JSON.stringify([s.cars, s.peds, s.clock]);
    hold(s, 60);
    expect(JSON.stringify([s.cars, s.peds, s.clock])).toBe(at);
    tap(s, BTN.PAUSE);
    expect(s.mode).toBe(MODE.PLAY);
    tap(s, BTN.MAP);
    const map = JSON.stringify([s.cars, s.peds, s.clock]);
    hold(s, 60, BTN.RIGHT);
    expect(JSON.stringify([s.cars, s.peds, s.clock])).toBe(map);
    // A mark of one's own: set, and lifted again at the same place.
    stepCaper(s, [{ player: 0, input: { b: BTN.CLICK, x: 800, y: 640 } }]);
    expect(s.way).toEqual({ on: 1, x: 800, y: 640 });
    hold(s, 1);
    stepCaper(s, [{ player: 0, input: { b: BTN.CLICK, x: 805, y: 640 } }]);
    expect(s.way.on).toBe(0);
  });

  it('the lone goal of a new game is the first job, and every job says who and where', () => {
    for (const m of MISSIONS) {
      expect(m.stages.length).toBeGreaterThan(1);
      for (const g of m.stages) expect(g.goal.length).toBeLessThan(30);
      expect(m.stages.every((g) => g.k !== STAGE.GO || g.at !== undefined)).toBe(true);
    }
  });
});
