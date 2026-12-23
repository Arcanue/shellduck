// The module as the host sees it: contract, determinism, saves, results.
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../../engine/contracts/index.js';
import { createRng, seedRng, validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { validateControls } from '../../engine/input/index.js';
import { caperBot } from './bot.js';
import { puddletonCaper } from './engine.js';
import { CAPER_GOLDEN, checkGolden, replayGolden } from './golden.js';
import { CAPER_META } from './meta.js';
import { CUES, CUE_KIT_FALLBACK } from './module-cues.js';
import { CAPER_CONTROLS, CAPER_KEYMAP } from './module-keymap.js';
import { deserializeCaper, serializeCaper } from './module-save.js';
import { drainCaper, initCaper, stepCaper } from './module-state.js';
import { addHeat } from './sim-patrol.js';
import { BTN, MODE, type CaperState } from './sim-types.js';
import { autoplay, hold, started, tap } from './test-bench.js';

const BOT = { seats: [{ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }] };
/** Play and state as the file on disk would give it back. */
const travel = (s: CaperState): JsonValue => JSON.parse(JSON.stringify(serializeCaper(s))) as JsonValue;

describe('the module', () => {
  it('keeps the contract, and its controls fit its keymap', () => {
    expect(validateGame(puddletonCaper)).toEqual([]);
    expect(validateControls(CAPER_CONTROLS, CAPER_KEYMAP)).toEqual([]);
    expect(puddletonCaper.meta).toBe(CAPER_META);
    expect(CAPER_META).toMatchObject({ id: 'puddleton-caper', kind: 'action' });
  });

  it('fits the play area of an 80×24 window', () => {
    expect(CAPER_META.minCols).toBeLessThanOrEqual(80);
    expect(CAPER_META.minRows).toBeLessThanOrEqual(23);
  });

  it('every sound has a stand-in of the shared kit, and only declared sounds are played', { timeout: 60_000 }, () => {
    for (const c of CUES) if (c.includes('/')) expect(CUE_KIT_FALLBACK[c], c).toBeDefined();
    const s = initCaper(9);
    const events = autoplay(s, 60 * 240);
    const played = new Set(events.flatMap((e) => (e.type === 'cue' ? [e.cue] : [])));
    expect(played.size).toBeGreaterThan(8);
    for (const c of played) expect(CUES, c).toContain(c);
  });

  it('is deterministic', { timeout: 60_000 }, () => {
    const report = checkDeterminism({ game: puddletonCaper, seed: 5, steps: 1500, opts: BOT });
    expect(report.ok, JSON.stringify(report)).toBe(true);
  });

  it('the autopilot reads the state and never changes it', () => {
    const s = started(3, 5);
    addHeat(s, 3);
    const rng = createRng(seedRng(1));
    for (let i = 0; i < 400; i++) {
      const before = canonicalHash(s);
      const input = caperBot(s, 0, 'normal', rng);
      expect(canonicalHash(s)).toBe(before);
      stepCaper(s, input === null ? [] : [{ player: 0, input }]);
      drainCaper(s);
    }
  });

  it('a finished job is a result inside a run that goes on', { timeout: 60_000 }, () => {
    const s = initCaper(7);
    const events = autoplay(s, 60 * 200, (st) => st.story >= 1);
    const result = events.find((e) => e.type === 'result');
    expect(result).toBeDefined();
    if (result?.type !== 'result') return;
    expect(result.continues).toBe(true);
    const xp = puddletonCaper.events!.xpFor!(result, 0);
    expect(xp).toBeGreaterThan(0);
    expect(xp).toBeLessThanOrEqual(200);
    // Still going, and worth saving.
    expect(s.mode).toBe(MODE.PLAY);
    expect(serializeCaper(s)).not.toBeNull();
  });

  it('sleeps only while paused', () => {
    const s = started(7);
    expect(puddletonCaper.idle!(s)).toBe(false);
    tap(s, BTN.PAUSE);
    expect(puddletonCaper.idle!(s)).toBe(true);
  });

  it('a step stays far under its millisecond', { timeout: 60_000 }, () => {
    const s = started(3, 5);
    addHeat(s, 5);
    autoplay(s, 300);
    const times: number[] = [];
    for (let i = 0; i < 1200; i++) {
      const t = performance.now();
      stepCaper(s, [{ player: 0, input: { b: BTN.UP } }]);
      times.push(performance.now() - t);
      drainCaper(s);
    }
    times.sort((a, b) => a - b);
    expect(times[600]).toBeLessThan(process.env['CI'] === undefined ? 0.5 : 2);
  });
});

describe('golden replays', { timeout: 60_000 }, () => {
  it('hold', () => {
    expect(checkGolden()).toEqual([]);
  });

  it('notice a change', () => {
    const run = CAPER_GOLDEN[3]!;
    expect(checkGolden([{ ...run, hashes: [1, 2, 3] }])[0]).toMatchObject({ name: run.name, atSeconds: 10 });
    expect(checkGolden([{ ...run, simAbi: 'puddleton-caper/0' }])[0]).toMatchObject({ atSeconds: -1 });
  });

  it('the script visits what the autopilot does not: the map and a mark, the jobs, a pause, feet', () => {
    const { state } = replayGolden(CAPER_GOLDEN[3]!);
    expect(state.way.on).toBe(1);
    expect(state.scheme).toBe(1);
  });
});

describe('saves', { timeout: 60_000 }, () => {
  it('has nothing to save on the title', () => {
    expect(serializeCaper(initCaper(1))).toBeNull();
  });

  it.each([
    ['in the street', 7, 0, 900],
    ['at a lock', 7, 2, 1500],
    ['in a chase', 3, 5, 700],
    ['late in the story', 1, 6, 1400],
  ] as const)('%s: a saved run is the same run, and goes on the same', (_, seed, story, steps) => {
    const a = started(seed, story);
    if (story === 5) addHeat(a, 4);
    autoplay(a, steps);
    const data = travel(a);
    expect(JSON.stringify(data).length).toBeLessThan(64 * 1024);
    const b = deserializeCaper(data);
    // The restored run asks for its music again; that is all the difference there is.
    expect(b.ev).toHaveLength(1);
    expect(b.ev[0]).toMatchObject({ type: 'music' });
    b.ev = [];
    expect(travel(b)).toEqual(data);
    autoplay(a, 900);
    autoplay(b, 900);
    expect(travel(b)).toEqual(travel(a));
    expect(b.story).toBe(a.story);
  });

  it('keeps medals, crumbs found, the satchel and the mark', () => {
    const a = started(7, 3);
    a.medals[2] = 3;
    a.times[2] = 4321;
    a.golden[5] = 1;
    a.goldenFound = 1;
    a.cargo[1] = 4;
    a.cargoCost[1] = 61.5;
    a.way = { on: 1, x: 700.5, y: 612 };
    hold(a, 2);
    const b = deserializeCaper(travel(a));
    expect(b).toMatchObject({ story: 3, goldenFound: 1, way: a.way });
    expect([b.medals, b.times, b.golden, b.cargo, b.cargoCost]).toEqual([a.medals, a.times, a.golden, a.cargo, a.cargoCost]);
  });

  it('throws on anything that is not a save, and builds no broken state', () => {
    const a = started(7, 5);
    addHeat(a, 3);
    autoplay(a, 600);
    const good = travel(a) as Record<string, JsonValue>;
    expect(() => deserializeCaper(good)).not.toThrow();
    for (const bad of [null, 1, 'x', [], {}] as JsonValue[]) expect(() => deserializeCaper(bad)).toThrow(/save/);
    for (const key of Object.keys(good)) {
      const { [key]: _gone, ...rest } = good;
      expect(() => deserializeCaper(rest), `without ${key}`).toThrow(/save/);
      for (const junk of [null, 'junk', -5, 1e12, [], [1e12], { a: 1 }] as JsonValue[]) {
        // An empty list is a fair answer where a list may be empty.
        if (Array.isArray(junk) && junk.length === 0 && ['cars', 'peds', 'cones', 'fx', 'skids', 'broken', 'taken'].includes(key)) continue;
        expect(() => deserializeCaper({ ...good, [key]: junk }), `${key} = ${JSON.stringify(junk)}`).toThrow(/save/);
      }
    }
    // Every number of every vehicle is checked.
    const cars = good['cars'] as number[][];
    for (let i = 0; i < cars[0]!.length; i++) {
      for (const junk of [1e13, 'x'] as JsonValue[]) {
        const row = [...cars[0]!] as JsonValue[];
        row[i] = junk;
        expect(() => deserializeCaper({ ...good, cars: [row, ...cars.slice(1)] }), `cars[0][${i}] = ${String(junk)}`).toThrow(/save/);
      }
    }
    expect(() => deserializeCaper({ ...good, cars: [cars[0]!, cars[0]!] }), 'twice the same car').toThrow(/save/);
  });

  it('restores through the engine as well', () => {
    const run = runSimulation({ game: puddletonCaper, seed: 4, steps: 900, opts: BOT });
    const data = JSON.parse(JSON.stringify(puddletonCaper.serialize!(run.state))) as JsonValue;
    expect(puddletonCaper.deserialize!(data).frame).toBe(run.state.frame);
  });
});
