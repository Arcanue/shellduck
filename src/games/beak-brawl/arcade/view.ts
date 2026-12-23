/**
 * The Arcade screens: choosing a fighter, the ladder with the next rival and its line, and the
 * screens after a fight and at the end of a run. The same places as the select and result screens
 * (surface-menus.ts), laid out by arcade/layout.ts, the rectangles the step hit-tests.
 */

import type { Surface } from '../../../engine/contracts/index.js';
import { rgb } from '../../../engine/contracts/index.js';
import type { PoseId } from '../data.js';
import { FIGHTERS } from '../fighters.js';
import type { BrawlState } from '../module-state.js';
import { easeOutBack, motionOf } from '../../../engine/util/pixkit.js';
import { Variant } from '../sprites.js';
import { Board, arrows, button, cheerPose, corners, duckTile, faceOff, plate, restPose, strip, tileName, AMBER, GOLD, PALE } from '../surface-menus.js';
import { chip, type BrawlRenderCtx, type Inks, type ModeView } from '../surface-render.js';
import { arcadeLayout, buttonsOf, type ArcadeLayout } from './layout.js';
import { locked, runOf } from './mode.js';
import { Phase, RUNGS, rivalAt, rivalFighter, tierOf, type ArcadeRun } from './run.js';

const TIER_NAMES: readonly string[] = Object.freeze(['Easy', 'Normal', 'Tough', 'Hard']);
const GONE = rgb(0x5f, 0xd0, 0x7a);

/** Splits text into lines of at most `width` cells, at spaces. */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line === '') line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line !== '') out.push(line);
  return out.map((l) => l.slice(0, Math.max(1, width)));
}

function buttons(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks, run: ArcadeRun): void {
  const spots = arcadeLayout(view.width, view.height, run.phase).buttons;
  const hover = s.hover[ctx.player] ?? -1;
  const wait = locked(s, run);
  buttonsOf(run.phase).forEach(([, label], i) => {
    const spot = spots[i]!;
    // While the screen ignores presses nothing is highlighted.
    button(view, spot, label, run.at === i && !wait, hover === spot.id && !wait, inks);
  });
}

/**
 * Whether the ducks' heads reach up to where the big words of a small window stand (a duck is 22
 * pixels tall, the words end at the eighth). There those words are one line of text above the heads.
 */
const lowSky = (lay: ArcadeLayout): boolean => !lay.pictures && lay.floorRow * 2 - 22 * lay.scale < 8;

const tickOf = (ctx: BrawlRenderCtx): number => (ctx.reducedMotion ? 0 : Math.floor(ctx.timeMs / 270));

function drawSelect(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks, run: ArcadeRun): void {
  const lay = arcadeLayout(view.width, view.height, run.phase);
  const w = view.width;
  const hover = s.hover[ctx.player] ?? -1;
  const m = motionOf(s, ctx.timeMs, ctx.reducedMotion);
  const board = new Board(view, inks, lay.floorRow * 2, 0, lay.scale, tickOf(ctx));
  // Who waits up there is not told: four shapes, in turn.
  faceOff(board, { me: run.pick, foe: -1, alt: false, dark: true, step: 0 }, lay.scale, m);
  corners(board, run.pick, '', lay.pictures, lay.floorRow);
  const low = lowSky(lay);
  if (!low) board.say('ARCADE', w / 2, lay.pictures ? 4 : 2, { color: GOLD, low: AMBER });
  if (lay.pictures) strip(board, lay.cards, run.pick, m, 'arcade', (i, tile) => duckTile(board.art, i, tile, inks));
  board.show();
  lay.cards.forEach((tile, i) => {
    const name = FIGHTERS[i]!.name;
    if (lay.pictures) tileName(view, tile, name, i === run.pick, hover === tile.id, inks);
    else chip(view, tile, name, i === run.pick, hover === tile.id, inks);
  });
  if (low) plate(view, 0, 'ARCADE: four rivals, Easy to Hard.', inks, GOLD, true);
  else plate(view, lay.pictures ? 7 : 5, 'Four rivals, Easy to Hard.', inks);
  plate(view, lay.cards[0]!.y + (lay.pictures ? -2 : 1), FIGHTERS[run.pick]!.blurb, inks);
  arrows(view, lay.cards, inks);
  buttons(view, s, ctx, inks, run);
}

/** The ladder in words, first rung first: a mark, the rung, the rival and its strength. */
export function ladderLines(run: ArcadeRun): string[] {
  return Array.from({ length: RUNGS }, (_, i) => `${i < run.rung ? '[x]' : i === run.rung ? ' > ' : '   '} ${i + 1} ${rivalAt(run, i).title} (${TIER_NAMES[tierOf(i)]})`);
}

function drawLadder(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks, run: ArcadeRun): void {
  const lay = arcadeLayout(view.width, view.height, run.phase);
  const w = view.width;
  const m = motionOf(s, ctx.timeMs, ctx.reducedMotion);
  const rival = rivalAt(run);
  const foe = rivalFighter(run, rival);
  const mirror = rival.fighter < 0;
  const board = new Board(view, inks, lay.floorRow * 2, run.stages[Math.min(run.rung, RUNGS - 1)]!, lay.scale, tickOf(ctx));
  faceOff(board, { me: run.pick, foe, alt: mirror, dark: false, step: 0 }, lay.scale, m);
  corners(board, run.pick, foe, lay.pictures, lay.floorRow, [FIGHTERS[run.pick]!.name, mirror ? 'Mirror' : FIGHTERS[foe]!.name]);
  board.say('VS', w / 2, lay.floorRow * 2 - (lay.scale >= 3 ? 20 : 11), { scale: lay.scale >= 3 ? 2 : 1, color: GOLD, low: AMBER });
  const low = lowSky(lay);
  const rung = Math.min(run.rung + 1, RUNGS);
  if (!low) board.say(`${rung} / ${RUNGS}`, w / 2, lay.pictures ? 4 : 2, { color: GOLD, low: AMBER });
  // The climb: the beaten are ticked, the ones above are still shapes in the dark.
  if (lay.pictures) {
    strip(board, lay.cards, run.rung, m, 'rung', (i, tile) => {
      const who = rivalAt(run, i);
      duckTile(board.art, rivalFighter(run, who), tile, inks, i > run.rung, who.fighter < 0 ? Variant.ALT : Variant.COLOR);
      if (i >= run.rung || inks.mono) return;
      const x = tile.x + tile.w - 8;
      const y = tile.y * 2 + 3;
      board.art.line(x, y + 2, x + 2, y + 4, GONE, 0.8);
      board.art.line(x + 2, y + 4, x + 6, y, GONE, 0.8);
    });
  }
  board.show();
  lay.cards.forEach((tile, i) => {
    const label = i < run.rung ? 'Beaten' : TIER_NAMES[tierOf(i)]!;
    if (lay.pictures) tileName(view, tile, label, i === run.rung, false, inks);
    else chip(view, tile, label, i === run.rung, false, inks);
  });
  if (low) plate(view, 0, `Rival ${rung} of ${RUNGS}: ${rival.title}`, inks, GOLD, true);
  // Who they are, and what they have to say: between two large ducks, or under the ladder.
  if (lay.pictures) {
    plate(view, 7, rival.title, inks, GOLD, true);
    wrap(`"${rival.intro}"`, 40).forEach((line, i) => plate(view, 8 + i, line, inks));
    if (run.score > 0) plate(view, 13, `Score ${run.score}`, inks, PALE);
  } else {
    const y = lay.cards[0]!.y + 1;
    wrap(`"${rival.intro}"`, Math.min(w - 4, 64)).forEach((line, i) => y + i < lay.buttons[0]!.y && plate(view, y + i, line, inks));
  }
  buttons(view, s, ctx, inks, run);
}

function drawAfter(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks, run: ArcadeRun): void {
  const lay = arcadeLayout(view.width, view.height, run.phase);
  const w = view.width;
  const h = view.height;
  const still = ctx.reducedMotion;
  const m = motionOf(s, ctx.timeMs, still);
  const won = run.phase === Phase.WON || run.phase === Phase.CLEAR;
  const head = run.phase === Phase.CLEAR ? 'LADDER CLEAR' : run.phase === Phase.OVER ? 'RUN OVER' : won ? 'YOU WIN' : 'YOU LOSE';
  // The rival of the fight just fought (one rung down after a win).
  const rung = won ? run.rung - 1 : run.rung;
  const fought = rivalAt(run, rung);
  const floorY = lay.floorRow * 2;
  const scale = w >= 150 && h >= 40 ? 3 : w >= 100 && h >= 30 ? 2 : 1;
  const board = new Board(view, inks, floorY, run.stages[Math.max(0, Math.min(rung, RUNGS - 1))]!, scale, tickOf(ctx));
  const alone = run.phase === Phase.CLEAR || run.phase === Phase.OVER;
  const x = alone ? Math.round(w / 2) : Math.max(11 * scale, Math.round(w * 0.18));
  const pose = (up: boolean): PoseId => (up ? cheerPose(ctx.timeMs, still) : alone ? restPose(ctx.timeMs, still) : 'down');
  const hop = still ? 0 : Math.max(0, Math.round(Math.sin((ctx.timeMs / 380) * Math.PI) * 2 * scale));
  board.stand(run.pick, pose(won), x, floorY - (won ? hop : 0), scale, 1);
  if (!alone) board.stand(rivalFighter(run, fought), pose(!won), w - x, floorY - (won ? 0 : hop), scale, -1, { second: true, alt: fought.fighter < 0 });
  const age = m.since('phase', run.phase);
  board.headline(head, h >= 30 ? 4 : 1, w >= 150 && h >= 30 ? 2 : h >= 16 ? 1 : 0, won ? GOLD : rgb(0xff, 0x9a, 0x7a), won ? AMBER : rgb(0xd9, 0x56, 0x6a), (i) => (1 - easeOutBack((age - i * 45) / 300)) * -24);
  board.show();
  let y = h >= 30 ? 12 : 6;
  if (alone) {
    plate(view, y - (h >= 30 ? 0 : 1), `${run.rung} of ${RUNGS} beaten   Score ${run.score}`, inks, GOLD, true);
  } else {
    plate(view, y++, fought.title, inks, GOLD, true);
    for (const l of wrap(`"${won ? fought.concede : fought.gloat}"`, Math.min(w - 4, Math.max(26, w - 2 * (x + 12 * scale))))) if (y < lay.floorRow) plate(view, y++, l, inks);
    plate(view, y + 1, won ? `+${run.gained}   Score ${run.score}` : `Score ${run.score}`, inks, PALE);
  }
  buttons(view, s, ctx, inks, run);
}

function screen(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const run = runOf(s);
  if (run === undefined) return;
  if (run.phase === Phase.SELECT) drawSelect(view, s, ctx, inks, run);
  else if (run.phase === Phase.LADDER) drawLadder(view, s, ctx, inks, run);
  else drawAfter(view, s, ctx, inks, run);
}

export const ARCADE_VIEW: ModeView = Object.freeze({ screen });
