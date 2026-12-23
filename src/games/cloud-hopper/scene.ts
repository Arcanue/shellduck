/**
 * Cloud Hopper scene: the physics state plus all the juice around it (particles, popups,
 * callouts, flash, shake, the easing sky). Driven by the component's game loop; no React here.
 */
import { DT, H, MEDALS, PILLAR_W, flap, milestoneCallout, newState, setView, skyStage, speedFor, step, type HopEvent, type Rng, type State } from './logic.js';
import { EMBER_RAMP, PIP, ramp, type RGB } from './palette.js';

/** Screen layout in cells and half-block pixels. */
export interface Layout {
  cols: number;
  rows: number;
  /** Columns of the world view (the rest is the side panel). */
  gameCols: number;
  panelW: number;
  skyRows: number;
  groundRows: number;
  /** Sky height in pixels (= H units). */
  pxH: number;
  /** Total pixel rows, sky + ground. */
  totalPx: number;
  /** Pixels per world unit. */
  scale: number;
  viewW: number;
}

export function layoutFor(cols: number, rows: number): Layout {
  const panelW = cols >= 112 && rows >= 22 ? 26 : 0;
  const gameCols = Math.max(20, cols - panelW);
  const groundRows = rows >= 26 ? 3 : 2;
  const skyRows = Math.max(6, rows - groundRows);
  const pxH = skyRows * 2;
  const scale = pxH / H;
  return { cols, rows, gameCols, panelW, skyRows, groundRows, pxH, totalPx: rows * 2, scale, viewW: gameCols / scale };
}

/** Cinder's drawn radius in pixels (the hitbox is smaller). */
export const pipRadius = (scale: number): number => Math.max(1.8, 4.8 * scale);

export interface Particle {
  /** Pixel coordinates. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  kind: 'ember' | 'feather' | 'dust' | 'glyph' | 'streak';
  color: RGB;
  ch?: string;
  grav: number;
  sway?: number;
}

export interface Popup {
  /** Cell coordinates. */
  x: number;
  y: number;
  text: string;
  color: RGB;
  life: number;
  max: number;
}

export interface Callout {
  text: string;
  sub?: string;
  color: RGB;
  to: RGB;
  life: number;
  max: number;
}

export interface Scene {
  s: State;
  acc: number;
  paused: boolean;
  /** Result card is up. */
  over: boolean;
  /** Seconds since the card came up. */
  overT: number;
  /** Eased sky stage (follows skyStage(score)). */
  skyK: number;
  particles: Particle[];
  popups: Popup[];
  callouts: Callout[];
  flash: number;
  shake: number;
  shakeAmp: number;
  /** Seconds since the score last changed. */
  bump: number;
  /** Personal best before this run. */
  best: number;
  newBest: boolean;
  bestCalled: boolean;
  emberAcc: number;
  /** Accumulator for wind streaks. */
  windAcc: number;
  scale: number;
  /** Frames drawn (housekeeping). */
  frames: number;
}

/** Sparkle glyphs: all single-width in every terminal font. */
const SPARKS = ['✦', '•', '✻', '·', '✦', '•'];
const PARTY: RGB[] = [0xff5c57, 0xff9f43, 0xffe066, 0x5fd97a, 0x5ee0d6, 0x6c9bff, 0xc792ea, 0xff8fc8];

export function newScene(best: number, lay: Layout): Scene {
  const s = newState(lay.viewW);
  return {
    s,
    acc: 0,
    paused: false,
    over: false,
    overT: 0,
    skyK: 0,
    particles: [],
    popups: [],
    callouts: [],
    flash: 0,
    shake: 0,
    shakeAmp: 0,
    bump: 9,
    best,
    newBest: false,
    bestCalled: false,
    emberAcc: 0,
    windAcc: 0,
    scale: lay.scale,
    frames: 0,
  };
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** Cinder's center in pixels. */
export function pipPx(sc: Scene): { x: number; y: number } {
  return { x: sc.s.pipX * sc.scale, y: sc.s.y * sc.scale };
}

function burst(sc: Scene, n: number, make: (i: number) => Particle) {
  for (let i = 0; i < n; i++) sc.particles.push(make(i));
}

export function doFlap(sc: Scene): HopEvent[] {
  const ev = flap(sc.s);
  if (ev.length) {
    const p = pipPx(sc);
    const r = pipRadius(sc.scale);
    burst(sc, 3, () => ({
      x: p.x - r * 0.6 + rand(-1, 1),
      y: p.y + r * 0.6,
      vx: rand(-18, -6),
      vy: rand(8, 22),
      life: 0,
      max: rand(0.25, 0.45),
      kind: 'ember',
      color: 0xffc45a,
      grav: 10,
    }));
  }
  return ev;
}

function onEvents(sc: Scene, events: HopEvent[]) {
  const s = sc.s;
  for (const e of events) {
    if (e.type === 'score') {
      sc.bump = 0;
      const p = pipPx(sc);
      sc.popups.push({ x: Math.round(p.x) + 2, y: p.y / 2 - 2, text: '+1', color: 0xffe9a0, life: 0, max: 0.9 });
      const pil = s.pillars.find((q) => q.id === e.pillar);
      const gx = pil ? (pil.x + PILLAR_W / 2) * sc.scale : p.x;
      const gy = pil ? pil.gapY * sc.scale : p.y;
      burst(sc, 9, (i) => {
        const a = (i / 9) * Math.PI * 2 + rand(-0.3, 0.3);
        const v = rand(14, 30);
        return {
          x: gx,
          y: gy,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v * 1.4,
          life: 0,
          max: rand(0.45, 0.8),
          kind: 'glyph',
          ch: SPARKS[i % SPARKS.length]!,
          color: PARTY[(i + e.score) % PARTY.length]!,
          grav: 0,
        };
      });
      const call = milestoneCallout(e.score);
      const medal = MEDALS.find((m) => m.at === e.score);
      if (call) {
        sc.callouts.push({
          text: call,
          sub: medal ? `✦ ${medal.name.toUpperCase()} ✦` : undefined,
          color: [0xffe066, 0xff9a5c, 0x9fb4ff, 0xffb3c8][skyStage(e.score) % 4]!,
          to: 0xfff6e0,
          life: 0,
          max: 2.2,
        });
      } else if (medal) sc.callouts.push({ text: medal.name.toUpperCase(), color: 0xffc857, to: 0xfff6e0, life: 0, max: 2 });
      if (!sc.bestCalled && sc.best > 0 && e.score > sc.best) {
        sc.bestCalled = true;
        sc.callouts.push({ text: 'NEW BEST!', sub: 'keep flying!', color: 0xffc857, to: 0xff8fc8, life: 0, max: 2 });
        burst(sc, 18, (i) => ({
          x: rand(0, s.viewW * sc.scale),
          y: rand(-4, 4),
          vx: rand(-6, 6),
          vy: rand(10, 26),
          life: 0,
          max: rand(1.2, 2),
          kind: 'glyph',
          ch: SPARKS[i % 4]!,
          color: PARTY[i % PARTY.length]!,
          grav: 6,
        }));
      }
    } else if (e.type === 'crash') {
      sc.flash = 1;
      sc.shake = 0.42;
      sc.shakeAmp = e.cause === 'pillar' ? 2.4 : 1.8;
      const p = pipPx(sc);
      const feathers = [PIP.body, PIP.light, PIP.belly, PIP.wing, PIP.hilite];
      burst(sc, 12, (i) => ({
        x: p.x,
        y: p.y,
        vx: rand(-26, 26),
        vy: rand(-34, -6),
        life: 0,
        max: rand(1.1, 1.9),
        kind: 'feather',
        color: feathers[i % feathers.length]!,
        grav: 26,
        sway: rand(0, 6),
      }));
      burst(sc, 16, () => {
        const a = rand(0, Math.PI * 2);
        const v = rand(16, 48);
        return { x: p.x, y: p.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rand(0.4, 0.9), kind: 'ember', color: 0xffc45a, grav: 30 };
      });
      burst(sc, 6, (i) => {
        const a = (i / 6) * Math.PI * 2;
        return { x: p.x, y: p.y, vx: Math.cos(a) * 26, vy: Math.sin(a) * 34, life: 0, max: 0.5, kind: 'glyph', ch: i % 2 ? '✻' : '✦', color: i % 2 ? 0xffe066 : 0xff7a2e, grav: 0 };
      });
    } else if (e.type === 'landed') {
      const p = pipPx(sc);
      sc.shake = Math.max(sc.shake, 0.15);
      sc.shakeAmp = Math.max(sc.shakeAmp, 1);
      burst(sc, 8, (i) => ({
        x: p.x + rand(-2, 2),
        y: p.y + 2,
        vx: (i % 2 ? 1 : -1) * rand(6, 18),
        vy: rand(-10, -3),
        life: 0,
        max: rand(0.4, 0.7),
        kind: 'dust',
        color: 0xf0e6d8,
        grav: 8,
      }));
    }
  }
}

/** Advance the scene by a real-time delta. Returns the physics events (the caller records scores). */
export function tickScene(sc: Scene, dtMs: number, lay: Layout, rng: Rng): HopEvent[] {
  const dt = Math.min(0.05, dtMs / 1000);
  const s = sc.s;
  sc.scale = lay.scale;
  setView(s, lay.viewW);
  const events: HopEvent[] = [];
  if (sc.paused) return events;

  sc.acc += dt;
  let guard = 0;
  while (sc.acc >= DT && guard++ < 8) {
    sc.acc -= DT;
    const ev = step(s, rng);
    if (ev.length) {
      onEvents(sc, ev);
      events.push(...ev);
    }
  }

  // Sky eases toward the stage for the current score (≈ 1.7 s per phase change).
  const target = skyStage(s.score);
  if (sc.skyK < target) sc.skyK = Math.min(target, sc.skyK + dt * 0.6);

  // Ember trail behind Cinder while it is alive.
  if (s.phase !== 'dead') {
    sc.emberAcc += dt;
    const p = pipPx(sc);
    const r = pipRadius(sc.scale);
    const back = -(speedFor(s.score) * sc.scale);
    while (sc.emberAcc >= 0.045) {
      sc.emberAcc -= 0.045;
      const a = s.angle;
      sc.particles.push({
        x: p.x - Math.cos(a) * (r + 0.6) + rand(-0.4, 0.4),
        y: p.y - Math.sin(a) * (r + 0.6) + rand(-0.6, 0.6),
        vx: back * 0.7 + rand(-6, 6),
        vy: rand(-12, 6),
        life: 0,
        max: rand(0.3, 0.6),
        kind: 'ember',
        color: 0xffc45a,
        grav: -4,
      });
    }
  }

  // Wind streaks rush past while flying; more of them as the speed climbs.
  if (s.phase === 'play') {
    const speed = speedFor(s.score);
    sc.windAcc += dt * (2 + (speed - 32) * 0.35);
    while (sc.windAcc >= 1) {
      sc.windAcc -= 1;
      sc.particles.push({
        x: lay.gameCols + rand(0, 8),
        y: rand(2, lay.pxH * 0.92),
        vx: -speed * sc.scale * rand(2.2, 3.2),
        vy: 0,
        life: 0,
        max: rand(0.5, 0.9),
        kind: 'streak',
        color: 0xffffff,
        grav: 0,
      });
    }
  }

  for (const q of sc.particles) {
    q.life += dt;
    q.vy += q.grav * dt;
    if (q.kind === 'feather') {
      q.vx *= 1 - dt * 1.8;
      q.vy = Math.min(q.vy, 9);
      q.x += (q.vx + Math.sin((q.life + (q.sway ?? 0)) * 7) * 9) * dt;
    } else q.x += q.vx * dt;
    q.y += q.vy * dt;
    if (q.kind === 'ember') q.color = ramp(EMBER_RAMP, q.life / q.max);
  }
  sc.particles = sc.particles.filter((q) => q.life < q.max && q.y < lay.totalPx + 4);
  if (sc.particles.length > 400) sc.particles.splice(0, sc.particles.length - 400);

  for (const p of sc.popups) {
    p.life += dt;
    p.y -= dt * 3.2;
  }
  sc.popups = sc.popups.filter((p) => p.life < p.max);
  const c = sc.callouts[0];
  if (c) {
    c.life += dt;
    if (c.life >= c.max) sc.callouts.shift();
  }

  sc.flash = Math.max(0, sc.flash - dt * 3.2);
  sc.shake = Math.max(0, sc.shake - dt);
  sc.bump += dt;

  if (s.phase === 'dead' && s.grounded && s.deadT > 0.85) {
    if (!sc.over) sc.overT = 0;
    sc.over = true;
  }
  if (sc.over) sc.overT += dt;
  return events;
}
