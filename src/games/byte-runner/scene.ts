/**
 * Byte Runner scene: game flow (title, intro, play, death, portal, results), effects, camera,
 * and composing each frame's cell buffer. No React; the component only feeds input and time.
 *
 * No I/O and no global randomness: the effects draw from the `rand` the caller passes to `newSim`,
 * and the record comes in as `best` and goes out through `record` (index.tsx wires both to the
 * legacy score file). The engine port (engine.ts) does not use this file at all.
 */
import type { Cell } from '../../ui/Grid.js';
import { miniLines } from '../../ui/BlockFont.js';
import { colors, mix } from '../../ui/theme.js';
import { bigLines, bigWidth } from './font.js';
import { LEVELS } from './levels.js';
import { createGame, HERO_H, HERO_W, isOneWay, isSolid, levelBonus, respawn, step, tileAt, type Game, type GameEvent } from './logic.js';
import {
  big,
  BIT,
  bitIcon,
  lifeIcon,
  centered,
  CHIP,
  dim,
  light,
  vignette,
  drawBackground,
  drawHero,
  drawParticles,
  drawPopups,
  drawWorld,
  fill,
  flash,
  hash,
  HERO,
  keycaps,
  newBuffer,
  panel,
  put,
  text,
  type Cam,
  type Particle,
  type Popup,
  type Pose,
  skyRows,
  walker2,
} from './render.js';

export type Phase = 'title' | 'intro' | 'play' | 'dying' | 'portal' | 'clear' | 'over' | 'victory';

export interface Sim {
  g: Game;
  phase: Phase;
  phaseT: number;
  paused: boolean;
  frame: number;
  clock: number;
  camX: number;
  camY: number;
  look: number;
  shake: number;
  particles: Particle[];
  popups: Popup[];
  flash: number;
  flashColor: string;
  /** World view in tiles (the camera works in tiles). */
  viewW: number;
  viewH: number;
  /** Columns per tile (1 or 2) and the screen size in cells. */
  sc: number;
  cols: number;
  rows: number;
  /** Rows taken by the HUD at the top of the screen (1 compact, 4 roomy). */
  hudRows: number;
  /** Seconds since the last bit was collected, and the current streak of quick pickups. */
  bitT: number;
  bitStreak: number;
  best: number;
  newBest: boolean;
  levelBits0: number;
  bonus: { clear: number; time: number; secs: number } | null;
  runDist: number;
  portalFrom: { x: number; y: number };
  /** Uniform [0, 1) draws for the effects (particles, confetti). */
  rand: () => number;
  /** Stores a finished run's score; true when it is a new record. */
  record: (score: number) => boolean;
}

/** What `newSim` needs from outside: the record so far, where to store a new one, and randomness. */
export interface SimDeps {
  readonly best: number;
  readonly record: (score: number) => boolean;
  readonly rand: () => number;
}

export const fmt = (n: number) => n.toLocaleString('en-US');
export const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const RAINBOW = ['#FF6B6B', '#F2D45C', '#7CFFB2', '#5FC4C4', '#5B8DEF', '#C48DE0', '#F28FB4'];

export function newSim(deps: SimDeps): Sim {
  return {
    g: createGame(0),
    phase: 'title',
    phaseT: 0,
    paused: false,
    frame: 0,
    clock: 0,
    camX: 0,
    camY: 0,
    look: 0,
    shake: 0,
    particles: [],
    popups: [],
    flash: 0,
    flashColor: '#FFFFFF',
    viewW: 70,
    viewH: 19,
    sc: 1,
    cols: 70,
    rows: 20,
    hudRows: 1,
    bitT: 9,
    bitStreak: 0,
    best: deps.best,
    newBest: false,
    levelBits0: 0,
    bonus: null,
    runDist: 0,
    portalFrom: { x: 0, y: 0 },
    rand: deps.rand,
    record: deps.record,
  };
}

// ---------------------------------------------------------------- effects

function burst(
  s: Sim,
  x: number,
  y: number,
  n: number,
  chars: string,
  palette: string[],
  speed: number,
  grav: number,
  life: number,
  up = 0,
): void {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + s.rand() * 0.6;
    const v = speed * (0.5 + s.rand() * 0.7);
    s.particles.push({
      x,
      y,
      vx: Math.cos(a) * v * 1.8,
      vy: Math.sin(a) * v - up,
      life: life * (0.7 + s.rand() * 0.5),
      max: life,
      ch: chars[Math.floor(s.rand() * chars.length)]!,
      fg: palette[Math.floor(s.rand() * palette.length)]!,
      grav,
    });
  }
  if (s.particles.length > 260) s.particles.splice(0, s.particles.length - 260);
}

function popup(s: Sim, x: number, y: number, text: string, fg: string, life = 0.9, bg?: string): void {
  s.popups.push({ x, y, text, fg, life, max: life, bg });
}

function onEvent(s: Sim, e: GameEvent): void {
  const th = s.g.world.def.theme;
  // Pit deaths happen below the screen: show the effect at the bottom edge instead.
  if (e.type === 'die' && e.cause === 'pit') e = { ...e, y: Math.min(e.y, s.camY + s.viewH - 2) };
  switch (e.type) {
    case 'jump':
      burst(s, e.x, e.y - 0.3, 4, '·.', ['#AFC4E8', '#7F8FB0'], 3, 0, 0.3);
      break;
    case 'double':
      burst(s, e.x, e.y - 0.2, 8, '·•', [HERO.eye, '#FFFFFF'], 4, 0, 0.35);
      break;
    case 'land':
      for (const d of [-1, 1]) s.particles.push({ x: e.x + d, y: e.y - 0.4, vx: d * 6, vy: 0, life: 0.25, max: 0.25, ch: '·', fg: '#AFC4E8', grav: 0 });
      break;
    case 'spring':
      burst(s, e.x, e.y, 6, '·*', ['#F2D45C', '#FFF3B0'], 4, 10, 0.4);
      break;
    case 'stomp': {
      burst(s, e.x, e.y, 14, '✦*·•▪', ['#FFA94D', '#FFD3A8', '#FFFFFF', '#FF5D5D'], 7, 14, 0.6, 3);
      const chain = s.g.chain > 1 ? ` x${s.g.chain}` : '';
      popup(s, e.x, e.y - 3, `+${e.points}${chain}`, s.g.chain > 1 ? '#3A2A00' : '#1A1410', 1.0, s.g.chain > 1 ? CHIP : '#FFFFFF');
      s.shake = 0.08;
      s.flash = 0.12;
      s.flashColor = '#FFA94D';
      break;
    }
    case 'bit':
      s.bitStreak = s.bitT < 0.6 ? s.bitStreak + 1 : 1;
      s.bitT = 0;
      burst(s, e.x + 0.5, e.y + 0.5, 5, '+·✦', [BIT, '#D8FFE8', '#FFFFFF'], 3.5, 0, 0.35);
      if (s.bitStreak > 0 && s.bitStreak % 5 === 0) popup(s, e.x + 0.5, e.y - 1, `${s.bitStreak} bits!`, BIT, 0.8);
      break;
    case 'chip':
      burst(s, e.x + 0.5, e.y + 0.5, 14, '✦*·+', ['#F2D45C', '#FFF3B0', '#FFFFFF'], 6, 4, 0.8);
      popup(s, e.x + 0.5, e.y - 1, '1UP! +500', '#3A2A00', 1.4, CHIP);
      s.flash = 0.25;
      s.flashColor = '#F2D45C';
      break;
    case 'checkpoint':
      burst(s, e.x + 0.5, e.y, 10, '✦·+', [th.accent, th.accent2, '#FFFFFF'], 4, -3, 0.7);
      popup(s, e.x + 0.5, e.y - 2, 'CHECKPOINT', '#10131C', 1.3, th.accent2);
      break;
    case 'die': {
      burst(s, e.x, e.y, 18, '█▓▒░▪·', [HERO.head, HERO.body, HERO.eye, '#FF5D5D'], 9, 22, 1.1, 8);
      s.flash = 0.75;
      s.flashColor = e.cause === 'firewall' ? '#FF7A1A' : '#FF2D4A';
      s.shake = 0.3;
      const msg = { spike: 'GLITCHED', firewall: 'BLOCKED', bug: 'BUGGED OUT', pit: 'SEGFAULT' }[e.cause];
      popup(s, e.x, e.y - 2, msg, '#FFFFFF', 1.3, '#C4283F');
      break;
    }
    case 'portal':
      s.flash = 0.35;
      s.flashColor = '#C48DE0';
      break;
  }
}

function updateFx(s: Sim, dt: number): void {
  for (const p of s.particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += p.grav * dt;
    p.life -= dt;
  }
  s.particles = s.particles.filter((p) => p.life > 0);
  for (const p of s.popups) {
    p.y -= 2.5 * dt;
    p.life -= dt;
  }
  s.popups = s.popups.filter((p) => p.life > 0);
  s.flash = Math.max(0, s.flash - dt * 2.2);
  s.bitT += dt;
  s.shake = Math.max(0, s.shake - dt);
}

/** One piece of rainbow confetti falling from the top of the view. */
function confetti(s: Sim): void {
  s.particles.push({
    x: s.camX + s.rand() * s.viewW,
    y: s.camY - 1,
    vx: (s.rand() - 0.5) * 3,
    vy: 4 + s.rand() * 4,
    life: 4,
    max: 4,
    ch: '▪▘▝·*'[Math.floor(s.rand() * 5)]!,
    fg: RAINBOW[Math.floor(s.rand() * RAINBOW.length)]!,
    grav: 1,
  });
}

// ---------------------------------------------------------------- camera

function updateCamera(s: Sim, dt: number, snap = false): void {
  const g = s.g;
  const p = g.player;
  const w = g.world;
  const lookTarget =
    Math.abs(p.vx) > 2 ? Math.sign(p.vx) * Math.min(14, s.viewW * 0.17) : p.facing * Math.min(6, s.viewW * 0.07);
  s.look = snap ? lookTarget : s.look + (lookTarget - s.look) * Math.min(1, dt * 2.2);
  let tx = p.x + 1 + s.look - s.viewW / 2;
  tx = w.w <= s.viewW ? (w.w - s.viewW) / 2 : clamp(tx, 0, w.w - s.viewW);
  let ty: number;
  if (w.h <= s.viewH) ty = w.h - s.viewH;
  else ty = clamp(p.y + 1 - s.viewH * 0.55, 0, w.h - s.viewH);
  if (snap) {
    s.camX = tx;
    s.camY = ty;
  } else {
    s.camX += (tx - s.camX) * Math.min(1, dt * 7);
    s.camY += (ty - s.camY) * Math.min(1, dt * 5);
  }
}

// ---------------------------------------------------------------- flow

function startLevel(s: Sim, index: number, carry?: { score: number; lives: number; bits: number }): void {
  s.g = createGame(index, carry);
  s.levelBits0 = s.g.bits;
  s.phase = 'intro';
  s.phaseT = 0;
  s.bonus = null;
  s.particles = [];
  s.popups = [];
  s.look = 0;
  updateCamera(s, 0, true);
}

export function startGame(s: Sim): void {
  s.newBest = false;
  s.paused = false;
  startLevel(s, 0);
}

function finish(s: Sim, victory: boolean): void {
  const prev = s.best;
  const isBest = s.record(s.g.score);
  s.newBest = isBest && s.g.score > 0;
  s.best = Math.max(prev, s.g.score);
  s.phase = victory ? 'victory' : 'over';
  s.phaseT = 0;
}

export function advance(s: Sim): void {
  const g = s.g;
  const carry = { score: g.score, lives: g.lives, bits: g.bits };
  if (g.levelIndex + 1 >= LEVELS.length) finish(s, true);
  else startLevel(s, g.levelIndex + 1, carry);
}

export function tick(s: Sim, dt: number): void {
  s.frame++;
  s.clock += dt;
  s.phaseT += dt;
  const g = s.g;
  const drain = () => {
    for (const e of g.events) onEvent(s, e);
    g.events.length = 0;
  };
  switch (s.phase) {
    case 'title':
      break;
    case 'intro':
      updateCamera(s, dt);
      if (s.phaseT > 2.6) {
        s.phase = 'play';
        s.phaseT = 0;
      }
      break;
    case 'play': {
      step(g, dt);
      drain();
      const p = g.player;
      if (p.onGround) s.runDist += Math.abs(p.vx) * dt;
      if (g.status === 'dead') {
        s.phase = 'dying';
        s.phaseT = 0;
      } else if (g.status === 'portal') {
        s.phase = 'portal';
        s.phaseT = 0;
        s.portalFrom = { x: p.x, y: p.y };
      }
      updateCamera(s, dt);
      break;
    }
    case 'dying':
      step(g, dt);
      drain();
      if (s.phaseT > 1.4) {
        if (g.lives <= 0) finish(s, false);
        else {
          respawn(g);
          s.phase = 'play';
          s.phaseT = 0;
          burst(s, g.player.x + 1, g.player.y + 1, 10, '·+', [HERO.eye, '#FFFFFF'], 5, 0, 0.5);
        }
      }
      updateCamera(s, dt);
      break;
    case 'portal': {
      step(g, dt);
      drain();
      const o = g.world.portal;
      const k = clamp(s.phaseT / 0.7, 0, 1);
      const e = 1 - (1 - k) ** 3;
      g.player.x = s.portalFrom.x + (o.x + 1 - s.portalFrom.x) * e;
      g.player.y = s.portalFrom.y + (o.y - 2.5 - s.portalFrom.y) * e;
      if (s.frame % 2 === 0 && s.phaseT < 1.1) {
        const a = s.clock * 9;
        s.particles.push({
          x: o.x + 2 + Math.cos(a) * 4,
          y: o.y - 1.5 + Math.sin(a) * 2.5,
          vx: -Math.cos(a) * 7,
          vy: -Math.sin(a) * 4.4,
          life: 0.55,
          max: 0.55,
          ch: '·',
          fg: RAINBOW[s.frame % RAINBOW.length]!,
          grav: 0,
        });
      }
      if (s.phaseT > 1.6) {
        const b = levelBonus(g);
        s.bonus = { ...b, secs: Math.floor(g.t) };
        g.score += b.clear + b.time;
        s.phase = 'clear';
        s.phaseT = 0;
      }
      updateCamera(s, dt);
      break;
    }
    case 'clear':
      // Confetti rains down around the results card.
      if (s.frame % 2 === 0 && s.phaseT < 3) confetti(s);
      if (s.phaseT > 8) advance(s);
      break;
    case 'over':
    case 'victory':
      if ((s.newBest || s.phase === 'victory') && s.frame % 3 === 0 && s.phaseT < 6) confetti(s);
      break;
  }
  updateFx(s, dt);
}

// ---------------------------------------------------------------- layout

const TALLEST = Math.max(...LEVELS.map((l) => l.map.length));

/**
 * Size the view for `cols`×`rows` cells. Wide terminals draw each tile 2 columns wide (square-ish
 * pixels, a chunkier robot); tall ones get a roomy 4-row HUD with the score in big digits.
 */
export function layout(s: Sim, cols: number, rows: number): void {
  s.cols = Math.max(1, cols);
  s.rows = Math.max(1, rows);
  s.sc = cols >= 92 ? 2 : 1;
  s.hudRows = rows - 4 >= TALLEST ? 4 : 1;
  s.viewW = Math.max(1, Math.floor(cols / s.sc));
  // Very tall terminals get a letterboxed view: a sky taller than the levels is just empty space.
  s.viewH = Math.max(1, Math.min(rows - s.hudRows, TALLEST + 8));
}

// ---------------------------------------------------------------- drawing

function heroPose(s: Sim): { pose: Pose; visible: boolean } {
  const g = s.g;
  const p = g.player;
  if (s.phase === 'dying') return { pose: 'hidden', visible: false };
  if (s.phase === 'portal' || (s.phase === 'clear' && g.status === 'portal')) {
    const t = s.phaseT;
    if (s.phase === 'clear' || t > 1.05) return { pose: 'hidden', visible: false };
    if (t > 0.85) return { pose: 'dot', visible: true };
    if (t > 0.6) return { pose: 'tiny', visible: true };
    return { pose: 'rise', visible: true };
  }
  if (s.phase === 'over' || s.phase === 'victory') return { pose: 'hidden', visible: false };
  const blink = g.invuln > 0 && s.frame % 4 < 2;
  let pose: Pose = 'stand';
  if (p.squash > 0) pose = 'squash';
  else if (!p.onGround) pose = p.vy < 0 ? 'rise' : 'fall';
  else if (Math.abs(p.vx) > 1) pose = 'run';
  return { pose, visible: !blink };
}

export function buildFrame(s: Sim): Cell[][] {
  const W = s.cols;
  if (s.phase === 'title') {
    const buf = newBuffer(W, s.rows);
    drawTitle(buf, s);
    return buf;
  }
  const H = s.viewH;
  const buf = newBuffer(W, H);
  const g = s.g;
  const p = g.player;
  const th = g.world.def.theme;
  const sc = s.sc;
  // Lock the integer camera to the hero so the sprite never jitters against the scrolling world.
  const psx = Math.round((p.x - s.camX) * sc);
  const psy = Math.round(p.y - s.camY);
  const shake = s.shake > 0 ? (s.frame % 2 ? 1 : -1) : 0;
  const cam: Cam = { x: Math.round(p.x * sc) - psx + shake, y: Math.round(p.y) - psy, sc };
  const { pose, visible } = heroPose(s);
  drawWorld(buf, g, cam, s.frame);
  drawParticles(buf, s.particles, cam);
  if (visible || s.phase === 'dying') heroFx(buf, s, cam, psx - shake, psy);
  if (visible) {
    // Afterimage when sprinting.
    if (sc > 1 && pose === 'run' && Math.abs(p.vx) > 9) {
      const bx = psx - shake - (p.facing > 0 ? 1 : -4);
      for (const [dx, a] of [
        [0, 0.28],
        [-p.facing, 0.14],
      ] as const)
        put(buf, bx + dx, psy + 1, { ch: '▀', fg: mix(buf[psy + 1]?.[bx + dx]?.bg ?? th.skyTop, HERO.body, a), bg: buf[psy + 1]?.[bx + dx]?.bg });
    }
    drawHero(buf, psx - shake, psy, pose, p.facing, Math.floor(s.runDist * (sc > 1 ? 0.9 : 0.8)), sc, s.frame);
  }
  drawPopups(buf, s.popups, cam);
  vignette(buf);

  const cardBg = mix(colors.bg, th.skyTop, 0.5);
  if (s.phase === 'intro' && !s.paused) {
    dim(buf, 0.3 * clamp(Math.min(s.phaseT / 0.3, (2.6 - s.phaseT) / 0.3), 0, 1));
    drawIntro(buf, s, cardBg);
  } else if (s.phase === 'clear') {
    dim(buf, 0.45 * clamp(s.phaseT / 0.4, 0, 1));
    drawClear(buf, s, cardBg);
  }
  if (s.paused) {
    dim(buf, 0.5);
    drawPause(buf, s, cardBg);
  }
  flash(buf, s.flashColor, s.flash * 0.6);
  const hud = newBuffer(W, s.hudRows);
  drawHud(hud, s);
  return [...hud, ...buf];
}

/**
 * The robot's light: a cool pool of light around it (warmer and red while it breaks apart), and a
 * contact shadow on the ground below it while airborne that tightens as it comes down.
 */
function heroFx(buf: Cell[][], s: Sim, cam: Cam, sx: number, sy: number): void {
  const g = s.g;
  const p = g.player;
  const sc = cam.sc;
  if (s.phase === 'dying') {
    const k = clamp(1 - s.phaseT / 0.9, 0, 1);
    light(buf, sx + sc, sy + 1, '#FF4D5A', 9 * sc, 5, 0.35 * k);
    return;
  }
  light(buf, sx + (HERO_W * sc) / 2 - 0.5, sy + 0.5, HERO.eye, 6 * sc, 3.6, g.invuln > 0 ? 0.06 : 0.1);
  if (p.onGround || s.phase !== 'play') return;
  const w = g.world;
  const x0 = Math.floor(p.x);
  const y0 = Math.ceil(p.y + HERO_H);
  for (let d = 0; d < 9; d++) {
    const wy = y0 + d;
    if (wy >= w.h) return;
    let hit = false;
    for (let i = 0; i < HERO_W + 1; i++) {
      const t = tileAt(w, x0 + i, wy);
      if (isSolid(t) || isOneWay(t)) hit = true;
    }
    if (!hit) continue;
    const row = buf[wy - cam.y];
    if (!row) return;
    const a = 0.7 - d * 0.06;
    const from = Math.round(p.x * sc) - cam.x + (d > 3 ? 1 : 0);
    const to = Math.round((p.x + HERO_W) * sc) - cam.x - (d > 3 ? 1 : 0);
    for (let x = from; x < to; x++) {
      const c = row[x];
      if (c && (isSolid(tileAt(w, Math.floor((x + cam.x) / sc), wy)) || isOneWay(tileAt(w, Math.floor((x + cam.x) / sc), wy))))
        row[x] = { ...c, fg: c.fg ? mix(c.fg, '#000000', a) : c.fg, bg: c.bg ? mix(c.bg, '#000000', a * 0.6) : c.bg };
    }
    return;
  }
}

// ---------------------------------------------------------------- HUD

function progress(g: Game, x = g.player.x): number {
  const st = g.world.start.x;
  const end = g.world.portal.x;
  return end > st ? clamp((x - st) / (end - st), 0, 1) : 0;
}

/** Progress to the deploy portal: a gradient track with checkpoint ticks, the robot and the portal. */
function drawTrack(buf: Cell[][], x: number, y: number, w: number, s: Sim, bg: string): void {
  if (w < 4) return;
  const g = s.g;
  const th = g.world.def.theme;
  const n = w - 2;
  const pos = Math.round(progress(g) * (n - 1));
  for (let i = 0; i < n; i++) {
    const done = i <= pos;
    put(buf, x + i, y, { ch: done ? '━' : '─', fg: done ? mix(th.accent, th.accent2, n > 1 ? i / (n - 1) : 0) : mix(colors.faint, bg, 0.2), bg });
  }
  for (const cp of g.world.checkpoints) {
    const i = Math.round(progress(g, cp.x) * (n - 1));
    put(buf, x + i, y, { ch: '╋', fg: cp.active ? th.accent2 : colors.dim, bg, bold: cp.active });
  }
  put(buf, x + pos, y, { ch: '◆', fg: colors.cream, bg, bold: true });
  const hue = ['#C48DE0', th.accent, '#5FC4C4', th.accent2];
  put(buf, x + n + 1, y, { ch: '◎', fg: hue[Math.floor(s.frame / 4) % hue.length]!, bg, bold: true });
}

function drawHud(buf: Cell[][], s: Sim): void {
  const g = s.g;
  const th = g.world.def.theme;
  const W = buf[0]!.length;
  const bg = mix(colors.surface, th.skyTop, 0.4);
  fill(buf, 0, 0, W, buf.length, bg);
  const lvBits = g.bits - s.levelBits0;
  const total = g.world.totalBits;
  const best = Math.max(s.best, g.score);
  const underPar = g.t <= g.world.def.par;
  const lives = Math.max(0, g.lives);
  const chipText = ` ${g.levelIndex + 1}/${LEVELS.length} `;
  /** Lives as robot heads; returns the width used. */
  const drawLives = (x: number, y: number): number => {
    const n = Math.min(lives, 5);
    for (let i = 0; i < n; i++) lifeIcon(buf, x + i * 3, y, bg);
    if (lives > 5) text(buf, x + n * 3, y, `+${lives - 5}`, colors.cream, bg, true);
    if (lives === 0) text(buf, x, y, 'none', colors.danger, bg, true);
    return Math.max(4, n * 3 + (lives > 5 ? 2 : 0));
  };

  if (buf.length < 4) {
    // Compact: one row.
    let x = 1;
    text(buf, x, 0, chipText, '#10131C', th.accent, true);
    x += chipText.length + 1;
    if (W >= 84) {
      text(buf, x, 0, g.world.def.name, colors.cream, bg, true);
      x += g.world.def.name.length + 2;
    }
    x += drawLives(x, 0) + 1;
    bitIcon(buf, x, 0, bg);
    text(buf, x + 3, 0, `${lvBits}/${total}`, colors.cream, bg, true);
    x += 4 + `${lvBits}/${total}`.length + 1;
    const right = `${fmt(g.score)}`;
    const clk = clock(g.t);
    const rw = 6 + right.length + 2 + clk.length + 1;
    text(buf, W - rw, 0, 'SCORE ', colors.dim, bg);
    text(buf, W - rw + 6, 0, right, colors.cream, bg, true);
    text(buf, W - clk.length - 1, 0, clk, underPar ? colors.success : colors.soft, bg, true);
    drawTrack(buf, x, 0, W - rw - x - 1, s, bg);
    return;
  }

  // Roomy: big score digits, level + progress in the middle, lives / bits / time on the right.
  const digits = miniLines(String(g.score));
  const dw = digits[0]!.length;
  digits.forEach((line, r) =>
    [...line].forEach((ch, i) => {
      if (ch !== ' ') put(buf, 2 + i, r, { ch, fg: mix(colors.cream, th.accent, dw > 1 ? (i / (dw - 1)) * 0.6 : 0), bg });
    }),
  );
  let x = 2 + dw + 2;
  text(buf, x, 0, 'SCORE', colors.dim, bg, true);
  text(buf, x, 2, 'BEST ', colors.dim, bg);
  text(buf, x + 5, 2, fmt(best), s.newBest || (g.score >= best && g.score > 0) ? colors.gold : colors.soft, bg, true);
  x = Math.max(x + 6, x + 5 + fmt(best).length) + 2;
  for (let r = 0; r < 3; r++) put(buf, x, r, { ch: '│', fg: mix(colors.faint, bg, 0.3), bg });
  x += 2;
  const rightW = 22;
  const midW = W - x - rightW - 3;
  text(buf, x, 0, chipText, '#10131C', th.accent, true);
  text(buf, x + chipText.length + 1, 0, g.world.def.name, colors.cream, bg, true);
  drawTrack(buf, x, 1, midW, s, bg);
  let status = g.world.def.tip;
  let statusC: string = colors.soft;
  if (g.chain > 1) {
    status = `STOMP CHAIN x${g.chain}  ·  next +${100 * Math.min(8, 2 ** g.chain)}`;
    statusC = colors.gold;
  } else if (s.phase === 'dying') {
    status = lives > 0 ? 'rebooting from checkpoint…' : 'out of lives';
    statusC = colors.danger;
  } else if (s.bitStreak >= 3 && s.bitT < 0.8) {
    status = `bit streak ${s.bitStreak}`;
    statusC = BIT;
  }
  text(buf, x, 2, status.slice(0, Math.max(0, midW)), statusC, bg, g.chain > 1);
  const rx = W - rightW;
  for (let r = 0; r < 3; r++) put(buf, rx - 2, r, { ch: '│', fg: mix(colors.faint, bg, 0.3), bg });
  text(buf, rx, 0, 'LIVES ', colors.dim, bg);
  drawLives(rx + 6, 0);
  text(buf, rx, 1, 'BITS  ', colors.dim, bg);
  bitIcon(buf, rx + 6, 1, bg);
  text(buf, rx + 9, 1, `${lvBits}`, lvBits === total ? colors.gold : colors.cream, bg, true);
  text(buf, rx + 9 + String(lvBits).length, 1, `/${total}`, colors.dim, bg);
  text(buf, rx, 2, 'TIME  ', colors.dim, bg);
  text(buf, rx + 6, 2, clock(g.t), underPar ? colors.success : colors.soft, bg, true);
  text(buf, rx + 6 + clock(g.t).length, 2, ` / ${clock(g.world.def.par)}`, colors.dim, bg);
  // A thin glowing edge between the HUD and the world.
  const edge = mix(th.accent, bg, 0.55);
  for (let i = 0; i < W; i++) put(buf, i, 3, { ch: '▀', fg: edge, bg: th.skyTop });
}

// ---------------------------------------------------------------- cards

function drawIntro(buf: Cell[][], s: Sim, bg: string): void {
  const W = buf[0]!.length;
  const H = buf.length;
  const def = s.g.world.def;
  const th = def.theme;
  const n = s.g.levelIndex + 1;
  const label = `LEVEL ${n}`;
  const name = def.name;
  const useBig = H >= 15;
  const w = Math.min(W - 2, Math.max(bigWidth(label) + 14, def.tip.length + 8, 40));
  const h = useBig ? 13 : 7;
  const slide = s.phaseT < 0.3 ? Math.round((1 - s.phaseT / 0.3) ** 2 * -(h + 2)) : 0;
  const fade = s.phaseT > 2.3 ? Math.round(((s.phaseT - 2.3) / 0.3) * (h + 2)) : 0;
  const y = Math.floor((H - h) / 2) + slide - fade;
  const x = Math.floor((W - w) / 2);
  panel(buf, x, y, w, h, th.accent, bg, `${n}/${LEVELS.length}`, th.accent2);
  let row = y + 1;
  if (useBig) {
    big(buf, row + 1, label, th.accent, th.accent2, (s.phaseT * 30) % 50, bg, mix(th.accent, bg, 0.75));
    row += 8;
  } else {
    centered(buf, row + 1, label, th.accent, bg, true);
    row += 2;
  }
  const shown = Math.floor(clamp((s.phaseT - 0.3) * 40, 0, name.length));
  const nx = Math.floor((W - name.length - 4) / 2);
  text(buf, nx, row, '◆ ', th.accent2, bg, true);
  text(buf, nx + 2, row, name.slice(0, shown), colors.cream, bg, true);
  text(buf, nx + 2 + name.length, row, ' ◆', th.accent2, bg, true);
  if (s.phaseT > 0.9) centered(buf, row + 1, def.tip, colors.soft, bg);
  const dots = LEVELS.map((_, i) => (i < n - 1 ? '■' : i === n - 1 ? '◆' : '□')).join(' ');
  centered(buf, row + 2, dots, th.accent2, bg);
}

function drawClear(buf: Cell[][], s: Sim, bg: string): void {
  const W = buf[0]!.length;
  const H = buf.length;
  const g = s.g;
  const th = g.world.def.theme;
  const b = s.bonus!;
  const useBig = H >= 18;
  const lvBits = g.bits - s.levelBits0;
  const allBits = lvBits >= g.world.totalBits;
  const count = clamp((s.phaseT - 1.0) / 0.8, 0, 1);
  const lines: [string, string, string][] = [
    ['bits', `${lvBits} / ${g.world.totalBits}${allBits ? '  ✦ ALL' : ''}`, allBits ? colors.gold : BIT],
    ['time', `${clock(b.secs)}   par ${clock(g.world.def.par)}`, b.time > 0 ? colors.success : colors.cream],
    ['deploy bonus', `+${fmt(b.clear)}`, th.accent2],
    ['time bonus', `+${fmt(Math.round(b.time * count))}`, colors.warning],
    ['score', fmt(g.score - b.time + Math.round(b.time * count)), colors.cream],
  ];
  const w = Math.min(W - 2, Math.max(bigWidth('DEPLOYED') + 10, 46));
  const h = (useBig ? 8 : 2) + lines.length + 4;
  const y = Math.floor((H - h) / 2);
  const x = Math.floor((W - w) / 2);
  panel(buf, x, y, w, h, th.accent, bg, `LEVEL ${g.levelIndex + 1} CLEAR`, th.accent2);
  let row = y + 1;
  if (useBig) {
    big(buf, row + 1, 'DEPLOYED', th.accent, th.accent2, (s.phaseT * 25) % 70, bg, mix(th.accent, bg, 0.75));
    row += 8;
  } else {
    centered(buf, row, '✦ DEPLOYED ✦', th.accent, bg, true);
    row += 2;
  }
  lines.forEach(([label, value, color], i) => {
    if (s.phaseT < 0.25 + i * 0.22) return;
    const last = i === lines.length - 1;
    text(buf, x + 5, row + i, last ? label.toUpperCase() : label, last ? colors.soft : colors.dim, bg, last);
    const dots = w - 10 - label.length - [...value].length - 2;
    if (dots > 0) text(buf, x + 6 + label.length, row + i, '·'.repeat(dots), mix(colors.faint, bg, 0.3), bg);
    text(buf, x + w - 5 - [...value].length, row + i, value, color, bg, true);
  });
  if (s.phaseT > 1.6) {
    const last = g.levelIndex + 1 >= LEVELS.length;
    if (s.frame % 30 < 24) keycaps(buf, row + lines.length + 1, [['space', last ? 'ship it' : 'next level']], bg);
  }
}

function drawPause(buf: Cell[][], s: Sim, bg: string): void {
  const W = buf[0]!.length;
  const H = buf.length;
  const th = s.g.world.def.theme;
  const tall = H >= 14;
  const w = Math.min(W - 2, bigWidth('PAUSED') + 14);
  const h = tall ? 12 : 5;
  const y = Math.floor((H - h) / 2);
  const x = Math.floor((W - w) / 2);
  panel(buf, x, y, w, h, th.accent, bg, undefined, th.accent2);
  if (tall) {
    big(buf, y + 2, 'PAUSED', th.accent, th.accent2, (s.clock * 12) % 60, bg, mix(th.accent, bg, 0.75));
    keycaps(buf, y + 9, [['p', 'resume'], ['q', 'menu']], bg);
  } else {
    centered(buf, y + 1, 'PAUSED', th.accent, bg, true);
    keycaps(buf, y + 3, [['p', 'resume'], ['q', 'menu']], bg);
  }
}

// ---------------------------------------------------------------- title

const SUN_TOP = '#FFE08A';
const SUN_MID = '#FF9A5C';
const SUN_BOT = '#E0458F';

/**
 * A big striped "core" sun low in the sky, drawn with half blocks (two pixels per cell, so the
 * disc is round) and only on open sky, so the skyline stands in front of it.
 */
function drawSun(buf: Cell[][], cx: number, cy: number, r: number, sky: string[], frame: number, alpha = 0.5): void {
  const H = buf.length;
  const px = (x: number, hy: number): string | null => {
    const d = (x - cx) ** 2 + (hy - cy) ** 2;
    if (d > r * r) return null;
    const t = clamp((hy - (cy - r)) / (2 * r), 0, 1);
    // Bands cut through the lower half, thicker toward the bottom, drifting slowly down.
    if (t > 0.5) {
      const k = (t - 0.5) * 2;
      const period = 7 - Math.floor(k * 3);
      const off = Math.floor(frame / 6);
      if ((hy + off) % period < 1 + Math.floor(k * 2.4)) return null;
    }
    return t < 0.55 ? mix(SUN_TOP, SUN_MID, t / 0.55) : mix(SUN_MID, SUN_BOT, (t - 0.55) / 0.45);
  };
  for (let y = Math.max(0, Math.floor((cy - r) / 2) - 2); y < Math.min(H, Math.ceil((cy + r) / 2) + 2); y++) {
    const row = buf[y]!;
    for (let x = Math.max(0, Math.floor(cx - r - 1)); x < Math.min(row.length, Math.ceil(cx + r + 1)); x++) {
      const c = row[x]!;
      if (c.bg !== sky[y]) continue;
      const a = px(x, y * 2);
      const b = px(x, y * 2 + 1);
      if (!a && !b) continue;
      // Drawn half see-through, so it glows in the sky rather than competing with the title.
      const sa = a ? mix(c.bg!, a, alpha) : c.bg!;
      const sb = b ? mix(c.bg!, b, alpha) : c.bg!;
      row[x] = sa === sb ? { ch: ' ', bg: sa } : { ch: '▀', fg: sa, bg: sb };
    }
  }
}

/** The title in chrome: bright top rows, a hot horizon line through the middle, deep lower rows. */
function chromeTitle(buf: Cell[][], y: number, s: string, shine: number): void {
  const lines = bigLines(s);
  const w = bigWidth(s);
  const x0 = Math.floor(((buf[0]?.length ?? 0) - w) / 2);
  const on = (r: number, c: number) => (lines[r]?.[c] ?? ' ') !== ' ';
  const shade = ['#EAF6FF', '#A9D0FF', '#FFFFFF', '#4F86E8', '#3A5FC4'];
  lines.forEach((line, r) =>
    [...line].forEach((ch, c) => {
      if (ch === ' ') return;
      if (!on(r + 1, c + 1)) put(buf, x0 + c + 1, y + r + 1, { ch: '█', fg: '#0B1430', bg: buf[y + r + 1]?.[x0 + c + 1]?.bg });
    }),
  );
  lines.forEach((line, r) =>
    [...line].forEach((ch, c) => {
      if (ch === ' ') return;
      const across = mix('#5B8DEF', '#5FE0C8', w > 1 ? c / (w - 1) : 0);
      let col = r === 2 ? mix(across, '#FFFFFF', 0.55) : mix(across, shade[r]!, r < 2 ? 0.55 : 0.5);
      const d = Math.abs(c - r * 2 - shine);
      if (d < 4) col = mix(col, '#FFFFFF', (4 - d) / 5);
      put(buf, x0 + c, y + r, { ch, fg: col, bg: buf[y + r]?.[x0 + c]?.bg, bold: true });
    }),
  );
}

/** One legend entry: a small sprite and its label. Returns the width used. */
function legendItem(buf: Cell[][], x: number, y: number, kind: string, label: string, bg: string, frame: number): number {
  let w = 2;
  switch (kind) {
    case 'bit':
      bitIcon(buf, x, y, bg);
      break;
    case 'chip':
      put(buf, x, y, { ch: '+', fg: '#3A2A00', bg: CHIP, bold: true });
      put(buf, x + 1, y, { ch: '1', fg: '#3A2A00', bg: CHIP, bold: true });
      break;
    case 'bug':
      walker2(buf, x, y, true, (frame >> 3) % 2);
      put(buf, x, y - 1, { ch: ' ', bg });
      w = 4;
      break;
    case 'spike':
      put(buf, x, y, { ch: '▲', fg: '#FF4D6A', bg: mix(bg, '#FF0040', 0.16) });
      put(buf, x + 1, y, { ch: '▲', fg: '#FF7A90', bg: mix(bg, '#FF0040', 0.16) });
      break;
    case 'fire': {
      const hot = frame % 6 < 3;
      put(buf, x, y, { ch: '▐', fg: hot ? '#FFD04A' : '#FF5A2E', bg: mix(bg, '#FF3000', 0.35) });
      put(buf, x + 1, y, { ch: '▌', fg: hot ? '#FF5A2E' : '#FFD04A', bg: mix(bg, '#FF3000', 0.35) });
      break;
    }
    case 'portal': {
      const hue = ['#C48DE0', '#59C46A', '#5FC4C4', '#C9F27B'];
      put(buf, x, y, { ch: '▐', fg: hue[(frame >> 2) % 4]!, bg: mix(bg, '#B07CFF', 0.2), bold: true });
      put(buf, x + 1, y, { ch: '▌', fg: hue[((frame >> 2) + 2) % 4]!, bg: mix(bg, '#B07CFF', 0.2), bold: true });
      break;
    }
  }
  text(buf, x + w + 1, y, label, colors.text, bg);
  return w + 1 + label.length;
}

function drawTitle(buf: Cell[][], s: Sim): void {
  const W = buf[0]!.length;
  const H = buf.length;
  const sc = s.sc;
  const th = LEVELS[0]!.theme;
  const scroll = Math.floor(s.clock * 9 * sc);
  drawBackground(buf, th, scroll, 0, s.frame, sc);
  const gy = H - 2;
  const roomy = gy >= 22;
  const content = roomy ? 19 : 11;
  const top = Math.max(0, Math.floor((gy - 2 - content) / 2));
  // A striped "core" sun hangs in the sky beside the title (when there is room for it).
  const side = Math.floor((W - bigWidth('BYTE RUNNER')) / 2);
  const r = Math.min(roomy ? 10 : 6, Math.floor((side - 3) / 2));
  if (r >= 5) drawSun(buf, W - side / 2, (top + 2) * 2 + 1, r, skyRows(th, H), s.frame, 0.9);
  // Ground strip.
  for (let x = 0; x < W; x++) {
    const wx = Math.floor((x + scroll) / sc);
    buf[gy]![x] = { ch: '▀', fg: th.ground.top, bg: mix(th.ground.bg, th.ground.top, sc > 1 ? 0.22 : 0) };
    const hs = hash(wx, 3);
    const via = hs % 13 === 0 && (x + scroll) % sc === 0;
    buf[gy + 1]![x] = { ch: via ? '◉' : wx % 9 === 0 && (x + scroll) % sc === 0 ? '┼' : '─', fg: via ? th.ground.via : th.ground.fg, bg: mix(th.ground.bg, '#000000', 0.1) };
  }
  // Bits streaming past, and the hero running and hopping over them.
  for (let k = 0; k < 7; k++) {
    const x = ((((k * 17 + 40) * sc - scroll) % (W + 20)) + W + 20) % (W + 20) - 10;
    const y = gy - 2 - (k % (roomy ? 3 : 2));
    if (x > 12 * sc) {
      if (sc > 1) bitIcon(buf, x, y, buf[y]?.[x]?.bg ?? th.skyTop);
      else put(buf, x, y, { ch: (Math.floor(s.frame / 9) + k) % 4 < 2 ? '1' : '0', fg: '#08301B', bg: BIT, bold: true });
    }
  }
  const hop = s.clock % 2.4 > 1.9 ? Math.round(Math.sin(((s.clock % 2.4) - 1.9) / 0.5 * Math.PI) * 3) : 0;
  const hx = 6 * sc;
  light(buf, hx + sc, gy - HERO_H - hop + 0.5, HERO.eye, 6 * sc, 3.5, 0.12);
  drawHero(buf, hx, gy - HERO_H - hop, hop > 0 ? 'rise' : 'run', 1, Math.floor(s.clock * 10), sc, s.frame);
  vignette(buf);

  chromeTitle(buf, top, 'BYTE RUNNER', (s.clock * 20) % 90);
  let row = top + 7;
  if (roomy) {
    centered(buf, row, ' a tiny robot · four circuit-board worlds · one deploy portal ', colors.cream, mix(th.skyTop, '#000000', 0.3));
    row += 2;
  }
  const cardBg = mix(colors.bg, th.skyTop, 0.5);
  const cw = Math.min(W - 2, 66);
  const cx = Math.floor((W - cw) / 2);
  const ch = roomy ? 8 : 4;
  panel(buf, cx, row - (roomy ? 0 : 1), cw, ch, '#5B8DEF', cardBg, 'HOW TO PLAY', '#5FE0C8');
  if (roomy) {
    keycaps(buf, row + 2, [['←→', 'run'], ['↑ space', 'jump · twice: double'], ['↓', 'drop']], cardBg);
    // Legend: what to grab and what to avoid.
    const items: [string, string][] = [
      ['bit', 'bits'],
      ['chip', '1UP'],
      ['bug', 'stomp'],
      ['spike', 'spikes'],
      ['fire', 'firewall'],
      ['portal', 'deploy'],
    ];
    const iw = items.reduce((a, [k, l]) => a + (k === 'bug' ? 4 : 2) + 1 + l.length, 0) + (items.length - 1) * 3;
    let x = cx + Math.max(2, Math.floor((cw - iw) / 2));
    for (let j = 1; j < cw - 1; j++) put(buf, cx + j, row + 4, { ch: '┄', fg: mix('#5B8DEF', cardBg, 0.6), bg: cardBg });
    for (const [k, l] of items) x += legendItem(buf, x, row + 5, k, l, cardBg, s.frame) + 3;
    row += ch + 1;
  } else {
    keycaps(buf, row, [['←→', 'run'], ['space', 'jump ×2'], ['↓', 'drop']], cardBg);
    centered(buf, row + 1, 'stomp bugs · grab bits · reach the portal', colors.soft, cardBg);
    row += ch;
  }
  // Prompt: a pulsing chip.
  const p = (Math.sin(s.clock * 5) + 1) / 2;
  const label = ' press SPACE to boot ';
  const lx = Math.floor((W - label.length - 4) / 2);
  text(buf, lx, row, '▶ ', mix('#5FE0C8', '#FFFFFF', p), undefined, true);
  text(buf, lx + 2, row, label, '#0B1430', mix('#5FE0C8', '#FFFFFF', p * 0.6), true);
  text(buf, lx + 2 + label.length, row, ' ◀', mix('#5FE0C8', '#FFFFFF', p), undefined, true);
  if (s.best > 0 && roomy) {
    const b = ` BEST ${fmt(s.best)} `;
    centered(buf, row + 2, b, '#3A2A00', colors.gold, true);
  }
}
