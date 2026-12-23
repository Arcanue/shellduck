/**
 * Cloud Hopper rules: fixed-timestep physics for Cinder the spark-bird and the crystal spires.
 *
 * Everything here is pure and screen-independent. The world is measured in "units": the sky is
 * always H = 100 units tall (top = 0, ground = 100) and the visible width `viewW` is however many
 * units fit on screen at the current scale. The renderer maps units to half-block pixels.
 */

export const H = 100;
/** Physics step in seconds (60 Hz; the screen draws at ~30 fps and runs two steps per frame). */
export const DT = 1 / 60;
export const GRAVITY = 255;
/** Upward speed set by a flap (units/s, negative = up). Apex ≈ 9.6 units after ~0.27 s. */
export const FLAP_V = -70;
export const MAX_FALL = 100;
/** Cinder's hitbox radius. Deliberately smaller than the drawn bird, so near misses feel fair. */
export const PIP_R = 3.2;
export const PILLAR_W = 12;
/** Each spire ends in a tapered crystal tip this tall; the tip's hitbox is narrower than the body. */
export const TIP_H = 4;
export const TIP_INSET = 2;
/** Horizontal distance between consecutive spires (left edge to left edge). */
export const SPACING = 60;
/** Keep gaps this far from the top and the ground. */
export const MARGIN_TOP = 10;
export const MARGIN_BOTTOM = 10;
/** Largest jump in gap height between two consecutive spires. */
export const MAX_GAP_SHIFT = 34;

export type Rng = () => number;
export type Phase = 'ready' | 'play' | 'dead';

export interface Pillar {
  id: number;
  /** Left edge, in units from the left of the screen. */
  x: number;
  /** Center of the gap. */
  gapY: number;
  /** Gap height. */
  gap: number;
  passed: boolean;
  /** Crystal tint variant (0..2). */
  hue: number;
  /** World time it appeared. */
  born: number;
  /** Spawned inside the view (the renderer grows it in rather than sliding it in). */
  rise: boolean;
  /** World time it was passed (for the flash), or -1. */
  passedAt: number;
}

export interface State {
  phase: Phase;
  /** World clock, seconds (keeps running in every phase, for animation). */
  t: number;
  /** Seconds since the first flap. */
  playT: number;
  y: number;
  vy: number;
  /** Nose angle in radians (+ = diving). */
  angle: number;
  viewW: number;
  pipX: number;
  pillars: Pillar[];
  nextId: number;
  score: number;
  /** Total distance scrolled, for parallax and the ground texture. */
  scroll: number;
  lastGapY: number;
  /** Seconds since the last flap. */
  flapAge: number;
  /** Lying on the ground after a crash. */
  grounded: boolean;
  deadT: number;
  cause?: 'pillar' | 'ground';
}

export type HopEvent =
  | { type: 'flap' }
  | { type: 'start' }
  | { type: 'score'; score: number; pillar: number }
  | { type: 'crash'; cause: 'pillar' | 'ground' }
  | { type: 'landed' }
  | { type: 'spawn'; pillar: number };

export const START_Y = H * 0.44;

/** Cinder's horizontal position for a given view width. */
export const pipXFor = (viewW: number): number => Math.max(26, Math.min(56, viewW * 0.3));

/** Scroll speed in units/s: ramps gently from 32 to 46. */
export const speedFor = (score: number): number => 32 + Math.min(14, score * 0.35);

/** How much wider the first gap is: gone by the fifth spire, so a first flight gets off the ground. */
const FIRST_GAP_EXTRA = 12;

/** Gap height: wide for the first spires, 36 from the fifth on, then shrinking gently to 28. */
export const gapFor = (score: number): number => Math.max(28, 36 - score * 0.2) + Math.max(0, FIRST_GAP_EXTRA - score * 3);

export function newState(viewW = 200): State {
  return {
    phase: 'ready',
    t: 0,
    playT: 0,
    y: START_Y,
    vy: 0,
    angle: 0,
    viewW,
    pipX: pipXFor(viewW),
    pillars: [],
    nextId: 1,
    score: 0,
    scroll: 0,
    lastGapY: H / 2,
    flapAge: 1,
    grounded: false,
    deadT: 0,
  };
}

/** Resize the visible world (keeps the run going). */
export function setView(s: State, viewW: number): void {
  s.viewW = viewW;
  s.pipX = pipXFor(viewW);
}

/** Where new spires appear: just off the right edge, but never absurdly far away on wide screens. */
export const spawnX = (s: State): number => Math.max(s.pipX + 70, Math.min(s.viewW + 2, s.pipX + 125));

/** A flap: starts the run from the Get Ready screen. Ignored once Cinder has crashed. */
export function flap(s: State): HopEvent[] {
  if (s.phase === 'dead') return [];
  const ev: HopEvent[] = [];
  if (s.phase === 'ready') {
    s.phase = 'play';
    s.playT = 0;
    ev.push({ type: 'start' });
  }
  s.vy = FLAP_V;
  s.flapAge = 0;
  ev.push({ type: 'flap' });
  return ev;
}

export function spawnPillar(s: State, rng: Rng, x = spawnX(s)): Pillar {
  const gap = gapFor(s.score);
  const lo = MARGIN_TOP + gap / 2;
  const hi = H - MARGIN_BOTTOM - gap / 2;
  const from = Math.max(lo, s.lastGapY - MAX_GAP_SHIFT);
  const to = Math.min(hi, s.lastGapY + MAX_GAP_SHIFT);
  const gapY = from + (to - from) * rng();
  const p: Pillar = {
    id: s.nextId++,
    x,
    gapY,
    gap,
    passed: false,
    hue: Math.floor(rng() * 3) % 3,
    born: s.t,
    rise: x < s.viewW,
    passedAt: -1,
  };
  s.lastGapY = gapY;
  s.pillars.push(p);
  return p;
}

/** Circle (Cinder) vs. axis-aligned rectangle. */
export function circleHitsRect(cx: number, cy: number, r: number, x0: number, y0: number, x1: number, y1: number): boolean {
  if (y1 <= y0 || x1 <= x0) return false;
  const nx = Math.max(x0, Math.min(cx, x1));
  const ny = Math.max(y0, Math.min(cy, y1));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}

/** Does Cinder at (x, y) touch this spire? The top spire reaches far above the screen. */
export function hitsPillar(x: number, y: number, p: Pillar, r = PIP_R): boolean {
  const top = p.gapY - p.gap / 2;
  const bottom = p.gapY + p.gap / 2;
  const x0 = p.x;
  const x1 = p.x + PILLAR_W;
  return (
    circleHitsRect(x, y, r, x0, -1000, x1, top - TIP_H) ||
    circleHitsRect(x, y, r, x0 + TIP_INSET, top - TIP_H, x1 - TIP_INSET, top) ||
    circleHitsRect(x, y, r, x0, bottom + TIP_H, x1, H + 1000) ||
    circleHitsRect(x, y, r, x0 + TIP_INSET, bottom, x1 - TIP_INSET, bottom + TIP_H)
  );
}

/** Autopilot used by tests and the demo: flap when Cinder sinks below a point just under the next gap's center. */
export function autopilotWantsFlap(s: State): boolean {
  const next = s.pillars.find((p) => p.x + PILLAR_W + PIP_R > s.pipX);
  const target = next ? next.gapY + next.gap * 0.18 : H / 2;
  return s.phase === 'play' && s.y > target && s.vy > 0;
}

/** The nose angle the bird eases toward: tilts up after a flap, dives when falling fast. */
export function targetTilt(vy: number): number {
  if (vy < 0) return Math.max(-0.45, (vy / -FLAP_V) * 0.45);
  return Math.min(1.25, (vy / MAX_FALL) * 1.5 - 0.1);
}

/** Advance one fixed step. Mutates `s` and returns what happened. */
export function step(s: State, rng: Rng, dt = DT): HopEvent[] {
  const ev: HopEvent[] = [];
  s.t += dt;
  s.flapAge += dt;

  if (s.phase === 'ready') {
    // Cinder hovers and bobs while the world drifts by.
    s.scroll += speedFor(0) * dt;
    s.y = START_Y + Math.sin(s.t * 3.2) * 2.2;
    s.vy = 0;
    s.angle = Math.sin(s.t * 3.2 + 1.2) * 0.08;
    return ev;
  }

  if (s.phase === 'dead') {
    s.deadT += dt;
    if (!s.grounded) {
      s.vy = Math.min(MAX_FALL * 1.3, s.vy + GRAVITY * dt);
      s.y += s.vy * dt;
      s.angle += 9 * dt;
      if (s.y + PIP_R * 0.7 >= H) {
        s.y = H - PIP_R * 0.7;
        s.vy = 0;
        s.grounded = true;
        s.angle = 1.75;
        ev.push({ type: 'landed' });
      }
    }
    return ev;
  }

  // ── play
  s.playT += dt;
  const speed = speedFor(s.score);
  s.scroll += speed * dt;
  s.vy = Math.min(MAX_FALL, s.vy + GRAVITY * dt);
  s.y += s.vy * dt;
  if (s.y < PIP_R) {
    // The sky has a soft ceiling: Cinder bumps it, no crash.
    s.y = PIP_R;
    s.vy = Math.max(0, s.vy);
  }
  const want = targetTilt(s.vy);
  s.angle += (want - s.angle) * Math.min(1, dt * (want < s.angle ? 18 : 7));

  for (const p of s.pillars) p.x -= speed * dt;
  s.pillars = s.pillars.filter((p) => p.x + PILLAR_W > -20);
  const last = s.pillars[s.pillars.length - 1];
  const sx = spawnX(s);
  if (!last) {
    // The first spire waits a moment so the player can find the rhythm.
    if (s.playT >= 0.6) ev.push({ type: 'spawn', pillar: spawnPillar(s, rng, sx).id });
  } else if (last.x <= sx - SPACING) {
    ev.push({ type: 'spawn', pillar: spawnPillar(s, rng, last.x + SPACING).id });
  }

  for (const p of s.pillars) {
    if (!p.passed && p.x + PILLAR_W / 2 < s.pipX) {
      p.passed = true;
      p.passedAt = s.t;
      s.score += 1;
      ev.push({ type: 'score', score: s.score, pillar: p.id });
    }
  }

  let cause: 'pillar' | 'ground' | undefined;
  if (s.y + PIP_R >= H) {
    cause = 'ground';
    s.y = H - PIP_R * 0.7;
  } else if (s.pillars.some((p) => hitsPillar(s.pipX, s.y, p))) cause = 'pillar';

  if (cause) {
    s.phase = 'dead';
    s.cause = cause;
    s.deadT = 0;
    s.grounded = cause === 'ground';
    // A little knock-back hop on a spire hit, then the tumble.
    s.vy = cause === 'pillar' ? -32 : 0;
    if (s.grounded) s.angle = 1.75;
    ev.push({ type: 'crash', cause });
    if (s.grounded) ev.push({ type: 'landed' });
  }
  return ev;
}

// ── progression ───────────────────────────────────────────────────────────────

export interface Medal {
  name: string;
  at: number;
  color: string;
  light: string;
  dark: string;
}

/** Medals, earned by score. Our own names: the further Cinder flies, the hotter it burns. */
export const MEDALS: Medal[] = [
  { name: 'Copper Feather', at: 10, color: '#D9844F', light: '#FFC39A', dark: '#8A4724' },
  { name: 'Silver Wing', at: 20, color: '#C9D3E0', light: '#FFFFFF', dark: '#7D8899' },
  { name: 'Golden Crest', at: 30, color: '#FFC23D', light: '#FFF0A8', dark: '#A8711A' },
  { name: 'Starfire', at: 50, color: '#9FF3FF', light: '#FFFFFF', dark: '#5A8FD8' },
];

export function medalFor(score: number): Medal | undefined {
  let m: Medal | undefined;
  for (const x of MEDALS) if (score >= x.at) m = x;
  return m;
}

export function nextMedal(score: number): Medal | undefined {
  return MEDALS.find((m) => score < m.at);
}

/** The sky turns every 10 points: day → sunset → night → dawn → day … */
export const SKY_NAMES = ['Bright Day', 'Sunset', 'Night Flight', 'Dawn'];
export const SKY_CALLOUTS = ['HIGH NOON!', 'SUNSET!', 'NIGHT FLIGHT!', 'DAWN!'];
export const SKY_STEP = 10;

/** Integer sky stage for a score (unbounded; take `% 4` for the phase). */
export const skyStage = (score: number): number => Math.floor(score / SKY_STEP);
export const skyPhase = (score: number): number => skyStage(score) % 4;

/** Callout text when the score reaches `score`, if it is a sky milestone. */
export function milestoneCallout(score: number): string | undefined {
  if (score <= 0 || score % SKY_STEP !== 0) return undefined;
  return SKY_CALLOUTS[skyPhase(score)];
}
