/**
 * Big pixel-art robot for Hangman, drawn with half blocks (1 px = 1 column × half a row).
 * It loses a part for every life lost; parts tumble to the floor and lie there as debris.
 * Pure drawing code, no React.
 */
import type { Cell } from '../../ui/Grid.js';
import { mix, shade } from '../../ui/theme.js';

export const ROBOT_PX_W = 34;
export const ROBOT_PX_H = 32;
/** Order parts fall off in, one per lost life. */
export const PART_ORDER = ['antenna', 'armL', 'armR', 'legL', 'legR', 'torso', 'head'] as const;
export type Part = (typeof PART_ORDER)[number];
export type Mood = 'ok' | 'worried' | 'dead' | 'happy';

const C = {
  K: '#1C2733',
  metalL: '#E2EBF3',
  metal: '#AFC1D3',
  metalD: '#71859A',
  metalDD: '#4D5E70',
  screen: '#0C1820',
  screenL: '#16303C',
  body: '#8CC084',
  bodyL: '#C4E8BC',
  bodyD: '#5A8C55',
  panel: '#18241F',
  bolt: '#FFC857',
  limb: '#93A7BC',
  limbD: '#5E7186',
  claw: '#56677A',
  flame1: '#FFE066',
  flame2: '#FF9F43',
  flame3: '#FF5C57',
  smoke: '#6B6560',
};

type Px = (string | undefined)[][];

function canvas(): Px {
  return Array.from({ length: ROBOT_PX_H }, () => Array<string | undefined>(ROBOT_PX_W).fill(undefined));
}

function rect(px: Px, x: number, y: number, w: number, h: number, c: string | undefined) {
  for (let yy = y; yy < y + h; yy++)
    for (let xx = x; xx < x + w; xx++) if (yy >= 0 && yy < ROBOT_PX_H && xx >= 0 && xx < ROBOT_PX_W) px[yy]![xx] = c;
}
const dot = (px: Px, x: number, y: number, c: string | undefined) => rect(px, x, y, 1, 1, c);

/** A shaded box: outline, highlight on top/left, shadow bottom/right, rounded corners. */
function box(px: Px, x: number, y: number, w: number, h: number, fill: string, light: string, dark: string) {
  rect(px, x, y, w, h, C.K);
  rect(px, x + 1, y + 1, w - 2, h - 2, fill);
  rect(px, x + 1, y + 1, w - 2, 1, light);
  rect(px, x + 1, y + 1, 1, h - 2, light);
  rect(px, x + 1, y + h - 2, w - 2, 1, dark);
  rect(px, x + w - 2, y + 2, 1, h - 3, dark);
  // round the corners
  for (const [cx, cy] of [
    [x, y],
    [x + w - 1, y],
    [x, y + h - 1],
    [x + w - 1, y + h - 1],
  ] as const)
    if (px[cy]?.[cx] !== undefined) px[cy]![cx] = undefined;
}

interface DrawOpts {
  mood: Mood;
  t: number;
  /** Darken (fallen debris). */
  dim?: boolean;
}

const tone = (c: string, dim?: boolean) => (dim ? shade(c, 0.35) : c);

function drawAntenna(px: Px, dx: number, dy: number, o: DrawOpts) {
  const light = o.mood === 'dead' ? C.metalDD : o.t % 6 < 3 ? '#FF6B7A' : '#FFD0D5';
  rect(px, 16 + dx, 3 + dy, 2, 2, tone(C.metalD, o.dim));
  rect(px, 15 + dx, 0 + dy, 4, 3, C.K);
  rect(px, 16 + dx, 0 + dy, 2, 3, tone(light, o.dim));
  dot(px, 16 + dx, 0 + dy, tone('#FFFFFF', o.dim));
}

function drawHead(px: Px, dx: number, dy: number, o: DrawOpts) {
  const x = 9 + dx;
  const y = 5 + dy;
  box(px, x, y, 16, 11, tone(C.metal, o.dim), tone(C.metalL, o.dim), tone(C.metalD, o.dim));
  // ear bolts
  rect(px, x - 1, y + 4, 1, 3, tone(C.bolt, o.dim));
  rect(px, x + 16, y + 4, 1, 3, tone(C.bolt, o.dim));
  // screen
  rect(px, x + 2, y + 2, 12, 7, C.K);
  rect(px, x + 3, y + 2, 10, 7, C.screen);
  rect(px, x + 2, y + 3, 12, 5, C.screen);
  rect(px, x + 3, y + 2, 10, 1, C.screenL);
  const eye =
    o.mood === 'happy' ? '#FFE066' : o.mood === 'worried' ? '#FFCB6B' : o.mood === 'dead' ? '#FF5C57' : '#5EE0D6';
  const ex = [x + 4, x + 9];
  const ey = y + 3;
  const blink = o.mood === 'ok' && o.t % 30 === 0;
  for (const e of ex) {
    if (o.mood === 'dead') {
      dot(px, e, ey, eye), dot(px, e + 2, ey, eye), dot(px, e + 1, ey + 1, eye), dot(px, e, ey + 2, eye), dot(px, e + 2, ey + 2, eye);
    } else if (o.mood === 'happy') {
      dot(px, e, ey + 1, eye), dot(px, e + 1, ey, eye), dot(px, e + 2, ey + 1, eye), dot(px, e, ey + 2, eye), dot(px, e + 2, ey + 2, eye);
    } else if (blink) {
      rect(px, e, ey + 2, 3, 1, eye);
    } else if (o.mood === 'worried') {
      // half-closed, nervous eyes
      rect(px, e, ey + 1, 3, 2, eye);
      dot(px, e + 1, ey + 1, '#FFF2C8');
    } else {
      rect(px, e, ey, 3, 3, eye);
      dot(px, e, ey, '#D8FFFB');
    }
  }
  // mouth
  const my = y + 7;
  const mc = o.mood === 'dead' ? C.metalD : eye;
  if (o.mood === 'happy') {
    rect(px, x + 6, my, 4, 1, mc);
    dot(px, x + 5, my - 1, mc);
    dot(px, x + 10, my - 1, mc);
  } else if (o.mood === 'worried') {
    rect(px, x + 7, my, 2, 1, mc);
  } else {
    rect(px, x + 6, my, 4, 1, mc);
  }
  if (o.mood === 'worried' && o.t % 8 < 6) {
    // sweat drop
    const sy = y + 1 + ((o.t >> 1) % 3);
    dot(px, x + 15, sy, '#6FC3FF');
    dot(px, x + 15, sy + 1, '#BFE6FF');
  }
}

function drawTorso(px: Px, dx: number, dy: number, o: DrawOpts, lowLives: boolean) {
  const x = 10 + dx;
  const y = 17 + dy;
  if (!o.dim) rect(px, 15 + dx, 16 + dy, 4, 1, C.metalDD); // neck
  box(px, x, y, 14, 9, tone(C.body, o.dim), tone(C.bodyL, o.dim), tone(C.bodyD, o.dim));
  rect(px, x + 2, y + 2, 10, 5, C.K);
  rect(px, x + 3, y + 3, 8, 3, C.panel);
  if (o.dim) return;
  const leds = ['#FF5C57', '#FFE066', '#5FD97A', '#6C9BFF'];
  for (let i = 0; i < 3; i++) dot(px, x + 4 + i * 3, y + 3, (o.t + i) % 4 < 2 ? leds[(i + (o.t >> 2)) % 4]! : '#2C3A34');
  const core = o.mood === 'dead' ? C.metalDD : lowLives || o.mood === 'worried' ? (o.t % 4 < 2 ? '#FF5C57' : '#8A2A30') : o.t % 8 < 4 ? '#5EE0D6' : '#2E9C94';
  rect(px, x + 5, y + 4, 4, 2, core);
}

function drawArm(px: Px, side: 'L' | 'R', dx: number, dy: number, o: DrawOpts, up: boolean) {
  const flip = (x: number, w = 1) => (side === 'L' ? x : ROBOT_PX_W - x - w);
  const limb = tone(C.limb, o.dim);
  const limbD = tone(C.limbD, o.dim);
  const claw = tone(C.claw, o.dim);
  // shoulder joint
  rect(px, flip(9, 1) + dx, 18 + dy, 1, 2, tone(C.metalDD, o.dim));
  if (up) {
    rect(px, flip(6, 3) + dx, 10 + dy, 3, 9, C.K);
    rect(px, flip(7, 1) + dx, 10 + dy, 1, 9, limb);
    rect(px, flip(side === 'L' ? 8 : 6, 1) + dx, 10 + dy, 1, 9, limbD);
    rect(px, flip(5, 5) + dx, 8 + dy, 5, 2, claw);
    dot(px, flip(7, 1) + dx, 8 + dy, undefined);
    return;
  }
  rect(px, flip(6, 3) + dx, 18 + dy, 3, 6, C.K);
  rect(px, flip(7, 1) + dx, 18 + dy, 1, 6, limb);
  rect(px, flip(side === 'L' ? 6 : 8, 1) + dx, 19 + dy, 1, 4, limbD);
  rect(px, flip(5, 5) + dx, 24 + dy, 5, 1, claw);
  rect(px, flip(5, 1) + dx, 25 + dy, 1, 1, claw);
  rect(px, flip(9, 1) + dx, 25 + dy, 1, 1, claw);
}

function drawLeg(px: Px, side: 'L' | 'R', dx: number, dy: number, o: DrawOpts) {
  const x0 = side === 'L' ? 12 : 19;
  rect(px, x0 + dx, 26 + dy, 3, 4, C.K);
  rect(px, x0 + 1 + dx, 26 + dy, 1, 4, tone(C.limb, o.dim));
  const fx = side === 'L' ? 10 : 18;
  rect(px, fx + dx, 30 + dy, 6, 2, tone(C.claw, o.dim));
  rect(px, fx + dx, 30 + dy, 6, 1, tone(C.limbD, o.dim));
}

/** Parts after they hit the floor (bottom two pixel rows). */
function drawDebris(px: Px, part: Part, o: DrawOpts) {
  const d = (c: string) => shade(c, 0.3);
  switch (part) {
    case 'antenna':
      rect(px, 0, 29, 3, 3, C.K);
      rect(px, 0, 30, 2, 2, d('#FF6B7A'));
      rect(px, 3, 31, 2, 1, d(C.metalD));
      break;
    case 'armL':
      rect(px, 4, 31, 5, 1, d(C.limb));
      rect(px, 8, 30, 2, 2, d(C.claw));
      break;
    case 'armR':
      rect(px, 25, 31, 5, 1, d(C.limb));
      rect(px, 24, 30, 2, 2, d(C.claw));
      break;
    case 'legL':
      rect(px, 10, 31, 6, 1, d(C.limb));
      rect(px, 10, 29, 2, 2, d(C.claw));
      break;
    case 'legR':
      rect(px, 18, 31, 6, 1, d(C.limb));
      rect(px, 22, 29, 2, 2, d(C.claw));
      break;
    case 'torso':
      drawTorso(px, 0, 6, { ...o, dim: true }, false);
      break;
    case 'head':
      break;
  }
}

/** Where each upright part's lowest pixel sits, to know how far it falls. */
const PART_BOTTOM: Record<Part, number> = { antenna: 4, armL: 25, armR: 25, legL: 31, legR: 31, torso: 25, head: 15 };

export interface RobotState {
  lives: number;
  maxLives: number;
  mood: Mood;
  /** Animation tick. */
  t: number;
  /** 0..1 progress of the most recently lost part falling, or null when settled. */
  fall?: number | null;
}

export function robotPixels({ lives, maxLives, mood, t, fall }: RobotState): Px {
  const px = canvas();
  const lostN = Math.max(0, Math.min(PART_ORDER.length, maxLives - lives));
  const lost = PART_ORDER.slice(0, mood === 'dead' ? PART_ORDER.length : lostN);
  const has = (p: Part) => !lost.includes(p);
  const falling = fall != null && lostN > 0 && mood !== 'dead' ? PART_ORDER[lostN - 1]! : null;
  const o: DrawOpts = { mood, t };
  const low = lives <= 2;

  // Debris on the floor first, so upright parts draw over it.
  for (const p of lost) if (p !== falling) drawDebris(px, p, o);

  if (mood === 'dead') {
    // Head on top of the wreck, eyes crossed, smoke rising.
    drawHead(px, 0, 12, { mood: 'dead', t });
    for (let i = 0; i < 3; i++) {
      const sy = 10 - ((t + i * 3) % 9);
      const sx = 14 + i * 3 + ((t + i) % 3) - 1;
      if (sy >= 0) dot(px, sx, sy, mix(C.smoke, '#14110F', ((t + i * 3) % 9) / 10));
    }
    return px;
  }

  const hover = !has('legL') && !has('legR') && has('torso');
  const bob = hover ? (t % 6 < 3 ? 0 : 1) : 0;
  const headDrop = !has('torso') ? (falling === 'torso' ? Math.round(fall! * fall! * 12) : 12) : 0;
  const armsUp = mood === 'happy' && t % 6 < 3;

  if (has('legL')) drawLeg(px, 'L', 0, 0, o);
  if (has('legR')) drawLeg(px, 'R', 0, 0, o);
  if (hover) {
    // thruster flame instead of legs
    const f = t % 3;
    rect(px, 15, 26 + bob, 4, 1, C.metalDD);
    rect(px, 15, 27 + bob, 4, 1, C.flame1);
    rect(px, 16, 28 + bob, 2, 1 + f, C.flame2);
    if (f > 0) dot(px, 16 + (t % 2), 29 + bob + f, C.flame3);
  }
  if (has('torso')) drawTorso(px, 0, bob, o, low);
  if (has('armL')) drawArm(px, 'L', 0, bob, o, armsUp);
  if (has('armR')) drawArm(px, 'R', 0, bob, o, armsUp);
  if (has('head')) drawHead(px, 0, bob + headDrop, o);
  if (has('antenna') && has('head')) drawAntenna(px, 0, bob, o);

  if (falling) {
    // Gravity: accelerate down to the floor, drifting a little sideways.
    const dist = ROBOT_PX_H - 1 - PART_BOTTOM[falling];
    const dy = Math.round(fall! * fall! * dist);
    const drift = falling === 'armL' || falling === 'antenna' ? -Math.round(fall! * 3) : falling === 'armR' ? Math.round(fall! * 3) : 0;
    const fo = { ...o };
    if (falling === 'antenna') drawAntenna(px, drift, dy, fo);
    else if (falling === 'armL') drawArm(px, 'L', drift, dy, fo, false);
    else if (falling === 'armR') drawArm(px, 'R', drift, dy, fo, false);
    else if (falling === 'legL') drawLeg(px, 'L', 0, 0, { ...fo, dim: fall! > 0.5 });
    else if (falling === 'legR') drawLeg(px, 'R', 0, 0, { ...fo, dim: fall! > 0.5 });
    else if (falling === 'torso') drawTorso(px, 0, dy, fo, low);
    // sparks where it broke off
    if (fall! < 0.6) {
      const sparks = ['#FFE066', '#FFFFFF', '#FF9F43'];
      const at: Record<Part, [number, number]> = {
        antenna: [16, 5],
        armL: [9, 18],
        armR: [24, 18],
        legL: [13, 26],
        legR: [20, 26],
        torso: [16, 16],
        head: [16, 15],
      };
      const [sx, sy] = at[falling];
      for (let i = 0; i < 4; i++) dot(px, sx + ((i * 5 + t) % 5) - 2, sy + ((i * 3 + t) % 3) - 1, sparks[(i + t) % 3]!);
    }
  }

  if (mood === 'happy') {
    const glints = [
      [2, 4],
      [30, 6],
      [4, 14],
      [31, 15],
      [27, 1],
    ];
    glints.forEach(([gx, gy], i) => {
      if ((t + i * 2) % 5 < 3) dot(px, gx!, gy!, ['#FFE066', '#FF8FC8', '#5EE0D6', '#C792EA', '#FFFFFF'][i]!);
    });
  }
  return px;
}

/** Pixels → half-block terminal cells. `bg` fills empty pixels (optional). */
export function toCells(px: Px, bg?: string): Cell[][] {
  const rows: Cell[][] = [];
  for (let y = 0; y < px.length; y += 2) {
    const row: Cell[] = [];
    for (let x = 0; x < px[y]!.length; x++) {
      const t = px[y]![x] ?? bg;
      const b = px[y + 1]?.[x] ?? bg;
      if (!t && !b) row.push({ ch: ' ' });
      else if (t && !b) row.push({ ch: '▀', fg: t });
      else if (!t && b) row.push({ ch: '▄', fg: b });
      else if (t === b) row.push({ ch: '█', fg: t });
      else row.push({ ch: '▀', fg: t, bg: b });
    }
    rows.push(row);
  }
  return rows;
}
