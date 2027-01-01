// End to end: Bread Lobbers from source (dev-play.ts; playGame seats you and a bot) in a real pty.
// Keys aim and throw and the bot answers; the mouse starts the round, pulls the slingshot and clicks
// a bread and the Throw button; Q quits with the terminal restored. A mirror match (the same seed and
// seats in the engine's match core) says what the screen has to show after each throw.
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { createMatch } from '../../engine/game/match.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { planBest } from './bot.js';
import { breadLobbers } from './engine.js';
import { dragFor } from './fixtures.js';
import { ACORN } from './rules.js';
import { cellOfMap, lobLayout, mapAt, setupLayout, type LobLayout } from './surface-layout.js';
import { CARD_NONE, SETUP_LEVEL, type LobGame, type LobInput } from './types.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-lob-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const SEED = 7;

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, level: BotLevel, env: Record<string, string> = {}) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'bread-lobbers', 'dev-play.ts'), '--seed', String(SEED), '--level', level], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home, ...env },
    timeoutMs: 80_000,
  });
}

/** The play app keeps three columns for the sessions strip and the last row for key hints. */
const viewOf = (cols: number, rows: number) => ({ width: cols - 3, height: rows - 1 });
type Screen = { readonly lines: readonly string[] };
/** The game's own rows: the last row of the window is the hub's bar. */
const all = (s: Screen): string => s.lines.slice(0, -1).join('\n');
/** What the gauges under the picture say. */
const gauge = (s: Screen, word: string): number => Number(new RegExp(`${word} (\\d+)`).exec(all(s))?.[1] ?? Number.NaN);
const angleOf = (s: Screen): number => gauge(s, 'aim');
const powerOf = (s: Screen): number => gauge(s, 'power');
const fuelOf = (s: Screen): number => gauge(s, 'waddle');
/** The controls are up and offer the throw: seat 0 aims. */
const myAim = (s: Screen): boolean => all(s).includes('waddle') && all(s).includes('Space');
/** The controls are up and rest: somebody else's turn, or bread in the air. */
const resting = (s: Screen): boolean => all(s).includes('waddle') && !all(s).includes('Space');
/** The health on the flag over a duck, found where the mirror match has that duck. */
function hpOf(s: Screen, lay: LobLayout, duck: { readonly x: number; readonly y: number }): number {
  const head = cellOfMap(lay, duck.x, duck.y - 5);
  for (let y = Math.max(0, head.y - 5); y <= head.y; y++) {
    const hit = /(?<![-\d])(\d+)/.exec((s.lines[y] ?? '').slice(Math.max(0, head.x - 3), head.x + 4));
    if (hit !== null) return Number(hit[1]);
  }
  return Number.NaN;
}

/** Whether anything the app wrote sets a colour (SGR 30–38, 40–48, 90–97, 100–107). */
function setsColour(output: Uint8Array): boolean {
  const sgrOnly = Buffer.from(output).toString('latin1').replace(/\x1b\[[0-9;:?<=>]*[^0-9;:?<=>m]/g, '');
  return /\x1b\[(?:[0-9:]*;)*(?:3[0-8]|4[0-8]|9[0-7]|10[0-7])[;:m]/.test(sgrOnly);
}

describe.skipIf(!ptySupported())('Bread Lobbers under the harness', () => {
  it('keys: Space starts, arrows aim, A/D waddles, Space throws, the bot answers, P pauses, Q quits restored (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40, 'easy');
    try {
      const card = await app.waitForText('START', { timeoutMs: 30_000 });
      expect(card.buffer).toBe('alternate');
      expect(card.contains('Ducks')).toBe(true);
      await app.key('space');
      const turn = await app.waitFor((s) => s.contains('Wind') && myAim(s), { timeoutMs: 5000, what: 'my first turn' });
      expect(turn.contains('Use the keys below, or drag back and let go')).toBe(true);
      const angle = angleOf(turn);
      const power = powerOf(turn);
      const fuel = fuelOf(turn);
      expect([angle, power, fuel].every(Number.isFinite), all(turn)).toBe(true);
      // One degree, one point; Shift goes in fives.
      await app.key('left', 'up', 'shift+up');
      await app.waitFor((s) => angleOf(s) === angle + 1 && powerOf(s) === power + 6, { timeoutMs: 5000, what: `angle ${angle + 1}, power ${power + 6}` });
      await app.key('right', 'right', 'shift+down');
      await app.waitFor((s) => angleOf(s) === angle - 1 && powerOf(s) === power + 1, { timeoutMs: 5000, what: 'the aim to come back' });
      // A waddle spends fuel.
      await app.key('d');
      await app.waitFor((s) => fuelOf(s) === fuel - 1, { timeoutMs: 5000, what: 'a point of fuel spent' });
      // Pause stops the timer; the card says so.
      await app.key('p');
      const paused = await app.waitForText('Go on', { timeoutMs: 5000 });
      expect(paused.contains('waddle')).toBe(false);
      await app.key('p');
      await app.waitFor((s) => !s.contains('Go on') && myAim(s), { timeoutMs: 5000, what: 'the pause card to close' });
      // Throw: nobody aims while the bread flies; then the bot has its turn and hands it back.
      await app.key('space');
      await app.waitFor((s) => resting(s), { timeoutMs: 5000, what: 'the bread to leave the hand' });
      await app.waitFor((s) => myAim(s), { timeoutMs: 50_000, what: "the bot's turn to pass, and my second" });
      await app.key('h');
      await app.waitForText('bounces twice, skips off the pond', { timeoutMs: 5000 });
      await app.key('h');
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      expect(setsColour(app.output())).toBe(true);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('mouse, without colour: a click starts, a slingshot pull throws where the arc said, a clicked bread is the one thrown (Terminal.app 80×24)', async () => {
    const view = viewOf(80, 24);
    const lay = lobLayout(view.width, view.height);
    // The same match in the engine's own match core: what the screen must show.
    const seats: SeatInfo[] = [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'normal' }];
    const mirror = createMatch<LobGame, LobInput>({ game: breadLobbers, seed: SEED, opts: { mode: 'vs-ai', seats, viewport: view, options: {}, perks: [] } });
    const st = mirror.state;
    const send = (...inputs: LobInput[]): void => {
      for (const input of inputs) {
        mirror.queue(0, input);
        mirror.step();
      }
    };
    const untilMine = (): void => {
      for (let i = 0; i < 6000 && !(st.phase === 'over' || (st.phase === 'aim' && st.turn === 0 && st.card === CARD_NONE)); i++) mirror.step();
    };

    const app = await play('terminal-app', 80, 24, 'normal', { NO_COLOR: '1' });
    try {
      await app.waitForText('START', { timeoutMs: 30_000 });
      const { start } = setupLayout(view.width, view.height)!;
      await app.click(start.x + 2, start.y);
      send({ kind: 'next' });
      await app.waitFor((s) => myAim(s), { timeoutMs: 5000, what: 'my first turn' });

      // Pull back from the duck: the HUD and the dotted arc follow the pull.
      const drag = dragFor(st, 0, lay, planBest(st, 0));
      await app.run(`mouse down ${drag.from.x} ${drag.from.y} left`);
      await app.run(`mouse move ${drag.to.x} ${drag.to.y} left`);
      const pulled = await app.waitFor((s) => angleOf(s) === drag.angle && powerOf(s) === drag.power, { timeoutMs: 5000, what: `a pull to ${drag.angle}°/${drag.power}` });
      expect(pulled.lines.slice(lay.world.y, lay.world.y + lay.world.height).join('').split('·').length - 1).toBeGreaterThanOrEqual(3);
      await app.run(`mouse up ${drag.to.x} ${drag.to.y} left`);
      const from = mapAt(lay, drag.from.x, drag.from.y);
      const to = mapAt(lay, drag.to.x, drag.to.y);
      send({ kind: 'pull', phase: 'start', x: from.x, y: from.y }, { kind: 'pull', phase: 'move', x: to.x, y: to.y }, { kind: 'pull', phase: 'end', x: to.x, y: to.y });
      expect(st.phase).toBe('flight');
      expect([st.last!.angle, st.last!.power]).toEqual([drag.angle, drag.power]);
      const thrown = st.last!;
      for (let i = 0; i < 3000 && !thrown.done; i++) mirror.step();
      // The pull was aimed: the bread lands on the other duck, here as in the mirror.
      expect(thrown.damage[1]).toBeGreaterThan(0);
      await app.waitFor((s) => hpOf(s, lay, st.ducks[1]!) === st.ducks[1]!.hp, { timeoutMs: 15_000, what: `the bot at ${st.ducks[1]!.hp}` });

      // The bot's turn, then mine again, with the health the mirror has.
      untilMine();
      expect(st.phase).toBe('aim');
      await app.waitFor((s) => myAim(s) && hpOf(s, lay, st.ducks[0]!) === st.ducks[0]!.hp && hpOf(s, lay, st.ducks[1]!) === st.ducks[1]!.hp, { timeoutMs: 30_000, what: `my second turn at ${st.ducks[0]!.hp} to ${st.ducks[1]!.hp}` });

      // Click a bread, click Throw: one acorn fewer in the pouch.
      const chip = lay.chips[ACORN]!;
      const slot = (s: Screen): string => s.lines.slice(chip.y, chip.y + 2).map((l) => l.slice(chip.x, chip.x + chip.width - 1)).join(' ');
      expect(slot(await app.snapshot())).toMatch(/^3 +3 Acorn/);
      await app.click(chip.x + 2, chip.y);
      await app.click(lay.fire!.x + 3, lay.fire!.y);
      send({ kind: 'weapon', weapon: ACORN }, { kind: 'fire' });
      expect(st.last!.weapon).toBe(ACORN);
      await app.waitFor((s) => /^3 +2 Acorn/.test(slot(s)), { timeoutMs: 8000, what: 'an acorn thrown' });

      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      // No colour means no colour: not one colour sequence in everything the game wrote.
      expect(setsColour(app.output())).toBe(false);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('mouse: aimed slingshot pulls play a whole round to your win against an Easy bot, the screen as the mirror says (Ghostty 120×40)', async () => {
    const view = viewOf(120, 40);
    const lay = lobLayout(view.width, view.height);
    const seats: SeatInfo[] = [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'easy' }];
    const mirror = createMatch<LobGame, LobInput>({ game: breadLobbers, seed: SEED, opts: { mode: 'vs-ai', seats, viewport: view, options: {}, perks: [] } });
    const st = mirror.state;
    const send = (...inputs: LobInput[]): void => {
      for (const input of inputs) {
        mirror.queue(0, input);
        mirror.step();
      }
    };
    const untilMine = (): void => {
      for (let i = 0; i < 6000 && !(st.phase === 'over' || (st.phase === 'aim' && st.turn === 0 && st.card === CARD_NONE)); i++) mirror.step();
    };
    const app = await play('ghostty', 120, 40, 'easy');
    try {
      await app.waitForText('START', { timeoutMs: 30_000 });
      const { start } = setupLayout(view.width, view.height)!;
      await app.click(start.x + 2, start.y);
      send({ kind: 'next' });
      let throws = 0;
      for (; throws < 30; throws++) {
        untilMine();
        if (st.phase === 'over') break;
        await app.waitFor((s) => myAim(s) && hpOf(s, lay, st.ducks[0]!) === st.ducks[0]!.hp && hpOf(s, lay, st.ducks[1]!) === st.ducks[1]!.hp, { timeoutMs: 40_000, what: `my turn ${throws + 1} at ${st.ducks[0]!.hp} to ${st.ducks[1]!.hp}` });
        const drag = dragFor(st, 0, lay, planBest(st, 0));
        await app.run(`mouse down ${drag.from.x} ${drag.from.y} left`);
        await app.run(`mouse move ${drag.to.x} ${drag.to.y} left`);
        await app.waitFor((s) => angleOf(s) === drag.angle && powerOf(s) === drag.power, { timeoutMs: 5000, what: `a pull to ${drag.angle}°/${drag.power}` });
        await app.run(`mouse up ${drag.to.x} ${drag.to.y} left`);
        const from = mapAt(lay, drag.from.x, drag.from.y);
        const to = mapAt(lay, drag.to.x, drag.to.y);
        send({ kind: 'pull', phase: 'start', x: from.x, y: from.y }, { kind: 'pull', phase: 'move', x: to.x, y: to.y }, { kind: 'pull', phase: 'end', x: to.x, y: to.y });
        expect(st.phase).toBe('flight');
      }
      // The round is over in the mirror, and you won it: the screen says so.
      expect(st.phase).toBe('over');
      expect(st.winner).toBe(0);
      expect(throws).toBeGreaterThan(0);
      await app.waitFor((s) => s.contains('NEXT ROUND') && s.contains('You ●○○'), { timeoutMs: 30_000, what: 'your win on screen' });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 240_000);

  it('the match setup as the hub seats it (you and one bot): Right adds a duck, a click makes it Hard, the house duck takes its turn (Ghostty 80×24)', async () => {
    const view = viewOf(80, 24);
    const sl = setupLayout(view.width, view.height)!;
    const hard = sl.chips.find((c) => c.item === SETUP_LEVEL + 2 && c.value === 2)!;
    const app = await play('ghostty', 80, 24, 'easy', { NO_COLOR: '1' });
    try {
      await app.waitForText('START', { timeoutMs: 30_000 });
      expect((await app.snapshot()).contains('Bot 3')).toBe(false);
      await app.key('right');
      await app.waitFor((s) => (s.lines[hard.rect.y] ?? '').includes('Bot 3') && (s.lines[hard.rect.y] ?? '').includes(' Hard '), { timeoutMs: 5000, what: 'a third duck on the card (at the bot\'s level, Easy)' });
      await app.click(hard.rect.x + 1, hard.rect.y);
      // The row has the focus now: its keys stand at its ends.
      await app.waitFor((s) => /Bot 3 *← Easy .*Hard →/.test(s.lines[hard.rect.y] ?? ''), { timeoutMs: 5000, what: 'duck 3 taking the click' });
      await app.key('space');
      await app.waitFor((s) => myAim(s) && /1 You +2 Bot 2 +3 Bot 3/.test(s.lines[0] ?? ''), { timeoutMs: 5000, what: 'a three-duck match, my turn' });
      // Pass the turn by letting the bot and then the house duck play: Space throws as aimed.
      await app.key('space');
      await app.waitFor((s) => /▶3/.test(s.lines[0] ?? ''), { timeoutMs: 40_000, what: "the house duck's turn" });
      await app.waitFor((s) => myAim(s) || s.contains('NEXT ROUND'), { timeoutMs: 40_000, what: 'the house duck to throw and hand the turn on' });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);
});
