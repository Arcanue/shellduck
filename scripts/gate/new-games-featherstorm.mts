// Gate G2 (play part): the Featherstorm level is finished five ways, each by a pilot that reads the
// debug HUD off the screen (src/games/featherstorm/test-pilot.ts, the same pilot as the unit test) and
// acts through a real pty with these controls:
//
//   latch  keys, on a terminal without key-release events (Terminal.app profile, 100x30): taps.
//   hold   keys, on a terminal with key release (Ghostty profile, 120x40): keys held down and let go.
//   look   the way people play (Ghostty, 120x40): held keys walk, the pointer turns the view (24 angle
//          units a cell, no button down) and a click fires.
//   mouse  the mouse alone, with mouse look off (Ghostty, 120x40): left button on the pad ([^] walks while it is down, [USE]),
//          a click on the view fires, a right-button drag aims (24 angle units a cell), [SWAP] swaps
//          blasters. Turns are the pad's [<] and [>] held for the time the turn takes; the fine aim is a
//          one-cell drag. Sidesteps are a quarter turn, a short walk and a quarter turn back (one pointer).
//
// Each run must reach "LEVEL CLEAR" (one retry is allowed, as in the unit test), leave the terminal as it
// was, and report no protocol violation. dev-play runs from source with --debug (the debug HUD exists
// only there).
//
//   hub    held keys (Ghostty, 120x40) in the hub, over its key row (CR-06): the hub runs from
//          source with a preload (new-games-fs-debug.mjs) that turns the debug HUD on, the game is
//          found by the search, and after the level the pause menu leaves it and q closes the hub.
//
//   npx tsx scripts/gate/new-games-featherstorm.mts [latch,hold,look,mouse,hub]  -> $SUDOCADE_GATE_OUT/new-games-featherstorm.json
import { join } from 'node:path';

import { Pilot, parseHud, type Hud, type PilotKey } from '../../src/games/featherstorm/test-pilot.ts';
import { REPO, inGame, leaveGame, playGame, waitForHome, dump, log, makeHome, sleep, spawnPty, writeResult, cleanup, restoreCheck, violations, type PtySession, type ScreenSnapshot } from './lib.mts';

const modes = (process.argv[2] ?? 'latch,hold,look,mouse,hub').split(',');
const screenText = (s: ScreenSnapshot): string => s.region({ x: 0, y: 0, width: s.cols, height: s.rows }).join('\n');

/** How a pilot key reaches the game. */
interface Driver {
  key(k: PilotKey): Promise<void>;
  /** Called after each decision's moves: keeps a latched walk going, releases what is held. */
  settle(): Promise<void>;
}

class LatchDriver implements Driver {
  constructor(private readonly app: PtySession) {}
  key(k: PilotKey): Promise<void> {
    return this.app.key(k);
  }
  settle(): Promise<void> {
    return Promise.resolve();
  }
}

/** Keys with release events: W is held from `w` to `x`; a tap is a short hold. */
class HoldDriver implements Driver {
  private walking = false;
  constructor(private readonly app: PtySession) {}
  async key(k: PilotKey): Promise<void> {
    switch (k) {
      case 'w':
        if (!this.walking) await this.app.press('w');
        this.walking = true;
        return;
      case 'x':
        if (this.walking) await this.app.release('w');
        this.walking = false;
        return;
      case 'left':
      case 'right':
        return this.app.hold(k, 2.3 * (1000 / 60));
      case 'j':
      case 'l':
        return this.app.hold(k, 2.7 * (1000 / 60));
      case 'a':
      case 'd':
        return this.app.hold(k, 14 * (1000 / 60));
      case 's':
        // Walk backwards: held until the pilot's next `x` or move (it sends `s` then a pause then `x`).
        return this.app.hold('s', 120);
      default:
        return this.app.hold(k, 50);
    }
  }
  settle(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Held keys walk; the pointer turns the view and its button fires. Where the window ends the pointer
 * starts again on the other side, which is no turn (look.ts: a pointer that left and came back).
 */
class LookDriver extends HoldDriver {
  private x: number;
  private readonly y: number;
  /** Units of the taps of this look that no whole cell has turned yet. */
  private owed = 0;
  constructor(private readonly term: PtySession) {
    super(term);
    this.x = Math.floor(term.cols / 2);
    this.y = Math.floor(term.rows / 3);
  }
  private async turn(cells: number): Promise<void> {
    const room = 10;
    if (this.x + cells < room || this.x + cells > this.term.cols - room) {
      this.x = cells < 0 ? this.term.cols - room : room;
      await this.term.run(`mouse move ${this.x} ${this.y}; wait 25ms`);
    }
    const dir = Math.sign(cells);
    for (let i = 0; i < Math.abs(cells); i++) await this.term.run(`mouse move ${(this.x += dir)} ${this.y}; wait 17ms`);
  }
  /**
   * A tap of the arrows is 64 units and a cell 24: the taps of one look add up to what they should
   * be, and a single one stays under it. (Three cells for each swung a pilot that was 33 units off,
   * where 32 will do, from one side to the other for good.)
   */
  private tapTurn(dir: -1 | 1): Promise<void> {
    if (Math.sign(this.owed) === -dir) this.owed = 0;
    this.owed += dir * 64;
    const cells = Math.trunc(this.owed / 24);
    this.owed -= cells * 24;
    return this.turn(cells);
  }
  override settle(): Promise<void> {
    this.owed = 0;
    return super.settle();
  }
  override async key(k: PilotKey): Promise<void> {
    switch (k) {
      case 'left':
        return this.tapTurn(-1);
      case 'right':
        return this.tapTurn(1);
      case 'j':
        return this.turn(-1);
      case 'l':
        return this.turn(1);
      case 'space':
        return this.term.click(this.x, this.y);
      default:
        return super.key(k);
    }
  }
}

/**
 * The mouse alone. One pointer: whatever is held is let go before the next thing is done. Turns of a
 * tap or more are the pad's [<] and [>] held for the time the turn takes (28 angle units a frame);
 * the fine aim of J and L is a right-button drag of one cell (24 units). The game measures a drag from
 * the pointer's last known place (the last button event), so every drag starts where the pointer is.
 */
class MouseDriver implements Driver {
  private walkOn = false;
  private padDown = false;
  private px: number;
  private readonly pad = new Map<string, { x: number; y: number }>();
  private view = { x: 60, y: 14 };
  constructor(private readonly app: PtySession, ready: ScreenSnapshot) {
    const rows = ready.region({ x: 0, y: 0, width: ready.cols, height: ready.rows });
    const y = rows.findIndex((r) => r.includes('[USE]'));
    for (const label of ['[<]', '[^]', '[v]', '[>]', '[USE]', '[SWAP]', '[MAP]']) this.pad.set(label, { x: rows[y]!.indexOf(label) + 1, y });
    this.view = { x: Math.floor(ready.cols / 2), y: Math.max(3, Math.floor(y / 2)) };
    this.px = this.view.x;
  }
  /** Press a pad button for `ms` (the pointer is then over the pad: its x is where the next drag starts). */
  private async tap(label: string, ms: number): Promise<void> {
    await this.lift();
    const p = this.pad.get(label)!;
    this.px = p.x;
    await this.app.run(`mouse down ${p.x} ${p.y}; wait ${Math.max(1, Math.round(ms))}ms; mouse up ${p.x} ${p.y}`);
  }
  private async lift(): Promise<void> {
    if (this.padDown) {
      const p = this.pad.get('[^]')!;
      await this.app.run(`mouse up ${p.x} ${p.y}`);
      this.padDown = false;
    }
  }
  /** Turn by `units` (positive: clockwise): the pad button for as long as it takes. */
  private turnPad(units: number): Promise<void> {
    return this.tap(units < 0 ? '[<]' : '[>]', (Math.abs(units) / 28) * (1000 / 60));
  }
  /** Look by `cells` with the right button; falls back to a frame of the pad when the pointer has no room. */
  private async look(cells: number): Promise<void> {
    await this.lift();
    const dir = cells < 0 ? -1 : 1;
    const end = this.px + cells;
    if (end < 4 || end > this.app.cols - 4) return this.turnPad(cells * 24);
    const steps = Array.from({ length: Math.abs(cells) }, (_, i) => `wait 25ms; mouse move ${this.px + dir * (i + 1)} ${this.view.y} right`).join('; ');
    await this.app.run(`mouse down ${this.px} ${this.view.y} right; ${steps}; wait 30ms; mouse up ${end} ${this.view.y} right`);
    this.px = end;
  }
  async key(k: PilotKey): Promise<void> {
    switch (k) {
      case 'w':
        this.walkOn = true;
        if (!this.padDown) {
          const p = this.pad.get('[^]')!;
          this.px = p.x;
          await this.app.run(`mouse down ${p.x} ${p.y}`);
          this.padDown = true;
        }
        return;
      case 'x':
        this.walkOn = false;
        return this.lift();
      case 's':
        return this.tap('[v]', 120);
      case 'left':
        return this.turnPad(-64);
      case 'right':
        return this.turnPad(64);
      case 'j':
        return this.look(-1);
      case 'l':
        return this.look(1);
      case 'a':
      case 'd': {
        // One sidestep: a quarter turn, two thirds of a tile, the quarter turn back.
        const was = this.walkOn;
        const sign = k === 'a' ? -1 : 1;
        await this.turnPad(sign * -1024);
        await this.tap('[^]', 110);
        await this.turnPad(sign * 1024);
        this.walkOn = was;
        return;
      }
      case 'space':
        await this.lift();
        // A click on the view (the pointer is then at the view's middle).
        await this.app.click(this.view.x, this.view.y);
        this.px = this.view.x;
        return;
      case 'e':
        return this.tap('[USE]', 90);
      case '1':
      case '2':
        return this.tap('[SWAP]', 60);
    }
  }
  async settle(): Promise<void> {
    // A latched walk goes on while the pilot thinks (the button comes back down).
    if (this.walkOn && !this.padDown) {
      const p = this.pad.get('[^]')!;
      this.px = p.x;
      await this.app.run(`mouse down ${p.x} ${p.y}`);
      this.padDown = true;
    }
  }
}

async function fly(app: PtySession, pilot: Pilot, drive: Driver, limitMs: number): Promise<{ hud: Hud | null; keys: number; looks: number }> {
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
        await drive.key(move);
        keys++;
      }
    }
    await drive.settle();
    await sleep(35);
  }
  return { hud, keys, looks };
}

const home = makeHome('ng-fs');
const results: any[] = [];
for (const mode of modes) {
  const profile = mode === 'latch' ? 'terminal-app' : 'ghostty';
  const [cols, rows] = mode === 'latch' ? [100, 30] : [120, 40];
  const r: any = { mode, profile, size: `${cols}x${rows}` };
  const inHub = mode === 'hub';
  const argv = inHub
    ? [process.execPath, '--import', 'tsx', '--import', join(REPO, 'scripts', 'gate', 'new-games-fs-debug.mjs'), join(REPO, 'src', 'main.ts'), 'hub']
    : [process.execPath, '--import', 'tsx', join(REPO, 'src', 'games', 'featherstorm', 'dev-play.ts'), '--seed', '1', '--debug', ...(mode === 'mouse' ? ['--drag'] : [])];
  const app = await spawnPty(argv, {
    cols,
    rows,
    profile: profile as any,
    cwd: REPO,
    env: home.env,
    timeoutMs: 600_000,
  });
  try {
    if (inHub) {
      await waitForHome(app);
      await playGame(app, 'Featherstorm');
    }
    const ready = await app.waitForText('to start', { timeoutMs: 30_000 });
    if (inHub) {
      r.keyRow = await app.waitFor((s) => inGame(s) && s.lines.at(-1)!.includes('Featherstorm'), { timeoutMs: 2000 }).then(() => true, () => false);
      r.debugHud = true;
      await dump(app, `ng-fs-${mode}-ready`, true);
    }
    const drive: Driver = mode === 'latch' ? new LatchDriver(app) : mode === 'mouse' ? new MouseDriver(app, ready) : mode === 'look' ? new LookDriver(app) : new HoldDriver(app);
    r.scheme = ready.contains('WASD  move') ? 'hold' : 'latch';
    let pilot = new Pilot();
    let flight = await fly(app, pilot, drive, 240_000);
    r.attempts = 1;
    if (flight.hud?.card === 'lost') {
      log(mode, 'soaked at', pilot.at, 'trying once more');
      await sleep(1200);
      await drive.key('space');
      await app.waitForText('to start', { timeoutMs: 6000 });
      pilot = new Pilot();
      flight = await fly(app, pilot, drive, 240_000);
      r.attempts = 2;
    }
    r.card = flight.hud?.card ?? null;
    r.inputs = flight.keys;
    r.looks = flight.looks;
    r.lastLeg = pilot.at;
    r.popped = [...pilot.popped].sort();
    if (r.card === 'won') {
      const text = screenText(await app.waitForText('LEVEL CLEAR', { timeoutMs: 5000 }));
      r.cardText = /The Waterworks drained in \d:\d\d/.exec(text)?.[0] ?? null;
      r.secrets = /Secrets (\d)\/(\d)/.exec(text)?.[0] ?? null;
      r.pops = /Pops (\d)\/9/.exec(text)?.[0] ?? null;
      await dump(app, `ng-fs-${mode}-won`, true);
    } else {
      r.log = pilot.log.slice(-12);
      await dump(app, `ng-fs-${mode}-end`, true);
    }
    if (inHub) {
      await leaveGame(app, 'Featherstorm', 'quit');
      r.backInHub = await waitForHome(app, 5000).then(() => true, () => false);
    }
    await app.key('q');
    const exit = await app.waitForExit({ timeoutMs: 10_000 });
    r.exitCode = exit.code;
    r.restore = restoreCheck(app).ok;
    r.violations = violations(app).length;
  } catch (e) {
    r.error = String(e).slice(0, 500);
    await dump(app, `ng-fs-${mode}-error`, true).catch(() => undefined);
  } finally {
    await app.close();
  }
  r.pass = r.card === 'won' && r.exitCode === 0 && r.restore === true && r.violations === 0 && (!inHub || (r.keyRow === true && r.backInHub === true));
  results.push(r);
  log(JSON.stringify(r));
}
cleanup(home);
writeResult('new-games-featherstorm.json', results);
process.exit(results.every((r) => r.pass) ? 0 : 1);
