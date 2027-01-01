// End to end: Featherstorm from source (dev-play.ts) in a real pty.
//
// As Terminal.app (no key-release events: the latch scheme) a pilot that only reads the screen and
// taps keys plays the whole level: the hall door, the secret behind the loose reeds, the Pump Room
// and its Snapjaw, the valve wheel, the sluice gate, the Herons of the Settling Basin, the hatch.
// As Ghostty (key releases: the hold scheme) the keys act while held; the mouse looks without a
// button, fires, and presses the pad.
// Both terminals report the pointer, so both show the mouse on their cards.
//
// The pilot (test-pilot.ts) reads one thing only, the HUD of `dev-play.ts --debug` (where the duck
// stands and looks, the nearest pest in sight, whether the crosshair is on it), and sends one key at
// a time. It is first run against the simulation directly at several reaction speeds, so a pty
// failure is a failure of the program and not of the pilot. The pty tests are skipped when there is
// no pty (no python3); the pilot's own tests always run.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { FRAME_BUDGETS } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { drainFeatherstorm, initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { BTN } from './sim-types.js';
import { DEV, renderFeatherstorm } from './surface-render.js';
import { Pilot, ROUTE, parseHud, type Hud, type PestKind, type PilotKey } from './test-pilot.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-featherstorm-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const screenText = (s: ScreenSnapshot): string => s.region({ x: 0, y: 0, width: s.cols, height: s.rows }).join('\n');
const ALL_KINDS: readonly PestKind[] = ['gnatling', 'heron', 'snapjaw'];

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, seed: number): Promise<PtySession> {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'featherstorm', 'dev-play.ts'), '--seed', String(seed), '--debug'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 280_000,
  });
}

// ─── The pilot against the simulation ────────────────────────────────────────────────────────────

/** What each key is in the latch scheme (module-keymap.ts LATCH.buttons and the one-shot commands). */
const TAP: Readonly<Record<PilotKey, number>> = {
  w: BTN.TAP_FWD,
  x: BTN.TAP_STOP,
  s: BTN.TAP_BACK,
  a: BTN.TAP_LEFT,
  d: BTN.TAP_RIGHT,
  left: BTN.TAP_TURN_L,
  right: BTN.TAP_TURN_R,
  j: BTN.TAP_AIM_L,
  l: BTN.TAP_AIM_R,
  space: BTN.TAP_FIRE,
  e: BTN.USE,
  '1': BTN.WEAPON_1,
  '2': BTN.WEAPON_2,
};

/**
 * The pilot on the simulation, reading the HUD off a drawn surface as it would off a terminal.
 * `poll`: frames from a decision's last move to the next look at the screen. `lag`: frames a screen
 * is old when it is read plus frames a key takes to arrive. `gap`: frames between two keys.
 * `stretch`: how much longer than asked every pause lasts (a loaded machine). `bunch`: every so
 * many keys, one arrives in the same step as the key before it, as a pty delivers them now and
 * then (two taps of one key are then a single tap to the game); 0 for never.
 */
function dryRun(seed: number, poll: number, lag: number, gap: number, stretch: number, bunch = 0) {
  const surface = createSurface({ size: { width: 96, height: 29 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: '256' }, measure: defaultMeasure });
  const state = initFeatherstorm(seed, {});
  const pilot = new Pilot();
  const due = new Map<number, number>();
  const screens: string[] = [];
  let nextLook = 0;
  let frame = 0;
  let sent = 0;
  const wasDebug = DEV.debugHud;
  DEV.debugHud = true;
  try {
    for (; frame < 60 * 240; frame++) {
      stepFeatherstorm(state, [{ player: 0, input: { b: BTN.LATCH | (due.get(frame) ?? 0), t: 0 } }]);
      due.delete(frame);
      drainFeatherstorm(state);
      if (state.phase === 'won' || state.phase === 'lost') break;
      if (frame % 2 === 0) {
        renderFeatherstorm(state, surface, { mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false }, { detail: 0 });
        screens.push(surface.toText());
        if (screens.length > 32) screens.shift();
      }
      if (frame < nextLook) continue;
      const hud = parseHud(screens[Math.max(0, screens.length - 1 - Math.floor(lag / 4))]!);
      if (hud === null) throw new Error(`the debug HUD is not on the screen:\n${surface.toText()}`);
      let at = frame + Math.ceil(lag / 2);
      for (const move of pilot.decide(hud, frame * (1000 / 60))) {
        if (typeof move === 'number') {
          at += Math.ceil((move * stretch) / (1000 / 60));
          continue;
        }
        sent++;
        if (bunch > 0 && sent % bunch === 0 && at > frame) {
          // Bunched with the key before it.
          const before = at - gap;
          if (before > frame) {
            due.set(before, (due.get(before) ?? 0) | TAP[move]);
            continue;
          }
        }
        // Otherwise one key a step, as a terminal sends them.
        while (((due.get(at) ?? 0) & TAP[move]) !== 0) at++;
        due.set(at, (due.get(at) ?? 0) | TAP[move]);
        at += gap;
      }
      nextLook = at + poll;
    }
  } finally {
    DEV.debugHud = wasDebug;
  }
  return { state, pilot, seconds: frame / 60 };
}

// CPU-heavy but deterministic: an explicit timeout, so a loaded full run does not hit vitest's 5 s default (CR-03). Budgets are unchanged.
describe('the screen-reading pilot', { timeout: 60_000 }, () => {
  it('reads the debug HUD: where the duck stands and looks, its fluff and blaster, the nearest pest in sight', () => {
    const hud = parseHud(' FLUFF ███████░  80 │ Crumb Popper 11 │ Valve yes │ Pops 4/9 │ @18.2,12.6 a1040   \n T heron 8.0 -22 off      [<] [^] [v] [>] [USE] [SWAP] [MAP] ');
    expect(hud).toEqual<Hud>({ x: 18.25, y: 12.65, angle: 1040, hp: 80, weapon: 'popper', ammo: 11, valve: true, pops: 4, total: 9, target: { kind: 'heron', dist: 8, bearing: -22, on: false }, card: null });
    expect(parseHud(' FLUFF █ 80 │ Crumb Popper 11 │ Valve yes │ Pops 4/9 │ @18.2,12.6 a1040\n T gnatling 1.4 3 on')?.target).toEqual({ kind: 'gnatling', dist: 1.4, bearing: 3, on: true });
    expect(parseHud(' FLUFF ##------  20 | Cannon  7 | Valve no | Pops 0/9 | @2.5,6.5 a0\n T none\n W or Space to start')).toMatchObject({ weapon: 'cannon', ammo: 7, hp: 20, target: null, card: 'ready' });
    expect(parseHud('FLUFF       100 | Popper 12 | Valve no | Pops 0/9 | @2.5,6.5 a0 d0')?.hp).toBe(100);
    expect(parseHud('LEVEL CLEAR\n FLUFF █ 5 │ Popper 1 │ Valve yes │ Pops 9/9 │ @19.5,17.9 a1024')?.card).toBe('won');
    expect(parseHud('SOAKED!\n FLUFF ░ 0 │ Popper 1 │ Valve no │ Pops 1/9 │ @5.0,6.0 a0')?.card).toBe('lost');
    // Without --debug there is no pose on the HUD: nothing to steer by.
    expect(parseHud(' FLUFF ████ 100 │ Crumb Popper 12 │ Valve no │ Pops 0/9 │ Intake Hall │ 0:02')).toBeNull();
  });

  it.each([
    ['brisk, as the pty is', 2, 3, 2, 1, 0],
    ['brisk, with keys that bunch up', 2, 3, 2, 1, 3],
    ['unhurried', 4, 6, 3, 1.3, 0],
    ['unhurried, with keys that bunch up', 4, 6, 3, 1.3, 2],
    ['slow, with keys that bunch up', 6, 8, 3, 1.5, 3],
    ['slow, on a loaded machine', 6, 8, 3, 1.5, 0],
  ] as const)('finishes the level through the screen and the latch keys alone: %s', (_name, poll, lag, gap, stretch, bunch) => {
    for (const seed of [1, 7, 1234]) {
      const { state, pilot } = dryRun(seed, poll, lag, gap, stretch, bunch);
      const where = `seed ${seed}, at ${pilot.at}\n${pilot.log.slice(-12).join('\n')}`;
      expect(state.phase, where).toBe('won');
      // The valve wheel, the secret, and a pest of every kind popped on the way.
      expect(state.player.valve, where).toBe(true);
      expect(pilot.valve).toBe(true);
      expect(state.secrets, where).toBe(1);
      expect([...pilot.popped].sort(), where).toEqual(ALL_KINDS);
      expect(state.pops).toBeGreaterThanOrEqual(7);
      // With fluff to spare: the run does not hang on luck.
      expect(state.player.hp, where).toBeGreaterThanOrEqual(40);
      // It went out by the last leg of the route: the hatch.
      expect(pilot.at).toMatch(/leave by the hatch|the end/);
    }
  });

  it('walks a route that names every part of the level', () => {
    const names = ROUTE.map((leg) => leg.name ?? '').join(' | ');
    for (const part of ['hall door', 'loose reeds', 'Reed Cache', 'Pump Room door', 'Squirt Cannon', 'vault door', 'valve wheel', 'sluice gate', 'show a beak', 'Heron', 'outflow hatch']) expect(names).toContain(part);
  });
});

// ─── In a pty ────────────────────────────────────────────────────────────────────────────────────

/** Plays until a card ends the run or time is up; returns the last reading and what was pressed. */
async function fly(app: PtySession, pilot: Pilot, limitMs: number): Promise<{ hud: Hud | null; keys: number; looks: number }> {
  const t0 = performance.now();
  let hud: Hud | null = null;
  let keys = 0;
  let looks = 0;
  while (performance.now() - t0 < limitMs) {
    hud = parseHud(screenText(await app.snapshot()));
    if (hud === null) {
      await sleep(30);
      continue;
    }
    looks++;
    if (hud.card === 'won' || hud.card === 'lost') break;
    for (const move of pilot.decide(hud, performance.now())) {
      if (typeof move === 'number') await sleep(move);
      else {
        await app.key(move);
        keys++;
      }
    }
    // A frame of the game, and a turn of the event loop for the pty's output to arrive.
    await sleep(35);
  }
  return { hud, keys, looks };
}

describe.skipIf(!ptySupported())('Featherstorm under the harness', () => {
  it('is finished start to exit by a pilot that reads the screen and taps keys, on a terminal without key release (Terminal.app 100×30)', async () => {
    const app = await play('terminal-app', 100, 30, 1);
    try {
      const ready = await app.waitForText('to start', { timeoutMs: 25_000 });
      expect(ready.buffer).toBe('alternate');
      // The help is the latch scheme's, chosen from what this terminal reports.
      expect(ready.contains('leave by the hatch.')).toBe(true);
      expect(screenText(ready)).toMatch(/W {2}walk {2}X {2}stop/);
      expect(screenText(ready)).toMatch(/Mouse\/◄ ► {2}look {2}Click\/Space {2}fire/);
      expect(screenText(ready)).toMatch(/Click\/Space {2}to start/);
      expect(ready.contains('WASD  move')).toBe(false);

      // A run soaked by bad luck may be tried once more: Space on the card starts the level again.
      let pilot = new Pilot();
      let flight = await fly(app, pilot, 200_000);
      let attempts = 1;
      if (flight.hud?.card === 'lost') {
        console.info(`Featherstorm pty run: the first attempt was soaked at ${pilot.at}; trying once more.\n${pilot.log.slice(-10).join('\n')}`);
        await sleep(1200);
        await app.key('space');
        await app.waitForText('to start', { timeoutMs: 5000 });
        pilot = new Pilot();
        flight = await fly(app, pilot, 200_000);
        attempts++;
      }
      const where = `attempt ${attempts}, at ${pilot.at}, ${flight.looks} looks, ${flight.keys} keys\n${pilot.log.slice(-14).join('\n')}`;
      expect(flight.hud?.card, where).toBe('won');

      const card = await app.waitForText('LEVEL CLEAR', { timeoutMs: 5000 });
      const text = screenText(card);
      expect(text).toMatch(/Time \d:\d\d/);
      // The secret, the valve wheel, and all three kinds of pest.
      expect(text).toMatch(/Secrets 1\/1/);
      expect(text).toContain('Valve yes');
      expect(pilot.valve).toBe(true);
      expect([...pilot.met].sort(), where).toEqual(ALL_KINDS);
      expect([...pilot.popped].sort(), where).toEqual(ALL_KINDS);
      expect(Number(/Pops (\d)\/9/.exec(text)?.[1])).toBeGreaterThanOrEqual(7);
      expect(text).toMatch(/Score \d+/);
      expect(text).toMatch(/Click\/Space {2}Play again/);
      // It was played with keys, one at a time: hundreds of them.
      expect(flight.keys).toBeGreaterThan(200);

      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      // Frames inside this terminal's byte target, and play well inside a tenth of a core.
      const stats = app.stats();
      expect(stats.frames).toBeGreaterThan(600);
      expect(stats.bytesPerFrame.max).toBeLessThanOrEqual(FRAME_BUDGETS.appleTerminal.bytesPerFrame);
      expect(stats.bytesPerFrame.avg).toBeLessThan(8 * 1024);
      expect(stats.cpu?.pctOfCore ?? 0).toBeLessThan(10);
    } finally {
      await app.close();
    }
  }, 480_000);

  it('holds keys and takes the mouse on a terminal that reports key release (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40, 1);
    const hudNow = async (): Promise<Hud> => {
      const hud = parseHud(screenText(await app.snapshot()));
      if (hud === null) throw new Error('the debug HUD is not on the screen');
      return hud;
    };
    try {
      const ready = await app.waitForText('to start', { timeoutMs: 25_000 });
      // The hold scheme's help here.
      expect(screenText(ready)).toMatch(/WASD {2}move/);
      expect(screenText(ready)).toMatch(/Mouse\/◄ ► {2}look {2}Click\/Space {2}fire/);
      expect(screenText(ready)).toMatch(/Click\/Space {2}to start/);
      expect(screenText(ready)).not.toMatch(/X {2}stop/);
      const pad = (label: string): { x: number; y: number } => {
        const rows = ready.region({ x: 0, y: 0, width: ready.cols, height: ready.rows });
        const y = rows.findIndex((row) => row.includes('[USE]'));
        return { x: rows[y]!.indexOf(label) + 1, y };
      };
      expect(pad('[^]').y).toBeGreaterThan(30);

      // A click on the view starts the run; the next one fires.
      await app.click(60, 15);
      await app.waitFor((s) => !s.contains('to start'), { timeoutMs: 3000 });
      expect((await hudNow()).ammo).toBe(12);
      // (The blaster stays quiet for a quarter of a second after the starting click.)
      await sleep(400);
      expect((await hudNow()).ammo).toBe(12);
      await app.click(60, 15);
      await app.waitFor((s) => parseHud(screenText(s))?.ammo === 11, { timeoutMs: 2000, what: 'a crumb fired by the click' });

      // W walks while it is held and stops when it comes up.
      const x0 = (await hudNow()).x;
      await app.hold('w', 500);
      await sleep(500);
      const walked = (await hudNow()).x - x0;
      expect(walked).toBeGreaterThan(0.8);
      await sleep(300);
      expect((await hudNow()).x - x0).toBeCloseTo(walked, 1);

      // The right arrow turns while held; J and L aim slowly.
      await app.hold('right', 300);
      await sleep(250);
      const turned = (await hudNow()).angle;
      expect(turned).toBeGreaterThan(200);
      expect(turned).toBeLessThan(1024);
      await app.hold('l', 300);
      await sleep(250);
      const aimed = (await hudNow()).angle - turned;
      expect(aimed).toBeGreaterThan(40);
      expect(aimed).toBeLessThan(turned / 2);

      // Moving the mouse looks, no button down: 24 angle units a cell, without firing.
      const before = await hudNow();
      await app.run('mouse move 61 15; wait 40ms; mouse move 62 15; wait 40ms; mouse move 63 15; wait 40ms; mouse move 64 15');
      await sleep(250);
      const looked = await hudNow();
      expect(looked.angle - before.angle).toBe(4 * 24);
      expect(looked.ammo).toBeGreaterThanOrEqual(before.ammo);
      // Resting at the right edge it goes on turning.
      await app.run('mouse move 119 15');
      await sleep(400);
      const edge = await hudNow();
      expect(edge.angle).toBeGreaterThan(looked.angle + 300);
      await app.run('mouse move 60 15');
      await sleep(250);
      const centred = await hudNow();

      // The pad: [<] turns while the button is down, [v] walks backwards while it is down.
      const left = pad('[<]');
      await app.run(`mouse down ${left.x} ${left.y}; wait 300ms; mouse up ${left.x} ${left.y}`);
      await sleep(250);
      const afterPad = await hudNow();
      expect(afterPad.angle).toBeLessThan(centred.angle - 100);
      const back = pad('[v]');
      await app.run(`mouse down ${back.x} ${back.y}; wait 400ms; mouse up ${back.x} ${back.y}`);
      await sleep(400);
      const backed = await hudNow();
      expect(Math.hypot(backed.x - afterPad.x, backed.y - afterPad.y)).toBeGreaterThan(0.4);
      await sleep(300);
      const rest = await hudNow();
      expect(Math.hypot(rest.x - backed.x, rest.y - backed.y)).toBeLessThan(0.11);

      // P pauses with this scheme's help; P resumes; Q quits and the terminal is as it was.
      await app.key('p');
      const paused = await app.waitForText('PAUSED', { timeoutMs: 3000 });
      expect(screenText(paused)).toMatch(/WASD {2}move/);
      await app.key('p');
      await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      expect(app.stats().bytesPerFrame.max).toBeLessThanOrEqual(FRAME_BUDGETS.gpu.bytesPerFrame);
    } finally {
      await app.close();
    }
  }, 120_000);
});
