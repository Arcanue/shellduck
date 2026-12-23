/**
 * The control-scheme runtime: one per game session, on the input side. It watches the key and mouse
 * events the game's tracker resolved (`observe`), and once per fixed step (`update`, from the game's
 * `sample`) turns them into a `ControlFrame` under the active scheme. The frame goes into the game's
 * own input type, so replays and LAN peers see inputs, never terminal timing.
 *
 * Scheme state machines (contracts/game.ts ControlSchemeId):
 * - hold:   move = the directions active (tap impulse or held; exact on Tier A).
 * - latch:  tap d → latched = d; tap d again (or Stop) → none; tap e → e. Repeats never toggle.
 * - cruise: tap Up → speed + 1, tap Down → speed - 1 (clamped), Stop → 0; Left/Right active → steer.
 * - turn:   tap d ≠ facing → face d (no step); tap d = facing → advance one cell; d held (confirmed by
 *           repeat on Tier B, `walkAfterMs` on Tier A) while facing d → walk.
 * Switching scheme (setScheme, the cycle action) stops all motion and keeps the facing.
 *
 * When play is interrupted (menu, focus lost, session jump) every hold, latch and cruise speed is
 * dropped, so nothing moves by itself when play resumes. The host says so through `ctx.pauses` (its
 * interruption count); a stall (GC, a busy machine, a slow link) is not a pause and drops nothing. A
 * host that gives no count gets a guess: a sampling gap longer than `gapMs`, at least
 * `CONTROLS_GAP_STEPS` steps, so a slow game never resets between its own steps.
 */

import type { ActionId, ControlFrame, ControlSchemeId, ControlsSpec, InputCaps, InputEvent, PointerState, RepeatTiming, Size } from '../../contracts/index.js';
import { chooseScheme, type SchemeOverride } from './choose.js';
import { createHoldInference, type HoldInference } from './hold.js';
import { createMouseLook, type MouseLook, type MouseLookOptions } from './look.js';

type Dir = ControlFrame['facing'];
const DIRS: readonly Dir[] = ['up', 'down', 'left', 'right'];
const VEC: Readonly<Record<Dir, readonly [-1 | 0 | 1, -1 | 0 | 1]>> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

/** Default sampling gap that counts as a pause when the host gives no `pauses` count. */
export const CONTROLS_GAP_MS = 1000;
/** The pause guess never fires on a gap shorter than this many steps. */
export const CONTROLS_GAP_STEPS = 4;
/** Default Tier A hold toward the facing before turn-in-place walks. */
export const TURN_WALK_AFTER_MS = 180;

/** Options for `createControls`. */
export interface ControlsOptions {
  /** The terminal's input capabilities: releaseEvents picks real or inferred holds and the default scheme. */
  readonly caps: Pick<InputCaps, 'releaseEvents' | 'cellPx'> & Partial<Pick<InputCaps, 'mouseMotion'>>;
  /** The game's `meta.simHz` (mouse look spreads per-second rates over steps). */
  readonly simHz: number;
  /** The player's choice (Settings): a scheme, or 'auto' (default). */
  readonly scheme?: SchemeOverride;
  /** Learned repeat timing from the profile. */
  readonly timing?: RepeatTiming;
  /** Tap impulse length (hold.ts TAP_IMPULSE_MS). */
  readonly tapMs?: number;
  /** Extra inference slack for jittery links. */
  readonly extraSlackMs?: number;
  /** False (Settings): in a game with mouse look the pointer turns the view only while a button is down. */
  readonly mouseLook?: boolean;
  /** Mouse look tuning (sensitivity from Settings). */
  readonly look?: Omit<MouseLookOptions, 'simHz'>;
  /** Sampling gap that counts as a pause, only for hosts without `ctx.pauses` (default CONTROLS_GAP_MS). */
  readonly gapMs?: number;
  readonly walkAfterMs?: number;
  /** Facing before the first press (default 'right'). */
  readonly facing?: Dir;
  /**
   * Hears every scheme switch, whichever way it came (the cycle key during play, the host menu's
   * cycle, `setScheme`), so the host can remember the player's choice. Not called for the start scheme.
   */
  readonly onSchemeChange?: (scheme: ControlSchemeId) => void;
}

/** What `update` reads each step (an InputCtx satisfies it). */
export interface ControlsCtx {
  /** Engine-clock ms (input side only). */
  readonly now: number;
  /** The host tracker's view of an action; a Tier A hold it no longer sees is dropped. */
  isHeld?(action: ActionId): boolean;
  readonly pointer?: PointerState;
  readonly view?: Size;
  /** The host's interruption count (InputCtx.pauses); a change drops all motion. */
  readonly pauses?: number;
}

/** The runtime. */
export interface Controls {
  readonly spec: ControlsSpec;
  readonly scheme: ControlSchemeId;
  readonly inferred: boolean;
  /** The last frame `update` produced (a neutral frame before the first). */
  readonly frame: ControlFrame;
  /** Repeat timing, learned from this session's holds (store it in the profile). */
  readonly timing: RepeatTiming;
  /** Switches scheme mid-game; false when the game does not offer it. */
  setScheme(scheme: ControlSchemeId): boolean;
  /** Switches to the next offered scheme; returns it. */
  cycle(): ControlSchemeId;
  /** Every event the game sees, with the actions the tracker resolved for it. */
  observe(ev: InputEvent, actions: readonly ActionId[]): void;
  /** One fixed step: the frame for this step. */
  update(ctx: ControlsCtx): ControlFrame;
  /** Drops every hold, latch, speed and pending target (pause, focus loss). */
  releaseAll(): void;
}

/** A frame with nothing happening. */
export function neutralFrame(scheme: ControlSchemeId, inferred: boolean, facing: Dir = 'right'): ControlFrame {
  return { scheme, inferred, moveX: 0, moveY: 0, facing, advance: false, speed: 0, steer: 0, lookX: 0, lookY: 0 };
}

/** Creates the controls runtime for a game declaring `spec`. */
export function createControls(spec: ControlsSpec, options: ControlsOptions): Controls {
  if (spec.schemes.length === 0) throw new RangeError('controls.schemes is empty');
  const inferred = !options.caps.releaseEvents;
  const gapMs = Math.max(options.gapMs ?? CONTROLS_GAP_MS, (CONTROLS_GAP_STEPS * 1000) / options.simHz);
  const walkAfterMs = options.walkAfterMs ?? TURN_WALK_AFTER_MS;
  const cruiseMin = spec.cruise?.min ?? 0;
  const cruiseMax = spec.cruise?.max ?? 3;
  const hold: HoldInference = createHoldInference({
    inferred,
    ...(options.timing !== undefined ? { timing: options.timing } : {}),
    ...(options.tapMs !== undefined ? { tapMs: options.tapMs } : {}),
    ...(options.extraSlackMs !== undefined ? { extraSlackMs: options.extraSlackMs } : {}),
  });
  // Without motion reports, or with mouse look off, a drag still looks around.
  const free = options.mouseLook !== false && options.caps.mouseMotion === true;
  const look: MouseLook | undefined = spec.mouse?.look !== undefined ? createMouseLook({ ...options.look, simHz: options.simHz, sidewaysOnly: spec.mouse.look === 'sideways' }) : undefined;
  const a = spec.actions;
  const dirOf = new Map<ActionId, Dir>([
    [a.up, 'up'],
    [a.down, 'down'],
    [a.left, 'left'],
    [a.right, 'right'],
  ]);
  const watched = new Set<ActionId>([a.up, a.down, a.left, a.right, ...(a.stop !== undefined ? [a.stop] : []), ...(a.cycle !== undefined ? [a.cycle] : [])]);

  let scheme = chooseScheme(spec, options.caps, options.scheme ?? 'auto');
  let facing: Dir = options.facing ?? 'right';
  let latched: Dir | undefined;
  let speed = 0;
  let target: { x: number; y: number } | undefined;
  let lastNow: number | undefined;
  let lastPauses: number | undefined;
  let frame = neutralFrame(scheme, inferred, facing);

  const stopMotion = (): void => {
    latched = undefined;
    speed = 0;
    target = undefined;
  };

  const controls: Controls = {
    spec,
    inferred,
    get scheme() {
      return scheme;
    },
    get frame() {
      return frame;
    },
    get timing() {
      return hold.timing;
    },

    setScheme(next) {
      if (!spec.schemes.includes(next)) return false;
      if (next !== scheme) {
        scheme = next;
        stopMotion();
        frame = neutralFrame(scheme, inferred, facing);
        options.onSchemeChange?.(scheme);
      }
      return true;
    },

    cycle() {
      const i = spec.schemes.indexOf(scheme);
      controls.setScheme(spec.schemes[(i + 1) % spec.schemes.length]!);
      return scheme;
    },

    observe(ev, actions) {
      if (ev.type === 'key') {
        if (ev.action === 'release') {
          hold.releaseCode(ev.code, ev.time);
          return;
        }
        for (const id of actions) {
          if (id !== a.stop) {
            if (watched.has(id)) hold.key(id, ev.action, ev.code, ev.time);
          } else if (inferred || ev.action === 'press') hold.order(id, ev.time);
        }
        return;
      }
      if (ev.type === 'mouse' && spec.mouse?.clickToMove === true && ev.button === 'left' && (ev.action === 'down' || ev.action === 'drag') && ev.x >= 0 && ev.y >= 0) {
        target = { x: ev.x, y: ev.y };
      }
    },

    update(ctx) {
      const now = ctx.now;
      // The host's count is the truth when it gives one; only without it is a long gap taken as a pause.
      const interrupted = ctx.pauses !== undefined ? lastPauses !== undefined && ctx.pauses !== lastPauses : lastNow !== undefined && now - lastNow > gapMs;
      if (ctx.pauses !== undefined) lastPauses = ctx.pauses;
      if (interrupted) {
        hold.releaseAll();
        stopMotion();
        look?.reset();
      }
      lastNow = now;
      // Tier A: the tracker is the truth about releases (focus loss, the stale-release net).
      if (!inferred && ctx.isHeld !== undefined) for (const id of dirOf.keys()) if (hold.phase(id, now) === 'held' && !ctx.isHeld(id)) hold.release(id);

      const tapped = new Set<Dir>();
      let advance = false;
      let stopped: true | undefined;
      for (const id of hold.takeTaps(now)) {
        if (id === a.cycle) {
          controls.cycle();
          tapped.clear();
          advance = false;
          continue;
        }
        if (id === a.stop) {
          latched = undefined;
          speed = 0;
          stopped = true;
          continue;
        }
        const d = dirOf.get(id);
        if (d === undefined) continue;
        tapped.add(d);
        stopped = undefined;
        switch (scheme) {
          case 'hold':
            facing = d;
            break;
          case 'latch':
            latched = latched === d ? undefined : d;
            facing = d;
            break;
          case 'cruise':
            if (d === 'up') speed = Math.min(cruiseMax, speed + 1);
            else if (d === 'down') speed = Math.max(cruiseMin, speed - 1);
            break;
          case 'turn':
            if (d === facing) advance = true;
            else facing = d;
            break;
        }
      }

      /** Moving for `d` this step: active, or tapped since the last step (a Tier A tap between steps). */
      const on = (d: Dir): boolean => {
        const id = d === 'up' ? a.up : d === 'down' ? a.down : d === 'left' ? a.left : a.right;
        return tapped.has(d) || hold.active(id, now);
      };

      let moveX: -1 | 0 | 1 = 0;
      let moveY: -1 | 0 | 1 = 0;
      let steer: -1 | 0 | 1 = 0;
      switch (scheme) {
        case 'hold': {
          moveX = axis(on('left'), on('right'));
          moveY = axis(on('up'), on('down'));
          // Facing: the last tapped direction, else the way a straight move goes.
          if (tapped.size === 0) {
            const straight = DIRS.find((d) => VEC[d][0] === moveX && VEC[d][1] === moveY);
            if (straight !== undefined) facing = straight;
          }
          break;
        }
        case 'latch':
          if (latched !== undefined) [moveX, moveY] = VEC[latched];
          break;
        case 'cruise':
          steer = axis(on('left'), on('right'));
          break;
        case 'turn': {
          const id = facing === 'up' ? a.up : facing === 'down' ? a.down : facing === 'left' ? a.left : a.right;
          const walking = hold.phase(id, now) === 'held' && (inferred || hold.downMs(id, now) >= walkAfterMs);
          if (walking && !advance) [moveX, moveY] = VEC[facing];
          break;
        }
      }

      let lookX = 0;
      let lookY = 0;
      if (look !== undefined && ctx.pointer !== undefined && ctx.view !== undefined && (free || ctx.pointer.buttons.size > 0)) {
        const d = look.update(ctx.pointer, ctx.view, options.caps.cellPx, free);
        lookX = d.dx;
        lookY = d.dy;
      }

      frame = {
        scheme,
        inferred,
        moveX,
        moveY,
        facing,
        advance,
        speed: scheme === 'cruise' ? speed : 0,
        steer,
        lookX,
        lookY,
        ...(target !== undefined ? { target } : {}),
        ...(tapped.size > 0 ? { taps: [...tapped] } : {}),
        ...(stopped !== undefined ? { stopped } : {}),
      };
      target = undefined;
      return frame;
    },

    releaseAll() {
      hold.releaseAll();
      stopMotion();
      look?.reset();
    },
  };
  return controls;
}

function axis(neg: boolean, pos: boolean): -1 | 0 | 1 {
  return neg === pos ? 0 : neg ? -1 : 1;
}
